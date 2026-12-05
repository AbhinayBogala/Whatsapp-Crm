import { describe, expect, it } from 'vitest';

import { sendLaterPresetAt, validateSendLaterAt } from './send-later';

const now = new Date('2026-12-05T10:30:20Z');

describe('send later', () => {
  it('accepts times from just over a minute to 24 hours ahead', () => {
    expect(validateSendLaterAt(new Date('2026-12-05T10:32:00Z'), now)).toBeNull();
    expect(validateSendLaterAt(new Date('2026-12-06T10:30:20Z'), now)).toBeNull();
  });
  it('rejects past, too-soon, too-far and invalid times', () => {
    expect(validateSendLaterAt(new Date('2026-12-05T10:00:00Z'), now)).toBe('past');
    expect(validateSendLaterAt(new Date('2026-12-05T10:31:00Z'), now)).toBe('past');
    expect(validateSendLaterAt(new Date('2026-12-06T10:31:00Z'), now)).toBe('tooFar');
    expect(validateSendLaterAt(new Date('nope'), now)).toBe('invalid');
  });
  it('presets stay within the 24-hour cap', () => {
    expect(sendLaterPresetAt('1h', now).toISOString()).toBe('2026-12-05T11:30:00.000Z');
    expect(validateSendLaterAt(sendLaterPresetAt('24h', now), now)).toBeNull();
  });
});
