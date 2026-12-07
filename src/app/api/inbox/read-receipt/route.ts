// ============================================================
// POST /api/inbox/read-receipt  { conversationId }
//
// When someone on the team opens a chat, mark the customer's latest
// message as read on WhatsApp (blue ticks on their phone); Meta marks
// the earlier ones too. Only when the business has read receipts on
// (Settings → WhatsApp profile). Agents and above; best-effort, so it
// always answers 200 unless the caller isn't allowed.
// ============================================================

import { NextResponse } from 'next/server'

import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { decrypt } from '@/lib/whatsapp/encryption'
import { markMessageRead } from '@/lib/whatsapp/business-profile'
import { checkRateLimit, rateLimitResponse } from '@/lib/rate-limit'

const LIMIT = { limit: 120, windowMs: 60_000 }
/** Meta only accepts read receipts for messages up to 30 days old. */
const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000

export async function POST(request: Request) {
  try {
    const { accountId, userId } = await requireRole('agent')
    const limit = checkRateLimit(`read-receipt:${userId}`, LIMIT)
    if (!limit.success) return rateLimitResponse(limit)

    const body = (await request.json().catch(() => null)) as { conversationId?: unknown } | null
    const conversationId = typeof body?.conversationId === 'string' ? body.conversationId : null
    if (!conversationId) return NextResponse.json({ sent: false })

    const db = supabaseAdmin()

    const { data: account } = await db
      .from('accounts')
      .select('send_read_receipts')
      .eq('id', accountId)
      .maybeSingle()
    // Off, or the setting doesn't exist yet (before migration 082).
    if (!account || (account as { send_read_receipts?: boolean }).send_read_receipts !== true) {
      return NextResponse.json({ sent: false })
    }

    // The chat must belong to this account.
    const { data: conv } = await db
      .from('conversations')
      .select('id')
      .eq('id', conversationId)
      .eq('account_id', accountId)
      .maybeSingle()
    if (!conv) return NextResponse.json({ sent: false })

    const { data: last } = await db
      .from('messages')
      .select('message_id, created_at')
      .eq('conversation_id', conversationId)
      .eq('sender_type', 'customer')
      .not('message_id', 'is', null)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle()
    if (!last?.message_id) return NextResponse.json({ sent: false })
    if (Date.now() - new Date(last.created_at as string).getTime() > MAX_AGE_MS) {
      return NextResponse.json({ sent: false })
    }

    const { data: config } = await db
      .from('whatsapp_config')
      .select('phone_number_id, access_token')
      .eq('account_id', accountId)
      .maybeSingle()
    if (!config?.phone_number_id || !config.access_token) return NextResponse.json({ sent: false })

    try {
      await markMessageRead(
        config.phone_number_id as string,
        decrypt(config.access_token as string),
        last.message_id as string,
      )
    } catch {
      return NextResponse.json({ sent: false })
    }
    return NextResponse.json({ sent: true })
  } catch (err) {
    return toErrorResponse(err)
  }
}
