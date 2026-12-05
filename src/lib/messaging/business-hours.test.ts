import { describe, expect, it } from 'vitest';

import {
  DEFAULT_WEEKLY_HOURS,
  awayMessageCooldownOver,
  isValidTimeZone,
  isWithinBusinessHours,
  localDayAndMinutes,
  parseWeeklyHours,
  type WeeklyHours,
} from './business-hours';

// 2026-12-07 is a Monday.
const at = (iso: string) => new Date(iso);

describe('localDayAndMinutes', () => {
  it('converts to the account time zone', () => {
    // 04:00 UTC Monday = 09:30 Monday in Kolkata (UTC+5:30).
    expect(localDayAndMinutes(at('2026-12-07T04:00:00Z'), 'Asia/Kolkata')).toEqual({
      day: 'mon',
      minutes: 9 * 60 + 30,
    });
    // 02:00 UTC Monday = Sunday 21:00 in New York (UTC-5 in December).
    expect(localDayAndMinutes(at('2026-12-07T02:00:00Z'), 'America/New_York')).toEqual({
      day: 'sun',
      minutes: 21 * 60,
    });
  });

  it('falls back to UTC for an unknown zone', () => {
    expect(localDayAndMinutes(at('2026-12-07T10:15:00Z'), 'Not/AZone')).toEqual({
      day: 'mon',
      minutes: 10 * 60 + 15,
    });
  });
});

describe('isWithinBusinessHours', () => {
  const tz = 'UTC';

  it('is open inside a same-day shift and closed outside it', () => {
    expect(isWithinBusinessHours(DEFAULT_WEEKLY_HOURS, tz, at('2026-12-07T09:00:00Z'))).toBe(true);
    expect(isWithinBusinessHours(DEFAULT_WEEKLY_HOURS, tz, at('2026-12-07T17:59:00Z'))).toBe(true);
    expect(isWithinBusinessHours(DEFAULT_WEEKLY_HOURS, tz, at('2026-12-07T18:00:00Z'))).toBe(false);
    expect(isWithinBusinessHours(DEFAULT_WEEKLY_HOURS, tz, at('2026-12-07T08:59:00Z'))).toBe(false);
  });

  it('is closed on a day that is switched off', () => {
    // 2026-12-12 is a Saturday.
    expect(isWithinBusinessHours(DEFAULT_WEEKLY_HOURS, tz, at('2026-12-12T11:00:00Z'))).toBe(false);
  });

  it('handles a shift that runs past midnight', () => {
    const night: WeeklyHours = {
      ...DEFAULT_WEEKLY_HOURS,
      mon: { enabled: true, open: '20:00', close: '02:00' },
      tue: { enabled: false, open: '09:00', close: '18:00' },
    };
    expect(isWithinBusinessHours(night, tz, at('2026-12-07T21:00:00Z'))).toBe(true); // Mon 21:00
    expect(isWithinBusinessHours(night, tz, at('2026-12-08T01:30:00Z'))).toBe(true); // Tue 01:30
    expect(isWithinBusinessHours(night, tz, at('2026-12-08T02:00:00Z'))).toBe(false); // Tue 02:00
    expect(isWithinBusinessHours(night, tz, at('2026-12-07T19:00:00Z'))).toBe(false); // Mon 19:00
  });

  it('treats equal open and close as open all day', () => {
    const allDay: WeeklyHours = {
      ...DEFAULT_WEEKLY_HOURS,
      mon: { enabled: true, open: '00:00', close: '00:00' },
    };
    expect(isWithinBusinessHours(allDay, tz, at('2026-12-07T23:59:00Z'))).toBe(true);
  });

  it('uses the account time zone, not UTC', () => {
    // 13:00 UTC Monday = 18:30 in Kolkata: just after closing.
    expect(
      isWithinBusinessHours(DEFAULT_WEEKLY_HOURS, 'Asia/Kolkata', at('2026-12-07T13:00:00Z')),
    ).toBe(false);
    // 12:00 UTC Monday = 17:30 in Kolkata: still open.
    expect(
      isWithinBusinessHours(DEFAULT_WEEKLY_HOURS, 'Asia/Kolkata', at('2026-12-07T12:00:00Z')),
    ).toBe(true);
  });
});

describe('parseWeeklyHours', () => {
  it('falls back to defaults for missing or malformed days', () => {
    const parsed = parseWeeklyHours({
      mon: { enabled: false, open: '07:00', close: '15:00' },
      tue: { enabled: 'yes', open: '25:00', close: 'soon' },
    });
    expect(parsed.mon).toEqual({ enabled: false, open: '07:00', close: '15:00' });
    expect(parsed.tue).toEqual(DEFAULT_WEEKLY_HOURS.tue);
    expect(parsed.sun).toEqual(DEFAULT_WEEKLY_HOURS.sun);
    expect(parseWeeklyHours(null)).toEqual(DEFAULT_WEEKLY_HOURS);
  });
});

describe('isValidTimeZone', () => {
  it('accepts IANA zones and rejects junk', () => {
    expect(isValidTimeZone('Asia/Kolkata')).toBe(true);
    expect(isValidTimeZone('UTC')).toBe(true);
    expect(isValidTimeZone('Mars/Olympus')).toBe(false);
    expect(isValidTimeZone('')).toBe(false);
    expect(isValidTimeZone(42)).toBe(false);
  });
});

describe('awayMessageCooldownOver', () => {
  const now = at('2026-12-07T20:00:00Z');
  it('allows the first away message', () => {
    expect(awayMessageCooldownOver(null, now)).toBe(true);
  });
  it('blocks a second one within 12 hours', () => {
    expect(awayMessageCooldownOver('2026-12-07T10:00:00Z', now)).toBe(false);
  });
  it('allows another after 12 hours', () => {
    expect(awayMessageCooldownOver('2026-12-07T08:00:00Z', now)).toBe(true);
  });
});
