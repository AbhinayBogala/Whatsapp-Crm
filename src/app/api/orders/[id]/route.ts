import { after, NextResponse } from 'next/server'

import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { applyOrderStock, stockDirectionFor, type StockResult } from '@/lib/commerce/stock'
import { isOrderStatus, parseDeliveryFee } from '@/lib/payments/rules'
import {
  loadOrder,
  loadPaymentSettings,
  PaymentFlowError,
  sendOrderMessage,
} from '@/lib/payments/server'
import { syncOrderToSheet } from '@/lib/orders/sheets'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * PATCH /api/orders/[id]  (agent+)
 * { status?, tracking_url?, delivery_fee?, notify? } — move the order along. With
 * notify, a customer message goes out for "confirmed", "packed", "shipped",
 * "delivered" and "cancelled". The Google Sheet (if connected) follows.
 */
export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await context.params
    if (!UUID_RE.test(id)) return NextResponse.json({ error: 'Invalid order.' }, { status: 400 })
    const { supabase, accountId, userId } = await requireRole('admin')
    const limit = checkRateLimit(`orders:${userId}`, RATE_LIMITS.send)
    if (!limit.success) return rateLimitResponse(limit)

    // The caller must be able to see the order (RLS).
    const { data: visible } = await supabase.from('orders').select('id').eq('id', id).maybeSingle()
    if (!visible) return NextResponse.json({ error: 'Order not found.' }, { status: 404 })

    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
    if (!body) return NextResponse.json({ error: 'Invalid request.' }, { status: 400 })

    const db = supabaseAdmin()
    const order = await loadOrder(db, accountId, id)
    const now = new Date().toISOString()
    const update: Record<string, unknown> = { updated_at: now }

    if (body.status !== undefined) {
      if (!isOrderStatus(body.status)) return NextResponse.json({ error: 'Unknown status.' }, { status: 400 })
      update.status = body.status
      if (body.status === 'shipped' && !order.shipped_at) update.shipped_at = now
      if (body.status === 'delivered' && !order.delivered_at) update.delivered_at = now
      // A cancelled order stops its payment reminders.
      if (body.status === 'cancelled') {
        update.next_reminder_at = null
        // ...and its payment link: an unpaid order can't be paid any more.
        if (order.payment_status === 'unpaid' || order.payment_status === 'link_sent') update.payment_status = 'cancelled'
      }
    }
    // Delivery charge: changes the total, so only before payment.
    let relink = false
    if (body.delivery_fee !== undefined) {
      const fee = parseDeliveryFee(body.delivery_fee === '' ? 0 : body.delivery_fee)
      if (fee === null) return NextResponse.json({ error: 'Enter a delivery charge of 0 or more.' }, { status: 400 })
      if (order.payment_status === 'paid') {
        return NextResponse.json({ error: 'This order is already paid, so its total can’t change.' }, { status: 400 })
      }
      const subtotal = Number(order.total ?? 0) - Number(order.delivery_fee ?? 0)
      update.delivery_fee = fee
      update.total = Math.round((subtotal + fee) * 100) / 100
      // A link already sent asks for the old amount.
      relink = order.payment_status === 'link_sent' && Number(update.total) !== Number(order.total ?? 0)
    }
    if (body.tracking_url !== undefined) {
      const raw = typeof body.tracking_url === 'string' ? body.tracking_url.trim() : ''
      if (raw && !/^https?:\/\/\S+$/i.test(raw)) {
        return NextResponse.json({ error: 'The tracking link must start with http:// or https://' }, { status: 400 })
      }
      update.tracking_url = raw || null
    }

    const { data: saved, error } = await db
      .from('orders')
      .update(update)
      .eq('id', id)
      .eq('account_id', accountId)
      .select('*, contact:contacts(id, name, phone)')
      .single()
    if (error) {
      if (/delivery_fee/.test(error.message)) {
        return NextResponse.json({ error: 'Delivery charges need migration 071. Run it in Supabase, then try again.' }, { status: 409 })
      }
      return NextResponse.json({ error: `Could not save (${error.message}).` }, { status: 500 })
    }

    // Stock follows the order: taken on confirm/pack/ship/deliver, put
    // back on cancel. Each happens at most once per order.
    let stock: StockResult | null = null
    const stockDirection = body.status !== undefined ? stockDirectionFor(body.status as string) : null
    if (stockDirection) {
      stock = await applyOrderStock(db, { accountId, orderId: id, direction: stockDirection })
      if (stock.applied) saved.stock_applied = stockDirection === 'take'
    }

    let notified = false
    let notifyError: string | null = null
    const statusChanged = body.status !== undefined && body.status !== order.status
    const notifyKind =
      body.status === 'confirmed' ||
      body.status === 'packed' ||
      body.status === 'shipped' ||
      body.status === 'delivered' ||
      body.status === 'cancelled'
        ? body.status
        : null
    if (body.notify === true && statusChanged && notifyKind) {
      try {
        await sendOrderMessage(db, {
          accountId,
          order: saved,
          kind: notifyKind,
          settings: await loadPaymentSettings(db, accountId),
          senderId: userId,
        })
        notified = true
      } catch (err) {
        notifyError = err instanceof Error ? err.message : String(err)
      }
    }
    after(() => syncOrderToSheet(supabaseAdmin(), { accountId, orderId: id }).then(() => undefined))
    return NextResponse.json({
      order: saved,
      notified,
      notifyError,
      relink,
      stock: stock?.applied ? { direction: stockDirection, changes: stock.changes, errors: stock.errors } : null,
    })
  } catch (error) {
    if (error instanceof PaymentFlowError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: error.status })
    }
    return toErrorResponse(error)
  }
}
