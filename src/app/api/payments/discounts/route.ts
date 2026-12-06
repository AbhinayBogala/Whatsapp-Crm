import { NextResponse } from 'next/server'

import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { loadDiscountCodes } from '@/lib/payments/discounts'
import { parseDiscountInput } from '@/lib/payments/rules'

const MIGRATION_ERROR = 'Discount codes need migration 073. Run it in Supabase, then refresh.'

/**
 * GET /api/payments/discounts  (agent+)
 * The account's codes, each with how often it was used and what it gave
 * away (cancelled orders don't count).
 */
export async function GET() {
  try {
    const { accountId } = await requireRole('agent')
    const db = supabaseAdmin()
    const probe = await db.from('discount_codes').select('id').eq('account_id', accountId).limit(1)
    if (probe.error) return NextResponse.json({ ready: false, codes: [] })

    const codes = await loadDiscountCodes(db, accountId)
    const { data: used } = await db
      .from('orders')
      .select('discount_code, discount_amount')
      .eq('account_id', accountId)
      .not('discount_code', 'is', null)
      .neq('status', 'cancelled')
    const stats = new Map<string, { uses: number; given: number }>()
    for (const r of (used ?? []) as { discount_code: string; discount_amount: number | string }[]) {
      const s = stats.get(r.discount_code) ?? { uses: 0, given: 0 }
      s.uses++
      s.given += Number(r.discount_amount ?? 0)
      stats.set(r.discount_code, s)
    }
    return NextResponse.json({
      ready: true,
      codes: codes
        .sort((a, b) => a.code.localeCompare(b.code))
        .map((c) => ({
          ...c,
          uses: stats.get(c.code)?.uses ?? 0,
          given: Math.round((stats.get(c.code)?.given ?? 0) * 100) / 100,
        })),
    })
  } catch (error) {
    return toErrorResponse(error)
  }
}

/** POST /api/payments/discounts  (admin+) — create a code. */
export async function POST(request: Request) {
  try {
    const { accountId, userId } = await requireRole('admin')
    const limit = checkRateLimit(`whatsapp-admin:${userId}`, RATE_LIMITS.whatsappAdmin)
    if (!limit.success) return rateLimitResponse(limit)
    const parsed = parseDiscountInput(await request.json().catch(() => null))
    if ('error' in parsed) return NextResponse.json({ error: parsed.error }, { status: 400 })

    const { data, error } = await supabaseAdmin()
      .from('discount_codes')
      .insert({ ...parsed.code, account_id: accountId })
      .select('id')
      .single()
    if (error) {
      if (error.code === '23505') {
        return NextResponse.json({ error: `You already have a code ${parsed.code.code}.` }, { status: 409 })
      }
      if (/discount_codes/.test(error.message)) return NextResponse.json({ error: MIGRATION_ERROR }, { status: 409 })
      return NextResponse.json({ error: 'Could not save the code.' }, { status: 500 })
    }
    return NextResponse.json({ id: data.id })
  } catch (error) {
    return toErrorResponse(error)
  }
}
