// ============================================================
// /api/push/subscribe — save or remove this device's push subscription
// (PWA notifications, migration 064).
//
//   POST   { subscription, replaces? }  → save for the signed-in member
//   PATCH  { endpoint }                 → this device is signing out: keep
//                                         it for announcements only (074)
//   DELETE { endpoint }                 → remove (this user's row only)
//
// Writes go through the service role because push_subscriptions has no
// INSERT policy; membership is checked here instead.
// ============================================================

import { NextResponse } from 'next/server';

import { getCurrentAccount, toErrorResponse } from '@/lib/auth/account';
import { supabaseAdmin } from '@/lib/automations/admin-client';
import { parseSubscription } from '@/lib/push/subscription';
import { checkRateLimit, rateLimitResponse } from '@/lib/rate-limit';

const SUBSCRIBE_LIMIT = { limit: 20, windowMs: 60_000 };

export async function POST(request: Request) {
  try {
    const ctx = await getCurrentAccount();
    const limit = checkRateLimit(`push-subscribe:${ctx.userId}`, SUBSCRIBE_LIMIT);
    if (!limit.success) return rateLimitResponse(limit);

    const body = (await request.json().catch(() => null)) as {
      subscription?: unknown;
      replaces?: unknown;
    } | null;
    const sub = parseSubscription(body?.subscription);
    if (!sub) {
      return NextResponse.json({ error: 'Invalid push subscription' }, { status: 400 });
    }

    const db = supabaseAdmin();
    // One row per device. If someone else signed in on this device
    // before, the device now belongs to whoever is signed in, and it is
    // signed in again (signed_out, migration 074).
    const row = {
      user_id: ctx.userId,
      account_id: ctx.accountId,
      endpoint: sub.endpoint,
      p256dh: sub.p256dh,
      auth: sub.auth,
      user_agent: request.headers.get('user-agent')?.slice(0, 300) ?? null,
    };
    let { error } = await db
      .from('push_subscriptions')
      .upsert({ ...row, signed_out: false }, { onConflict: 'endpoint' });
    if (error && /signed_out/.test(error.message)) {
      // Migration 074 not applied yet.
      ({ error } = await db.from('push_subscriptions').upsert(row, { onConflict: 'endpoint' }));
    }
    if (error) {
      console.error('[push] save subscription failed:', error.message);
      return NextResponse.json({ error: 'Could not save push subscription' }, { status: 500 });
    }

    // The browser rotated the subscription: drop the old one.
    if (typeof body?.replaces === 'string' && body.replaces !== sub.endpoint) {
      await db
        .from('push_subscriptions')
        .delete()
        .eq('endpoint', body.replaces)
        .eq('user_id', ctx.userId);
    }

    return NextResponse.json({ success: true });
  } catch (err) {
    return toErrorResponse(err);
  }
}

/**
 * The user is signing out on this device. The device keeps getting
 * platform announcements but no customer-chat alerts; signing in again
 * (POST) turns those back on. Before migration 074 the device is removed,
 * as signing out used to do.
 */
export async function PATCH(request: Request) {
  try {
    const ctx = await getCurrentAccount();
    const body = (await request.json().catch(() => null)) as { endpoint?: unknown } | null;
    const endpoint = typeof body?.endpoint === 'string' ? body.endpoint : '';
    if (!endpoint) {
      return NextResponse.json({ error: 'endpoint is required' }, { status: 400 });
    }
    const db = supabaseAdmin();
    const { error } = await db
      .from('push_subscriptions')
      .update({ signed_out: true })
      .eq('endpoint', endpoint)
      .eq('user_id', ctx.userId);
    if (error) {
      await db.from('push_subscriptions').delete().eq('endpoint', endpoint).eq('user_id', ctx.userId);
    }
    return NextResponse.json({ success: true });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function DELETE(request: Request) {
  try {
    const ctx = await getCurrentAccount();
    const body = (await request.json().catch(() => null)) as { endpoint?: unknown } | null;
    const endpoint = typeof body?.endpoint === 'string' ? body.endpoint : '';
    if (!endpoint) {
      return NextResponse.json({ error: 'endpoint is required' }, { status: 400 });
    }
    const { error } = await supabaseAdmin()
      .from('push_subscriptions')
      .delete()
      .eq('endpoint', endpoint)
      .eq('user_id', ctx.userId);
    if (error) {
      return NextResponse.json({ error: 'Could not remove push subscription' }, { status: 500 });
    }
    return NextResponse.json({ success: true });
  } catch (err) {
    return toErrorResponse(err);
  }
}
