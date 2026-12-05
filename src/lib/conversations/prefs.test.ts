import { describe, expect, it } from 'vitest';
import type { Conversation } from '@/types';
import { MUTED_FOREVER, isArchived, isMuted, isPinned, muteUntil, sortPinnedFirst, type PrefsMap } from './prefs';

const NOW = new Date('2026-12-05T10:00:00Z');

function conv(id: string, patch: Partial<Conversation> = {}): Conversation {
  return {
    id,
    user_id: 'u',
    contact_id: `c-${id}`,
    status: 'open',
    unread_count: 0,
    created_at: NOW.toISOString(),
    updated_at: NOW.toISOString(),
    ...patch,
  };
}

describe('muteUntil / isMuted', () => {
  it('mutes for 8 hours, a week, or forever', () => {
    expect(new Date(muteUntil('8h', NOW)).getTime() - NOW.getTime()).toBe(8 * 3_600_000);
    expect(new Date(muteUntil('1w', NOW)).getTime() - NOW.getTime()).toBe(7 * 86_400_000);
    expect(muteUntil('always', NOW)).toBe(MUTED_FOREVER);
  });
  it('is muted only until the time passes', () => {
    const until = muteUntil('8h', NOW);
    expect(isMuted({ muted_until: until }, NOW.getTime())).toBe(true);
    expect(isMuted({ muted_until: until }, NOW.getTime() + 9 * 3_600_000)).toBe(false);
    expect(isMuted({ muted_until: MUTED_FOREVER }, NOW.getTime() + 1e12)).toBe(true);
    expect(isMuted({ muted_until: null })).toBe(false);
    expect(isMuted(undefined)).toBe(false);
  });
});

describe('pin and archive', () => {
  it('reads the flags', () => {
    expect(isPinned({ pinned_at: NOW.toISOString() })).toBe(true);
    expect(isPinned({ pinned_at: null })).toBe(false);
    expect(isArchived({ archived_at: NOW.toISOString() })).toBe(true);
    expect(isArchived({ archived_at: null })).toBe(false);
  });

  it('puts pinned chats first, newest pin on top, keeping the rest in order', () => {
    const list = [conv('a'), conv('b'), conv('c'), conv('d')];
    const prefs: PrefsMap = new Map([
      ['c', { pinned_at: '2026-12-01T00:00:00Z', muted_until: null }],
      ['d', { pinned_at: '2026-12-03T00:00:00Z', muted_until: null }],
      ['a', { pinned_at: null, muted_until: MUTED_FOREVER }],
    ]);
    expect(sortPinnedFirst(list, prefs).map((c) => c.id)).toEqual(['d', 'c', 'a', 'b']);
  });

  it('returns the same array when nothing is pinned', () => {
    const list = [conv('a')];
    expect(sortPinnedFirst(list, new Map())).toBe(list);
  });
});
