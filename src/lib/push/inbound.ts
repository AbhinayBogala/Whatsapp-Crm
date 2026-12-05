// ============================================================
// Push notification for a new customer message (migration 064).
//
// Who gets it:
//   - the agent the conversation is assigned to, or
//   - every team member, when nobody is assigned yet.
// Only devices whose owner is STILL a member of the account receive it:
// a teammate who was removed keeps their old subscription row until it
// expires, and must not keep getting customer messages on their phone.
//
// Best-effort and never throws — a push failure must not affect the
// webhook.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js';

import {
  DEFAULT_NOTIFICATION_LABELS,
  buildNotificationContent,
  conversationHref,
  type NotifiableMessage,
} from '@/lib/notifications/browser-notify';
import {
  isPushConfigured,
  sendPushToSubscriptions,
  type PushPayload,
  type PushSubscriptionRow,
} from './send';

export interface InboundPushArgs {
  accountId: string;
  conversationId: string;
  message: NotifiableMessage;
  contactName: string | null;
}

/** The user ids that should hear about a message in this conversation. */
export async function resolvePushRecipients(
  db: SupabaseClient,
  accountId: string,
  conversationId: string,
): Promise<string[]> {
  const [{ data: conv }, { data: members }] = await Promise.all([
    db
      .from('conversations')
      .select('assigned_agent_id')
      .eq('id', conversationId)
      .eq('account_id', accountId)
      .maybeSingle(),
    db.from('profiles').select('user_id').eq('account_id', accountId),
  ]);

  const memberIds = new Set(
    (members ?? []).map((m: { user_id: string }) => m.user_id).filter(Boolean),
  );
  const assigned = (conv as { assigned_agent_id?: string | null } | null)?.assigned_agent_id;
  const candidates = assigned ? (memberIds.has(assigned) ? [assigned] : []) : [...memberIds];
  if (candidates.length === 0) return [];

  // Teammates who muted this chat get no alert (migration 066). If the
  // lookup fails (migration not applied yet) nobody is treated as muted.
  const { data: muted, error: muteError } = await db
    .from('conversation_user_prefs')
    .select('user_id')
    .eq('conversation_id', conversationId)
    .gt('muted_until', new Date().toISOString());
  if (muteError) return candidates;
  const mutedIds = new Set((muted ?? []).map((m: { user_id: string }) => m.user_id));
  return candidates.filter((id) => !mutedIds.has(id));
}

/**
 * Push to specific teammates' devices in an account — @mentions, snooze
 * reminders. Best-effort and never throws.
 */
export async function sendPushToUsers(
  db: SupabaseClient,
  args: { accountId: string; userIds: string[]; payload: PushPayload },
): Promise<void> {
  if (!isPushConfigured() || args.userIds.length === 0) return;
  try {
    const { data: subs, error } = await db
      .from('push_subscriptions')
      .select('id, user_id, endpoint, p256dh, auth')
      .eq('account_id', args.accountId)
      .in('user_id', args.userIds);
    if (error || !subs || subs.length === 0) return;
    await sendPushToSubscriptions(db, subs as PushSubscriptionRow[], args.payload);
  } catch (err) {
    console.error('[push] push to users failed:', err instanceof Error ? err.message : err);
  }
}

export async function pushInboundMessage(
  db: SupabaseClient,
  args: InboundPushArgs,
): Promise<void> {
  if (!isPushConfigured()) return;
  if (args.message.sender_type !== 'customer') return;

  try {
    const recipients = await resolvePushRecipients(db, args.accountId, args.conversationId);
    if (recipients.length === 0) return;

    const { data: subs, error } = await db
      .from('push_subscriptions')
      .select('id, user_id, endpoint, p256dh, auth')
      .eq('account_id', args.accountId)
      .in('user_id', recipients);
    if (error) {
      // Most likely migration 064 isn't applied yet.
      console.warn('[push] subscriptions unavailable:', error.message);
      return;
    }
    if (!subs || subs.length === 0) return;

    const { title, body } = buildNotificationContent(
      args.message,
      args.contactName,
      DEFAULT_NOTIFICATION_LABELS,
    );

    await sendPushToSubscriptions(db, subs as PushSubscriptionRow[], {
      title,
      body,
      url: conversationHref(args.conversationId),
      tag: args.conversationId,
      conversationId: args.conversationId,
      timestamp: Date.now(),
    });
  } catch (err) {
    console.error('[push] inbound push failed:', err instanceof Error ? err.message : err);
  }
}
