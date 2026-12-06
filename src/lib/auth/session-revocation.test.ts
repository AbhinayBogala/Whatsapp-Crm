import { describe, expect, it } from 'vitest';

import { isSessionRevoked, tokenIssuedAt } from './session-revocation';

function token(payload: object): string {
  const b64 = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `header.${b64}.sig`;
}

describe('tokenIssuedAt', () => {
  it('reads iat from a JWT', () => {
    expect(tokenIssuedAt(token({ iat: 1_700_000_000, sub: 'u' }))).toBe(1_700_000_000);
  });

  it('returns null for missing or malformed tokens', () => {
    expect(tokenIssuedAt(null)).toBeNull();
    expect(tokenIssuedAt('nope')).toBeNull();
    expect(tokenIssuedAt('a.!!!.c')).toBeNull();
    expect(tokenIssuedAt(token({ sub: 'u' }))).toBeNull();
  });
});

describe('isSessionRevoked', () => {
  const iat = 1_700_000_000;

  it('signs out a session issued before the revocation', () => {
    expect(isSessionRevoked(new Date((iat + 60) * 1000).toISOString(), iat)).toBe(true);
  });

  it('keeps a session that signed in after the revocation', () => {
    expect(isSessionRevoked(new Date((iat - 60) * 1000).toISOString(), iat)).toBe(false);
  });

  it('does nothing without a revocation or a token', () => {
    expect(isSessionRevoked(null, iat)).toBe(false);
    expect(isSessionRevoked(new Date().toISOString(), null)).toBe(false);
    expect(isSessionRevoked('not a date', iat)).toBe(false);
  });
});
