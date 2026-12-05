// Validation for browser push subscriptions sent to /api/push/subscribe.
// Pure, so it is unit-tested without a server.

export interface ParsedSubscription {
  endpoint: string;
  p256dh: string;
  auth: string;
}

/**
 * Push services the server is allowed to send to. The endpoint comes
 * from the browser, so without this list a signed-in user could point
 * the server's outgoing requests at any URL (an internal service, say).
 * Covers Chrome/Edge/Android (FCM), Firefox, Safari/iOS and Windows.
 */
const ALLOWED_PUSH_HOSTS = [
  'fcm.googleapis.com',
  'android.googleapis.com',
  'updates.push.services.mozilla.com',
  'push.services.mozilla.com',
  'web.push.apple.com',
  'notify.windows.com',
];

export function isAllowedPushEndpoint(endpoint: string): boolean {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:') return false;
  if (url.username || url.password || url.port) return false;
  const host = url.hostname.toLowerCase();
  return ALLOWED_PUSH_HOSTS.some((allowed) => host === allowed || host.endsWith(`.${allowed}`));
}

const KEY_RE = /^[A-Za-z0-9_-]+={0,2}$/;

/** Parse `PushSubscription.toJSON()` output; null when it isn't valid. */
export function parseSubscription(raw: unknown): ParsedSubscription | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } };
  const endpoint = typeof obj.endpoint === 'string' ? obj.endpoint.trim() : '';
  const p256dh = typeof obj.keys?.p256dh === 'string' ? obj.keys.p256dh.trim() : '';
  const auth = typeof obj.keys?.auth === 'string' ? obj.keys.auth.trim() : '';
  if (!endpoint || endpoint.length > 2048 || !isAllowedPushEndpoint(endpoint)) return null;
  if (!p256dh || p256dh.length > 200 || !KEY_RE.test(p256dh)) return null;
  if (!auth || auth.length > 100 || !KEY_RE.test(auth)) return null;
  return { endpoint, p256dh, auth };
}
