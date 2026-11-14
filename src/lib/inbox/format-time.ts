// ============================================================
// Inbox timestamps.
//
// A message time is stored once, in UTC. It is turned into text here,
// in the browser, so every user sees it in the timezone of their own
// device — nobody has to pick one, and two teammates in different
// countries each see their local time for the same message.
//
// The words (weekday, month) follow the app's language; whether the
// clock is 12-hour or 24-hour follows the device, because that is a
// habit of the reader, not of the language the app happens to be in.
// ============================================================

export interface TimeFormatOptions {
  /** App language, e.g. "en". Undefined = the device's own. */
  locale?: string
  /** Force 12-hour (true) or 24-hour (false). Undefined = the device's habit. */
  hour12?: boolean
}

/** Does this device show clock times as 12-hour (am/pm)? */
export function deviceUses12Hour(): boolean {
  try {
    const cycle = new Intl.DateTimeFormat(undefined, { hour: 'numeric' }).resolvedOptions()
      .hourCycle
    return cycle === 'h12' || cycle === 'h11'
  } catch {
    return false
  }
}

/** The exact time of day, e.g. "2:35 PM" or "14:35". */
export function formatClockTime(date: Date, options: TimeFormatOptions = {}): string {
  const hour12 = options.hour12 ?? deviceUses12Hour()
  return new Intl.DateTimeFormat(options.locale, {
    hour: hour12 ? 'numeric' : '2-digit',
    minute: '2-digit',
    hour12,
  }).format(date)
}

function startOfLocalDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
}

/**
 * When a conversation last had a message, for the inbox list:
 *
 *   today             → the exact time     "2:35 PM"
 *   yesterday         → `yesterdayLabel`   "Yesterday"
 *   earlier this week → the weekday        "Mon"
 *   older             → the date           "12 Nov" (with the year if it differs)
 *
 * A bare time would be misleading on an old conversation, so only
 * today's messages show one.
 */
export function formatListTime(
  date: Date,
  now: Date,
  options: TimeFormatOptions & { yesterdayLabel: string },
): string {
  const dayMs = 24 * 60 * 60 * 1000
  // Whole local calendar days between the two — rounded, so a day that
  // is 23 or 25 hours long (daylight saving) still counts as one.
  const days = Math.round((startOfLocalDay(now) - startOfLocalDay(date)) / dayMs)

  if (days <= 0) return formatClockTime(date, options)
  if (days === 1) return options.yesterdayLabel
  if (days < 7) {
    return new Intl.DateTimeFormat(options.locale, { weekday: 'short' }).format(date)
  }
  return new Intl.DateTimeFormat(options.locale, {
    day: 'numeric',
    month: 'short',
    ...(date.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
  }).format(date)
}
