// Pure rules for payments and orders (no I/O), unit-tested directly.

import { formatMoney, type OrderItem } from '@/lib/commerce/catalog'
import type { OrderPaymentStatus, OrderStatus } from '@/types'

/** WhatsApp's customer service window. */
export const WINDOW_MS = 24 * 60 * 60 * 1000

/**
 * True while free-form messages (text, "Pay now" button) are allowed:
 * the customer wrote to us in the last 24 hours. Outside it only an
 * approved template can be sent.
 */
export function isWindowOpen(lastInboundAt: string | null | undefined, now: Date = new Date()): boolean {
  if (!lastInboundAt) return false
  const at = new Date(lastInboundAt).getTime()
  return Number.isFinite(at) && now.getTime() - at < WINDOW_MS - 60_000
}

export interface ReminderSettings {
  reminders_enabled: boolean
  reminder_1_hours: number
  reminder_2_hours: number
}

export const MAX_REMINDERS = 2

/**
 * When the next payment reminder is due, or null for none. Reminder 1
 * goes `reminder_1_hours` after the link was sent, reminder 2
 * `reminder_2_hours` after it (at least an hour after reminder 1). No
 * reminder is planned at or after the link's expiry.
 */
export function nextReminderAt(
  settings: ReminderSettings,
  remindersSent: number,
  linkSentAt: Date,
  linkExpiresAt: Date | null,
): Date | null {
  if (!settings.reminders_enabled || remindersSent >= MAX_REMINDERS) return null
  const h1 = settings.reminder_1_hours
  const h2 = Math.max(settings.reminder_2_hours, h1 + 1)
  const hours = remindersSent === 0 ? h1 : h2
  const at = new Date(linkSentAt.getTime() + hours * 3_600_000)
  if (linkExpiresAt && at.getTime() >= linkExpiresAt.getTime() - 5 * 60_000) return null
  return at
}

/** Order statuses, in the order an order moves through them. */
export const ORDER_FLOW: OrderStatus[] = ['new', 'confirmed', 'packed', 'shipped', 'delivered']
export const ORDER_STATUSES: OrderStatus[] = [...ORDER_FLOW, 'cancelled']

export function isOrderStatus(v: unknown): v is OrderStatus {
  return typeof v === 'string' && (ORDER_STATUSES as string[]).includes(v)
}

/** Can a payment link be sent for this order? */
export function canRequestPayment(order: { status: OrderStatus; payment_status?: OrderPaymentStatus | null; total: number | null }): boolean {
  if (order.status === 'cancelled') return false
  if (order.payment_status === 'paid' || order.payment_status === 'refunded') return false
  return typeof order.total === 'number' && order.total > 0
}

/** "#1042", or a short id for an order from before numbering. */
export function orderLabel(order: { order_number?: number | null; id: string }): string {
  return order.order_number ? `#${order.order_number}` : `#${order.id.slice(0, 6).toUpperCase()}`
}

/** The customer's first name, or a friendly fallback. */
export function greetingName(name: string | null | undefined): string {
  const first = (name ?? '').trim().split(/\s+/)[0]
  return first && !/^\+?\d+$/.test(first) ? first : 'there'
}

// ── Payment without a gateway ─────────────────────────────────────

const UPI_ID_RE = /^[a-zA-Z0-9.\-_]{2,256}@[a-zA-Z][a-zA-Z0-9.\-]{1,64}$/

export function isValidUpiId(v: string): boolean {
  return UPI_ID_RE.test(v.trim())
}

/** upi://pay link that opens any UPI app with the amount filled in. */
export function upiPayUri(args: { upiId: string; payee: string; amount: number; note: string; reference: string }): string {
  const params = new URLSearchParams({
    pa: args.upiId.trim(),
    pn: args.payee.trim().slice(0, 50) || 'Merchant',
    am: args.amount.toFixed(2),
    cu: 'INR',
    tn: args.note.slice(0, 50),
    tr: args.reference,
  })
  return `upi://pay?${params.toString().replace(/\+/g, '%20')}`
}

/**
 * A custom payment link with placeholders filled in:
 * {amount}, {order} (order number) and {code} (our pay code).
 */
