import { after, NextResponse } from 'next/server'

import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { roundAmount } from '@/lib/payments/money'
import { loadPaymentSettings, productGstRates } from '@/lib/payments/server'
import { parseManualItems } from '@/lib/payments/orders'
import { syncOrderToSheet } from '@/lib/orders/sheets'
import {
  defaultGstRate,
  deliveryFeeFor,
  gstModeOf,
  orderCharges,
  parseDeliveryFee,
  withGstRates,
} from '@/lib/payments/rules'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const CURRENCY_RE = /^[A-Z]{3}$/

/**
 * POST /api/orders  (agent+)
 * Create an order by hand for a chat: { conversation_id, items, currency?, note? }.
 */
export async function POST(request: Request) {
  try {
    const { supabase, accountId, userId } = await requireRole('admin')
    const limit = checkRateLimit(`orders:${userId}`, RATE_LIMITS.send)
    if (!limit.success) return rateLimitResponse(limit)

    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
    if (!body) return NextResponse.json({ error: 'Invalid request.' }, { status: 400 })
    const conversationId = typeof body.conversation_id === 'string' ? body.conversation_id : ''
    if (!UUID_RE.test(conversationId)) {
      return NextResponse.json({ error: 'Pick the customer chat for this order.' }, { status: 400 })
    }
    // RLS-scoped: the caller must be able to see this chat.
    const { data: conv } = await supabase
      .from('conversations')
      .select('id, contact_id')
      .eq('id', conversationId)
      .eq('account_id', accountId)
      .maybeSingle()
    if (!conv) return NextResponse.json({ error: 'Chat not found.' }, { status: 404 })

    const settings = await loadPaymentSettings(supabaseAdmin(), accountId)
    const currency =
      typeof body.currency === 'string' && CURRENCY_RE.test(body.currency.toUpperCase())
        ? body.currency.toUpperCase()
        : (settings?.currency ?? 'INR')
    const parsed = parseManualItems(body.items, currency)
    if ('error' in parsed) return NextResponse.json({ error: parsed.error }, { status: 400 })
    const subtotal = roundAmount(
      parsed.items.reduce((sum, item) => sum + item.item_price * item.quantity, 0),
      currency,
    )
    // Delivery: what the team typed, or the shop's usual charge.
    let deliveryFee = deliveryFeeFor(subtotal, settings)
    if (body.delivery_fee !== undefined && body.delivery_fee !== '' && body.delivery_fee !== null) {
      const typed = parseDeliveryFee(body.delivery_fee)
      if (typed === null) return NextResponse.json({ error: 'Enter a delivery charge of 0 or more.' }, { status: 400 })
      deliveryFee = typed
    }
    // GST (migration 072): a catalog product's own rate, else the default.
    const gstOn = gstModeOf(settings) !== 'off'
    const items = gstOn
      ? withGstRates(
          parsed.items,
          await productGstRates(supabaseAdmin(), accountId, parsed.items.map((i) => i.product_retailer_id)),
          defaultGstRate(settings),
        )
      : parsed.items
    const charges = orderCharges(items, settings, { subtotal, deliveryFee })
    const total = roundAmount(charges.total, currency)
    const note = typeof body.note === 'string' ? body.note.trim().slice(0, 1000) || null : null

    const row: Record<string, unknown> = {
      account_id: accountId,
      conversation_id: conv.id,
      contact_id: conv.contact_id,
      items,
      total,
      currency,
      note,
      source: 'manual',
      created_by: userId,
      delivery_fee: deliveryFee,
      gst_amount: charges.gst,
      gst_mode: charges.gstMode,
    }
    const insert = (values: Record<string, unknown>) =>
      supabaseAdmin().from('orders').insert(values).select('*, contact:contacts(id, name, phone)').single()
    let { data, error } = await insert(row)
    if (error && /gst_/.test(error.message)) {
      if (charges.gst > 0) {
        return NextResponse.json({ error: 'GST needs migration 072. Run it in Supabase, then try again.' }, { status: 409 })
      }
      const { gst_amount: _g, gst_mode: _m, ...rest } = row
      void _g
      void _m
      ;({ data, error } = await insert(rest))
    }
    if (error && /delivery_fee/.test(error.message)) {
      if (deliveryFee > 0) {
        return NextResponse.json(
          { error: 'Delivery charges need migration 071. Run it in Supabase, then try again.' },
          { status: 409 },
        )
      }
      const { delivery_fee: _fee, gst_amount: _g, gst_mode: _m, ...rest } = row
      void _fee
      void _g
      void _m
      ;({ data, error } = await insert(rest))
    }
    if (error) {
      console.error('[orders] create failed:', error.message)
      return NextResponse.json({ error: 'Could not create the order. Is migration 068 applied?' }, { status: 500 })
    }
    const createdId = (data as { id: string }).id
    after(() => syncOrderToSheet(supabaseAdmin(), { accountId, orderId: createdId }).then(() => undefined))
    return NextResponse.json({ order: data })
  } catch (error) {
    return toErrorResponse(error)
  }
}
