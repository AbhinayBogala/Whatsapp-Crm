import type { SupabaseClient } from '@supabase/supabase-js'

import type { PaymentMessagePayload } from '@/lib/commerce/catalog'
import { applyOrderStock } from '@/lib/commerce/stock'
import { decrypt } from '@/lib/whatsapp/encryption'
import { sendMessageToConversation } from '@/lib/whatsapp/send-message'
import type { Order, OrderPaymentStatus } from '@/types'
import { addressBlock, cleanAddress } from '@/lib/orders/address'
import { syncOrderToSheet } from '@/lib/orders/sheets'

import { randomCode, roundAmount } from './money'
import { getGateway } from './providers'
import {
  chargesDelivery,
  fillCustomLink,
  isWindowOpen,
  nextReminderAt,
  orderLabel,
  orderConfirmedText,
  orderCancelledText,
  orderDeliveredText,
  orderPackedText,
  orderShippedText,
  messageText,
  paymentReceivedText,
  paymentReminderText,
  paymentRequestText,
  parseGstRate,
  payUrl,
  templateBodyValues,
  templateFor,
  type MessageKey,
  type MessageValues,
  type PaymentTemplateKey,
} from './rules'
import {
  isGateway,
  type GatewayCredentials,
  type PaymentMode,
  type PaymentProviderId,
} from './types'

export interface PaymentSettingsRow {
  account_id: string
  provider: PaymentProviderId
  mode: PaymentMode
  key_id: string | null
  key_secret_encrypted: string | null
  webhook_secret_encrypted: string | null
  upi_id: string | null
  payee_name: string | null
  custom_link: string | null
  currency: string
  webhook_token: string
  link_expiry_hours: number
  reminders_enabled: boolean
  reminder_1_hours: number
  reminder_2_hours: number
  stop_on_reply: boolean
  confirm_on_paid: boolean
  template_language: string
  /** The merchant's own wording, by message (migration 069). */
  message_texts?: Partial<Record<MessageKey, string>> | null
  /** Send the bill as soon as a customer sends a cart (migration 069). */
  auto_bill_on_order?: boolean | null
  /** Charged on new orders (migration 071). */
  delivery_fee?: number | string | null
  /** Orders whose items reach this much ship free (migration 071). */
  free_delivery_above?: number | string | null
  /** Ask for the delivery address before the bill (migration 084). */
  ask_address?: boolean | null
  /** Optional Google Sheets sync: an Apps Script web app URL (migration 084). */
  sheets_webhook_url?: string | null
  sheets_last_sync_at?: string | null
  sheets_last_error?: string | null
  /** GST: off / inclusive / exclusive, default rate, GSTIN (migration 072). */
  gst_mode?: string | null
  gst_default_rate?: number | string | null
  gstin?: string | null
  verified_at: string | null
  last_webhook_at: string | null
}

/** A problem to show the person who clicked, with a machine code. */
export class PaymentFlowError extends Error {
  readonly code: string
  readonly status: number
  constructor(code: string, message: string, status = 400) {
    super(message)
    this.name = 'PaymentFlowError'
    this.code = code
    this.status = status
  }
}

export async function loadPaymentSettings(db: SupabaseClient, accountId: string): Promise<PaymentSettingsRow | null> {
  const { data, error } = await db.from('payment_settings').select('*').eq('account_id', accountId).maybeSingle()
  if (error) {
    console.warn('[payments] settings lookup failed:', error.message)
    return null
  }
  return (data as PaymentSettingsRow | null) ?? null
}

export function credentialsOf(row: PaymentSettingsRow): GatewayCredentials {
  if (!row.key_secret_encrypted) {
    throw new PaymentFlowError('not_configured', 'The payment gateway keys are missing. Add them in Settings → Payments.')
  }
  return {
    keyId: row.key_id,
    keySecret: decrypt(row.key_secret_encrypted),
    webhookSecret: row.webhook_secret_encrypted ? decrypt(row.webhook_secret_encrypted) : null,
    mode: row.mode,
  }
}

/**
 * The public address customers open. NEXT_PUBLIC_SITE_URL wins so links
 * always use the real domain; otherwise the request's own origin.
 */
export function publicOrigin(requestUrl?: string): string {
  const explicit = process.env.NEXT_PUBLIC_SITE_URL?.trim()
  if (explicit) {
    try {
      return new URL(explicit).origin
    } catch {
      /* fall through */
    }
  }
  if (requestUrl) return new URL(requestUrl).origin
  throw new PaymentFlowError('no_site_url', 'Set NEXT_PUBLIC_SITE_URL so payment links use your domain.', 500)
}

