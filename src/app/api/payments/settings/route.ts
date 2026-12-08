import { NextResponse } from 'next/server'

import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { canEditSettings } from '@/lib/auth/roles'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { randomToken } from '@/lib/payments/money'
import { getGateway } from '@/lib/payments/providers'
import {
  cleanMessageTexts,
  DEFAULT_MESSAGES,
  defaultGstRate,
  gstModeOf,
  isGstMode,
  isValidGstin,
  isValidHttpsUrl,
  isValidUpiId,
  parseDeliveryFee,
  parseGstRate,
} from '@/lib/payments/rules'
import { loadPaymentSettings, publicOrigin, type PaymentSettingsRow } from '@/lib/payments/server'
import { GatewayError, isGateway, isProviderId, type PaymentMode } from '@/lib/payments/types'
import { decrypt, encrypt } from '@/lib/whatsapp/encryption'
import { isValidSheetsUrl, SHEETS_APPS_SCRIPT } from '@/lib/orders/sheets'

/** Settings as the browser may see them: never the secrets. */
function publicView(row: PaymentSettingsRow | null, origin: string) {
  if (!row) {
    return { provider: 'none', configured: false }
  }
  return {
    provider: row.provider,
    configured: row.provider !== 'none',
    mode: row.mode,
    key_id: row.key_id,
    has_secret: !!row.key_secret_encrypted,
    has_webhook_secret: !!row.webhook_secret_encrypted,
    upi_id: row.upi_id,
    payee_name: row.payee_name,
    custom_link: row.custom_link,
    currency: row.currency,
    link_expiry_hours: row.link_expiry_hours,
    reminders_enabled: row.reminders_enabled,
    reminder_1_hours: row.reminder_1_hours,
    reminder_2_hours: row.reminder_2_hours,
    stop_on_reply: row.stop_on_reply,
    confirm_on_paid: row.confirm_on_paid,
    template_language: row.template_language,
    verified_at: row.verified_at,
    last_webhook_at: row.last_webhook_at,
    // Missing before migration 069: the defaults apply.
    message_texts: row.message_texts ?? {},
    auto_bill_on_order: row.auto_bill_on_order !== false,
    messages_ready: row.message_texts !== undefined,
    // Delivery charges (migration 071).
    delivery_fee: row.delivery_fee == null ? 0 : Number(row.delivery_fee),
    free_delivery_above: row.free_delivery_above == null ? null : Number(row.free_delivery_above),
    delivery_ready: row.delivery_fee !== undefined,
    // GST (migration 072).
    gst_mode: gstModeOf(row),
    gst_default_rate: defaultGstRate(row),
    gstin: row.gstin ?? '',
    gst_ready: row.gst_mode !== undefined,
    // Delivery address + Google Sheets (migration 084).
    ask_address: row.ask_address !== false,
    address_ready: row.ask_address !== undefined,
    sheets_webhook_url: row.sheets_webhook_url ?? '',
    sheets_last_sync_at: row.sheets_last_sync_at ?? null,
    sheets_last_error: row.sheets_last_error ?? null,
    sheets_script: SHEETS_APPS_SCRIPT,
    default_messages: DEFAULT_MESSAGES,
    webhook_url: `${origin}/api/payments/webhook/${row.webhook_token}`,
  }
}

/**
 * GET /api/payments/settings  (agent+)
 * Admins get the full (secret-free) settings; agents only learn which
 * payment method is connected, to show the right buttons.
 */
export async function GET(request: Request) {
  try {
    const { accountId, role } = await requireRole('agent')
    const row = await loadPaymentSettings(supabaseAdmin(), accountId)
    if (!canEditSettings(role)) {
      return NextResponse.json({
        provider: row?.provider ?? 'none',
        configured: !!row && row.provider !== 'none',
        mode: row?.mode ?? null,
        currency: row?.currency ?? 'INR',
      })
    }
    // Make the row (and its webhook token) on first visit, so the admin
    // can copy the webhook URL before entering keys.
    let settings = row
    if (!settings) {
      const { data, error } = await supabaseAdmin()
        .from('payment_settings')
        .insert({ account_id: accountId, webhook_token: randomToken() })
        .select('*')
        .single()
      if (error) {
        return NextResponse.json(
          { error: 'Payments are not set up in the database yet. Run migration 068 in Supabase.' },
          { status: 500 },
        )
      }
      settings = data as PaymentSettingsRow
    }
    return NextResponse.json(publicView(settings, publicOrigin(request.url)))
  } catch (error) {
    return toErrorResponse(error)
  }
}

function clampInt(v: unknown, min: number, max: number, fallback: number): number {
  const n = Math.round(Number(v))
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback
}

const CURRENCY_RE = /^[A-Z]{3}$/
const LANG_RE = /^[a-z]{2,3}(_[A-Z]{2})?$/

/**
 * PUT /api/payments/settings  (admin+)
 * Secrets are only replaced when sent; an empty field keeps the saved
 * one. Gateway keys are tested with the gateway before saving.
 */