export function fillCustomLink(template: string, values: { amount: number; order: string; code: string }): string {
  return template
    .replace(/\{amount\}/g, encodeURIComponent(values.amount.toFixed(2)))
    .replace(/\{order\}/g, encodeURIComponent(values.order))
    .replace(/\{code\}/g, encodeURIComponent(values.code))
}

export function isValidHttpsUrl(v: string): boolean {
  try {
    const u = new URL(v.replace(/\{(amount|order|code)\}/g, 'x'))
    return u.protocol === 'https:'
  } catch {
    return false
  }
}

// ── Messages to the customer ──────────────────────────────────────

export interface MessageValues {
  name: string | null | undefined
  order: string
  amount: number
  currency: string
  tracking?: string | null
  /** True when the team confirms payment by hand (UPI / custom link). */
  manualConfirm?: boolean
  /** The order lines, listed in the bill. */
  items?: OrderItem[]
  /**
   * The order's delivery charge, included in `amount`. 0 shows as
   * "Free"; null or missing means the shop doesn't charge delivery, so
   * the Subtotal and Delivery lines are left out.
   */
  delivery?: number | null
  /**
   * GST on the order. With gstIncluded it is already inside the item
   * prices (shown for information); otherwise it is added on top and part
   * of `amount`. null or missing: no GST line.
   */
  gst?: number | null
  gstIncluded?: boolean
  /** The shop's GSTIN, shown on the bill when set. */
  gstin?: string | null
  /** Taken off the items (already out of `amount`); null or 0: no line. */
  discount?: number | null
  /** The code used, shown next to the discount. */
  discountCode?: string | null
  /** The delivery address, as lines (migration 084). */
  address?: string | null
  /** The merchant's own wording (Settings → Payments), by message. */
  texts?: Partial<Record<MessageKey, string>> | null
}

/** Messages the customer can get, each editable in Settings → Payments. */
export const MESSAGE_KEYS = [
  'address',
  'address_same',
  'address_received',
  'request',
  'reminder',
  'received',
  'confirmed',
  'packed',
  'shipped',
  'delivered',
  'cancelled',
] as const
export type MessageKey = (typeof MESSAGE_KEYS)[number]

/** Words a merchant can put in a message; each is filled in per order. */
export const MESSAGE_PLACEHOLDERS = ['name', 'order', 'items', 'subtotal', 'discount', 'delivery', 'gst', 'total', 'gstin', 'tracking', 'address'] as const

/** The default wording. WhatsApp shows *text* in bold. */
export const DEFAULT_MESSAGES: Record<MessageKey, string> = {
  address:
    'Hi {name}! 🛒 Thank you for your order {order}.\n\n{items}\n\nPlease share your *delivery address* 📍 (house/flat, street, area, city and pincode) and we will send you the bill.',
  address_same: 'Hi {name}! 🛒 Thank you for your order {order}.\n\nShall we deliver it to your saved address?\n\n📍 {address}',
  address_received:
    'Thank you {name}! We got your delivery address ✅\n\n📍 {address}\n\nWe will confirm your order {order} shortly.',
  request:
    'Hi {name}! 🛒 Here is the bill for your order {order}:\n\n{items}\n\nSubtotal: {subtotal}\nDiscount: {discount}\nDelivery: {delivery}\nGST: {gst}\n*Total: {total}*\nGSTIN: {gstin}\n\nTap "Pay now" to pay securely.',
  reminder:
    'Hi {name}, a friendly reminder: your order {order} is waiting for payment.\n\n{items}\n\nSubtotal: {subtotal}\nDiscount: {discount}\nDelivery: {delivery}\nGST: {gst}\n*Total: {total}*\n\nTap "Pay now" to complete it.',
  received: 'Payment received ✅\n\nThank you {name}! We got *{total}* for order {order}.\n\n{items}\n\nWe will let you know when it ships.',
  confirmed:
    '✅ Your order {order} is confirmed, {name}!\n\n{items}\n\nSubtotal: {subtotal}\nDiscount: {discount}\nDelivery: {delivery}\nGST: {gst}\n*Total: {total}*\n\nWe are getting it ready.',
  packed: 'Hi {name}, your order {order} is packed 📦 and will be shipped soon.',
  shipped: 'Good news, {name}! Your order {order} is on its way 🚚\n\nTrack it here: {tracking}\n\n📍 Delivering to: {address}',
  delivered: 'Your order {order} has been delivered 📦\n\nThank you for shopping with us, {name}!',
  cancelled:
    'Hi {name}, your order {order} has been cancelled ❌\n\n{items}\n\nIf you have already paid *{total}*, we will refund it to you. Reply here if you have any questions.',
}

