// ============================================================
// POST /api/whatsapp/embedded-signup
//
// Finishes a WhatsApp Embedded Signup for the caller's account.
// The browser sends what Meta's popup handed it:
//
//   { code,              // FB.login callback — valid ~30 seconds
//     waba_id,           // WA_EMBEDDED_SIGNUP message
//     phone_number_id,   // WA_EMBEDDED_SIGNUP message
//     event,             // FINISH | FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING
//     pin? }             // optional 6-digit two-step verification PIN
//
// Server steps, in Meta's documented order:
//   1. exchange the code for the customer's business token
//   2. subscribe this app to the customer's WABA (subscribed_apps)
//   3. register the phone number (skipped for coexistence numbers)
//   4. save token + waba_id + phone_number_id on the caller's account
//
// Inbound webhooks need nothing extra: the webhook route already
// routes each payload to the account whose whatsapp_config row has
// the matching phone_number_id.
//
// The ids arrive from the browser, so they are not trusted on their
// own: the freshly exchanged token must be able to read the number
// AND list it under the WABA, which only holds for assets the
// customer actually granted in the popup.
// ============================================================

import { NextResponse } from 'next/server'

import {
  ForbiddenError,
  UnauthorizedError,
  requireRole,
  toErrorResponse,
} from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/platform/admin-client'
import { getWhatsappLinkAccess } from '@/lib/platform/access'
import {
  MetaApiError,
  listWabaPhoneNumbers,
  registerPhoneNumber,
  subscribeWabaToApp,
  verifyPhoneNumber,
} from '@/lib/whatsapp/meta-api'
import {
  explainMetaError,
  metaErrorPayload,
  type MetaConnectStep,
  type MetaErrorContext,
} from '@/lib/whatsapp/meta-error-explain'
import {
  describeWabaPhoneMismatch,
  isNumericMetaId,
  phoneNumberBelongsToWaba,
} from '@/lib/whatsapp/waba-pairing'
import {
  embeddedSignupCredentials,
  exchangeCodeForToken,
  generateRegistrationPin,
  isEmbeddedSignupFinishEvent,
  shouldRegisterNumber,
} from '@/lib/whatsapp/embedded-signup'
import { encrypt } from '@/lib/whatsapp/encryption'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { getT } from '@/lib/i18n/translate'

const t = getT('Api')

function metaFailure(err: unknown, step: MetaConnectStep, ctx: MetaErrorContext) {
  const explained = explainMetaError(err, step, ctx)
  console.error(`[whatsapp/embedded-signup] Meta ${step} failed:`, explained.metaMessage, {
    code: explained.code,
    subcode: explained.subcode,
    fbtrace_id: explained.fbtraceId,
  })
  return NextResponse.json(
    { error: explained.summary, meta: metaErrorPayload(explained) },
    { status: explained.httpStatus },
  )
}

