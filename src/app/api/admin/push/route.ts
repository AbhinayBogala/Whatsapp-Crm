// ============================================================
// /api/admin/push — platform admin announcements by push notification.
//
//   GET  → how many devices have notifications on, in all and per account
//   POST { title, body, url?, accountId? } → send to every device, or to
//        one account's devices
//
// Platform admin only. Goes to the phones and browsers where people
// turned DevilX notifications on (push_subscriptions, migration 064).
// ============================================================

import { NextResponse } from "next/server";

import { toErrorResponse } from "@/lib/auth/account";
import { supabaseAdmin } from "@/lib/platform/admin-client";
import { requirePlatformAdmin } from "@/lib/platform/admin";
import {
  isPushConfigured,
  sendPushToSubscriptions,
  type PushSubscriptionRow,
} from "@/lib/push/send";
import {
  ANNOUNCEMENT_MAX_BODY as MAX_BODY,
  ANNOUNCEMENT_MAX_TITLE as MAX_TITLE,
  isAnnouncementPage,
} from "@/lib/push/announcement";
import { checkRateLimit, rateLimitResponse } from "@/lib/rate-limit";


const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SEND_LIMIT = { limit: 5, windowMs: 60_000 };
const BATCH = 100;

export async function GET() {
  try {
    await requirePlatformAdmin();
    const { data, error } = await supabaseAdmin()
      .from("push_subscriptions")
      .select("user_id, account_id");
    if (error) {
      return NextResponse.json({ ready: false, devices: 0, users: 0, byAccount: {} });
    }
    const byAccount: Record<string, { devices: number; users: number }> = {};
    const usersByAccount = new Map<string, Set<string>>();
    for (const row of data ?? []) {
      const entry = (byAccount[row.account_id] ??= { devices: 0, users: 0 });
      entry.devices++;
      const set = usersByAccount.get(row.account_id) ?? new Set<string>();
      set.add(row.user_id);
      usersByAccount.set(row.account_id, set);
      entry.users = set.size;
    }
    return NextResponse.json({
      ready: isPushConfigured(),
      devices: data?.length ?? 0,
      users: new Set((data ?? []).map((r) => r.user_id)).size,
      byAccount,
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function POST(request: Request) {
  try {
    const admin = await requirePlatformAdmin();
    const limit = checkRateLimit(`platform:push:${admin.userId}`, SEND_LIMIT);
    if (!limit.success) return rateLimitResponse(limit);

    if (!isPushConfigured()) {
      return NextResponse.json({ error: "Push notifications are not set up on this server" }, { status: 503 });
    }

    const input = (await request.json().catch(() => null)) as {
      title?: unknown;
      body?: unknown;
      url?: unknown;
      accountId?: unknown;
    } | null;
    const title = typeof input?.title === "string" ? input.title.trim() : "";
    const body = typeof input?.body === "string" ? input.body.trim() : "";
    const url =
      isAnnouncementPage(input?.url) ? input.url : "/dashboard";
    const accountId = typeof input?.accountId === "string" && input.accountId ? input.accountId : null;

    if (!title || title.length > MAX_TITLE) {
      return NextResponse.json({ error: `Title is required, up to ${MAX_TITLE} characters` }, { status: 400 });
    }
    if (!body || body.length > MAX_BODY) {
      return NextResponse.json({ error: `Message is required, up to ${MAX_BODY} characters` }, { status: 400 });
    }
    if (accountId && !UUID_RE.test(accountId)) {
      return NextResponse.json({ error: "Invalid account" }, { status: 400 });
    }

    const db = supabaseAdmin();
    let query = db.from("push_subscriptions").select("id, user_id, endpoint, p256dh, auth");
    if (accountId) query = query.eq("account_id", accountId);
    const { data: subs, error } = await query;
    if (error) {
      return NextResponse.json({ error: "Could not load devices" }, { status: 500 });
    }

    const rows = (subs ?? []) as PushSubscriptionRow[];
    const total = { devices: rows.length, sent: 0, removed: 0, failed: 0 };
    const payload = {
      title,
      body,
      url,
      // Its own tag, so it doesn't replace a chat notification.
      tag: `announcement-${Date.now()}`,
      timestamp: Date.now(),
    };
    for (let i = 0; i < rows.length; i += BATCH) {
      const r = await sendPushToSubscriptions(db, rows.slice(i, i + BATCH), payload);
      total.sent += r.sent;
      total.removed += r.removed;
      total.failed += r.failed;
    }

    console.info("[platform] push announcement", {
      by: admin.userId,
      accountId,
      ...total,
    });
    return NextResponse.json(total);
  } catch (err) {
    return toErrorResponse(err);
  }
}
