// ============================================================
// POST /api/whatsapp/embedded-signup
//
// Finishes a WhatsApp Embedded Signup for the caller's account.
// The browser sends what Meta's popup handed it:
//
//   { code,              // FB.login callback — valid ~30 seconds
//     waba_id?,          // WA_EMBEDDED_SIGNUP message
//     phone_number_id?,  // WA_EMBEDDED_SIGNUP message
//     event?,            // any FINISH… variant
//     pin? }             // optional 6-digit two-step verification PIN
//
// Only the code is required. When the popup's message never reached
// the page, or its variant carries no phone number, the missing ids
// are looked up from the token: debug_token → granted WABA ids →
// each WABA's phone numbers.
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
  type WabaPhoneNumber,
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
  CodeExchangeError,
  claimSignupCode,
  chooseExchangeRedirectUri,
  embeddedSignupCredentials,
  exchangeCodeForToken,
  generateRegistrationPin,
  isEmbeddedSignupFinishEvent,
  isNumberOnBusinessApp,
  listGrantedWabaIds,
  pickSignupPhoneNumber,
  shouldRegisterNumber,
  type SignupPhoneCandidate,
} from '@/lib/whatsapp/embedded-signup'
import { encrypt } from '@/lib/whatsapp/encryption'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { getT } from '@/lib/i18n/translate'

const t = getT('Api')