export type OrderWithContact = Order & {
  contact?: { id: string; name: string | null; phone: string | null } | null
}

export async function loadOrder(db: SupabaseClient, accountId: string, orderId: string): Promise<OrderWithContact> {
  const { data, error } = await db
    .from('orders')
    .select('*, contact:contacts(id, name, phone)')
    .eq('id', orderId)
    .eq('account_id', accountId)
    .maybeSingle()
  if (error || !data) throw new PaymentFlowError('not_found', 'Order not found.', 404)
  return data as OrderWithContact
}

export function valuesFor(order: OrderWithContact, settings: PaymentSettingsRow | null): MessageValues {
  return {
    name: order.contact?.name ?? null,
    order: orderLabel(order),
    amount: Number(order.total ?? 0),
    currency: order.currency || settings?.currency || 'INR',
    tracking: order.tracking_url,
    manualConfirm: settings ? !isGateway(settings.provider) : false,
    items: Array.isArray(order.items) ? order.items : [],
    // A charge on the order shows; none shows "Free" if the shop charges
    // delivery, and nothing at all if it doesn't.
    delivery:
      Number(order.delivery_fee ?? 0) > 0
        ? Number(order.delivery_fee)
        : chargesDelivery(settings)
          ? 0
          : null,
    // GST as it was charged on this order, whatever the setting is now.
    gst:
      (order.gst_mode === 'inclusive' || order.gst_mode === 'exclusive') && Number(order.gst_amount ?? 0) > 0
        ? Number(order.gst_amount)
        : null,
    gstIncluded: order.gst_mode === 'inclusive',
    gstin: settings?.gstin ?? null,
    discount: Number(order.discount_amount ?? 0) > 0 ? Number(order.discount_amount) : null,
    discountCode: order.discount_code ?? null,
    address: (() => {
      const a = cleanAddress(order.shipping_address)
      return a ? addressBlock(a) : null
    })(),
    texts: settings?.message_texts ?? null,
  }
}

/** Each product's own GST rate (migration 072); empty before it. */
export async function productGstRates(
  db: SupabaseClient,
  accountId: string,
  retailerIds: string[],
): Promise<Map<string, number>> {
  const rates = new Map<string, number>()
  if (retailerIds.length === 0) return rates
  const { data, error } = await db
    .from('product_gst')
    .select('retailer_id, rate')
    .eq('account_id', accountId)
    .in('retailer_id', retailerIds)
  if (error) return rates
  for (const r of (data ?? []) as { retailer_id: string; rate: number | string }[]) {
    rates.set(r.retailer_id, Number(r.rate))
  }
  return rates
}

/**
 * Make a fresh payment link for an order and save it on the order.
 * Each call gets a new pay code, so re-sending replaces the old link.
 */
