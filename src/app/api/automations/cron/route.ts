import { timingSafeEqual } from 'node:crypto'
import { NextResponse, after } from 'next/server'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import {
  claimPendingExecution,
  expireAwaitingReplies,
  requeueStalledExecutions,
  resumePendingExecution,
} from '@/lib/automations/engine'
import type { AutomationContext } from '@/lib/automations/engine'
import { dispatchDueScheduledBroadcasts } from '@/lib/whatsapp/broadcast-schedule'
import { wakeDueSnoozes } from '@/lib/conversations/snooze-server'
import { dispatchDueScheduledMessages } from '@/lib/conversations/scheduled-server'
import { dispatchPaymentReminders } from '@/lib/payments/server'

// Scheduled broadcasts are sent in after() below and can take a couple
// of minutes, so allow the longer run time.
export const maxDuration = 300

/**
 * Drain due `automation_pending_executions` rows. Meant to be hit
 * on a schedule (Vercel Cron / external pinger) — requires a shared
 * secret via the `x-cron-secret` header to match
 * `AUTOMATION_CRON_SECRET`.
 *
 * The claim step (status = 'running') serves as a simple lock so
 * overlapping invocations don't double-process rows. Best-effort
 * only; expensive SELECT ... FOR UPDATE is avoided in favor of a
 * two-step UPDATE-by-id.
 */
export async function GET(request: Request) {
  const expected = process.env.AUTOMATION_CRON_SECRET
  if (!expected) {
    return NextResponse.json({ error: 'cron not configured' }, { status: 503 })
  }
  const supplied = request.headers.get('x-cron-secret') ?? ''
  const suppliedBuf = Buffer.from(supplied)
  const expectedBuf = Buffer.from(expected)
  if (
    suppliedBuf.length !== expectedBuf.length ||
    !timingSafeEqual(suppliedBuf, expectedBuf)
  ) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  // Close out wait_for_reply runs whose 24h reply window lapsed. The
  // webhook already refuses to resume them; this just settles their
  // status and explains the outcome on the log.
  const expired = await expireAwaitingReplies()
  const requeued = await requeueStalledExecutions()

  // Scheduled broadcasts ride on this same cron so self-hosters don't
  // need a second pinger. Sent after the response so a big send never
  // delays the automation work or times out the pinger.
  after(async () => {
    try {
      const sent = await dispatchDueScheduledBroadcasts(supabaseAdmin())
      if (sent.started > 0) console.info('[cron] scheduled broadcasts:', sent)
    } catch (err) {
      console.error(
        '[cron] scheduled broadcasts failed:',
        err instanceof Error ? err.message : err,
      )
    }
    // Snoozed chats whose time is up come back, with a reminder to
    // whoever snoozed them (migration 065).
    try {
      const woke = await wakeDueSnoozes(supabaseAdmin())
      if (woke > 0) console.info('[cron] snoozes ended:', woke)
    } catch (err) {
      console.error('[cron] snooze wake failed:', err instanceof Error ? err.message : err)
    }
    // Messages agents scheduled to send later (migration 066).
    try {
      const result = await dispatchDueScheduledMessages(supabaseAdmin())
      if (result.sent + result.failed > 0) console.info('[cron] scheduled messages:', result)
    } catch (err) {
      console.error('[cron] scheduled messages failed:', err instanceof Error ? err.message : err)
    }
    // Payment reminders for unpaid orders, and expiring old links
    // (migration 068).
    try {
      const result = await dispatchPaymentReminders(supabaseAdmin())
      if (result.sent + result.failed + result.expired > 0) console.info('[cron] payment reminders:', result)
    } catch (err) {
      console.error('[cron] payment reminders failed:', err instanceof Error ? err.message : err)
    }
  })

  const admin = supabaseAdmin()
  const { data: due, error } = await admin
    .from('automation_pending_executions')
    .select('*')
    .eq('status', 'pending')
    .lte('run_at', new Date().toISOString())
    .order('run_at', { ascending: true })
    .limit(50)

  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  if (!due || due.length === 0) return NextResponse.json({ processed: 0, expired, requeued })

  let processed = 0
  for (const row of due) {
    if (!(await claimPendingExecution(row.id as string))) continue

    await resumePendingExecution({
      id: row.id as string,
      automation_id: row.automation_id as string,
      // account_id is NOT NULL on automation_pending_executions
      // post-017; the engine uses it for tenant-scoped lookups.
      account_id: row.account_id as string,
      user_id: row.user_id as string,
      contact_id: (row.contact_id as string | null) ?? null,
      log_id: (row.log_id as string | null) ?? null,
      parent_step_id: (row.parent_step_id as string | null) ?? null,
      branch: (row.branch as 'yes' | 'no' | null) ?? null,
      next_step_position: row.next_step_position as number,
      parked_step_id: (row.parked_step_id as string | null) ?? null,
      context: (row.context as AutomationContext) ?? {},
    })
    processed++
  }

  return NextResponse.json({ processed, expired, requeued })
}
