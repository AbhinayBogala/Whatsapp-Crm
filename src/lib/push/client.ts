// Browser-side helpers for PWA push notifications. Every function is
// safe to call during SSR (it just reports "unsupported").

/** Set on this device while push is on, so the in-tab alerts stand down. */
export const PUSH_ENABLED_STORAGE_KEY = 'devilx:push-enabled';
export const PUSH_CHANGE_EVENT = 'devilx:push-change';

export type PushSupport =
  | 'supported'
  /** iPhone/iPad in Safari: push only works once installed to the home screen. */
  | 'ios-needs-install'
  | 'unsupported';

export function isIos(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent;
  // iPadOS 13+ reports itself as a Mac; touch support gives it away.
  return /iPad|iPhone|iPod/.test(ua) || (ua.includes('Macintosh') && navigator.maxTouchPoints > 1);
}

export function isAndroid(): boolean {
  return typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent);
}

/** Running as an installed app rather than in a browser tab. */
export function isStandalone(): boolean {
  if (typeof window === 'undefined') return false;
  const nav = navigator as Navigator & { standalone?: boolean };
  return (
    window.matchMedia?.('(display-mode: standalone)').matches === true ||
    window.matchMedia?.('(display-mode: fullscreen)').matches === true ||
    nav.standalone === true
  );
}

export function getPushSupport(): PushSupport {
  if (typeof window === 'undefined') return 'unsupported';
  const hasApis =
    'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  if (hasApis) return 'supported';
  if (isIos() && !isStandalone()) return 'ios-needs-install';
  return 'unsupported';
}

export function vapidPublicKey(): string | null {
  return process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY || null;
}

/** VAPID keys are URL-safe base64; PushManager wants raw bytes. */
export function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

function setPushFlag(on: boolean): void {
  try {
    if (on) localStorage.setItem(PUSH_ENABLED_STORAGE_KEY, '1');
    else localStorage.removeItem(PUSH_ENABLED_STORAGE_KEY);
    window.dispatchEvent(new Event(PUSH_CHANGE_EVENT));
  } catch {
    // Private mode etc. — the flag is only an optimisation.
  }
}

/** Set when the user switched notifications off themselves: never auto-enable then. */
const PUSH_OFF_KEY = 'devilx:push-off';

function setUserTurnedOff(off: boolean): void {
  try {
    if (off) localStorage.setItem(PUSH_OFF_KEY, '1');
    else localStorage.removeItem(PUSH_OFF_KEY);
  } catch {
    // ignore
  }
}

function userTurnedOff(): boolean {
  try {
    return localStorage.getItem(PUSH_OFF_KEY) === '1';
  } catch {
    return false;
  }
}

/**
 * Notifications on by default in the installed app. Called once a
 * signed-in page loads:
 *   - permission already granted (e.g. allowed in the browser before
 *     installing) → subscribe silently;
 *   - not asked yet → ask at the user's first tap or click. Browsers,
 *     and iPhones especially, only show the Allow prompt after a tap.
 * Skipped outside the installed app, when the user turned notifications
 * off themselves, or when they blocked them. Returns a cleanup.
 */
export function autoEnablePushInApp(): () => void {
  const noop = () => {};
  if (typeof window === 'undefined' || !isStandalone()) return noop;
  if (getPushSupport() !== 'supported' || !vapidPublicKey() || userTurnedOff()) return noop;
  if (Notification.permission === 'denied') return noop;

  if (Notification.permission === 'granted') {
    void (async () => {
      const sub = await getCurrentPushSubscription().catch(() => null);
      if (sub && isPushEnabledOnDevice()) return;
      await enablePush().catch(() => undefined);
    })();
    return noop;
  }

  const onFirstTap = () => {
    window.removeEventListener('click', onFirstTap, true);
    // Called straight from the tap, so the Allow prompt may show.
    void enablePush().catch(() => undefined);
  };
  window.addEventListener('click', onFirstTap, true);
  return () => window.removeEventListener('click', onFirstTap, true);
}

