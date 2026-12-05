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
  let sub = await reg.pushManager.getSubscription();
  if (!sub) {
    sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(key),
    });
  }

  const res = await fetch('/api/push/subscribe', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ subscription: sub.toJSON() }),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error((data as { error?: string }).error || `HTTP ${res.status}`);
  }
  setPushFlag(true);
  return 'enabled';
}

/** Unsubscribe this device and forget it on the server. Best-effort. */
export async function disablePush(): Promise<void> {
  const sub = await getCurrentPushSubscription().catch(() => null);
  setPushFlag(false);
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