export async function preparePaymentLink(
  db: SupabaseClient,
  args: { accountId: string; order: OrderWithContact; settings: PaymentSettingsRow; origin: string; now?: Date },
): Promise<OrderWithContact> {
  const { accountId, order, settings, origin } = args
  const now = args.now ?? new Date()
  if (settings.provider === 'none') {
    throw new PaymentFlowError('not_configured', 'Connect a payment method in Settings → Payments first.')
  }
  if (order.status === 'cancelled') throw new PaymentFlowError('cancelled', 'This order is cancelled.')
  if (order.payment_status === 'paid') throw new PaymentFlowError('already_paid', 'This order is already paid.')
  if (order.payment_status === 'refunded') throw new PaymentFlowError('refunded', 'This order was refunded.')
  const total = Number(order.total ?? 0)
  if (!(total > 0)) throw new PaymentFlowError('no_total', 'Set the order total before asking for payment.')

  const currency = (order.currency || settings.currency || 'INR').toUpperCase()
  const amount = roundAmount(total, currency)
  const code = randomCode()
  const ownUrl = payUrl(origin, code)
  let expiresAt = new Date(now.getTime() + settings.link_expiry_hours * 3_600_000)
  let paymentUrl: string | null = null
  let linkId: string | null = null

  if (isGateway(settings.provider)) {
    const link = await getGateway(settings.provider).createLink(credentialsOf(settings), {
      amount,
      currency,
      orderId: order.id,
      orderNumber: order.order_number ?? null,
      reference: code,
      description: `Order ${orderLabel(order)}`,
      customer: { name: order.contact?.name, phone: order.contact?.phone },
      expiresAt,
      returnUrl: `${ownUrl}?done=1`,
    })
    paymentUrl = link.url
    linkId = link.id
    expiresAt = link.expiresAt
  } else if (settings.provider === 'custom_link') {
    if (!settings.custom_link) throw new PaymentFlowError('not_configured', 'Add your payment link in Settings → Payments.')
    paymentUrl = fillCustomLink(settings.custom_link, { amount, order: orderLabel(order).slice(1), code })
  } else if (settings.provider === 'upi') {
    if (!settings.upi_id) throw new PaymentFlowError('not_configured', 'Add your UPI ID in Settings → Payments.')
    if (currency !== 'INR') throw new PaymentFlowError('bad_currency', 'UPI payments are in Indian rupees (INR) only.')
  }

  const update = {
    payment_status: 'link_sent' as OrderPaymentStatus,
    payment_provider: settings.provider,
    payment_link_id: linkId,
    payment_url: paymentUrl,
    pay_code: code,
    pay_url: ownUrl,
    currency,
    link_sent_at: now.toISOString(),
    link_expires_at: expiresAt.toISOString(),
    reminder_count: 0,
    last_reminder_at: null,
    next_reminder_at: nextReminderAt(settings, 0, now, expiresAt)?.toISOString() ?? null,
    updated_at: now.toISOString(),
  }
  const { error } = await db.from('orders').update(update).eq('id', order.id).eq('account_id', accountId)
  if (error) throw new PaymentFlowError('save_failed', `Could not save the payment link (${error.message}).`, 500)
  return { ...order, ...update }
}

export type OrderMessageKind =
  | PaymentTemplateKey
  | 'confirmed'
  | 'packed'
  | 'delivered'
  | 'cancelled'
  | 'address_received'

/** Find the account's approved template for a payment message. */
async function findApprovedTemplate(
  db: SupabaseClient,
  accountId: string,
  name: string,
  preferredLanguage: string,
): Promise<{ name: string; language: string } | null> {
  const { data } = await db
    .from('message_templates')
    .select('name, language, status')
    .eq('account_id', accountId)
    .eq('name', name)
    .eq('status', 'APPROVED')
  const rows = (data ?? []) as { name: string; language: string | null }[]
  if (rows.length === 0) return null
  const row = rows.find((r) => r.language === preferredLanguage) ?? rows[0]
  return { name: row.name, language: row.language ?? preferredLanguage }
}

/**
 * Send an order message to the customer: inside the 24-hour window as a
 * normal message ("Pay now" button for payment messages), outside it
 * with the account's approved template. Throws PaymentFlowError when
 * neither is possible.
 */
