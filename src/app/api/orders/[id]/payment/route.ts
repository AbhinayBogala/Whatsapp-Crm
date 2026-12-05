import { NextResponse } from 'next/server'

import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { GatewayError } from '@/lib/payments/types'
import {
  loadOrder,
  loadPaymentSettings,
  markOrderPaid,
  PaymentFlowError,
  preparePaymentLink,
  publicOrigin,
  sendOrderMessage,
} from '@/lib/payments/server'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * POST /api/orders/[id]/payment  (agent+)
 * { action: 'send' | 'mark_paid' | 'cancel', notify? }
 *
 *  send      — create a fresh payment link and send it to the customer
 *              ("Pay now" message, or the template outside 24 hours).
 *              If the link is made but WhatsApp refuses the message,
 *              the link is still returned so the team can share it.
 *  mark_paid — the team confirms a payment (UPI, cash, custom link).
 *  cancel    — stop asking: no more reminders for this link.
 */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await context.params
    if (!UUID_RE.test(id)) return NextResponse.json({ error: 'Invalid order.' }, { status: 400 })
    const { supabase, accountId, userId } = await requireRole('agent')
    const limit = checkRateLimit(`orders:${userId}`, RATE_LIMITS.send)
    if (!limit.success) return rateLimitResponse(limit)

    const { data: visible } = await supabase.from('orders').select('id').eq('id', id).maybeSingle()
    if (!visible) return NextResponse.json({ error: 'Order not found.' }, { status: 404 })

    const body = (await request.json().catch(() => null)) as { action?: string; notify?: boolean } | null
    const db = supabaseAdmin()
    const settings = await loadPaymentSettings(db, accountId)
    const order = await loadOrder(db, accountId, id)

    if (body?.action === 'send') {
      if (!settings) {
        throw new PaymentFlowError('not_configured', 'Connect a payment method in Settings → Payments first.')
      }
      let prepared
      try {
        prepared = await preparePaymentLink(db, { accountId, order, settings, origin: publicOrigin(request.url) })
      } catch (err) {
        if (err instanceof GatewayError) {
          return NextResponse.json({ error: err.message, code: `gateway_${err.kind}` }, { status: 502 })
        }
        throw err
      }
      try {
        const sent = await sendOrderMessage(db, { accountId, order: prepared, kind: 'request', settings, senderId: userId })
        return NextResponse.json({ order: prepared, sent: true, via: sent.via })
      } catch (err) {
        return NextResponse.json({
          order: prepared,
          sent: false,
          sendError: err instanceof Error ? err.message : String(err),
        })
      }
    }

    if (body?.action === 'mark_paid') {
      if (order.payment_status === 'paid') {
        return NextResponse.json({ error: 'This order is already paid.' }, { status: 400 })
      }
      const result = await markOrderPaid(db, {
        accountId,
        order,
        settings,
        notify: body.notify ?? settings?.confirm_on_paid ?? true,
      })
      return NextResponse.json({ order: await loadOrder(db, accountId, id), ...result })
    }

    if (body?.action === 'cancel') {
      if (order.payment_status !== 'link_sent') {
        return NextResponse.json({ error: 'There is no open payment link.' }, { status: 400 })
      }
      await db
        .from('orders')
        .update({ payment_status: 'cancelled', next_reminder_at: null, updated_at: new Date().toISOString() })
        .eq('id', id)
        .eq('account_id', accountId)
      return NextResponse.json({ order: await loadOrder(db, accountId, id) })
    }

    return NextResponse.json({ error: 'Unknown action.' }, { status: 400 })
  } catch (error) {
    if (error instanceof PaymentFlowError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: error.status })
    }
    return toErrorResponse(error)
  }
}