/** The longest message text a merchant may save. */
export const MAX_MESSAGE_LENGTH = 900
/** Lines of the bill before "…and N more". */
const MAX_ITEM_LINES = 15

/** The bill lines: "• 2 × T-shirt — ₹499.00". */
export function itemsList(items: OrderItem[] | undefined, currency: string): string {
  if (!items?.length) return ''
  const lines = items.slice(0, MAX_ITEM_LINES).map((i) => {
    const qty = Number(i.quantity) || 1
    const line = Number(i.item_price) * qty
    return `• ${qty} × ${(i.name || i.product_retailer_id).slice(0, 60)} — ${formatMoney(line, i.currency || currency)}`
  })
  if (items.length > MAX_ITEM_LINES) lines.push(`…and ${items.length - MAX_ITEM_LINES} more`)
  return lines.join('\n')
}

/**
 * Fill a message with the order's details. A line whose placeholder has
 * nothing to show (no tracking link, no items) is left out, and blank
 * lines never pile up.
 */
export function renderMessage(template: string, v: MessageValues): string {
  const hasDiscount = !!v.discount && v.discount > 0
  const gstOnTop = v.gst != null && !v.gstIncluded
  const itemsTotal = v.amount - (v.delivery ?? 0) - (gstOnTop ? v.gst! : 0) + (hasDiscount ? v.discount! : 0)
  const values: Record<string, string> = {
    name: greetingName(v.name),
    order: v.order,
    items: itemsList(v.items, v.currency),
    // The items before any discount, delivery or GST added on top. Shown
    // only when something comes between it and the total.
    subtotal: !hasDiscount && v.delivery == null && !gstOnTop ? '' : formatMoney(itemsTotal, v.currency),
    discount: hasDiscount ? `−${formatMoney(v.discount!, v.currency)}${v.discountCode ? ` (${v.discountCode})` : ''}` : '',
    delivery: v.delivery == null ? '' : v.delivery > 0 ? formatMoney(v.delivery, v.currency) : 'Free',
    gst: v.gst == null ? '' : v.gstIncluded ? `${formatMoney(v.gst, v.currency)} (included)` : formatMoney(v.gst, v.currency),
    gstin: v.gstin?.trim() ?? '',
    total: formatMoney(v.amount, v.currency),
    tracking: v.tracking?.trim() ?? '',
    address: v.address?.trim() ?? '',
  }
  const lines = template.split('\n').flatMap((line) => {
    const used = [...line.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).filter((k) => k in values)
    if (used.some((k) => !values[k])) return []
    return [line.replace(/\{(\w+)\}/g, (all, k: string) => (k in values ? values[k] : all))]
  })
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim()
}

/** The text for one message: the merchant's wording, or the default. */
export function messageText(key: MessageKey, v: MessageValues): string {
  const own = v.texts?.[key]?.trim()
  return renderMessage(own || DEFAULT_MESSAGES[key], v)
}

export function paymentRequestText(v: MessageValues): string {
  const text = messageText('request', v)
  return v.manualConfirm ? `${text}\n\nPlease reply here once you have paid.` : text
}

export function paymentReminderText(v: MessageValues): string {
  return messageText('reminder', v)
}

export function paymentReceivedText(v: MessageValues): string {
  return messageText('received', v)
}

export function orderConfirmedText(v: MessageValues): string {
  return messageText('confirmed', v)
}

export function orderPackedText(v: MessageValues): string {
  return messageText('packed', v)
}

export function orderShippedText(v: MessageValues): string {
  return messageText('shipped', v)
}

export function orderDeliveredText(v: MessageValues): string {
  return messageText('delivered', v)
}

export function orderCancelledText(v: MessageValues): string {
  return messageText('cancelled', v)
}