export async function sendOrderMessage(
  db: SupabaseClient,
  args: {
    accountId: string
    order: OrderWithContact
    kind: OrderMessageKind
    settings: PaymentSettingsRow | null
    senderId?: string | null
    now?: Date
  },
): Promise<{ via: 'message' | 'template'; messageId: string }> {
  const { accountId, order, kind, settings } = args
  if (!order.conversation_id) {
    throw new PaymentFlowError('no_conversation', 'This order has no WhatsApp chat to message.')
  }
  const { data: conv } = await db
    .from('conversations')
    .select('id, last_inbound_at')
    .eq('id', order.conversation_id)
    .eq('account_id', accountId)
    .maybeSingle()
  if (!conv) throw new PaymentFlowError('no_conversation', 'The chat for this order no longer exists.')

  const values = valuesFor(order, settings)
  const needsLink = kind === 'request' || kind === 'reminder'
  if (needsLink && (!order.pay_url || !order.pay_code)) {
    throw new PaymentFlowError('no_link', 'Create the payment link first.')
  }
  const payment: PaymentMessagePayload | null =
    kind === 'request' || kind === 'reminder' || kind === 'received'
      ? {
          kind: 'payment',
          order_id: order.id,
          order_number: order.order_number ?? null,
          amount: values.amount,
          currency: values.currency,
          url: order.pay_url ?? '',
          purpose: kind === 'received' ? 'received' : kind,
        }
      : null

  const open = isWindowOpen((conv as { last_inbound_at: string | null }).last_inbound_at, args.now)
  if (open) {
    if (needsLink) {
      const text = kind === 'request' ? paymentRequestText(values) : paymentReminderText(values)
      const r = await sendMessageToConversation(db, accountId, {
        conversationId: order.conversation_id,
        messageType: 'payment',
        ctaUrl: { body: text, buttonText: 'Pay now', url: order.pay_url! },
        commercePayload: payment,
        senderId: args.senderId ?? null,
      })
      return { via: 'message', messageId: r.messageId }
    }
    const text =
      kind === 'received'
        ? paymentReceivedText(values)
        : kind === 'confirmed'
          ? orderConfirmedText(values)
          : kind === 'packed'
            ? orderPackedText(values)
            : kind === 'address_received'
              ? messageText('address_received', values)
          : kind === 'shipped'
            ? orderShippedText(values)
            : kind === 'cancelled'
              ? orderCancelledText(values)
              : orderDeliveredText(values)
    const r = await sendMessageToConversation(db, accountId, {
      conversationId: order.conversation_id,
      messageType: 'text',
      contentText: text,
      commercePayload: payment,
      senderId: args.senderId ?? null,
    })
    return { via: 'message', messageId: r.messageId }
  }

  if (kind === 'delivered' || kind === 'confirmed' || kind === 'cancelled' || kind === 'packed' || kind === 'address_received') {
    throw new PaymentFlowError(
      'window_closed',
      'The customer has not messaged in the last 24 hours, so WhatsApp only allows a template.',
    )
  }
  const def = templateFor(kind)
  const template = await findApprovedTemplate(db, accountId, def.name, settings?.template_language ?? 'en_US')
  if (!template) {
    throw new PaymentFlowError(
      'needs_template',
      `The customer has not messaged in the last 24 hours, so WhatsApp needs the approved "${def.name}" template. Create the payment templates in Settings → Payments.`,
    )
  }
  const r = await sendMessageToConversation(db, accountId, {
    conversationId: order.conversation_id,
    messageType: 'template',
    templateName: template.name,
    templateLanguage: template.language,
    templateMessageParams: {
      body: templateBodyValues(kind, values),
      ...(def.payButton ? { buttonParams: { 0: order.pay_code! } } : {}),
    },
    commercePayload: payment,
    senderId: args.senderId ?? null,
  })
  return { via: 'template', messageId: r.messageId }
}

/** Mark an order paid (gateway webhook or the team), then thank the customer. */
export async function markOrderPaid(
  db: SupabaseClient,
  args: {
    accountId: string
    order: OrderWithContact
    paymentId?: string | null
    amountPaid?: number | null
    settings: PaymentSettingsRow | null
    notify: boolean
    now?: Date
  },
): Promise<{ notified: boolean; notifyError: string | null }> {
  const now = args.now ?? new Date()
  const { order } = args
  if (order.payment_status === 'paid') return { notified: false, notifyError: null }
  const update = {
    payment_status: 'paid' as const,
    paid_at: now.toISOString(),
    payment_id: args.paymentId ?? order.payment_id ?? null,
    amount_paid: args.amountPaid ?? Number(order.total ?? 0),
    next_reminder_at: null,
    status: order.status === 'new' ? ('confirmed' as const) : order.status,
    updated_at: now.toISOString(),
  }
  const { data: claimed, error } = await db
    .from('orders')
    .update(update)
    .eq('id', order.id)
    .eq('account_id', args.accountId)
    .neq('payment_status', 'paid')
    .select('id')
  if (error) throw new PaymentFlowError('save_failed', `Could not save the payment (${error.message}).`, 500)
  // Someone else (the gateway webhook, or a teammate) marked it paid first:
  // they take the stock and thank the customer, so nothing happens twice.
  if (!claimed || claimed.length === 0) return { notified: false, notifyError: null }
  // A paid order takes its items from stock (once; see lib/commerce/stock).
  if (order.status !== 'cancelled') {
    await applyOrderStock(db, { accountId: args.accountId, orderId: order.id, direction: 'take' })
  }
  // The Google Sheet (when connected) shows it as paid. Never throws.
  await syncOrderToSheet(db, { accountId: args.accountId, orderId: order.id })
  if (!args.notify) return { notified: false, notifyError: null }
  try {
    await sendOrderMessage(db, {
      accountId: args.accountId,
      order: { ...order, ...update },
      kind: 'received',
      settings: args.settings,
      now,
    })
    return { notified: true, notifyError: null }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    console.warn('[payments] thank-you message not sent:', message)
    return { notified: false, notifyError: message }
  }
}

/**
 * Handle a gateway webhook for the account that owns `token`.
 * Returns the HTTP status to answer with.
 */
