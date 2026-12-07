import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { decrypt } from '@/lib/whatsapp/encryption'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { enableTemplateInsights } from '@/lib/whatsapp/billing'

/**
 * POST /api/whatsapp/billing/insights
 *
 * Turns on Meta's template insights for the connected account, so the
 * Billing & usage page can show per-template sent / read / clicked /
 * cost. Meta doesn't allow turning it off again; the page tells the
 * owner before they confirm. Owners and admins only.
 */
export async function POST() {
  try {
    const { supabase, accountId, userId } = await requireRole('admin')

    const limit = checkRateLimit(`whatsapp-admin:${userId}`, RATE_LIMITS.whatsappAdmin)
    if (!limit.success) return rateLimitResponse(limit)

    const { data: config } = await supabase
      .from('whatsapp_config')
      .select('waba_id, access_token')
      .eq('account_id', accountId)
      .maybeSingle()
    if (!config?.waba_id || !config.access_token) {
      return NextResponse.json({ error: 'Connect WhatsApp first.' }, { status: 400 })
    }

    try {
      await enableTemplateInsights(config.waba_id as string, decrypt(config.access_token as string))
    } catch (err) {
      return NextResponse.json(
        { error: err instanceof Error ? err.message : 'Meta did not accept the change.' },
        { status: 502 },
      )
    }
    return NextResponse.json({ ok: true })
  } catch (err) {
    return toErrorResponse(err)
  }
}
