import { NextResponse } from 'next/server'
import { requireRole } from '@/lib/auth/account'
import { decrypt } from '@/lib/whatsapp/encryption'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { ProfileApiError } from '@/lib/whatsapp/business-profile'

/**
 * Shared start of every /api/whatsapp/profile route: owners and admins
 * only, rate-limited, and the connected number's id and access token.
 * Returns a response to send instead when any of that fails.
 */
export async function loadProfileContext(): Promise<
  | {
      ok: true
      accountId: string
      phoneNumberId: string
      accessToken: string
      supabase: Awaited<ReturnType<typeof requireRole>>['supabase']
    }
  | { ok: false; response: NextResponse }
> {
  const { supabase, accountId, userId } = await requireRole('admin')
  const limit = checkRateLimit(`whatsapp-admin:${userId}`, RATE_LIMITS.whatsappAdmin)
  if (!limit.success) return { ok: false, response: rateLimitResponse(limit) }

  const { data: config } = await supabase
    .from('whatsapp_config')
    .select('phone_number_id, access_token')
    .eq('account_id', accountId)
    .maybeSingle()
  if (!config?.phone_number_id || !config.access_token) {
    return {
      ok: false,
      response: NextResponse.json({ errorKey: 'notConnected' }, { status: 400 }),
    }
  }
  return {
    ok: true,
    accountId,
    supabase,
    phoneNumberId: config.phone_number_id as string,
    accessToken: decrypt(config.access_token as string),
  }
}

/** A validation problem, as a message key the page translates. */
export function invalid(errorKey: string, values?: Record<string, number>) {
  return NextResponse.json({ errorKey, values }, { status: 400 })
}

/** Meta refused: pass its message on. */
export function metaFailed(err: unknown) {
  const message =
    err instanceof ProfileApiError || err instanceof Error ? err.message : 'Meta did not accept the change.'
  return NextResponse.json({ error: message }, { status: 502 })
}