export async function handleGatewayWebhook(
  db: SupabaseClient,
  token: string,
  rawBody: string,
  headers: Headers,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const { data } = await db.from('payment_settings').select('*').eq('webhook_token', token).maybeSingle()
  const settings = data as PaymentSettingsRow | null
  if (!settings || !isGateway(settings.provider)) return { status: 404, body: { error: 'unknown webhook' } }

  const gateway = getGateway(settings.provider)
  let creds: GatewayCredentials
  try {
    creds = credentialsOf(settings)
  } catch {
    return { status: 400, body: { error: 'payments not configured' } }
  }
  if (!gateway.verifyWebhook(creds, rawBody, headers)) {
    return { status: 401, body: { error: 'invalid signature' } }
  }

  let parsed
  try {
    parsed = gateway.parseWebhook(rawBody, headers)
  } catch {
    return { status: 400, body: { error: 'invalid body' } }
  }

  await db
    .from('payment_settings')
    .update({ last_webhook_at: new Date().toISOString() })
    .eq('account_id', settings.account_id)

  if (parsed.outcome === 'ignored' || parsed.outcome === 'failed') {
    return { status: 200, body: { ok: true, ignored: parsed.type } }
  }

  // Each event once: a repeat delivery hits the unique key.
  const { data: event, error: eventErr } = await db
    .from('payment_events')
    .insert({
      account_id: settings.account_id,
      provider: settings.provider,
      event_key: parsed.eventKey,
      type: parsed.type,
    })
    .select('id')
    .single()
  if (eventErr) {
    if (eventErr.code === '23505') return { status: 200, body: { ok: true, duplicate: true } }
    console.error('[payments] event save failed:', eventErr.message)
    return { status: 500, body: { error: 'could not record event' } }
  }

  let query = db
    .from('orders')
    .select('*, contact:contacts(id, name, phone)')
    .eq('account_id', settings.account_id)
  if (parsed.linkId) query = query.eq('payment_link_id', parsed.linkId)
  else if (parsed.reference) query = query.eq('pay_code', parsed.reference)
  else return { status: 200, body: { ok: true, unmatched: true } }
  const { data: orderRow } = await query.maybeSingle()
  if (!orderRow) return { status: 200, body: { ok: true, unmatched: true } }
  const order = orderRow as OrderWithContact

  await db.from('payment_events').update({ order_id: order.id }).eq('id', event.id)

  if (parsed.outcome === 'paid') {
    const result = await markOrderPaid(db, {
      accountId: settings.account_id,
      order,
      paymentId: parsed.paymentId,
      amountPaid: parsed.amountPaid,
      settings,
      notify: settings.confirm_on_paid,
    })
    return { status: 200, body: { ok: true, paid: true, notified: result.notified } }
  }

  // Expired / cancelled: only the link that is current on the order.
  if (order.payment_status === 'link_sent') {
    await db
      .from('orders')
      .update({
        payment_status: parsed.outcome === 'expired' ? 'expired' : 'cancelled',
        next_reminder_at: null,
        updated_at: new Date().toISOString(),
      })
      .eq('id', order.id)
      .eq('payment_status', 'link_sent')
  }
  return { status: 200, body: { ok: true, outcome: parsed.outcome } }
}

/**
 * Send payment reminders that are due, and expire old links. Run from
 * the automations cron. Each order is claimed before sending (its
 * next_reminder_at is cleared) so overlapping runs never double-send.
 */
