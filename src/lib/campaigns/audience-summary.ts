import type { SupabaseClient } from '@supabase/supabase-js';

import { resolveAudienceContacts, type AudienceConfig } from '@/lib/broadcast-audience';
import { isValidE164, sanitizePhoneForMeta } from '@/lib/whatsapp/phone-utils';

export interface AudienceSummary {
  /** Everyone the campaign would go to (opted-out contacts already left out). */
  total: number;
  /** Numbers in a shape WhatsApp can take. */
  valid: number;
  /** Numbers that will fail as invalid and be reported as failed. */
  invalid: number;
}

/** The same phone check the send route uses before calling Meta. */
export function isSendablePhone(phone: string | null | undefined): boolean {
  return isValidE164(sanitizePhoneForMeta(phone ?? ''));
}

/**
 * Who a campaign would reach, before anything is created or sent.
 * Read-only: CSV rows are checked as typed, without creating contacts.
 */
export async function summarizeAudience(
  db: SupabaseClient,
  audience: AudienceConfig,
): Promise<AudienceSummary> {
  if (audience.type === 'csv') {
    const rows = audience.csvContacts ?? [];
    const seen = new Set<string>();
    let valid = 0;
    let invalid = 0;
    for (const row of rows) {
      const key = sanitizePhoneForMeta(row.phone ?? '');
      if (key && seen.has(key)) continue;
      if (key) seen.add(key);
      if (isSendablePhone(row.phone)) valid++;
      else invalid++;
    }
    return { total: valid + invalid, valid, invalid };
  }
  const contacts = await resolveAudienceContacts(db, audience, async () => []);
  let valid = 0;
  for (const c of contacts) if (isSendablePhone(c.phone)) valid++;
  return { total: contacts.length, valid, invalid: contacts.length - valid };
}
