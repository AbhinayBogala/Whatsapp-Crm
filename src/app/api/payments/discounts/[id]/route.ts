import { NextResponse } from 'next/server'

import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { parseDiscountInput } from '@/lib/payments/rules'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

async function admin(id: string) {
  if (!UUID_RE.test(id)) return { error: NextResponse.json({ error: 'Invalid code.' }, { status: 400 }) }
  const { accountId, userId } = await requireRole('admin')
  const limit = checkRateLimit(`whatsapp-admin:${userId}`, RATE_LIMITS.whatsappAdmin)
  if (!limit.success) return { error: rateLimitResponse(limit) }
  return { accountId }
}

/**
 * PATCH /api/payments/discounts/[id]  (admin+)
 * { active } turns a code on or off; a full code changes it. Orders
 * that already used it keep their discount.
 */
export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params
    const ctx = await admin(id)
    if ('error' in ctx) return ctx.error
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
    if (!body) return NextResponse.json({ error: 'Invalid request.' }, { status: 400 })

    let update: Record<string, unknown>
    if (Object.keys(body).length === 1 && typeof body.active === 'boolean') {
      update = { active: body.active }
    } else {
      const parsed = parseDiscountInput(body)
      if ('error' in parsed) return NextResponse.json({ error: parsed.error }, { status: 400 })
      update = { ...parsed.code }
    }
    const { data, error } = await supabaseAdmin()
      .from('discount_codes')
      .update({ ...update, updated_at: new Date().toISOString() })
      .eq('id', id)
      .eq('account_id', ctx.accountId)
      .select('id')
    if (error) {
      if (error.code === '23505') return NextResponse.json({ error: 'You already have a code with that name.' }, { status: 409 })
      return NextResponse.json({ error: 'Could not save the code.' }, { status: 500 })
    }
    if (!data?.length) return NextResponse.json({ error: 'Code not found.' }, { status: 404 })
    return NextResponse.json({ ok: true })
  } catch (error) {
    return toErrorResponse(error)
  }
}

/** DELETE /api/payments/discounts/[id]  (admin+). Orders keep their discount. */
export async function DELETE(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params
    const ctx = await admin(id)
    if ('error' in ctx) return ctx.error
    const { error } = await supabaseAdmin().from('discount_codes').delete().eq('id', id).eq('account_id', ctx.accountId)
    if (error) return NextResponse.json({ error: 'Could not delete the code.' }, { status: 500 })
    return NextResponse.json({ ok: true })
  } catch (error) {
    return toErrorResponse(error)
  }
}
