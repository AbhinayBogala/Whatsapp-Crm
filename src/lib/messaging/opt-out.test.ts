import { describe, expect, it } from 'vitest';

import { classifyOptKeyword, isOptedOut } from './opt-out';

describe('classifyOptKeyword', () => {
  it.each(['STOP', 'stop', ' Stop ', 'STOP!', 'Stop.', 'stop all', 'STOPALL', 'Unsubscribe', 'opt-out', 'opt out', 'OPTOUT', 'stop 🙏'])(
    'treats %j as opt-out',
    (text) => {
      expect(classifyOptKeyword(text)).toBe('opt_out');
    },
  );

  it.each(['START', 'start', 'Subscribe', 'unstop', 'opt-in', 'OPT IN'])(
    'treats %j as opt-in',
    (text) => {
      expect(classifyOptKeyword(text)).toBe('opt_in');
    },
  );

  it.each([
    'please stop calling me',
    "don't stop",
    'stop it now',
    'cancel',
    'end',
    'how do I unsubscribe?',
    'starting tomorrow',
    '',
    null,
    undefined,
  ])('ignores ordinary message %j', (text) => {
    expect(classifyOptKeyword(text)).toBeNull();
  });

  it('ignores long messages without scanning them', () => {
    expect(classifyOptKeyword('STOP'.padEnd(60, ' x'))).toBeNull();
  });
});

describe('isOptedOut', () => {
  it('reads opted_out_at', () => {
    expect(isOptedOut({ opted_out_at: '2026-12-01T00:00:00Z' })).toBe(true);
    expect(isOptedOut({ opted_out_at: null })).toBe(false);
    expect(isOptedOut({})).toBe(false);
    expect(isOptedOut(null)).toBe(false);
  });
});
