import { describe, expect, it } from 'vitest';

import { isAllowedPushEndpoint, parseSubscription } from './subscription';

const KEY = 'B' + 'A'.repeat(86); // 87 base64url chars ≈ 65-byte p256dh
const AUTH = 'abcdefghijklmnopqrstuv'; // 16-byte auth secret

describe('isAllowedPushEndpoint', () => {
  it.each([
    'https://fcm.googleapis.com/fcm/send/abc',
    'https://updates.push.services.mozilla.com/wpush/v2/abc',
    'https://web.push.apple.com/QAbc',
    'https://wns2-db5p.notify.windows.com/w/?token=abc',
  ])('allows %s', (url) => {
    expect(isAllowedPushEndpoint(url)).toBe(true);
  });

  it.each([
    'http://fcm.googleapis.com/fcm/send/abc',
    'https://fcm.googleapis.com:8443/fcm/send/abc',
    'https://user:pass@fcm.googleapis.com/x',
    'https://evil.com/fcm.googleapis.com',
    'https://fcm.googleapis.com.evil.com/x',
    'https://localhost/x',
    'https://169.254.169.254/latest',
    'not a url',
  ])('rejects %s', (url) => {
    expect(isAllowedPushEndpoint(url)).toBe(false);
  });
});

describe('parseSubscription', () => {
  const good = {
    endpoint: 'https://fcm.googleapis.com/fcm/send/abc',
    keys: { p256dh: KEY, auth: AUTH },
  };

  it('accepts a valid subscription', () => {
    const parsed = parseSubscription(good);
    expect(parsed).not.toBeNull();
    expect(parsed?.endpoint).toBe(good.endpoint);
  });

  it('rejects a disallowed endpoint', () => {
    expect(parseSubscription({ ...good, endpoint: 'https://evil.com/x' })).toBeNull();
  });

  it('rejects missing or malformed keys', () => {
    expect(parseSubscription({ endpoint: good.endpoint })).toBeNull();
    expect(parseSubscription({ ...good, keys: { p256dh: 'not base64!', auth: AUTH } })).toBeNull();
    expect(parseSubscription({ ...good, keys: { p256dh: KEY, auth: '' } })).toBeNull();
  });

  it('rejects non-objects', () => {
    expect(parseSubscription(null)).toBeNull();
    expect(parseSubscription('x')).toBeNull();
  });
});
