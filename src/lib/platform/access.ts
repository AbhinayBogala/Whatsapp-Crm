import type { SupabaseClient } from '@supabase/supabase-js'

/**
 * Platform gate (migration 060): may this account link a WhatsApp number?
 *
 *   'granted'  — the platform admin has opened the account
 *   'pending'  — signed up, not yet approved (also: no row at all)
 *   'revoked'  — access was taken away
 *   'ungated'  — this install has no `account_access` table (migration
 *                060 not applied), so there is nothing to enforce
 *   'error'    — the lookup failed; callers should refuse rather than guess
 *
 * The `whatsapp_config` RLS policies are the real enforcement. This is
 * the up-front check that lets a route answer clearly before it spends
 * Meta round-trips on a write the database would reject anyway.
 *
 * Pass the caller's RLS-scoped client: members can read their own
 * account's row.
 */
export type WhatsappLinkAccess =
  | 'granted'
  | 'pending'
  | 'revoked'
  | 'ungated'
  | 'error'

export async function getWhatsappLinkAccess(
  supabase: SupabaseClient,
  accountId: string,
): Promise<WhatsappLinkAccess> {
  const { data, error } = await supabase
    .from('account_access')
    .select('whatsapp_access')
    .eq('account_id', accountId)
    .maybeSingle()

  if (error) {
    if (error.code === 'PGRST205' || error.code === '42P01') return 'ungated'
    console.error('[getWhatsappLinkAccess] lookup failed:', error)
    return 'error'
  }

  const value = (data as { whatsapp_access?: string } | null)?.whatsapp_access
  if (value === 'granted') return 'granted'
  if (value === 'revoked') return 'revoked'
  return 'pending'
}
