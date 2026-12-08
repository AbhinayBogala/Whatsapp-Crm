import { NextResponse } from 'next/server'

import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { cleanAddress } from '@/lib/orders/address'
import { requestOrderAddress, saveOrderAddress } from '@/lib/orders/address-flow'
import { syncOrderToSheet } from '@/lib/orders/sheets'
import { loadOrder, PaymentFlowError } from '@/lib/payments/server'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * POST /api/orders/[id]/address  (admin+)
 *
 *   { action: 'request' }            — ask the customer on WhatsApp
 *                                      ("Same / New address" or the form)
 *   { action: 'request', new: true } — always ask for a new address
 *   { action: 'save', address }      — the team types it in; also kept
 *                                      as the customer's saved address
 *   { action: 'clear' }              — remove it from the order
 */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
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
    const action = body?.action
    const db = supabaseAdmin()
    const order = await loadOrder(db, accountId, id)

    if (action === 'request') {
      try {
        const { via } = await requestOrderAddress(db, {
          accountId,
          order,
          forceNew: body?.new === true,
          senderId: userId,
        })
        const fresh = await loadOrder(db, accountId, id)
        return NextResponse.json({ order: fresh, via })
      } catch (err) {
        if (err instanceof PaymentFlowError) throw err
        const message = err instanceof Error ? err.message : String(err)
        return NextResponse.json({ error: `Could not ask for the address: ${message}` }, { status: 502 })
      }
    }

    if (action === 'save') {
      const address = cleanAddress(body?.address, 'team')
      if (!address) return NextResponse.json({ error: 'Enter the address.' }, { status: 400 })
      const saved = await saveOrderAddress(db, {
        accountId,
        orderId: id,
        contactId: order.contact_id,
        address,
        remember: body?.remember !== false,
      })
      await syncOrderToSheet(db, { accountId, orderId: id })
      return NextResponse.json({ order: saved })
    }

    if (action === 'clear') {
      const { data, error } = await db
        .from('orders')
        .update({ shipping_address: null, address_status: 'none', updated_at: new Date().toISOString() })
        .eq('id', id)
        .eq('account_id', accountId)
        .select('*, contact:contacts(id, name, phone)')
        .single()
      if (error) return NextResponse.json({ error: `Could not save (${error.message}).` }, { status: 500 })
      await syncOrderToSheet(db, { accountId, orderId: id })
      return NextResponse.json({ order: data })
    }

    return NextResponse.json({ error: 'Unknown action.' }, { status: 400 })
  } catch (error) {
    if (error instanceof PaymentFlowError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: error.status })
    }
    return toErrorResponse(error)
  }
}