export async function PUT(request: Request) {
  try {
    const { accountId, userId } = await requireRole('admin')
    const limit = checkRateLimit(`payments-admin:${userId}`, RATE_LIMITS.whatsappAdmin)
    if (!limit.success) return rateLimitResponse(limit)

    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
    if (!body) return NextResponse.json({ error: 'Invalid request.' }, { status: 400 })
    if (!isProviderId(body.provider)) {
      return NextResponse.json({ error: 'Pick a payment method.' }, { status: 400 })
    }
    const provider = body.provider
    const db = supabaseAdmin()
    const existing = await loadPaymentSettings(db, accountId)
    const str = (k: string) => (typeof body[k] === 'string' ? (body[k] as string).trim() : '')

    const currency = (str('currency') || existing?.currency || 'INR').toUpperCase()
    if (!CURRENCY_RE.test(currency)) {
      return NextResponse.json({ error: 'Currency must be a 3-letter code like INR.' }, { status: 400 })
    }
    const templateLanguage = str('template_language') || existing?.template_language || 'en_US'
    if (!LANG_RE.test(templateLanguage)) {
      return NextResponse.json({ error: 'Template language must look like en_US.' }, { status: 400 })
    }

    const row: Record<string, unknown> = {
      account_id: accountId,
      provider,
      currency,
      template_language: templateLanguage,
      link_expiry_hours: clampInt(body.link_expiry_hours, 1, 720, existing?.link_expiry_hours ?? 48),
      reminders_enabled: body.reminders_enabled !== false,
      reminder_1_hours: clampInt(body.reminder_1_hours, 1, 168, existing?.reminder_1_hours ?? 2),
      reminder_2_hours: clampInt(body.reminder_2_hours, 1, 720, existing?.reminder_2_hours ?? 24),
      stop_on_reply: body.stop_on_reply !== false,
      confirm_on_paid: body.confirm_on_paid !== false,
      updated_at: new Date().toISOString(),
    }

    // Customer messages (migration 069): only when the form sends them.
    if (body.message_texts !== undefined) {
      const cleaned = cleanMessageTexts(body.message_texts)
      if ('error' in cleaned) return NextResponse.json({ error: cleaned.error }, { status: 400 })
      row.message_texts = cleaned.texts
    }
    if (body.auto_bill_on_order !== undefined) row.auto_bill_on_order = body.auto_bill_on_order !== false

    // Delivery address and Google Sheets (migration 084): only when sent.
    if (body.ask_address !== undefined) row.ask_address = body.ask_address !== false
    if (body.sheets_webhook_url !== undefined) {
      const url = typeof body.sheets_webhook_url === 'string' ? body.sheets_webhook_url.trim() : ''
      if (url && !isValidSheetsUrl(url)) {
        return NextResponse.json(
          { error: 'Paste the Google Apps Script web app link: it starts with https://script.google.com/macros/s/ and ends with /exec.' },
          { status: 400 },
        )
      }
      row.sheets_webhook_url = url || null
      if (url !== (existing?.sheets_webhook_url ?? '')) row.sheets_last_error = null
    }

    // Delivery charges (migration 071): only when the form sends them.
    if (body.delivery_fee !== undefined) {
      const fee = parseDeliveryFee(body.delivery_fee === '' || body.delivery_fee === null ? 0 : body.delivery_fee)
      if (fee === null) return NextResponse.json({ error: 'Enter a delivery charge of 0 or more.' }, { status: 400 })
      row.delivery_fee = fee
    }
    if (body.free_delivery_above !== undefined) {
      if (body.free_delivery_above === '' || body.free_delivery_above === null) {
        row.free_delivery_above = null
      } else {
        const above = parseDeliveryFee(body.free_delivery_above)
        if (above === null) {
          return NextResponse.json({ error: 'Enter the free-delivery amount as a number, or leave it blank.' }, { status: 400 })
        }
        row.free_delivery_above = above
      }
    }

    // GST (migration 072): only when the form sends it.
    if (body.gst_mode !== undefined) {
      if (!isGstMode(body.gst_mode)) return NextResponse.json({ error: 'Pick how GST is charged.' }, { status: 400 })
      row.gst_mode = body.gst_mode
    }
    if (body.gst_default_rate !== undefined) {
      const rate = parseGstRate(body.gst_default_rate)
      if (rate === null) return NextResponse.json({ error: 'Enter a GST rate from 0 to 100.' }, { status: 400 })
      row.gst_default_rate = rate
    }
    if (body.gstin !== undefined) {
      const gstin = typeof body.gstin === 'string' ? body.gstin.trim().toUpperCase() : ''
      if (gstin && !isValidGstin(gstin)) {
        return NextResponse.json({ error: 'That GSTIN doesn’t look right: it has 15 letters and digits, like 36ABCDE1234F1Z5.' }, { status: 400 })
      }
      row.gstin = gstin || null
    }

    if (isGateway(provider)) {
      const gateway = getGateway(provider)
      const keyId = str('key_id') || (existing?.provider === provider ? existing.key_id : null)
      const sameProvider = existing?.provider === provider
      const keySecret =
        str('key_secret') ||
        (sameProvider && existing?.key_secret_encrypted ? decrypt(existing.key_secret_encrypted) : '')
      const webhookSecret =
        str('webhook_secret') ||
        (sameProvider && existing?.webhook_secret_encrypted ? decrypt(existing.webhook_secret_encrypted) : '')
      if (provider !== 'stripe' && !keyId) {
        return NextResponse.json({ error: `Enter your ${gateway.label} ${provider === 'cashfree' ? 'App ID' : 'Key ID'}.` }, { status: 400 })
      }
      if (!keySecret) {
        return NextResponse.json({ error: `Enter your ${gateway.label} secret key.` }, { status: 400 })
      }
      if (provider !== 'cashfree' && !webhookSecret) {
        return NextResponse.json({ error: `Enter the webhook secret you set in ${gateway.label}.` }, { status: 400 })
      }
      const chosenMode: PaymentMode = body.mode === 'live' ? 'live' : 'test'
      const mode = gateway.detectMode(keyId, keySecret) ?? chosenMode
      try {
        await gateway.testConnection({ keyId, keySecret, webhookSecret: webhookSecret || null, mode })
      } catch (err) {
        const message = err instanceof GatewayError ? err.message : `Could not reach ${gateway.label}.`
        return NextResponse.json({ error: message }, { status: 400 })
      }
      Object.assign(row, {
        key_id: keyId,
        key_secret_encrypted: encrypt(keySecret),
        webhook_secret_encrypted: webhookSecret ? encrypt(webhookSecret) : null,
        mode,
        verified_at: new Date().toISOString(),
        // Different keys: the old webhook status no longer says anything.
        ...(sameProvider && existing?.key_id === keyId ? {} : { last_webhook_at: null }),
      })
    } else if (provider === 'upi') {
      const upiId = str('upi_id')
      if (!isValidUpiId(upiId)) {
        return NextResponse.json({ error: 'Enter a UPI ID like yourname@okicici.' }, { status: 400 })
      }
      if (currency !== 'INR') {
        return NextResponse.json({ error: 'UPI works with Indian rupees (INR) only.' }, { status: 400 })
      }
      Object.assign(row, {
        upi_id: upiId,
        payee_name: str('payee_name').slice(0, 50) || null,
        mode: 'live',
        verified_at: new Date().toISOString(),
      })
    } else if (provider === 'custom_link') {
      const link = str('custom_link')
      if (!isValidHttpsUrl(link)) {
        return NextResponse.json({ error: 'Enter your payment page link, starting with https://' }, { status: 400 })
      }
      Object.assign(row, { custom_link: link, mode: 'live', verified_at: new Date().toISOString() })
    } else {
      Object.assign(row, { verified_at: null })
    }

    // Switching away from a gateway forgets its keys.
    if (!isGateway(provider)) {
      Object.assign(row, { key_id: null, key_secret_encrypted: null, webhook_secret_encrypted: null })
    }

    const save = (values: Record<string, unknown>) =>
      existing
        ? db.from('payment_settings').update(values).eq('account_id', accountId).select('*').single()
        : db
            .from('payment_settings')
            .insert({ ...values, webhook_token: randomToken() })
            .select('*')
            .single()
    let { data, error } = await save(row)
    // Before migrations 069 / 071 / 072 the newer columns don't exist: save the rest.
    const groups: { re: RegExp; cols: string[]; label: string }[] = [
      { re: /message_texts|auto_bill_on_order/, cols: ['message_texts', 'auto_bill_on_order'], label: '069 (customer messages)' },
      { re: /delivery_fee|free_delivery_above/, cols: ['delivery_fee', 'free_delivery_above'], label: '071 (delivery charges)' },
      { re: /gst_mode|gst_default_rate|gstin/, cols: ['gst_mode', 'gst_default_rate', 'gstin'], label: '072 (GST)' },
      {
        re: /ask_address|sheets_webhook_url|sheets_last_error/,
        cols: ['ask_address', 'sheets_webhook_url', 'sheets_last_error'],
        label: '084 (delivery address and Google Sheets)',
      },
    ]
    const rest = { ...row }
    const needs: string[] = []
    for (let tries = 0; error && tries < groups.length; tries++) {
      const group = groups.find((g) => g.re.test(error!.message) && !needs.includes(g.label))
      if (!group) break
      for (const col of group.cols) delete rest[col]
      needs.push(group.label)
      ;({ data, error } = await save(rest))
    }
    if (!error && needs.length > 0) {
      return NextResponse.json(
        { error: `Saved, but some settings need migration ${needs.join(' and ')}. Run it in Supabase, then save again.` },
        { status: 409 },
      )
    }
    if (error) {
      console.error('[payments] settings save failed:', error.message)
      return NextResponse.json({ error: 'Could not save. Is migration 068 applied?' }, { status: 500 })
    }
    return NextResponse.json(publicView(data as PaymentSettingsRow, publicOrigin(request.url)))
  } catch (error) {
    return toErrorResponse(error)
  }
}