export async function POST(request: Request) {
  try {
    const { supabase, accountId, userId } = await requireRole('admin')

    const limit = checkRateLimit(`whatsapp-admin:${userId}`, RATE_LIMITS.whatsappAdmin)
    if (!limit.success) return rateLimitResponse(limit)

    // Platform gate — same rule as the manual form: no linking until
    // the platform admin has granted this account access.
    const access = await getWhatsappLinkAccess(supabase, accountId)
    if (access === 'error') {
      return NextResponse.json(
        { error: t('whatsappConfig.validateFailed') },
        { status: 500 },
      )
    }
    if (access === 'pending' || access === 'revoked') {
      return NextResponse.json(
        {
          error:
            access === 'revoked'
              ? t('whatsappConfig.accessRevoked')
              : t('whatsappConfig.accessPending'),
          reason: 'access_not_granted',
        },
        { status: 403 },
      )
    }

    const credentials = embeddedSignupCredentials()
    if (!credentials) {
      return NextResponse.json(
        { error: t('whatsappConfig.embeddedNotConfigured') },
        { status: 503 },
      )
    }

    const body = (await request.json().catch(() => null)) as {
      code?: unknown
      waba_id?: unknown
      phone_number_id?: unknown
      event?: unknown
      pin?: unknown
    } | null

    const code = typeof body?.code === 'string' ? body.code.trim() : ''
    if (!code) {
      return NextResponse.json(
        { error: t('whatsappConfig.embeddedCodeRequired') },
        { status: 400 },
      )
    }

    const event = body?.event ?? 'FINISH'
    if (!isEmbeddedSignupFinishEvent(event)) {
      return NextResponse.json(
        { error: t('whatsappConfig.embeddedIncomplete') },
        { status: 400 },
      )
    }

    const wabaId = body?.waba_id
    const phoneNumberId = body?.phone_number_id
    // FINISH_ONLY_WABA / FINISH_GRANT_ONLY_API_ACCESS end without a
    // phone number; there is nothing to route messages to yet.
    if (!isNumericMetaId(wabaId) || !isNumericMetaId(phoneNumberId)) {
      return NextResponse.json(
        { error: t('whatsappConfig.embeddedNoPhoneNumber') },
        { status: 400 },
      )
    }

    const suppliedPin = typeof body?.pin === 'string' ? body.pin.trim() : ''
    if (suppliedPin && !/^\d{6}$/.test(suppliedPin)) {
      return NextResponse.json(
        { error: t('whatsappConfig.pinDigits') },
        { status: 400 },
      )
    }

    const metaCtx: MetaErrorContext = { phoneNumberId, wabaId }

    // Step 1 — exchange the code. First, because the code expires in
    // about 30 seconds and can be redeemed only once.
    let accessToken: string
    let expiresIn: number | null
    try {
      const exchanged = await exchangeCodeForToken({ code, ...credentials })
      accessToken = exchanged.accessToken
      expiresIn = exchanged.expiresIn
    } catch (err) {
      const meta = err instanceof MetaApiError ? err : null
      console.error('[whatsapp/embedded-signup] code exchange failed:', meta?.message ?? err, {
        code: meta?.code ?? null,
        fbtrace_id: meta?.fbtraceId ?? null,
      })
      return NextResponse.json(
        {
          error: t('whatsappConfig.embeddedExchangeFailed'),
          meta: {
            code: meta?.code ?? null,
            subcode: meta?.subcode ?? null,
            fbtrace_id: meta?.fbtraceId ?? null,
            step: 'exchange_code',
            field: null,
            message: meta?.message ?? 'Code exchange failed',
          },
        },
        { status: 400 },
      )
    }

    // One number, one account — otherwise the webhook cannot tell
    // whose message it is (issue #136).
    const { data: claimed, error: claimedError } = await supabaseAdmin()
      .from('whatsapp_config')
      .select('account_id')
      .eq('phone_number_id', phoneNumberId)
      .neq('account_id', accountId)
      .maybeSingle()

    if (claimedError) {
      console.error('[whatsapp/embedded-signup] ownership check failed:', claimedError)
      return NextResponse.json(
        { error: t('whatsappConfig.validateFailed') },
        { status: 500 },
      )
    }
    if (claimed) {
      return NextResponse.json(
        { error: t('whatsappConfig.numberLinkedElsewhere') },
        { status: 409 },
      )
    }

    // Prove the browser-supplied ids are assets this token was
    // actually granted, and that the number sits under the WABA.
    let phoneInfo
    try {
      phoneInfo = await verifyPhoneNumber({ phoneNumberId, accessToken })
    } catch (err) {
      return metaFailure(err, 'verify_number', metaCtx)
    }

    let wabaNumbers
    try {
      wabaNumbers = await listWabaPhoneNumbers({ wabaId, accessToken })
    } catch (err) {
      return metaFailure(err, 'waba_phone_numbers', metaCtx)
    }
    if (!phoneNumberBelongsToWaba(wabaNumbers, phoneNumberId)) {
      return NextResponse.json(
        {
          error: describeWabaPhoneMismatch(wabaNumbers, phoneNumberId, wabaId),
          field: 'waba_id',
        },
        { status: 400 },
      )
    }

    // Step 2 — subscribe this app to the customer's WABA. Without it
    // Meta delivers no webhooks at all, so a failure fails the connect.
    try {
      await subscribeWabaToApp({ wabaId, accessToken })
    } catch (err) {
      return metaFailure(err, 'subscribe_waba', metaCtx)
    }
    const subscribedAppsAt = new Date().toISOString()

    // Step 3 — register the number. The PIN sent here BECOMES the
    // number's two-step verification PIN, so when the customer did not
    // choose one we generate it and hand it back exactly once.
    let registeredAt: string | null = null
    let registrationError: string | null = null
    let registrationMeta: ReturnType<typeof metaErrorPayload> | null = null
    let generatedPin: string | null = null

    if (shouldRegisterNumber(event)) {
      const pin = suppliedPin || (generatedPin = generateRegistrationPin())
      try {
        await registerPhoneNumber({ phoneNumberId, accessToken, pin })
        registeredAt = new Date().toISOString()
      } catch (err) {
        const explained = explainMetaError(err, 'register', metaCtx)
        registrationError = explained.summary
        registrationMeta = metaErrorPayload(explained)
        // A PIN that was never applied must not be shown as "your PIN".
        generatedPin = null
        console.error(
          '[whatsapp/embedded-signup] /register failed:',
          explained.metaMessage,
          registrationMeta,
        )
        // Fall through and save: the token and subscription are good,
        // and the settings page lets the user retry registration with
        // the right PIN instead of repeating the whole signup.
      }
    } else {
      // Coexistence: the number is already registered on the WhatsApp
      // Business app and stays there.
      registeredAt = new Date().toISOString()
    }

    // Step 4 — save for the logged-in customer's account.
    let encryptedAccessToken: string
    try {
      encryptedAccessToken = encrypt(accessToken)
    } catch (err) {
      console.error(
        '[whatsapp/embedded-signup] encryption failed:',
        err instanceof Error ? err.message : err,
      )
      return NextResponse.json(
        { error: t('whatsappConfig.encryptFailed') },
        { status: 500 },
      )
    }

    const { data: existing } = await supabase
      .from('whatsapp_config')
      .select('id')
      .eq('account_id', accountId)
      .maybeSingle()

    // verify_token is deliberately absent: it belongs to the app-level
    // webhook handshake, and an existing row must keep the one it has.
    const row = {
      phone_number_id: phoneNumberId,
      waba_id: wabaId,
      access_token: encryptedAccessToken,
      status: registrationError ? 'disconnected' : 'connected',
      connected_at: registrationError ? null : new Date().toISOString(),
      registered_at: registrationError ? null : registeredAt,
      subscribed_apps_at: subscribedAppsAt,
      last_registration_error: registrationError,
      updated_at: new Date().toISOString(),
    }

    const { error: saveError } = existing
      ? await supabase.from('whatsapp_config').update(row).eq('account_id', accountId)
      : await supabase
          .from('whatsapp_config')
          .insert({ account_id: accountId, user_id: userId, ...row })

    if (saveError) {
      console.error('[whatsapp/embedded-signup] save failed:', saveError)
      return NextResponse.json(
        { error: t('whatsappConfig.saveFailed') },
        { status: 500 },
      )
    }

    return NextResponse.json({
      success: !registrationError,
      saved: true,
      registered: registeredAt != null && !registrationError,
      ...(registrationError
        ? { error: registrationError, registration_error: registrationError, meta: registrationMeta }
        : {}),
      // Shown to the user once; it is not stored anywhere.
      generated_pin: generatedPin,
      // Seconds until the business token expires, or null if it does not.
      token_expires_in: expiresIn,
      phone_info: phoneInfo,
    })
  } catch (error) {
    if (error instanceof UnauthorizedError || error instanceof ForbiddenError) {
      return toErrorResponse(error)
    }
    console.error('[whatsapp/embedded-signup] unexpected error:', error)
    return NextResponse.json({ error: t('common.internalServerError') }, { status: 500 })
  }
}
