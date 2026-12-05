import type { SupabaseClient } from '@supabase/supabase-js';

import { fetchAllInChunks, fetchAllPages } from '@/lib/supabase/paged-query';

/** Recipient error text for a contact skipped because they opted out. */
export const OPTED_OUT_ERROR = 'Contact opted out (replied STOP)';

/**
 * Which of `contactIds` are opted out.
 *
 * Fails open: if the lookup errors (for instance before migration 063
 * adds the column) it returns an empty set and logs, so broadcasts keep
 * working exactly as before rather than breaking.
 */
export async function fetchOptedOutContactIds(
  db: SupabaseClient,
  contactIds: readonly string[],
): Promise<Set<string>> {
  const ids = [...new Set(contactIds.filter(Boolean))];
  if (ids.length === 0) return new Set();
  try {
    const rows = await fetchAllInChunks<{ id: string }, string>(ids, (slice, from, to) =>
      db
        .from('contacts')
        .select('id')
        .in('id', slice)
        .not('opted_out_at', 'is', null)
        .order('id')
        .range(from, to),
    );
    return new Set(rows.map((r) => r.id));
  } catch (err) {
    console.warn(
      '[opt-out] lookup failed, not filtering:',
      err instanceof Error ? err.message : err,
    );
    return new Set();
  }
}

/** Every opted-out contact the client can see. Fails open like above. */
export async function fetchAllOptedOutContactIds(
  db: SupabaseClient,
): Promise<Set<string>> {
  try {
    const rows = await fetchAllPages<{ id: string }>((from, to) =>
      db
        .from('contacts')
        .select('id')
        .not('opted_out_at', 'is', null)
        .order('id')
        .range(from, to),
    );
    return new Set(rows.map((r) => r.id));
  } catch (err) {
    console.warn(
      '[opt-out] lookup failed, not filtering:',
      err instanceof Error ? err.message : err,
    );
    return new Set();
  }
}
