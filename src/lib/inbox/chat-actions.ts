// ============================================================
// Actions on one or many chats from the inbox list: the swipe buttons
// and the long-press selection bar (migration 066 for archive, pin and
// mute). Every call goes through the signed-in user's client, so RLS
// decides what they may change: agents can update chats, only the
// account owner can delete them.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js';

import type { ConversationStatus } from '@/types';

type Result = { ok: true } | { ok: false; error: string };

const fail = (error: { message: string } | null | undefined, fallback: string): Result => ({
  ok: false,
  error: error?.message || fallback,
});

export async function setArchived(db: SupabaseClient, ids: string[], archived: boolean): Promise<Result> {
  const { error } = await db
    .from('conversations')
    .update({ archived_at: archived ? new Date().toISOString() : null })
    .in('id', ids);
  return error ? fail(error, 'Could not archive') : { ok: true };
}

export async function markRead(db: SupabaseClient, ids: string[]): Promise<Result> {
  const { error } = await db.from('conversations').update({ unread_count: 0 }).in('id', ids);
  return error ? fail(error, 'Could not mark as read') : { ok: true };
}

export async function setStatus(
  db: SupabaseClient,
  ids: string[],
  status: ConversationStatus,
): Promise<Result> {
  const { error } = await db.from('conversations').update({ status }).in('id', ids);
  return error ? fail(error, 'Could not change the status') : { ok: true };
}

export async function assignTo(db: SupabaseClient, ids: string[], agentId: string | null): Promise<Result> {
  const { error } = await db.from('conversations').update({ assigned_agent_id: agentId }).in('id', ids);
  return error ? fail(error, 'Could not assign') : { ok: true };
}

export async function setSnooze(
  db: SupabaseClient,
  ids: string[],
  until: Date | null,
  userId: string | null,
): Promise<Result> {
  const { error } = await db
    .from('conversations')
    .update({
      snoozed_until: until ? until.toISOString() : null,
      snoozed_by: until ? userId : null,
    })
    .in('id', ids);
  return error ? fail(error, 'Could not snooze') : { ok: true };
}

export async function addTag(db: SupabaseClient, contactIds: string[], tagId: string): Promise<Result> {
  if (contactIds.length === 0) return { ok: true };
  const { error } = await db
    .from('contact_tags')
    .upsert(
      contactIds.map((contact_id) => ({ contact_id, tag_id: tagId })),
      { onConflict: 'contact_id,tag_id', ignoreDuplicates: true },
    );
  return error ? fail(error, 'Could not add the tag') : { ok: true };
}

/** Owner only (RLS). Returns the ids that were really deleted. */
export async function deleteChats(
  db: SupabaseClient,
  ids: string[],
): Promise<{ ok: true; deleted: string[] } | { ok: false; error: string }> {
  const { data, error } = await db.from('conversations').delete().in('id', ids).select('id');
  if (error) return { ok: false, error: error.message };
  const deleted = (data ?? []).map((r: { id: string }) => r.id);
  if (deleted.length === 0) return { ok: false, error: 'Only the account owner can delete chats.' };
  return { ok: true, deleted };
}

/** Pin (now) or unpin, for the signed-in teammate only. */
export async function setPinned(
  db: SupabaseClient,
  args: { ids: string[]; pinned: boolean; userId: string; accountId: string },
): Promise<Result> {
  return upsertPrefs(db, args, { pinned_at: args.pinned ? new Date().toISOString() : null });
}

/** Mute until a time ("infinity" = until unmuted), or unmute with null. */
export async function setMuted(
  db: SupabaseClient,
  args: { ids: string[]; until: string | null; userId: string; accountId: string },
): Promise<Result> {
  return upsertPrefs(db, args, { muted_until: args.until });
}

async function upsertPrefs(
  db: SupabaseClient,
  args: { ids: string[]; userId: string; accountId: string },
  patch: { pinned_at?: string | null; muted_until?: string | null },
): Promise<Result> {
  const now = new Date().toISOString();
  const { error } = await db.from('conversation_user_prefs').upsert(
    args.ids.map((conversation_id) => ({
      conversation_id,
      user_id: args.userId,
      account_id: args.accountId,
      ...patch,
      updated_at: now,
    })),
    { onConflict: 'conversation_id,user_id' },
  );
  return error ? fail(error, 'Could not save') : { ok: true };
}