export function isPushEnabledOnDevice(): boolean {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem(PUSH_ENABLED_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

async function registration(): Promise<ServiceWorkerRegistration> {
  const existing = await navigator.serviceWorker.getRegistration('/');
  if (existing) return existing;
  await navigator.serviceWorker.register('/sw.js', { scope: '/', updateViaCache: 'none' });
  return navigator.serviceWorker.ready;
}

export async function getCurrentPushSubscription(): Promise<PushSubscription | null> {
  if (getPushSupport() !== 'supported') return null;
  const reg = await navigator.serviceWorker.getRegistration('/');
  return (await reg?.pushManager.getSubscription()) ?? null;
}

export type EnablePushResult = 'enabled' | 'denied' | 'unsupported' | 'not-configured';

/**
 * Ask for permission, subscribe this device and save it on the server.
 * Must be called from a click: browsers block permission prompts that
 * aren't triggered by the user.
 */
export async function enablePush(): Promise<EnablePushResult> {
  if (getPushSupport() !== 'supported') return 'unsupported';
  const key = vapidPublicKey();
  if (!key) return 'not-configured';

  const permission = await Notification.requestPermission();
  if (permission !== 'granted') return 'denied';

  const reg = await registration();
  const sub = await currentOrNewSubscription(reg, key);
  await saveSubscription(sub);
  setUserTurnedOff(false);
  setPushFlag(true);
  return 'enabled';
}

/** The endpoint this device last saved on the server. */
const SAVED_ENDPOINT_KEY = 'devilx:push-endpoint';

function savedEndpoint(): string | null {
  try {
    return localStorage.getItem(SAVED_ENDPOINT_KEY);
  } catch {
    return null;
  }
}

/** Same bytes as the VAPID key, so the subscription still works. */
function sameKey(sub: PushSubscription, key: string): boolean {
  const current = sub.options?.applicationServerKey;
  if (!current) return true; // Older browsers don't report it.
  const a = new Uint8Array(current);
  const b = urlBase64ToUint8Array(key);
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

/**
 * This device's subscription, made fresh if there is none or it was made
 * with an old server key (pushes to it would be refused).
 */
async function currentOrNewSubscription(
  reg: ServiceWorkerRegistration,
  key: string,
): Promise<PushSubscription> {
  let sub = await reg.pushManager.getSubscription();
  if (sub && !sameKey(sub, key)) {
    await sub.unsubscribe().catch(() => false);
    sub = null;
  }
  return (
    sub ??
    reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(key),
    })
  );
}

/** Save the subscription, replacing the one this device saved before. */
async function saveSubscription(sub: PushSubscription): Promise<void> {
  const previous = savedEndpoint();
  const res = await fetch('/api/push/subscribe', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      subscription: sub.toJSON(),
      replaces: previous && previous !== sub.endpoint ? previous : undefined,
    }),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error((data as { error?: string }).error || `HTTP ${res.status}`);
  }
  try {
    localStorage.setItem(SAVED_ENDPOINT_KEY, sub.endpoint);
  } catch {
    // ignore
  }
}

/**
 * On each app start, for a device that turned notifications on: make
 * sure it still has a working subscription and the server has it.
 * Phones replace or drop subscriptions without telling the page; this
 * puts the device back on the list. Quiet and best-effort.
 */
export async function syncPushSubscription(): Promise<void> {
  try {
    if (!isPushEnabledOnDevice() || getPushSupport() !== 'supported') return;
    const key = vapidPublicKey();
    if (!key) return;
    if (Notification.permission !== 'granted') {
      // Notifications were switched off in the phone's settings.
      setPushFlag(false);
      return;
    }
    const reg = await navigator.serviceWorker.ready;
    const sub = await currentOrNewSubscription(reg, key);
    await saveSubscription(sub);
  } catch (err) {
    console.warn('[push] could not refresh subscription:', err instanceof Error ? err.message : err);
  }
}

/**
 * Signing out: keep this device's subscription so platform announcements
 * still arrive, but tell the server to stop customer-chat alerts to it.
 * The next sign-in re-saves it (syncPushSubscription) and they resume.
 * Best-effort.
 */
export async function signOutPush(): Promise<void> {
  const sub = await getCurrentPushSubscription().catch(() => null);
  if (!sub) return;
  await fetch('/api/push/subscribe', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ endpoint: sub.endpoint }),
  }).catch(() => undefined);
}

/** Unsubscribe this device and forget it on the server. Best-effort. */
export async function disablePush(): Promise<void> {
  const sub = await getCurrentPushSubscription().catch(() => null);
  setPushFlag(false);
  setUserTurnedOff(true);
  try {
    localStorage.removeItem(SAVED_ENDPOINT_KEY);
  } catch {
    // ignore
  }
  if (!sub) return;
  const endpoint = sub.endpoint;
  await sub.unsubscribe().catch(() => false);
  await fetch('/api/push/subscribe', {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ endpoint }),
  }).catch(() => undefined);
}

export async function sendTestPush(): Promise<void> {
  const res = await fetch('/api/push/test', { method: 'POST' });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error((data as { error?: string }).error || `HTTP ${res.status}`);
  }
}
