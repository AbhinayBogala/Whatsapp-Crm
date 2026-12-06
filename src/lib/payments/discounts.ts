import type { SupabaseClient } from '@supabase/supabase-js'

import type { OrderItem } from '@/lib/commerce/catalog'
import { sendMessageToConversation } from '@/lib/whatsapp/send-message'
import type { Order } from '@/types'

import {
  checkDiscount,
  defaultGstRate,
  discountProblemText,
  findDiscountCode,
  isGstMode,
  itemsSubtotal,
  normalizeDiscountCode,
  priceOrder,
  type DiscountCode,
  type DiscountProblem,
} from './rules'
import {
  loadOrder,
  loadPaymentSettings,
  PaymentFlowError,
  preparePaymentLink,
  publicOrigin,
  sendOrderMessage,
  type PaymentSettingsRow,
} from './server'

const CODE_COLUMNS =
  'id, code, kind, value, min_order, max_discount, expires_at, usage_limit, once_per_customer, active'

function toCode(row: Record<string, unknown>): DiscountCode {
  const num = (v: unknown) => (v == null ? null : Number(v))
  return {
    id: String(row.id),
    code: String(row.code),
    kind: row.kind === 'amount' ? 'amount' : 'percent',
    value: Number(row.value),
    min_order: num(row.min_order),
    max_discount: num(row.max_discount),
    expires_at: (row.expires_at as string | null) ?? null,
    usage_limit: row.usage_limit == null ? null : Number(row.usage_limit),
    once_per_customer: row.once_per_customer === true,
    active: row.active !== false,
  }
}

/** The account's codes; empty before migration 073. */
export async function loadDiscountCodes(db: SupabaseClient, accountId: string): Promise<DiscountCode[]> {
  const { data, error } = await db.from('discount_codes').select(CODE_COLUMNS).eq('account_id', accountId)
  if (error) return []
  return (data ?? []).map((r) => toCode(r as Record<string, unknown>))
}

/** How often a code was used: on all orders, and by one customer. Cancelled orders don't count. */
async function usageOf(
  db: SupabaseClient,
  args: { accountId: string; code: string; contactId: string | null; excludeOrderId?: string },
): Promise<{ timesUsed: number; timesUsedByCustomer: number }> {
  let query = db
    .from('orders')
    .select('id, contact_id')
    .eq('account_id', args.accountId)
    .eq('discount_code', args.code)
    .neq('status', 'cancelled')
  if (args.excludeOrderId) query = query.neq('id', args.excludeOrderId)
  const { data } = await query
  const rows = (data ?? []) as { id: string; contact_id: string | null }[]
  return {
    timesUsed: rows.length,
    timesUsedByCustomer: args.contactId ? rows.filter((r) => r.contact_id === args.contactId).length : 0,
  }
}

export type DiscountCheck =
  | { ok: true; code: DiscountCode; amount: number }
  | { ok: false; code: DiscountCode | null; problem: DiscountProblem | 'unknown'; message: string }

/** Can `rawCode` be used on items worth `subtotal` for this customer? */
export async function resolveDiscount(
  db: SupabaseClient,
  args: {
    accountId: string
    rawCode: string
    subtotal: number
    currency: string
    contactId: string | null
    excludeOrderId?: string
    codes?: DiscountCode[]
  },
): Promise<DiscountCheck> {
  const wanted = normalizeDiscountCode(args.rawCode)
  const codes = args.codes ?? (await loadDiscountCodes(db, args.accountId))
  const code = codes.find((c) => c.code === wanted) ?? null
  if (!code) return { ok: false, code: null, problem: 'unknown', message: `There is no discount code ${wanted || '(blank)'}.` }
  const usage = await usageOf(db, {
    accountId: args.accountId,
    code: code.code,
    contactId: args.contactId,
    excludeOrderId: args.excludeOrderId,
  })
  const result = checkDiscount(code, { subtotal: args.subtotal, ...usage })
  if (result.ok) return { ok: true, code, amount: result.amount }
  return { ok: false, code, problem: result.problem, message: discountProblemText(result.problem, code, args.currency) }
}

/** The order's items total, before any discount. */
function orderSubtotal(order: Pick<Order, 'items' | 'total' | 'delivery_fee' | 'gst_amount' | 'gst_mode' | 'discount_amount'>): number {
  const items = (order.items ?? []) as OrderItem[]
  if (items.length) return itemsSubtotal(items)
  // A manual order with no lines: work back from the total.
  const gstOnTop = order.gst_mode === 'exclusive' ? Number(order.gst_amount ?? 0) : 0
  return Number(order.total ?? 0) - Number(order.delivery_fee ?? 0) - gstOnTop + Number(order.discount_amount ?? 0)
}

/**
 * Put a discount on an order, or take it off (amount 0), and work the
 * total and GST out again. Delivery stays as it is. Only before payment.
 */
