// ============================================================
// POST /api/auth/sign-out-all — first half of "Sign out of all devices".
//
// Records the moment (server clock) in session_revocations (migration
// 077). Every open device of this user watches that row and signs out
// straight away; the caller then runs supabase.auth.signOut({ scope:
// 'global' }) so no refresh token survives. Also takes this user's
// devices off chat alerts (they stay on for announcements, like a
// normal sign-out).
// ============================================================

import { NextResponse } from 'next/server';

import { supabaseAdmin } from '@/lib/automations/admin-client';
import { checkRateLimit, rateLimitResponse } from '@/lib/rate-limit';
import { createClient } from '@/lib/supabase/server';

const LIMIT = { limit: 5, windowMs: 60_000 };

export async function POST() {
  const supabase = await createClient();
  const {
    data: { user },
    error,
  } = await supabase.auth.getUser();
  if (error || !user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const limit = checkRateLimit(`sign-out-all:${user.id}`, LIMIT);
  if (!limit.success) return rateLimitResponse(limit);

  const db = supabaseAdmin();
  const revokedAt = new Date().toISOString();
  const { error: upsertError } = await db
    .from('session_revocations')
    .upsert({ user_id: user.id, revoked_at: revokedAt }, { onConflict: 'user_id' });
  // Migration 077 not run yet: the global sign-out still happens, other
  // devices just notice it when their token next refreshes.
  if (upsertError) console.warn('[sign-out-all] not recorded:', upsertError.message);

  const { error: pushError } = await db
    .from('push_subscriptions')
    .update({ signed_out: true })
    .eq('user_id', user.id);
  if (pushError) console.warn('[sign-out-all] push devices not updated:', pushError.message);

  return NextResponse.json({ ok: true, live: !upsertError });
}
