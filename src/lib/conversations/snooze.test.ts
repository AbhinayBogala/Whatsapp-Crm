import { describe, expect, it } from 'vitest';
import { isSnoozed, snoozePresetUntil, validateSnoozeUntil } from './snooze';

// Wednesday 14 Oct 2026, 15:30 local time.
const NOW = new Date(2026, 9, 14, 15, 30);

describe('snoozePresetUntil', () => {
  it('adds hours for the short presets', () => {
    expect(snoozePresetUntil('1h', NOW).getTime() - NOW.getTime()).toBe(3_600_000);
    expect(snoozePresetUntil('3h', NOW).getTime() - NOW.getTime()).toBe(3 * 3_600_000);
  });

  it('wakes tomorrow at 9am', () => {
    const d = snoozePresetUntil('tomorrow', NOW);
    expect([d.getDate(), d.getHours(), d.getMinutes()]).toEqual([15, 9, 0]);
  });

  it('wakes next Monday at 9am', () => {
    const d = snoozePresetUntil('next_week', NOW);
    expect([d.getDay(), d.getDate(), d.getHours()]).toEqual([1, 19, 9]);
  });

  it('goes a full week ahead on a Monday', () => {
    const monday = new Date(2026, 9, 19, 8, 0);
    const d = snoozePresetUntil('next_week', monday);
    expect([d.getDay(), d.getDate()]).toEqual([1, 26]);
  });
});

describe('validateSnoozeUntil', () => {
  it('accepts a future time within a year', () => {
    expect(validateSnoozeUntil(new Date(NOW.getTime() + 3_600_000), NOW)).toBeNull();
  });
  it('rejects past, invalid and too-far times', () => {
    expect(validateSnoozeUntil(new Date(NOW.getTime() - 1), NOW)).not.toBeNull();
    expect(validateSnoozeUntil(new Date('nope'), NOW)).not.toBeNull();
    expect(validateSnoozeUntil(new Date(NOW.getTime() + 400 * 86_400_000), NOW)).not.toBeNull();
  });
});

describe('isSnoozed', () => {
  it('is true only before the snooze ends', () => {
    const until = new Date(NOW.getTime() + 1000).toISOString();
    expect(isSnoozed({ snoozed_until: until }, NOW.getTime())).toBe(true);
    expect(isSnoozed({ snoozed_until: until }, NOW.getTime() + 2000)).toBe(false);
    expect(isSnoozed({ snoozed_until: null }, NOW.getTime())).toBe(false);
  });
});
