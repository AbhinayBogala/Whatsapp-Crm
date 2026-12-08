// ============================================================
// Web push sending (PWA notifications, migration 064).
//
// Needs three environment variables, generated once with
// `npx web-push generate-vapid-keys`:
//   NEXT_PUBLIC_VAPID_PUBLIC_KEY  (also used by the browser)
//   VAPID_PRIVATE_KEY             (server only — never expose)
//   VAPID_SUBJECT                 (https://your-site or mailto:you@…)
// Without them push is simply off and every call here is a no-op.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js';
import webpush from 'web-push';

export interface PushPayload {
  title: string;
  body: string;
  /** Page to open when the notification is tapped. */
  url: string;
  /** Notifications with the same tag replace each other. */
  tag?: string;
  /** Lets the service worker stay quiet if this chat is already on screen. */
  conversationId?: string;
  timestamp?: number;
  /** Number for the app icon (unread chats), like WhatsApp's badge. */
  badgeCount?: number;
  /** What the push is about, so open pages can react (e.g. 'bug-report'). */
  kind?: string;
}

export interface PushSubscriptionRow {
  id: string;
  user_id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
}

let configured: boolean | null = null;

/** Whether push is set up on this server (VAPID keys present). */
export function isPushConfigured(): boolean {
  if (configured !== null) return configured;
  const publicKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
  const privateKey = process.env.VAPID_PRIVATE_KEY;
  if (!publicKey || !privateKey) {
    configured = false;
    return false;
  }
  try {
    webpush.setVapidDetails(
      process.env.VAPID_SUBJECT || process.env.NEXT_PUBLIC_SITE_URL || 'https://localhost',
      publicKey,
      privateKey,
    );
    configured = true;
  } catch (err) {
    console.error('[push] invalid VAPID configuration:', err instanceof Error ? err.message : err);
    configured = false;
  }
  return configured;
}

/**
 * Devices to push to. Chat alerts and reminders skip devices whose user
 * signed out (migration 074); platform announcements pass
 * includeSignedOut. Before 074 is applied there is no such column, so
 * every device is used, as before.
 */
export async function loadPushSubscriptions(
  db: SupabaseClient,
  filter: { accountId?: string; userIds?: readonly string[]; includeSignedOut?: boolean },
): Promise<{ rows: PushSubscriptionRow[]; error: string | null }> {
  const build = (skipSignedOut: boolean) => {
    let q = db.from('push_subscriptions').select('id, user_id, endpoint, p256dh, auth');
    if (filter.accountId) q = q.eq('account_id', filter.accountId);
    if (filter.userIds) q = q.in('user_id', [...filter.userIds]);
    if (skipSignedOut) q = q.eq('signed_out', false);
    return q;
  };
  const skip = !filter.includeSignedOut;
  let { data, error } = await build(skip);
  if (error && skip && /signed_out/.test(error.message)) {
    ({ data, error } = await build(false));
  }
  if (error) return { rows: [], error: error.message };
  return { rows: (data ?? []) as PushSubscriptionRow[], error: null };
}

/** Push services answer 404/410 for a subscription that no longer exists. */
function isGone(err: unknown): boolean {
  const status = (err as { statusCode?: number } | null)?.statusCode;
  return status === 404 || status === 410;
}

/**
 * Send one payload to many subscriptions. Dead subscriptions (the user
 * uninstalled the app, cleared site data or revoked permission) are
 * deleted so they aren't retried forever. Never throws.
 */
export async function sendPushToSubscriptions(
  db: SupabaseClient,
  subscriptions: readonly PushSubscriptionRow[],
  payload: PushPayload,
): Promise<{ sent: number; removed: number; failed: number }> {
  const result = { sent: 0, removed: 0, failed: 0 };
  if (subscriptions.length === 0 || !isPushConfigured()) return result;

  const body = JSON.stringify(payload);
  const gone: string[] = [];
  const delivered: string[] = [];

  await Promise.all(
    subscriptions.map(async (sub) => {
      try {
        await webpush.sendNotification(
          { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
          body,
          // A chat alert is useless a day later; let the push service
          // drop it if the phone stays offline that long.
          { TTL: 6 * 60 * 60, urgency: 'high' },
        );
        delivered.push(sub.id);
        result.sent++;
      } catch (err) {
        if (isGone(err)) {
          gone.push(sub.id);
          result.removed++;
        } else {
          result.failed++;
          console.warn(
            '[push] send failed:',
            (err as { statusCode?: number })?.statusCode ?? '',
            err instanceof Error ? err.message : err,
          );
        }
      }
    }),
  );

  try {
    if (gone.length > 0) {
      await db.from('push_subscriptions').delete().in('id', gone);
    }
    if (delivered.length > 0) {
      await db
        .from('push_subscriptions')
        .update({ last_success_at: new Date().toISOString() })
        .in('id', delivered);
    }
  } catch (err) {
    console.warn('[push] bookkeeping failed:', err instanceof Error ? err.message : err);
  }

  return result;
}
