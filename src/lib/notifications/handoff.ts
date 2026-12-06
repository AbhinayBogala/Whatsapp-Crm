// ============================================================
// Alert the team when the AI agent or a flow hands a chat to a person.
//
// Who hears about it (pickHandoffRecipients):
//   - assigned: that agent, plus the owner and admins;
//   - nobody assigned: every owner, admin and agent, so someone picks
//     it up. Viewers can't reply, so they are never alerted.
// Mutes don't apply: a customer is waiting for a person.
//
// Each recipient gets an entry in Notifications (type 'handoff',
// migration 075) and a push to their phones and computers. Best-effort
// and never throws — a failed alert must not break the handoff itself.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js';

import { sendPushToUsers } from '@/lib/push/inbound';

export interface HandoffMember {
  user_id: string;
  account_role?: string | null;
}

/** Who to alert. Pure, so it can be tested. */
export function pickHandoffRecipients(
  members: readonly HandoffMember[],
  assignedTo: string | null | undefined,
): string[] {
  const roleOf = new Map(members.map((m) => [m.user_id, m.account_role ?? '']));
  const managers = members
    .filter((m) => m.account_role === 'owner' || m.account_role === 'admin')
    .map((m) => m.user_id);
  if (assignedTo && roleOf.has(assignedTo)) {
    return [...new Set([assignedTo, ...managers])];
  }
  return members
    .filter((m) => m.account_role === 'owner' || m.account_role === 'admin' || m.account_role === 'agent')
    .map((m) => m.user_id);
}

const MAX_DETAIL = 160;

export async function notifyHandoff(
  db: SupabaseClient,
  args: {
    accountId: string;
    conversationId: string;
    /** Who handed it over, for the wording. */
    source: 'ai' | 'flow';
    /** Extra context: the AI's summary or the flow step's note. */
    detail?: string | null;
  },
): Promise<void> {
  try {
    const [{ data: conv }, { data: members }] = await Promise.all([
      db
        .from('conversations')
        .select('assigned_agent_id, contact_id, contact:contacts(name, phone)')
        .eq('id', args.conversationId)
        .eq('account_id', args.accountId)
        .maybeSingle(),
      db.from('profiles').select('user_id, account_role').eq('account_id', args.accountId),
    ]);
    if (!conv) return;

    const row = conv as {
      assigned_agent_id?: string | null;
      contact_id?: string | null;
      contact?: { name?: string | null; phone?: string | null } | null;
    };
    const recipients = pickHandoffRecipients((members ?? []) as HandoffMember[], row.assigned_agent_id);
    if (recipients.length === 0) return;

    const phone = row.contact?.phone?.trim();
    const who =
      row.contact?.name?.trim() ||
      (phone ? (phone.startsWith('+') ? phone : `+${phone}`) : 'A customer');
    const title = `${who} needs a person`;
    const by = args.source === 'ai' ? 'The AI agent' : 'A flow';
    const detail = (args.detail ?? '').replace(/\s+/g, ' ').trim();
    const body = detail
      ? `${by} handed this chat over. ${detail.length > MAX_DETAIL ? `${detail.slice(0, MAX_DETAIL - 1)}…` : detail}`
      : `${by} handed this chat over. Reply now.`;

    const { error } = await db.from('notifications').insert(
      recipients.map((userId) => ({
        account_id: args.accountId,
        user_id: userId,
        type: 'handoff',
        conversation_id: args.conversationId,
        contact_id: row.contact_id ?? null,
        actor_user_id: null,
        title,
        body,
      })),
    );
    // Most likely migration 075 isn't applied yet; the push still goes.
    if (error) console.warn('[handoff] notification not saved:', error.message);

    await sendPushToUsers(db, {
      accountId: args.accountId,
      userIds: recipients,
      payload: {
        title,
        body,
        url: `/inbox?c=${args.conversationId}`,
        // Its own tag, so a following customer message doesn't replace it.
        tag: `handoff-${args.conversationId}`,
        conversationId: args.conversationId,
        timestamp: Date.now(),
      },
    });
  } catch (err) {
    console.error('[handoff] alert failed:', err instanceof Error ? err.message : err);
  }
}