/** Keep only known messages, trimmed and within the length limit. */
export function cleanMessageTexts(raw: unknown): { texts: Partial<Record<MessageKey, string>> } | { error: string } {
  if (raw == null) return { texts: {} }
  if (typeof raw !== 'object' || Array.isArray(raw)) return { error: 'Invalid message texts.' }
  const texts: Partial<Record<MessageKey, string>> = {}
  for (const key of MESSAGE_KEYS) {
    const v = (raw as Record<string, unknown>)[key]
    if (typeof v !== 'string' || !v.trim()) continue
    if (v.length > MAX_MESSAGE_LENGTH) {
      return { error: `The "${key}" message is too long (at most ${MAX_MESSAGE_LENGTH} characters).` }
    }
    const clean = v.replace(/\r\n/g, '\n').trim()
    // Saving the default as-is keeps following future default changes.
    if (clean !== DEFAULT_MESSAGES[key]) texts[key] = clean
  }
  return { texts }
}

// ── Templates (for messages outside the 24-hour window) ───────────

export type PaymentTemplateKey = 'request' | 'reminder' | 'received' | 'shipped'

export interface PaymentTemplateDef {
  key: PaymentTemplateKey
  name: string
  body: string
  samples: string[]
  /** URL button whose link ends in the pay code. */
  payButton: boolean
}

/**
 * The Utility templates DevilX creates for an account. Meta doesn't
 * allow a variable at the very start or end of the body.
 */
export const PAYMENT_TEMPLATES: PaymentTemplateDef[] = [
  {
    key: 'request',
    name: 'order_payment_request',
    body: 'Hi {{1}}, thank you for your order {{2}}: {{3}}. The total is {{4}}. Tap the button below to pay securely.',
    samples: ['Priya', '#1042', '2 × Cotton T-shirt, 1 × Coffee mug', '₹1,499.00'],
    payButton: true,
  },
  {
    key: 'reminder',
    name: 'order_payment_reminder',
    body: 'Hi {{1}}, your order {{2}} for {{3}} is still waiting for payment. Tap the button below to complete it.',
    samples: ['Priya', '#1042', '₹1,499.00'],
    payButton: true,
  },
  {
    key: 'received',
    name: 'order_payment_received',
    body: 'Hi {{1}}, we received your payment of {{2}} for order {{3}}. Thank you for shopping with us!',
    samples: ['Priya', '₹1,499.00', '#1042'],
    payButton: false,
  },
  {
    key: 'shipped',
    name: 'order_shipped_update',
    body: 'Hi {{1}}, your order {{2}} has been shipped. Tracking: {{3}}. Thank you for shopping with us!',
    samples: ['Priya', '#1042', 'https://track.example.com/AB123'],
    payButton: false,
  },
]

export function templateFor(key: PaymentTemplateKey): PaymentTemplateDef {
  return PAYMENT_TEMPLATES.find((t) => t.key === key)!
}

/**
 * The items on one line, for a template value: Meta refuses new lines,
 * tabs and runs of spaces there. "2 × T-shirt, 1 × Mug +3 more".
 */
export function itemsSummary(items: OrderItem[] | undefined, max = 200): string {
  if (!items?.length) return ''
  const parts = items.map((i) => `${Number(i.quantity) || 1} × ${(i.name || i.product_retailer_id).replace(/\s+/g, ' ').trim()}`)
  let out = ''
  for (const [n, part] of parts.entries()) {
    const next = out ? `${out}, ${part}` : part
    const rest = parts.length - n - 1
    if (next.length > max - (rest ? 10 : 0)) return `${out || part.slice(0, max - 10)} +${parts.length - n} more`
    out = next
  }
  return out
}

/** Body values for a template, in {{1}}, {{2}}, {{3}} order. */
export function templateBodyValues(key: PaymentTemplateKey, v: MessageValues): string[] {
  const name = greetingName(v.name)
  const amount = formatMoney(v.amount, v.currency)
  switch (key) {
    case 'request':
      return [name, v.order, itemsSummary(v.items) || 'your items', amount]
    case 'reminder':
      return [name, v.order, amount]
    case 'received':
      return [name, amount, v.order]
    case 'shipped':
      return [name, v.order, v.tracking?.trim() || 'shared separately']
  }
}

/** https://<site>/pay/{{1}} — the template's button; {{1}} is the pay code. */
export function payButtonUrl(origin: string): string {
  return `${origin.replace(/\/+$/, '')}/pay/{{1}}`
}

