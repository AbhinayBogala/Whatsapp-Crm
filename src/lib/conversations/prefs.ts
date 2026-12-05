// ============================================================
// Archive, pin and mute (migration 066). Pure helpers shared by the
// inbox list, the swipe / selection actions and notifications.
//
// Archive is shared by the whole team (conversations.archived_at).
// Pin and mute are each teammate's own (conversation_user_prefs).
// ============================================================

import type { Conversation, ConversationUserPrefs } from '@/types';

export const MUTE_OPTIONS = ['8h', '1w', 'always'] as const;
export type MuteOption = (typeof MUTE_OPTIONS)[number];

/** Postgres' "forever" timestamp, as PostgREST returns it. */
export const MUTED_FOREVER = 'infinity';

/** When a mute ends, as stored in muted_until. */
export function muteUntil(option: MuteOption, now: Date = new Date()): string {
  switch (option) {
    case '8h':
      return new Date(now.getTime() + 8 * 60 * 60 * 1000).toISOString();
    case '1w':
      return new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000).toISOString();
    case 'always':
      return MUTED_FOREVER;
  }
}

export type PrefsMap = Map<string, Pick<ConversationUserPrefs, 'pinned_at' | 'muted_until'>>;

export function isMuted(
  prefs: Pick<ConversationUserPrefs, 'muted_until'> | null | undefined,
  now: number = Date.now(),
): boolean {
  const until = prefs?.muted_until;
  if (!until) return false;
  if (until === MUTED_FOREVER) return true;
  const t = new Date(until).getTime();
  return Number.isFinite(t) && t > now;
}

export function isPinned(prefs: Pick<ConversationUserPrefs, 'pinned_at'> | null | undefined): boolean {
  return !!prefs?.pinned_at;
}

export function isArchived(c: Pick<Conversation, 'archived_at'>): boolean {
  return !!c.archived_at;
}

/**
 * Pinned chats first (most recently pinned on top), the rest keep their
 * order. Returns the same array when nothing is pinned.
 */
export function sortPinnedFirst(conversations: Conversation[], prefs: PrefsMap): Conversation[] {
  const pinned = conversations.filter((c) => isPinned(prefs.get(c.id)));
  if (pinned.length === 0) return conversations;
  pinned.sort((a, b) =>
    (prefs.get(b.id)?.pinned_at ?? '').localeCompare(prefs.get(a.id)?.pinned_at ?? ''),
  );
  return [...pinned, ...conversations.filter((c) => !isPinned(prefs.get(c.id)))];
}
