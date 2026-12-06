// ============================================================
// POST /api/inbox/start-chat  { phone }  →  { conversation }
//
// Opens a chat with any WhatsApp number, saved or not (inbox search →
// "Chat with +…"). Finds the contact by number or adds it with the number
// as its name, then finds or creates its conversation. Agents and above;
// viewers can't message.
// ============================================================

import { NextResponse } from 'next/server';

import { requireRole, toErrorResponse } from '@/lib/auth/account';
import { supabaseAdmin } from '@/lib/automations/admin-client';
import { findExistingContact, isUniqueViolation } from '@/lib/contacts/dedupe';
import { CONVERSATION_SELECT, normalizeConversation } from '@/lib/inbox/conversations';
import { parseChatNumber } from '@/lib/inbox/start-chat';
import { checkRateLimit, rateLimitResponse } from '@/lib/rate-limit';

const LIMIT = { limit: 30, windowMs: 60_000 };

export async function POST(request: Request) {
  try {
    const { accountId, userId } = await requireRole('agent');
    const limit = checkRateLimit(`start-chat:${userId}`, LIMIT);
    if (!limit.success) return rateLimitResponse(limit);

    const body = (await request.json().catch(() => null)) as { phone?: unknown } | null;
    const phone = typeof body?.phone === 'string' ? parseChatNumber(body.phone) : null;
    if (!phone) {
      return NextResponse.json(
        { error: 'Enter a valid phone number with its country code' },
        { status: 400 },
      );
    }

    const db = supabaseAdmin();

    // 1. The contact: existing (any format of the same number) or new.
    let contactId = (await findExistingContact(db, accountId, phone))?.id ?? null;
    if (!contactId) {
      const { data: created, error } = await db
        .from('contacts')
        .insert({ account_id: accountId, user_id: userId, phone, name: `+${phone}` })
        .select('id')
        .single();
      if (error && !isUniqueViolation(error)) throw error;
      contactId =
        created?.id ?? (await findExistingContact(db, accountId, phone))?.id ?? null;
    }
    if (!contactId) {
      return NextResponse.json({ error: 'Could not add this number' }, { status: 500 });
    }

    // 2. Its conversation: the oldest one (the one inbound messages use),
    //    or a new one.
    const find = () =>
      db
        .from('conversations')
        .select('id')
        .eq('account_id', accountId)
        .eq('contact_id', contactId)
        .order('created_at', { ascending: true })
        .limit(1)
        .maybeSingle();
    let conversationId = (await find()).data?.id as string | undefined;
    if (!conversationId) {
      const { data: created, error } = await db
        .from('conversations')
        .insert({ account_id: accountId, user_id: userId, contact_id: contactId })
        .select('id')
        .single();
      if (error && !isUniqueViolation(error)) throw error;
      conversationId = (created?.id as string | undefined) ?? (await find()).data?.id;
    }
    if (!conversationId) {
      return NextResponse.json({ error: 'Could not open the chat' }, { status: 500 });
    }

    const { data: row, error: rowError } = await db
      .from('conversations')
      .select(CONVERSATION_SELECT)
      .eq('id', conversationId)
      .single();
    if (rowError || !row) throw rowError ?? new Error('conversation not found');

    return NextResponse.json({ conversation: normalizeConversation(row as never) });
  } catch (err) {
    return toErrorResponse(err);
  }
}
