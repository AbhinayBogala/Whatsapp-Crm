// ============================================================
// Push notification for a new customer message (migration 064).
//
// Who gets it (see pickPushRecipients):
//   - the agent the conversation is assigned to, plus the owner and
//     admins, or
//   - every team member, when nobody is assigned yet or none of the
//     people above has notifications on.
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
  loadPushSubscriptions,
  sendPushToSubscriptions,
  type PushPayload,
} from './send';

export interface InboundPushArgs {
  accountId: string;
  conversationId: string;
  message: NotifiableMessage;
  contactName: string | null;
}

export interface PushMember {
  user_id: string;
  account_role?: string | null;
}

/**
 * Who hears about a customer message. Pure, so it can be tested.
 *
 *   - Nobody assigned: the whole team.
 *   - Assigned: that agent, plus the owner and admins, who look after
 *     every chat.
 * Teammates who muted the chat are left out. If none of the people
 * chosen has a phone or browser with notifications on, the whole team
 * (still minus muted) gets it, so a message is never heard by no one.
 */
export function pickPushRecipients(args: {
  members: readonly PushMember[];
  assignedTo: string | null | undefined;
  muted: ReadonlySet<string>;
  withDevice: ReadonlySet<string>;
}): string[] {
  const everyone = [...new Set(args.members.map((m) => m.user_id).filter(Boolean))].filter(
    (id) => !args.muted.has(id),
  );
  // Assigned to someone who has since left the team: treat as unassigned.
  const assignee = args.assignedTo;
  if (!assignee || !args.members.some((m) => m.user_id === assignee)) return everyone;

  const managers = args.members
    .filter((m) => m.account_role === 'owner' || m.account_role === 'admin')
    .map((m) => m.user_id);
  const chosen = [...new Set([assignee, ...managers])].filter((id) => !args.muted.has(id));
  return chosen.some((id) => args.withDevice.has(id)) ? chosen : everyone;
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
    const { rows, error } = await loadPushSubscriptions(db, {
      accountId: args.accountId,
      userIds: args.userIds,
    });
    if (error || rows.length === 0) return;
    await sendPushToSubscriptions(db, rows, args.payload);
  } catch (err) {
    console.error('[push] push to users failed:', err instanceof Error ? err.message : err);
  }
}

/**
 * Teammates who muted this chat (migration 066). If the lookup fails
 * (migration not applied yet) nobody is treated as muted.
 */
async function mutedUsers(db: SupabaseClient, conversationId: string): Promise<Set<string>> {
  const { data, error } = await db
    .from('conversation_user_prefs')
    .select('user_id')
    .eq('conversation_id', conversationId)
    .gt('muted_until', new Date().toISOString());
  if (error) return new Set();
  return new Set((data ?? []).map((m: { user_id: string }) => m.user_id));
}

export async function pushInboundMessage(
  db: SupabaseClient,
  args: InboundPushArgs,
): Promise<void> {
  if (!isPushConfigured()) return;
  if (args.message.sender_type !== 'customer') return;

  try {
    const [{ data: conv }, { data: members }, { rows: devices, error }, muted, { count: unreadChats }] = await Promise.all([
      db
        .from('conversations')
        .select('assigned_agent_id')
        .eq('id', args.conversationId)
        .eq('account_id', args.accountId)
        .maybeSingle(),
      db.from('profiles').select('user_id, account_role').eq('account_id', args.accountId),
      loadPushSubscriptions(db, { accountId: args.accountId }),
      mutedUsers(db, args.conversationId),
      // Chats with unread customer messages: the number on the app icon.
      // The webhook bumps unread_count before this push is sent.
      db
        .from('conversations')
        .select('id', { count: 'exact', head: true })
        .eq('account_id', args.accountId)
        .gt('unread_count', 0),
    ]);
    if (error) {
      // Most likely migration 064 isn't applied yet.
      console.warn('[push] subscriptions unavailable:', error);
      return;
    }
    if (devices.length === 0) return;

    const recipients = new Set(
      pickPushRecipients({
        members: (members ?? []) as PushMember[],
        assignedTo: (conv as { assigned_agent_id?: string | null } | null)?.assigned_agent_id,
        muted,
        withDevice: new Set(devices.map((d) => d.user_id)),
      }),
    );
    const targets = devices.filter((d) => recipients.has(d.user_id));
    if (targets.length === 0) return;

    const { title, body } = buildNotificationContent(
      args.message,
      args.contactName,
      DEFAULT_NOTIFICATION_LABELS,
    );

    await sendPushToSubscriptions(db, targets, {
      title,
      body,
      url: conversationHref(args.conversationId),
      tag: args.conversationId,
      conversationId: args.conversationId,
      timestamp: Date.now(),
      ...(typeof unreadChats === 'number' ? { badgeCount: unreadChats } : {}),
    });
  } catch (err) {
    console.error('[push] inbound push failed:', err instanceof Error ? err.message : err);
  }
}