export async function setOrderDiscount(
  db: SupabaseClient,
  args: { accountId: string; order: Order; code: string | null; amount: number; settings: PaymentSettingsRow | null },
): Promise<Order> {
  const { order } = args
  if (order.payment_status === 'paid') throw new PaymentFlowError('already_paid', 'This order is already paid, so its total can’t change.')
  if (order.status === 'cancelled') throw new PaymentFlowError('cancelled', 'This order is cancelled.')
  const items = (order.items ?? []) as OrderItem[]
  const price = priceOrder({
    items,
    subtotal: orderSubtotal(order),
    discount: args.amount,
    gstMode: isGstMode(order.gst_mode) ? order.gst_mode : 'off',
    defaultRate: defaultGstRate(args.settings),
    deliveryFee: Number(order.delivery_fee ?? 0),
  })
  const update = {
    discount_code: price.discount > 0 ? args.code : null,
    discount_amount: price.discount,
    gst_amount: price.gst,
    total: price.total,
    updated_at: new Date().toISOString(),
  }
  const { error } = await db.from('orders').update(update).eq('id', order.id).eq('account_id', args.accountId)
  if (error) {
    if (/discount_/.test(error.message)) {
      throw new PaymentFlowError('needs_migration', 'Discounts need migration 073. Run it in Supabase, then try again.', 409)
    }
    throw new PaymentFlowError('save_failed', `Could not save the discount (${error.message}).`, 500)
  }
  return { ...order, ...update }
}

/**
 * Send the customer the bill again with a fresh payment link, after the
 * total changed. Returns why not, when it couldn't.
 */
export async function resendBill(
  db: SupabaseClient,
  args: { accountId: string; orderId: string; settings: PaymentSettingsRow | null; requestUrl?: string; senderId?: string | null },
): Promise<string | null> {
  if (!args.settings || args.settings.provider === 'none') return 'No payment method is connected.'
  try {
    const order = await loadOrder(db, args.accountId, args.orderId)
    const prepared = await preparePaymentLink(db, {
      accountId: args.accountId,
      order,
      settings: args.settings,
      origin: publicOrigin(args.requestUrl),
    })
    await sendOrderMessage(db, { accountId: args.accountId, order: prepared, kind: 'request', settings: args.settings, senderId: args.senderId })
    return null
  } catch (err) {
    return err instanceof Error ? err.message : String(err)
  }
}

/**
 * A customer wrote a message: if it carries one of the shop's codes and
 * they have an unpaid order from the last day without a discount, apply
 * it and send the new bill; if the code can't be used, say why. Messages
 * without a known code are left alone. Never throws.
 */
export async function applyCodeFromMessage(
  db: SupabaseClient,
  args: { accountId: string; contactId: string; conversationId: string; text: string | null | undefined },
): Promise<void> {
  try {
    if (!args.text?.trim()) return
    const codes = await loadDiscountCodes(db, args.accountId)
    const found = findDiscountCode(args.text, codes.map((c) => c.code))
    if (!found) return

    const since = new Date(Date.now() - 24 * 3_600_000).toISOString()
    const { data } = await db
      .from('orders')
      .select('*, contact:contacts(id, name, phone)')
      .eq('account_id', args.accountId)
      .eq('contact_id', args.contactId)
      .neq('status', 'cancelled')
      .in('payment_status', ['unpaid', 'link_sent', 'expired'])
      .gte('created_at', since)
      .order('created_at', { ascending: false })
      .limit(1)
    const order = (data?.[0] ?? null) as Order | null
    if (!order) return
    if (Number(order.discount_amount ?? 0) > 0) {
      if (order.discount_code === found) return // already applied
      await reply(db, args, `Your order already has the code ${order.discount_code ?? 'a discount'} applied. Only one code can be used per order.`)
      return
    }

    const settings = await loadPaymentSettings(db, args.accountId)
    const currency = order.currency || settings?.currency || 'INR'
    const check = await resolveDiscount(db, {
      accountId: args.accountId,
      rawCode: found,
      subtotal: orderSubtotal(order),
      currency,
      contactId: args.contactId,
      excludeOrderId: order.id,
      codes,
    })
    if (!check.ok) {
      await reply(db, args, `Sorry, ${check.message.charAt(0).toLowerCase()}${check.message.slice(1)}`)
      return
    }
    await setOrderDiscount(db, { accountId: args.accountId, order, code: check.code.code, amount: check.amount, settings })
    // The new bill (with the discount and a fresh link), or a short note
    // when there's no payment method to send a bill with.
    const notSent = await resendBill(db, { accountId: args.accountId, orderId: order.id, settings })
    if (notSent) await reply(db, args, `The code ${check.code.code} is applied to your order. We'll send you the updated total shortly.`)
  } catch (err) {
    console.warn('[discounts] code from message not applied:', err instanceof Error ? err.message : String(err))
  }
}

async function reply(db: SupabaseClient, args: { accountId: string; conversationId: string }, text: string): Promise<void> {
  try {
    await sendMessageToConversation(db, args.accountId, {
      conversationId: args.conversationId,
      messageType: 'text',
      contentText: text,
      senderId: null,
    })
  } catch (err) {
    console.warn('[discounts] reply not sent:', err instanceof Error ? err.message : String(err))
  }
}
