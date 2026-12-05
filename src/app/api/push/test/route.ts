// POST /api/push/test — send a test notification to the caller's own
// devices, so they can check push works after turning it on.

import { NextResponse } from 'next/server';

import { getCurrentAccount, toErrorResponse } from '@/lib/auth/account';
import { supabaseAdmin } from '@/lib/automations/admin-client';
import {
  isPushConfigured,
  sendPushToSubscriptions,
  type PushSubscriptionRow,
} from '@/lib/push/send';
import { checkRateLimit, rateLimitResponse } from '@/lib/rate-limit';

const TEST_LIMIT = { limit: 5, windowMs: 60_000 };

export async function POST(request: Request) {
  try {
    const ctx = await getCurrentAccount();
    const limit = checkRateLimit(`push-test:${ctx.userId}`, TEST_LIMIT);
    if (!limit.success) return rateLimitResponse(limit);

    if (!isPushConfigured()) {
      return NextResponse.json(
        { error: 'Push notifications are not set up on this server (missing VAPID keys).' },
        { status: 503 },
      );
    }

    const body = (await request.json().catch(() => null)) as {
      title?: unknown;
      body?: unknown;
    } | null;

    const db = supabaseAdmin();
    const { data: subs, error } = await db
      .from('push_subscriptions')
      .select('id, user_id, endpoint, p256dh, auth')
      .eq('user_id', ctx.userId);
    if (error) {
      return NextResponse.json({ error: 'Could not load your devices' }, { status: 500 });
    }
    if (!subs || subs.length === 0) {
      return NextResponse.json({ error: 'No devices are subscribed yet' }, { status: 404 });
    }

    const result = await sendPushToSubscriptions(db, subs as PushSubscriptionRow[], {
      title: typeof body?.title === 'string' ? body.title.slice(0, 80) : 'DevilX Connect',
      body:
        typeof body?.body === 'string'
          ? body.body.slice(0, 200)
          : 'Push notifications are working on this device.',
      url: '/inbox',
      tag: 'devilx-test',
      timestamp: Date.now(),
    });
    return NextResponse.json({ success: true, ...result });
  } catch (err) {
    return toErrorResponse(err);
  }
}
