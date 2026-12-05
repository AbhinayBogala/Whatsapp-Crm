import { describe, expect, it } from 'vitest';
import {
  LINK_CODE_LENGTH,
  buildLinkMessage,
  conversionRate,
  extractLinkRef,
  generateLinkCode,
  matchLinkByMessage,
  isValidLinkCode,
  normalizeLinkPhone,
  shortLinkUrl,
  waMeUrl,
} from './link';

describe('generateLinkCode', () => {
  it('makes valid codes without look-alike characters', () => {
    for (let i = 0; i < 50; i++) {
      const code = generateLinkCode();
      expect(code).toHaveLength(LINK_CODE_LENGTH);
      expect(isValidLinkCode(code)).toBe(true);
      expect(code).not.toMatch(/[0O1lI]/);
    }
  });
});

describe('isValidLinkCode', () => {
  it('accepts 4-16 letters and digits only', () => {
    expect(isValidLinkCode('abcD')).toBe(true);
    expect(isValidLinkCode('abc')).toBe(false);
    expect(isValidLinkCode('ab-cd')).toBe(false);
    expect(isValidLinkCode('a'.repeat(17))).toBe(false);
  });
});

describe('normalizeLinkPhone', () => {
  it('keeps digits and checks the length', () => {
    expect(normalizeLinkPhone('+91 98765-43210')).toBe('919876543210');
    expect(normalizeLinkPhone('123')).toBeNull();
    expect(normalizeLinkPhone('')).toBeNull();
  });
});

describe('link message', () => {
  it('pre-fills only the message, no ref tag', () => {
    expect(buildLinkMessage('  Hi there ')).toBe('Hi there');
    expect(buildLinkMessage('')).toBe('');
  });
  it('matches the link whose message was sent', () => {
    const links = [
      { code: 'a', message: '' },
      { code: 'b', message: 'Hi, I want the  offer' },
    ];
    expect(matchLinkByMessage(links, 'hi, i want the offer\n')?.code).toBe('b');
    expect(matchLinkByMessage(links, 'hello')).toBeNull();
    expect(matchLinkByMessage(links, '   ')).toBeNull();
  });
  it('still reads refs from older links', () => {
    expect(extractLinkRef('Hi there\n\n(ref: Ab3xYz9)')).toBe('Ab3xYz9');
  });
  it('returns null without a ref', () => {
    expect(extractLinkRef('hello')).toBeNull();
    expect(extractLinkRef(null)).toBeNull();
  });
});

describe('urls and stats', () => {
  it('builds wa.me and short links', () => {
    expect(waMeUrl('919876543210', 'Hi & bye')).toBe('https://wa.me/919876543210?text=Hi%20%26%20bye');
    expect(waMeUrl('919876543210', '')).toBe('https://wa.me/919876543210');
    expect(shortLinkUrl('https://x.app/', 'abcd')).toBe('https://x.app/w/abcd');
  });
  it('computes the chat rate', () => {
    expect(conversionRate(0, 0)).toBeNull();
    expect(conversionRate(3, 1)).toBe(33);
    expect(conversionRate(2, 5)).toBe(100);
  });
});
