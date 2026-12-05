import { describe, expect, it } from 'vitest';

import { validateScheduleTime } from './broadcast-schedule-time';

const now = new Date('2026-12-07T10:00:00Z');
const plus = (ms: number) => new Date(now.getTime() + ms);
const MIN = 60 * 1000;
const DAY = 24 * 60 * MIN;

describe('validateScheduleTime', () => {
  it('accepts a time comfortably in the future', () => {
    expect(validateScheduleTime(plus(2 * 60 * MIN), now)).toBe('ok');
  });
  it('accepts exactly 5 minutes ahead', () => {
    expect(validateScheduleTime(plus(5 * MIN), now)).toBe('ok');
  });
  it('rejects the past and the next few minutes', () => {
    expect(validateScheduleTime(plus(-MIN), now)).toBe('too_soon');
    expect(validateScheduleTime(plus(2 * MIN), now)).toBe('too_soon');
  });
  it('rejects more than 60 days ahead', () => {
    expect(validateScheduleTime(plus(61 * DAY), now)).toBe('too_far');
  });
  it('rejects an invalid date', () => {
    expect(validateScheduleTime(new Date('nope'), now)).toBe('invalid');
  });
});
