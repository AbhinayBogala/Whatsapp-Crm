// Pure scheduling rules for broadcasts, shared by the wizard (browser)
// and the server. No server imports here: the wizard bundles this file.

/** Earliest a broadcast can be scheduled, from now. */
export const MIN_SCHEDULE_LEAD_MS = 5 * 60 * 1000;

/** Latest a broadcast can be scheduled, from now. */
export const MAX_SCHEDULE_LEAD_MS = 60 * 24 * 60 * 60 * 1000;

export type ScheduleCheck = 'ok' | 'invalid' | 'too_soon' | 'too_far';

/**
 * Whether `when` is an acceptable time to schedule a broadcast for.
 * Allows a minute of slack on the lower bound so a time picked right at
 * the 5-minute mark isn't rejected while the user clicks through.
 */
export function validateScheduleTime(when: Date, now: Date = new Date()): ScheduleCheck {
  const t = when.getTime();
  if (Number.isNaN(t)) return 'invalid';
  if (t < now.getTime() + MIN_SCHEDULE_LEAD_MS - 60_000) return 'too_soon';
  if (t > now.getTime() + MAX_SCHEDULE_LEAD_MS) return 'too_far';
  return 'ok';
}
