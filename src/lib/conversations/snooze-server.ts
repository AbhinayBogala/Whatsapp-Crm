import type { SupabaseClient } from '@supabase/supabase-js';

import { sendPushToUsers } from '@/lib/push/inbound';

/**
 * The customer wrote again: bring a snoozed chat back right away.
 * Gated in SQL on the snooze still being set. Best-effort.
 */
export async function clearSnoozeOnInbound(
  db: SupabaseClient,
  conversation: { id: string; snoozed_until?: string | null },
): Promise<void> {
  if (!conversation.snoozed_until) return;
  const { error } = await db
    .from('conversations')
    .update({ snoozed_until: null, snoozed_by: null })
    .eq('id', conversation.id)
    .not('snoozed_until', 'is', null);
  if (error) console.error('[snooze] clear on inbound failed:', error.message);
}

/**
 * The customer wrote again: an archived chat comes back to the inbox,
 * like WhatsApp (migration 066). Gated in SQL on it still being
 * archived. Best-effort.
 */
export async function unarchiveOnInbound(
  db: SupabaseClient,
  conversation: { id: string; archived_at?: string | null },
): Promise<void> {
  if (!conversation.archived_at) return;
  const { error } = await db
    .from('conversations')
    .update({ archived_at: null })
    .eq('id', conversation.id)
    .not('archived_at', 'is', null);
  if (error) console.error('[archive] unarchive on inbound failed:', error.message);
}

interface DueSnoozeRow {
  id: string;
  account_id: string;
  contact_id: string | null;
  snoozed_by: string | null;
}

/**
 * Wake every chat whose snooze is up: clear it, then notify (bell +
 * phone push) whoever snoozed it, if they are still on the team. Run
 * from the automations cron. Returns how many chats woke up.
 */
export async function wakeDueSnoozes(db: SupabaseClient, now: Date = new Date()): Promise<number> {
  const { data, error } = await db
    .from('conversations')
    .update({ snoozed_until: null, snoozed_by: null })
    .lte('snoozed_until', now.toISOString())
    .not('snoozed_until', 'is', null)
    .select('id, account_id, contact_id, snoozed_by')
    .limit(500);
  if (error) {
    // Most likely migration 065 isn't applied yet.
    console.warn('[snooze] wake failed:', error.message);
    return 0;
  }
  const rows = (data ?? []) as unknown as DueSnoozeRow[];
  for (const row of rows) {
    if (!row.snoozed_by) continue;
    try {
      const [{ data: member }, { data: contact }] = await Promise.all([
        db
          .from('profiles')
          .select('user_id')
          .eq('user_id', row.snoozed_by)
          .eq('account_id', row.account_id)
          .maybeSingle(),
        row.contact_id
          ? db.from('contacts').select('name, phone').eq('id', row.contact_id).maybeSingle()
          : Promise.resolve({ data: null }),
      ]);
      if (!member) continue;
      const who =
        (contact as { name?: string | null; phone?: string | null } | null)?.name?.trim() ||
        (contact as { phone?: string | null } | null)?.phone ||
        'a contact';
      const title = 'Snoozed chat is back';
      const body = `Your chat with ${who} is back in the inbox.`;
      await db.from('notifications').insert({
        account_id: row.account_id,
        user_id: row.snoozed_by,
        type: 'snooze_ended',
        conversation_id: row.id,
        contact_id: row.contact_id,
        title,
        body,
      });
      await sendPushToUsers(db, {
        accountId: row.account_id,
        userIds: [row.snoozed_by],
        payload: {
          title,
          body,
          url: `/inbox?c=${row.id}`,
          tag: `snooze-${row.id}`,
          conversationId: row.id,
          timestamp: Date.now(),
        },
      });
    } catch (err) {
      console.error('[snooze] notify failed:', err instanceof Error ? err.message : err);
    }
  }
  return rows.length;
}
