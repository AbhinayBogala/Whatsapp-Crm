import { NextResponse } from 'next/server'

import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { resendBill, resolveDiscount, setOrderDiscount } from '@/lib/payments/discounts'
import { itemsSubtotal, parseDeliveryFee } from '@/lib/payments/rules'
import { loadOrder, loadPaymentSettings, PaymentFlowError } from '@/lib/payments/server'
import type { OrderItem } from '@/lib/commerce/catalog'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * POST /api/orders/[id]/discount  (agent+)
 * { code } applies one of the shop's codes; { amount } takes off any
 * amount by hand; { remove: true } takes the discount off. With
 * { resend: true } the customer gets the new bill and a fresh link.
 */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await context.params
    if (!UUID_RE.test(id)) return NextResponse.json({ error: 'Invalid order.' }, { status: 400 })
    const { supabase, accountId, userId } = await requireRole('agent')
    const limit = checkRateLimit(`orders:${userId}`, RATE_LIMITS.send)
    if (!limit.success) return rateLimitResponse(limit)

    // The caller must be able to see the order (RLS).
    const { data: visible } = await supabase.from('orders').select('id').eq('id', id).maybeSingle()
    if (!visible) return NextResponse.json({ error: 'Order not found.' }, { status: 404 })

    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
    if (!body) return NextResponse.json({ error: 'Invalid request.' }, { status: 400 })

    const db = supabaseAdmin()
    const order = await loadOrder(db, accountId, id)
    const settings = await loadPaymentSettings(db, accountId)
    const currency = order.currency || settings?.currency || 'INR'
    const items = (order.items ?? []) as OrderItem[]
    const subtotal = items.length
      ? itemsSubtotal(items)
      : Number(order.total ?? 0) -
        Number(order.delivery_fee ?? 0) -
        (order.gst_mode === 'exclusive' ? Number(order.gst_amount ?? 0) : 0) +
        Number(order.discount_amount ?? 0)

    let code: string | null = null
    let amount = 0
    if (body.remove === true) {
      amount = 0
    } else if (typeof body.code === 'string' && body.code.trim()) {
      const check = await resolveDiscount(db, {
        accountId,
        rawCode: body.code,
        subtotal,
        currency,
        contactId: order.contact_id ?? null,
        excludeOrderId: order.id,
      })
      if (!check.ok) return NextResponse.json({ error: check.message }, { status: 400 })
      code = check.code.code
      amount = check.amount
    } else if (body.amount !== undefined) {
      const typed = parseDeliveryFee(body.amount)
      if (typed === null || typed <= 0) return NextResponse.json({ error: 'Enter a discount above 0.' }, { status: 400 })
      if (typed > subtotal) return NextResponse.json({ error: 'The discount can’t be more than the items cost.' }, { status: 400 })
      amount = typed
    } else {
      return NextResponse.json({ error: 'Enter a code or an amount.' }, { status: 400 })
    }

    const saved = await setOrderDiscount(db, { accountId, order, code, amount, settings })
    // A link already sent asks for the old amount.
    const changed = Number(saved.total ?? 0) !== Number(order.total ?? 0)
    let resent = false
    let resendError: string | null = null
    if (body.resend === true && changed) {
      resendError = await resendBill(db, { accountId, orderId: id, settings, requestUrl: request.url, senderId: userId })
      resent = resendError === null
    }
    return NextResponse.json({
      order: await loadOrder(db, accountId, id),
      resent,
      resendError,
      relink: !resent && changed && order.payment_status === 'link_sent',
    })
  } catch (error) {
    if (error instanceof PaymentFlowError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: error.status })
    }
    return toErrorResponse(error)
  }
}