export function payUrl(origin: string, code: string): string {
  return `${origin.replace(/\/+$/, '')}/pay/${code}`
}

/** The shop's delivery settings (Settings → Payments, migration 071). */
export interface DeliverySettings {
  delivery_fee?: number | string | null
  free_delivery_above?: number | string | null
}

/** Whether the shop charges for delivery at all. */
export function chargesDelivery(s: DeliverySettings | null | undefined): boolean {
  return Number(s?.delivery_fee ?? 0) > 0
}

/** The delivery charge for an order whose items come to `subtotal`. */
export function deliveryFeeFor(subtotal: number, s: DeliverySettings | null | undefined): number {
  const fee = Number(s?.delivery_fee ?? 0)
  if (!(fee > 0)) return 0
  const freeAbove = s?.free_delivery_above == null ? null : Number(s.free_delivery_above)
  if (freeAbove != null && Number.isFinite(freeAbove) && subtotal >= freeAbove) return 0
  return Math.round(fee * 100) / 100
}

/** What the items in an order come to. */
export function itemsSubtotal(items: OrderItem[] | null | undefined): number {
  const sum = (items ?? []).reduce((n, i) => n + Number(i.item_price) * (Number(i.quantity) || 0), 0)
  return Math.round(sum * 100) / 100
}

/**
 * A delivery charge typed by the team: a number from 0 up, at most
 * 1,000,000, two decimals. Returns null for anything else.
 */
export function parseDeliveryFee(raw: unknown): number | null {
  if (raw === '' || raw == null) return null
  const n = typeof raw === 'number' ? raw : Number(String(raw).trim())
  if (!Number.isFinite(n) || n < 0 || n > 1_000_000) return null
  return Math.round(n * 100) / 100
}

export type GstMode = 'off' | 'inclusive' | 'exclusive'
export const GST_MODES: GstMode[] = ['off', 'inclusive', 'exclusive']
/** India's GST slabs, offered in the rate pickers. */
export const GST_RATES = [0, 5, 12, 18, 28] as const

export function isGstMode(v: unknown): v is GstMode {
  return typeof v === 'string' && (GST_MODES as string[]).includes(v)
}

/** A GST rate typed by the team: 0 to 100, two decimals; null otherwise. */
export function parseGstRate(raw: unknown): number | null {
  if (raw === '' || raw == null) return null
  const n = typeof raw === 'number' ? raw : Number(String(raw).trim().replace(/%$/, ''))
  if (!Number.isFinite(n) || n < 0 || n > 100) return null
  return Math.round(n * 100) / 100
}

/** A GSTIN: 15 characters (state code, PAN, entity number, Z, check). */
export function isValidGstin(v: string): boolean {
  return /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][0-9A-Z]Z[0-9A-Z]$/.test(v)
}

/**
 * The GST in a set of order lines. 'inclusive': the part of each price
 * that is GST. 'exclusive': what gets added on top. 'off': 0.
 * Each line uses its own gst_rate, or the default rate.
 */
export function gstForItems(
  items: OrderItem[] | null | undefined,
  mode: GstMode,
  defaultRate: number,
  /** Share of each price still charged after a discount (0..1). */
  scale = 1,
): number {
  if (mode === 'off') return 0
  let tax = 0
  for (const i of items ?? []) {
    const line = Number(i.item_price) * (Number(i.quantity) || 0) * scale
    const rate = typeof i.gst_rate === 'number' ? i.gst_rate : defaultRate
    if (!(line > 0) || !(rate > 0)) continue
    tax += mode === 'inclusive' ? line - line / (1 + rate / 100) : (line * rate) / 100
  }
  return Math.round(tax * 100) / 100
}

/** The shop's GST settings (Settings → Payments, migration 072). */
export interface GstSettings {
  gst_mode?: string | null
  gst_default_rate?: number | string | null
  gstin?: string | null
}

export function gstModeOf(s: GstSettings | null | undefined): GstMode {
  return isGstMode(s?.gst_mode) ? s.gst_mode : 'off'
}

/** The rate for products without their own, and for manual orders. */
export function defaultGstRate(s: GstSettings | null | undefined): number {
  return parseGstRate(s?.gst_default_rate) ?? 18
}

