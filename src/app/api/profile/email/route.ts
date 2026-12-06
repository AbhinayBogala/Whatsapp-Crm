// ============================================================
// POST /api/profile/email — bring profiles.email in line with the
// confirmed sign-in email.
//
// Migration 076 does this in the database the moment a change is
// confirmed; this route is the safety net for a database without it.
// The address comes from Supabase Auth (getUser checks the session with
// the server), never from the request, so it can't be used to set an
// unconfirmed address.
//
// Returns { email, pendingEmail, updated }.
// ============================================================

import { NextResponse } from 'next/server';

import { supabaseAdmin } from '@/lib/automations/admin-client';
import { checkRateLimit, rateLimitResponse } from '@/lib/rate-limit';
import { createClient } from '@/lib/supabase/server';

const LIMIT = { limit: 20, windowMs: 60_000 };

export async function POST() {
  const supabase = await createClient();
  const {
    data: { user },
    error,
  } = await supabase.auth.getUser();
  if (error || !user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const limit = checkRateLimit(`profile-email:${user.id}`, LIMIT);
  if (!limit.success) return rateLimitResponse(limit);

  const email = user.email ?? null;
  const pendingEmail = user.new_email ?? null;
  if (!email) return NextResponse.json({ email, pendingEmail, updated: false });

  const db = supabaseAdmin();
  const { data: profile } = await db
    .from('profiles')
    .select('email')
    .eq('user_id', user.id)
    .maybeSingle();
  if (!profile || profile.email === email) {
    return NextResponse.json({ email, pendingEmail, updated: false });
  }

  const { error: updateError } = await db
    .from('profiles')
    .update({ email })
    .eq('user_id', user.id);
  if (updateError) {
    console.error('[profile/email] sync failed:', updateError.message);
    return NextResponse.json({ error: 'Could not update the profile' }, { status: 500 });
  }
  return NextResponse.json({ email, pendingEmail, updated: true });
}
