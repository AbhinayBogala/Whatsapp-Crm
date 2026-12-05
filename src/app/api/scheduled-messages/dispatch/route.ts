import { NextResponse } from 'next/server'

import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse } from '@/lib/rate-limit'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { dispatchDueScheduledMessages } from '@/lib/conversations/scheduled-server'

const LIMIT = { limit: 6, windowMs: 60_000 }

/**
 * POST /api/scheduled-messages/dispatch  (agent+)
 *
 * Sends this account's scheduled messages whose time has come. The
 * inbox calls it every half minute while it is open, so "Send later"
 * works on time even without the cron pinger. The cron still sends
 * them when nobody has the app open. Rows are claimed before sending,
 * so the two never send the same message twice.
 */
export async function POST() {
  try {
    const { accountId } = await requireRole('agent')
    const limited = checkRateLimit(`scheduled-dispatch:${accountId}`, LIMIT)
    if (!limited.success) return rateLimitResponse(limited)
    const result = await dispatchDueScheduledMessages(supabaseAdmin(), new Date(), accountId)
    return NextResponse.json(result)
  } catch (err) {
    return toErrorResponse(err)
  }
}
