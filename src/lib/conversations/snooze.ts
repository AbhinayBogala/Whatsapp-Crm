// ============================================================
// Snooze a conversation until a time (migration 065).
//
// A snoozed chat is hidden from every inbox filter except "Snoozed".
// It comes back when the time is up, or as soon as the customer
// writes again. When the time is up, the cron job also clears the
// snooze and notifies whoever snoozed it.
// ============================================================

import type { Conversation } from '@/types';

export const SNOOZE_PRESETS = ['1h', '3h', 'tomorrow', 'next_week'] as const;
export type SnoozePreset = (typeof SNOOZE_PRESETS)[number];

/** Morning hour that "tomorrow" / "next week" snoozes wake at, local time. */
export const SNOOZE_MORNING_HOUR = 9;

/** When a preset ends, in the browser's local time. */
export function snoozePresetUntil(preset: SnoozePreset, now: Date = new Date()): Date {
  const d = new Date(now.getTime());
  switch (preset) {
    case '1h':
      return new Date(now.getTime() + 60 * 60 * 1000);
    case '3h':
      return new Date(now.getTime() + 3 * 60 * 60 * 1000);
    case 'tomorrow':
      d.setDate(d.getDate() + 1);
      d.setHours(SNOOZE_MORNING_HOUR, 0, 0, 0);
      return d;
    case 'next_week': {
      // Next Monday morning (a full week ahead when today is Monday).
      const daysToMonday = ((8 - d.getDay()) % 7) || 7;
      d.setDate(d.getDate() + daysToMonday);
      d.setHours(SNOOZE_MORNING_HOUR, 0, 0, 0);
      return d;
    }
  }
}

/** Snoozes must end in the future and within a year. */
export function validateSnoozeUntil(until: Date, now: Date = new Date()): string | null {
  if (Number.isNaN(until.getTime())) return 'Pick a valid date and time.';
  if (until.getTime() <= now.getTime() + 60 * 1000) return 'Pick a time in the future.';
  if (until.getTime() > now.getTime() + 366 * 24 * 60 * 60 * 1000) {
    return 'Snooze for at most a year.';
  }
  return null;
}

/** Still hidden at `now`? */
export function isSnoozed(
  c: Pick<Conversation, 'snoozed_until'>,
  now: number = Date.now(),
): boolean {
  return !!c.snoozed_until && new Date(c.snoozed_until).getTime() > now;
}
