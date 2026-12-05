import type { SupabaseClient } from '@supabase/supabase-js';

import { sendPushToUsers } from '@/lib/push/inbound';
import { sendMessageToConversation } from '@/lib/whatsapp/send-message';

interface DueRow {
  id: string;
  account_id: string;
  conversation_id: string;
  created_by: string | null;
  body: string;
}

/**
 * Send every scheduled message that is due (migration 066). Run from
 * the automations cron for all accounts, and from the open inbox for
 * that account only (POST /api/scheduled-messages/dispatch).
 *
 * Each row is claimed (pending → sending) before sending, so two cron
 * runs that overlap never send the same message twice. A message that
 * can't be sent (for example the customer's 24-hour window has closed)
 * is marked failed and the person who scheduled it is told.
 */
export async function dispatchDueScheduledMessages(
  db: SupabaseClient,
  now: Date = new Date(),
  accountId?: string,
): Promise<{ sent: number; failed: number }> {
  let query = db
    .from('scheduled_messages')
    .select('id, account_id, conversation_id, created_by, body')
    .eq('status', 'pending')
    .lte('send_at', now.toISOString());
  if (accountId) query = query.eq('account_id', accountId);
  const { data, error } = await query.order('send_at', { ascending: true }).limit(50);
  if (error) {
    // Most likely migration 066 isn't applied yet.
    console.warn('[scheduled] lookup failed:', error.message);
    return { sent: 0, failed: 0 };
  }

  let sent = 0;
  let failed = 0;
  for (const row of (data ?? []) as DueRow[]) {
    const { data: claimed } = await db
      .from('scheduled_messages')
      .update({ status: 'sending', updated_at: new Date().toISOString() })
      .eq('id', row.id)
      .eq('status', 'pending')
      .select('id');
    if (!claimed || claimed.length === 0) continue;

    try {
      const result = await sendMessageToConversation(db, row.account_id, {
        conversationId: row.conversation_id,
        messageType: 'text',
        contentText: row.body,
        senderId: row.created_by,
      });
      await db
        .from('scheduled_messages')
        .update({
          status: 'sent',
          sent_message_id: result.messageId,
          error: null,
          updated_at: new Date().toISOString(),
        })
        .eq('id', row.id);
      sent++;
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      await db
        .from('scheduled_messages')
        .update({ status: 'failed', error: reason.slice(0, 500), updated_at: new Date().toISOString() })
        .eq('id', row.id);
      failed++;
      await notifyFailure(db, row, reason);
    }
  }
  return { sent, failed };
}

async function notifyFailure(db: SupabaseClient, row: DueRow, reason: string): Promise<void> {
  if (!row.created_by) return;
  try {
    const [{ data: member }, { data: conv }] = await Promise.all([
      db
        .from('profiles')
        .select('user_id')
        .eq('user_id', row.created_by)
        .eq('account_id', row.account_id)
        .maybeSingle(),
      db
        .from('conversations')
        .select('contact_id, contact:contacts(name, phone)')
        .eq('id', row.conversation_id)
        .maybeSingle(),
    ]);
    if (!member) return;
    const c = conv as {
      contact_id?: string | null;
      contact?: { name?: string | null; phone?: string | null } | null;
    } | null;
    const who = c?.contact?.name?.trim() || c?.contact?.phone || 'a contact';
    const title = 'Scheduled message not sent';
    const body = `Your message to ${who} could not be sent: ${reason}`.slice(0, 300);
    await db.from('notifications').insert({
      account_id: row.account_id,
      user_id: row.created_by,
      type: 'scheduled_failed',
      conversation_id: row.conversation_id,
      contact_id: c?.contact_id ?? null,
      title,
      body,
    });
    await sendPushToUsers(db, {
      accountId: row.account_id,
      userIds: [row.created_by],
      payload: {
        title,
        body,
        url: `/inbox?c=${row.conversation_id}`,
        tag: `scheduled-${row.id}`,
        conversationId: row.conversation_id,
        timestamp: Date.now(),
      },
    });
  } catch (err) {
    console.error('[scheduled] failure notice failed:', err instanceof Error ? err.message : err);
  }
}