/** Upper bound on WABAs listed when the token names several. */
const MAX_WABAS_TO_SEARCH = 10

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
      app_id?: unknown
      page_url?: unknown
      dialog_redirect_uri?: unknown
      dialog_fallback_redirect_uri?: unknown
      dialog_params?: unknown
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

    // null = the popup's session-info message never reached the page,
    // so the browser has only the code. Any FINISH… variant is a
    // completed signup; anything else (CANCEL, ERROR) is not.
    const rawEvent = body?.event
    const event: string | null =
      rawEvent === undefined || rawEvent === null || rawEvent === ''
        ? null
        : isEmbeddedSignupFinishEvent(rawEvent)
          ? rawEvent
          : ''
    if (event === '') {
      return NextResponse.json(
        { error: t('whatsappConfig.embeddedIncomplete') },
        { status: 400 },
      )
    }

    // Either id may be missing: the message was lost, or the variant
    // (FINISH_ONLY_WABA, FINISH_GRANT_ONLY_API_ACCESS) carries no phone
    // number. Whatever is missing is looked up from the token below.
    const suppliedWabaId = isNumericMetaId(body?.waba_id) ? body.waba_id : null
    const suppliedPhoneNumberId = isNumericMetaId(body?.phone_number_id)
      ? body.phone_number_id
      : null

    const suppliedPin = typeof body?.pin === 'string' ? body.pin.trim() : ''
    if (suppliedPin && !/^\d{6}$/.test(suppliedPin)) {
      return NextResponse.json(
        { error: t('whatsappConfig.pinDigits') },
        { status: 400 },
      )
    }

    // The app that issued the code (FB.init in the browser) must be the
    // app that redeems it. Both read NEXT_PUBLIC_META_APP_ID, but the
    // browser's copy is fixed at build time — a stale build would show
    // up here, before the single-use code is spent on a doomed exchange.
    const browserAppId = typeof body?.app_id === 'string' ? body.app_id.trim() : ''
    console.log('[whatsapp/embedded-signup] app id check', {
      browser_app_id: browserAppId || null,
      server_client_id: credentials.appId,
      match: browserAppId ? browserAppId === credentials.appId : null,
    })
    if (browserAppId && browserAppId !== credentials.appId) {
      return NextResponse.json(
        {
          error: t('whatsappConfig.embeddedAppIdMismatch', {
            browser: browserAppId,
            server: credentials.appId,
          }),
          meta: {
            code: null,
            subcode: null,
            fbtrace_id: null,
            step: 'app_id_check',
            field: null,
            message: 'Browser FB.init app id differs from the server client_id',
            browser_app_id: browserAppId,
            client_id: credentials.appId,
          },
        },
        { status: 400 },
      )
    }

    // One code, one exchange — a repeated POST of the same code is
    // refused here and never reaches Meta.
    if (!claimSignupCode(code)) {
      console.warn('[whatsapp/embedded-signup] duplicate request for a code already being exchanged — refused')
      return NextResponse.json(
        { error: t('whatsappConfig.embeddedCodeAlreadySent'), reason: 'duplicate_code' },
        { status: 409 },
      )
    }

    // Which redirect_uri the code is bound to depends on how the popup
    // finished — see chooseExchangeRedirectUri. Decided once, up front:
    // the code is sent in a single request.
    const text = (value: unknown) =>
      typeof value === 'string' && value.length <= 2048 ? value : null
    const dialogRedirectUri = text(body?.dialog_redirect_uri)
    const dialogFallbackRedirectUri = text(body?.dialog_fallback_redirect_uri)
    // Diagnostics only — a handful of short strings, echoed back as sent.
    const dialogParams: Record<string, string> = {}
    if (body?.dialog_params && typeof body.dialog_params === 'object') {
      for (const [key, value] of Object.entries(
        body.dialog_params as Record<string, unknown>,
      ).slice(0, 12)) {
        if (typeof value === 'string' && key.length <= 40) {
          dialogParams[key] = value.slice(0, 300)
        }
      }
    }
    const pageUrl = text(body?.page_url)
    const sessionInfoReceived = event !== null

    const allowedOrigins = [
      request.headers.get('origin'),
      (() => {
        try {
          return new URL(request.url).origin
        } catch {
          return null
        }
      })(),
      (() => {
        try {
          return new URL(process.env.NEXT_PUBLIC_SITE_URL ?? '').origin
        } catch {
          return null
        }
      })(),
    ].filter((o): o is string => !!o && o !== 'null')

    const redirectChoice = chooseExchangeRedirectUri({
      sessionInfoReceived,
      dialogRedirectUri,
      dialogFallbackRedirectUri,
      pageUrl,
      allowedOrigins,
    })
    const exchangeDiagnostics = {
      redirect_uri: redirectChoice.redirectUri,
      redirect_uri_reason: redirectChoice.reason,
      session_info: sessionInfoReceived ? 'received' : 'missing',
      dialog_redirect_uri: dialogRedirectUri,
      dialog_fallback_redirect_uri: dialogFallbackRedirectUri,
      dialog_params: dialogParams,
      page_url: pageUrl,
    }
    console.log('[whatsapp/embedded-signup] redirect_uri choice', exchangeDiagnostics)

    // Step 1 — exchange the code. First, because the code expires in
    // about 30 seconds and can be redeemed only once.
    let accessToken: string
    let expiresIn: number | null
    try {
      const exchanged = await exchangeCodeForToken({
        code,
        ...credentials,
        redirectUri: redirectChoice.redirectUri,
      })
      accessToken = exchanged.accessToken
      expiresIn = exchanged.expiresIn
    } catch (err) {
      const meta = err instanceof MetaApiError ? err : null
      const sent = err instanceof CodeExchangeError ? err : null
      console.error('[whatsapp/embedded-signup] code exchange failed:', meta?.message ?? err, {
        code: meta?.code ?? null,
        subcode: meta?.subcode ?? null,
        fbtrace_id: meta?.fbtraceId ?? null,
        sent_params: sent?.sentParams ?? null,
        client_id: sent?.clientId ?? null,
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
            // Parameter names the exchange sent, and the app id — both
            // public — so the request can be checked against Meta's error.
            sent_params: sent?.sentParams ?? null,
            client_id: sent?.clientId ?? null,
            browser_app_id: browserAppId || null,
            ...exchangeDiagnostics,
          },
        },
        { status: 400 },
      )
    }

    // The account's current connection, if any: it is the tie-breaker
    // when the token can see several numbers, tells a reconnect of an
    // already-registered number from a first connect, and decides
    // update-vs-insert at the end.
    const { data: existing } = await supabase
      .from('whatsapp_config')
      .select('id, phone_number_id, registered_at')
      .eq('account_id', accountId)
      .maybeSingle()

    let wabaId: string
    let phoneNumberId: string
    // Set when the lookup below already listed the WABA's numbers, so
    // the pairing check further down does not fetch them a second time.
    let knownWabaNumbers: WabaPhoneNumber[] | null = null

    if (suppliedWabaId && suppliedPhoneNumberId) {
      wabaId = suppliedWabaId
      phoneNumberId = suppliedPhoneNumberId
    } else {
      // Fallback — recover the missing id(s) from the token.
      let wabaIds: string[]
      if (suppliedWabaId) {
        wabaIds = [suppliedWabaId]
      } else {
        try {
          wabaIds = await listGrantedWabaIds({ accessToken, ...credentials })
        } catch (err) {
          const meta = err instanceof MetaApiError ? err : null
          console.error('[whatsapp/embedded-signup] debug_token failed:', meta?.message ?? err, {
            code: meta?.code ?? null,
            fbtrace_id: meta?.fbtraceId ?? null,
          })
          return NextResponse.json(
            {
              error: t('whatsappConfig.embeddedLookupFailed'),
              meta: {
                code: meta?.code ?? null,
                subcode: meta?.subcode ?? null,
                fbtrace_id: meta?.fbtraceId ?? null,
                step: 'debug_token',
                field: null,
                message: meta?.message ?? 'Token lookup failed',
              },
            },
            { status: 502 },
          )
        }
      }
      if (wabaIds.length === 0) {
        return NextResponse.json(
          { error: t('whatsappConfig.embeddedNoAccountFound') },
          { status: 400 },
        )
      }

      const numbersByWaba = new Map<string, WabaPhoneNumber[]>()
      const candidates: SignupPhoneCandidate[] = []
      let listError: unknown = null
      for (const id of wabaIds.slice(0, MAX_WABAS_TO_SEARCH)) {
        try {
          const numbers = await listWabaPhoneNumbers({ wabaId: id, accessToken })
          numbersByWaba.set(id, numbers)
          for (const n of numbers) {
            candidates.push({
              wabaId: id,
              phoneNumberId: n.id,
              displayPhoneNumber: n.display_phone_number ?? null,
            })
          }
        } catch (err) {
          listError = err
        }
      }
      if (numbersByWaba.size === 0 && listError) {
        return metaFailure(listError, 'waba_phone_numbers', {
          wabaId: wabaIds[0],
          phoneNumberId: suppliedPhoneNumberId,
        })
      }

      const choice = pickSignupPhoneNumber(candidates, {
        requestedPhoneNumberId: suppliedPhoneNumberId,
        currentPhoneNumberId: existing?.phone_number_id ?? null,
      })
      if (choice.kind === 'none') {
        return NextResponse.json(
          { error: t('whatsappConfig.embeddedNoPhoneNumber') },
          { status: 400 },
        )
      }
      if (choice.kind === 'ambiguous') {
        return NextResponse.json(
          {
            error: t('whatsappConfig.embeddedSeveralNumbers', {
              numbers: choice.candidates
                .slice(0, 5)
                .map((c) =>
                  c.displayPhoneNumber
                    ? `${c.displayPhoneNumber} (${c.phoneNumberId})`
                    : c.phoneNumberId,
                )
                .join(', '),
            }),
          },
          { status: 400 },
        )
      }
      wabaId = choice.candidate.wabaId
      phoneNumberId = choice.candidate.phoneNumberId
      knownWabaNumbers = numbersByWaba.get(wabaId) ?? null
    }

    const metaCtx: MetaErrorContext = { phoneNumberId, wabaId }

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

    // Prove the ids are assets this token was actually granted, and
    // that the number sits under the WABA. (Ids found by the lookup
    // above came from that very listing, so only the read is repeated.)
    let phoneInfo
    try {
      phoneInfo = await verifyPhoneNumber({ phoneNumberId, accessToken })
    } catch (err) {
      return metaFailure(err, 'verify_number', metaCtx)
    }

    let wabaNumbers
    try {
      wabaNumbers =
        knownWabaNumbers ?? (await listWabaPhoneNumbers({ wabaId, accessToken }))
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

    // Coexistence numbers stay on the WhatsApp Business app and are
    // already registered. The popup's event says so; when it never
    // arrived, ask Meta about the number instead.
    const onBusinessApp =
      event === null
        ? await isNumberOnBusinessApp({ phoneNumberId, accessToken })
        : !shouldRegisterNumber(event)

    // Reconnecting the number this account already registered, with no
    // PIN typed: leave the registration alone. /register with a freshly
    // generated PIN would be refused (the number already has one) and
    // flip a working connection to "not registered".
    const keepRegistration =
      !suppliedPin &&
      existing?.registered_at != null &&
      existing.phone_number_id === phoneNumberId

    if (onBusinessApp) {
      registeredAt = new Date().toISOString()
    } else if (keepRegistration) {
      registeredAt = existing.registered_at
    } else {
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
