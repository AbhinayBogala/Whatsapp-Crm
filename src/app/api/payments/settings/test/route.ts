import { NextResponse } from 'next/server'

import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { getGateway } from '@/lib/payments/providers'
import { credentialsOf, loadPaymentSettings, PaymentFlowError } from '@/lib/payments/server'
import { GatewayError, isGateway } from '@/lib/payments/types'

/**
 * POST /api/payments/settings/test  (admin+)
 * Check the saved gateway keys with a read-only call to the gateway.
 */
export async function POST() {
  try {
    const { accountId, userId } = await requireRole('admin')
    const limit = checkRateLimit(`payments-admin:${userId}`, RATE_LIMITS.whatsappAdmin)
    if (!limit.success) return rateLimitResponse(limit)

    const db = supabaseAdmin()
    const settings = await loadPaymentSettings(db, accountId)
    if (!settings || settings.provider === 'none') {
      return NextResponse.json({ ok: false, error: 'No payment method is connected yet.' }, { status: 400 })
    }
    if (!isGateway(settings.provider)) {
      return NextResponse.json({ ok: true, mode: settings.mode, manual: true })
    }
    try {
      await getGateway(settings.provider).testConnection(credentialsOf(settings))
    } catch (err) {
      const message =
        err instanceof GatewayError || err instanceof PaymentFlowError ? err.message : 'The gateway could not be reached.'
      await db.from('payment_settings').update({ verified_at: null }).eq('account_id', accountId)
      return NextResponse.json({ ok: false, error: message }, { status: 400 })
    }
    const verifiedAt = new Date().toISOString()
    await db.from('payment_settings').update({ verified_at: verifiedAt }).eq('account_id', accountId)
    return NextResponse.json({ ok: true, mode: settings.mode, verified_at: verifiedAt })
  } catch (error) {
    return toErrorResponse(error)
  }
}