/** Give each line its GST rate: its product's own, else the default. */
export function withGstRates(items: OrderItem[], rates: Map<string, number>, defaultRate: number): OrderItem[] {
  return items.map((i) => ({ ...i, gst_rate: rates.get(i.product_retailer_id) ?? defaultRate }))
}

/** What an order comes to, step by step. */
export interface OrderPrice {
  /** The items, before any discount. */
  subtotal: number
  discount: number
  deliveryFee: number
  gst: number
  gstMode: GstMode
  total: number
}

const round2 = (n: number) => Math.round(n * 100) / 100

/**
 * Price an order: items, less the discount, plus delivery, plus GST when
 * it is added on top. GST is charged on the discounted prices (each line
 * shrinks by the same share), as Indian GST rules ask.
 */
export function priceOrder(args: {
  items: OrderItem[]
  gstMode: GstMode
  defaultRate: number
  deliveryFee: number
  discount?: number
  subtotal?: number
}): OrderPrice {
  const subtotal = round2(args.subtotal ?? itemsSubtotal(args.items))
  const discount = round2(Math.min(Math.max(args.discount ?? 0, 0), subtotal))
  const scale = subtotal > 0 ? (subtotal - discount) / subtotal : 1
  const gst = gstForItems(args.items, args.gstMode, args.defaultRate, scale)
  const deliveryFee = round2(Math.max(args.deliveryFee, 0))
  const total = round2(subtotal - discount + deliveryFee + (args.gstMode === 'exclusive' ? gst : 0))
  return { subtotal, discount, deliveryFee, gst, gstMode: args.gstMode, total }
}

/**
 * What a new order comes to with the shop's settings. Free delivery is
 * judged on the items after the discount.
 */
export function orderCharges(
  items: OrderItem[],
  s: (DeliverySettings & GstSettings) | null | undefined,
  opts: { subtotal?: number; deliveryFee?: number; discount?: number } = {},
): OrderPrice {
  const subtotal = opts.subtotal ?? itemsSubtotal(items)
  const discount = Math.min(Math.max(opts.discount ?? 0, 0), subtotal)
  return priceOrder({
    items,
    subtotal,
    discount,
    gstMode: gstModeOf(s),
    defaultRate: defaultGstRate(s),
    deliveryFee: opts.deliveryFee ?? deliveryFeeFor(subtotal - discount, s),
  })
}

// ── Discount codes (migration 073) ────────────────────────────────

export type DiscountKind = 'percent' | 'amount'

export interface DiscountCode {
  id: string
  code: string
  kind: DiscountKind
  /** Percent (1–100) or an amount in the shop's currency. */
  value: number
  /** The items must come to at least this much. */
  min_order: number | null
  /** The most a percent code takes off. */
  max_discount: number | null
  expires_at: string | null
  /** Orders that may use it in all; null = no limit. */
  usage_limit: number | null
  once_per_customer: boolean
  active: boolean
}

/** Codes are letters, digits, dashes and underscores, 3–30 long, upper case. */
export const DISCOUNT_CODE_RE = /^[A-Z0-9][A-Z0-9_-]{2,29}$/

export function normalizeDiscountCode(raw: unknown): string {
  return typeof raw === 'string' ? raw.trim().toUpperCase() : ''
}

/** What a code takes off items worth `subtotal`. */
export function discountAmount(code: Pick<DiscountCode, 'kind' | 'value' | 'max_discount'>, subtotal: number): number {
  if (!(subtotal > 0) || !(code.value > 0)) return 0
  let off = code.kind === 'percent' ? (subtotal * Math.min(code.value, 100)) / 100 : code.value
  if (code.kind === 'percent' && code.max_discount != null && code.max_discount > 0) off = Math.min(off, code.max_discount)
  return round2(Math.min(off, subtotal))
}

export type DiscountProblem = 'inactive' | 'expired' | 'min_order' | 'used_up' | 'already_used'

