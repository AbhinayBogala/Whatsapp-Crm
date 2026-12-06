import { describe, expect, it } from 'vitest';

import { formatChatNumber, parseChatNumber, phoneSearchDigits } from './start-chat';

describe('parseChatNumber', () => {
  it('keeps a number typed with its country code', () => {
    expect(parseChatNumber('+91 94811 16746')).toBe('919481116746');
    expect(parseChatNumber('+1 (415) 555-1212')).toBe('14155551212');
    expect(parseChatNumber('919481116746')).toBe('919481116746');
  });

  it('assumes +91 for a 10-digit number', () => {
    expect(parseChatNumber('9481116746')).toBe('919481116746');
    expect(parseChatNumber('94811-16746')).toBe('919481116746');
  });

  it('drops a leading trunk 0', () => {
    expect(parseChatNumber('09481116746')).toBe('919481116746');
  });

  it('rejects text, short numbers and too-long numbers', () => {
    expect(parseChatNumber('abhinay')).toBeNull();
    expect(parseChatNumber('12345')).toBeNull();
    expect(parseChatNumber('+1234567890123456')).toBeNull();
    expect(parseChatNumber('')).toBeNull();
    expect(parseChatNumber(null)).toBeNull();
  });
});

describe('formatChatNumber', () => {
  it('spaces an Indian number the usual way', () => {
    expect(formatChatNumber('919481116746')).toBe('+91 94811 16746');
  });
  it('prefixes others with +', () => {
    expect(formatChatNumber('14155551212')).toBe('+14155551212');
  });
});

describe('phoneSearchDigits', () => {
  it('keeps only digits', () => {
    expect(phoneSearchDigits('+91 94811-16746')).toBe('919481116746');
    expect(phoneSearchDigits(null)).toBe('');
  });
});
