// ============================================================
// Scheduled broadcasts (migration 063).
//
// The wizard creates a scheduled broadcast with its recipients already
// resolved (status 'scheduled', recipients 'pending') and sends
// nothing. The cron calls `dispatchDueScheduledBroadcasts`, which sends
// every broadcast whose time has come, server-side, reusing the resume
// machinery: same delivery lock, same frozen per-recipient params, same
// `deliverBroadcast` fan-out.
//
// Each pass sends at most SCHEDULED_PASS_SIZE recipients so it fits in
// one function run. A larger broadcast goes back to 'scheduled' with
// scheduled_at = now and the next cron tick carries on.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js';

import {
  BroadcastError,
  deliverBroadcast,
  finalizeBroadcastStatus,
} from '@/lib/whatsapp/broadcast-core';
import {
  claimBroadcastDelivery,
  planBroadcastResume,
  releaseBroadcastDelivery,
} from '@/lib/whatsapp/broadcast-resume';

export {
  MAX_SCHEDULE_LEAD_MS,
  MIN_SCHEDULE_LEAD_MS,
  validateScheduleTime,
} from '@/lib/broadcast-schedule-time';

/** Recipients sent per broadcast per cron tick. */
export const SCHEDULED_PASS_SIZE = 250;

/** Due broadcasts looked at per cron tick. */
export const SCHEDULED_MAX_BROADCASTS = 5;

/** Stop starting new broadcasts after this much of the run has passed. */
export const SCHEDULED_TIME_BUDGET_MS = 150_000;

export interface ScheduledDispatchResult {
  started: number;
  sent: number;
  continued: number;
  failed: number;
}

/** Fail the broadcast and every recipient still waiting, with a reason. */
async function failScheduledBroadcast(
  db: SupabaseClient,
  broadcastId: string,
  reason: string,
): Promise<void> {
  await db
    .from('broadcast_recipients')
    .update({ status: 'failed', error_message: reason })
    .eq('broadcast_id', broadcastId)
    .eq('status', 'pending');
  await db
    .from('broadcasts')
    .update({ status: 'failed', updated_at: new Date().toISOString() })
    .eq('id', broadcastId);
}

/**
 * Send the broadcasts whose scheduled time has passed.
 *
 * `db` must be the service-role client: the cron has no user session,
 * and every query here is scoped by the broadcast's own account_id.
 */
export async function dispatchDueScheduledBroadcasts(
  db: SupabaseClient,
  now: Date = new Date(),
): Promise<ScheduledDispatchResult> {
  const result: ScheduledDispatchResult = { started: 0, sent: 0, continued: 0, failed: 0 };
  const startedAt = Date.now();

  const { data: due, error } = await db
    .from('broadcasts')
    .select('id, account_id')
    .eq('status', 'scheduled')
    .lte('scheduled_at', now.toISOString())
    .order('scheduled_at', { ascending: true })
    .limit(SCHEDULED_MAX_BROADCASTS);

  if (error) {
    // Most likely migration 063 isn't applied yet; nothing to do.
    console.warn('[scheduled-broadcasts] due query failed:', error.message);
    return result;
  }

  for (const row of due ?? []) {
    if (Date.now() - startedAt > SCHEDULED_TIME_BUDGET_MS) break;
    const broadcastId = row.id as string;
    const accountId = row.account_id as string;

    // Take the broadcast out of 'scheduled' first. One conditional
    // UPDATE, so two overlapping cron ticks can't both start it.
    const { data: flipped } = await db
      .from('broadcasts')
      .update({ status: 'sending', updated_at: new Date().toISOString() })
      .eq('id', broadcastId)
      .eq('status', 'scheduled')
      .select('id');
    if (!flipped || flipped.length === 0) continue;

    // Someone pressed "Send now" and is already delivering it.
    if (!(await claimBroadcastDelivery(db, accountId, broadcastId))) continue;

    result.started++;
    try {
      const { plan, remaining } = await planBroadcastResume(
        db,
        accountId,
        broadcastId,
        'pending',
      );
      const pass = plan.planned.slice(0, SCHEDULED_PASS_SIZE);
      const leftOver = remaining + (plan.planned.length - pass.length);

      await deliverBroadcast(db, { ...plan, planned: pass });

      if (leftOver > 0) {
        // Hand the rest to the next tick.
        await db
          .from('broadcasts')
          .update({
            status: 'scheduled',
            scheduled_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          })
          .eq('id', broadcastId)
          .eq('status', 'sending');
        result.continued++;
      } else {
        result.sent++;
      }
    } catch (err) {
      if (err instanceof BroadcastError && err.code === 'nothing_to_resume') {
        await finalizeBroadcastStatus(db, broadcastId);
        result.sent++;
      } else {
        const reason =
          err instanceof Error ? err.message : 'Scheduled send failed';
        console.error('[scheduled-broadcasts] send failed:', broadcastId, reason);
        await failScheduledBroadcast(db, broadcastId, reason).catch(() => {});
        result.failed++;
      }
    } finally {
      await releaseBroadcastDelivery(db, broadcastId);
    }
  }

  return result;
}