export async function dispatchPaymentReminders(
  db: SupabaseClient,
  now: Date = new Date(),
): Promise<{ sent: number; skipped: number; failed: number; expired: number }> {
  const result = { sent: 0, skipped: 0, failed: 0, expired: 0 }

  const { data: stale, error: staleErr } = await db
    .from('orders')
    .update({ payment_status: 'expired', next_reminder_at: null, updated_at: now.toISOString() })
    .eq('payment_status', 'link_sent')
    .lt('link_expires_at', now.toISOString())
    .select('id')
  if (staleErr) {
    // Most likely migration 068 isn't applied yet.
    console.warn('[payments] expiry sweep failed:', staleErr.message)
    return result
  }
  result.expired = stale?.length ?? 0

  const { data: due } = await db
    .from('orders')
    .select('*, contact:contacts(id, name, phone)')
    .eq('payment_status', 'link_sent')
    .lte('next_reminder_at', now.toISOString())
    .order('next_reminder_at', { ascending: true })
    .limit(50)

  const settingsCache = new Map<string, PaymentSettingsRow | null>()
  for (const row of (due ?? []) as OrderWithContact[]) {
    const { data: claimed } = await db
      .from('orders')
      .update({ next_reminder_at: null })
      .eq('id', row.id)
      .eq('next_reminder_at', row.next_reminder_at!)
      .select('id')
    if (!claimed || claimed.length === 0) continue

    if (!settingsCache.has(row.account_id)) {
      settingsCache.set(row.account_id, await loadPaymentSettings(db, row.account_id))
    }
    const settings = settingsCache.get(row.account_id) ?? null
    if (!settings || !settings.reminders_enabled) {
      result.skipped++
      continue
    }

    // The customer wrote back after the link: the team takes over.
    if (settings.stop_on_reply && row.conversation_id && row.link_sent_at) {
      const { data: conv } = await db
        .from('conversations')
        .select('last_inbound_at')
        .eq('id', row.conversation_id)
        .maybeSingle()
      const lastIn = (conv as { last_inbound_at: string | null } | null)?.last_inbound_at
      const since = row.last_reminder_at ?? row.link_sent_at
      if (lastIn && new Date(lastIn).getTime() > new Date(since).getTime()) {
        result.skipped++
        continue
      }
    }

    try {
      await sendOrderMessage(db, { accountId: row.account_id, order: row, kind: 'reminder', settings, now })
      const count = (row.reminder_count ?? 0) + 1
      const next = nextReminderAt(
        settings,
        count,
        new Date(row.link_sent_at ?? now.toISOString()),
        row.link_expires_at ? new Date(row.link_expires_at) : null,
      )
      await db
        .from('orders')
        .update({
          reminder_count: count,
          last_reminder_at: now.toISOString(),
          next_reminder_at: next?.toISOString() ?? null,
        })
        .eq('id', row.id)
      result.sent++
    } catch (err) {
      result.failed++
      console.warn('[payments] reminder not sent:', err instanceof Error ? err.message : err)
    }
  }
  return result
}

/**
 * A customer just sent a cart: create the payment link and send the bill
 * (items, total, "Pay now") straight away, when the account has a payment
 * method and keeps "Send the bill automatically" on. Never throws: the
 * order is saved either way and the team can send the link by hand.
 */
export async function autoBillNewOrder(
  db: SupabaseClient,
  args: { accountId: string; orderId: string; requestUrl?: string },
): Promise<{ sent: boolean; reason?: string }> {
  try {
    const settings = await loadPaymentSettings(db, args.accountId)
    if (!settings || settings.provider === 'none') return { sent: false, reason: 'no_payment_method' }
    if (settings.auto_bill_on_order === false) return { sent: false, reason: 'turned_off' }
    const order = await loadOrder(db, args.accountId, args.orderId)
    if (!(Number(order.total ?? 0) > 0)) return { sent: false, reason: 'no_total' }
    const prepared = await preparePaymentLink(db, {
      accountId: args.accountId,
      order,
      settings,
      origin: publicOrigin(args.requestUrl),
    })
    await sendOrderMessage(db, { accountId: args.accountId, order: prepared, kind: 'request', settings })
    return { sent: true }
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err)
    console.warn('[payments] automatic bill not sent:', reason)
    return { sent: false, reason }
  }
}

/**
 * Save a product's own GST rate, or clear it (null) so the shop's default
 * applies. Returns an error message to show, or null when saved.
 */
export async function saveProductGstRate(
  db: SupabaseClient,
  args: { accountId: string; retailerId: string; rate: number | null },
): Promise<string | null> {
  const { error } =
    args.rate === null
      ? await db.from('product_gst').delete().eq('account_id', args.accountId).eq('retailer_id', args.retailerId)
      : await db.from('product_gst').upsert(
          { account_id: args.accountId, retailer_id: args.retailerId, rate: args.rate, updated_at: new Date().toISOString() },
          { onConflict: 'account_id,retailer_id' },
        )
  if (!error) return null
  if (/product_gst/.test(error.message)) return 'The product was saved, but its GST rate needs migration 072. Run it in Supabase, then save again.'
  return 'The product was saved, but its GST rate could not be.'
}

/** A product form's GST rate: undefined = unchanged, null = use the default. */
export function gstRateInput(raw: unknown): { rate: number | null } | { error: string } | undefined {
  if (raw === undefined) return undefined
  if (raw === null || raw === 'default') return { rate: null }
  const rate = parseGstRate(raw)
  return rate === null ? { error: 'Enter a GST rate from 0 to 100.' } : { rate }
}