/** Can this code be used on an order now? */
export function checkDiscount(
  code: DiscountCode,
  ctx: { subtotal: number; now?: Date; timesUsed: number; timesUsedByCustomer: number },
): { ok: true; amount: number } | { ok: false; problem: DiscountProblem } {
  const now = ctx.now ?? new Date()
  if (!code.active) return { ok: false, problem: 'inactive' }
  if (code.expires_at && new Date(code.expires_at).getTime() <= now.getTime()) return { ok: false, problem: 'expired' }
  if (code.usage_limit != null && ctx.timesUsed >= code.usage_limit) return { ok: false, problem: 'used_up' }
  if (code.once_per_customer && ctx.timesUsedByCustomer > 0) return { ok: false, problem: 'already_used' }
  if (code.min_order != null && ctx.subtotal < code.min_order) return { ok: false, problem: 'min_order' }
  const amount = discountAmount(code, ctx.subtotal)
  return amount > 0 ? { ok: true, amount } : { ok: false, problem: 'min_order' }
}

/** Why a code didn't work, in words for the customer and the team. */
export function discountProblemText(problem: DiscountProblem, code: Pick<DiscountCode, 'code' | 'min_order'>, currency: string): string {
  switch (problem) {
    case 'expired':
      return `The code ${code.code} has expired.`
    case 'used_up':
      return `The code ${code.code} has been fully used.`
    case 'already_used':
      return `The code ${code.code} can be used once per customer, and you have already used it.`
    case 'min_order':
      return code.min_order != null
        ? `The code ${code.code} needs an order of at least ${formatMoney(code.min_order, currency)}.`
        : `The code ${code.code} can't be used on this order.`
    default:
      return `The code ${code.code} isn't active.`
  }
}

/**
 * The first known code in a customer's text: "use DIWALI10 please" finds
 * DIWALI10. Matching ignores case; codes must stand as whole words.
 */
export function findDiscountCode(text: string | null | undefined, codes: string[]): string | null {
  if (!text || codes.length === 0) return null
  const known = new Set(codes.map((c) => c.toUpperCase()))
  for (const word of text.toUpperCase().split(/[^A-Z0-9_-]+/)) {
    if (word && known.has(word)) return word
  }
  return null
}

/** A discount code typed in Settings; returns the row to save, or an error. */
export function parseDiscountInput(raw: unknown): { code: Omit<DiscountCode, 'id'> } | { error: string } {
  if (!raw || typeof raw !== 'object') return { error: 'Invalid discount code.' }
  const r = raw as Record<string, unknown>
  const code = normalizeDiscountCode(r.code)
  if (!DISCOUNT_CODE_RE.test(code)) {
    return { error: 'The code needs 3 to 30 letters or digits (dashes and underscores allowed), like DIWALI10.' }
  }
  const kind: DiscountKind = r.kind === 'amount' ? 'amount' : 'percent'
  const value = Number(r.value)
  if (!Number.isFinite(value) || value <= 0) return { error: 'Enter how much the code takes off.' }
  if (kind === 'percent' && value > 100) return { error: 'A percent discount can be at most 100%.' }
  if (kind === 'amount' && value > 10_000_000) return { error: 'That discount is too large.' }
  const num = (k: string): number | null | 'bad' => {
    const v = r[k]
    if (v === '' || v == null) return null
    const n = Number(v)
    return Number.isFinite(n) && n >= 0 ? round2(n) : 'bad'
  }
  const minOrder = num('min_order')
  const maxDiscount = num('max_discount')
  if (minOrder === 'bad') return { error: 'Enter the minimum order as a number, or leave it blank.' }
  if (maxDiscount === 'bad') return { error: 'Enter the maximum discount as a number, or leave it blank.' }
  let usageLimit: number | null = null
  if (r.usage_limit !== '' && r.usage_limit != null) {
    const n = Number(r.usage_limit)
    if (!Number.isInteger(n) || n < 1) return { error: 'The usage limit must be a whole number of 1 or more, or blank.' }
    usageLimit = n
  }
  let expiresAt: string | null = null
  if (typeof r.expires_at === 'string' && r.expires_at.trim()) {
    const d = new Date(r.expires_at)
    if (Number.isNaN(d.getTime())) return { error: 'Pick a valid end date.' }
    expiresAt = d.toISOString()
  }
  return {
    code: {
      code,
      kind,
      value: round2(value),
      min_order: minOrder,
      max_discount: kind === 'percent' ? maxDiscount : null,
      expires_at: expiresAt,
      usage_limit: usageLimit,
      once_per_customer: r.once_per_customer === true,
      active: r.active !== false,
    },
  }
}
