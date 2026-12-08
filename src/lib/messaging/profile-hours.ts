// ============================================================
// Business hours on the WhatsApp profile.
//
// Meta's Cloud API has no business-hours field on the profile (only
// about, description, address, email, websites, category, photo), so
// DevilX keeps the hours as a section at the END of the profile
// description, starting with PROFILE_HOURS_HEADING:
//
//   <the merchant's own description>
//
//   🕘 Business hours
//   Mon–Fri: 9 AM – 6 PM
//   Sat: 10 AM – 2 PM
//   Sun: Closed
//
// Updating replaces only that section; the merchant's text is kept.
// ============================================================

import { WEEKDAYS, type DayHours, type Weekday, type WeeklyHours } from './business-hours'

export const PROFILE_HOURS_HEADING = '🕘 Business hours'

/** Meta's limit on the profile description. */
export const DESCRIPTION_MAX = 512

const DAY_LABEL: Record<Weekday, string> = {
  mon: 'Mon',
  tue: 'Tue',
  wed: 'Wed',
  thu: 'Thu',
  fri: 'Fri',
  sat: 'Sat',
  sun: 'Sun',
}

/** "09:00" → "9 AM", "13:30" → "1:30 PM", "00:00" → "12 AM". */
export function to12h(time: string): string {
  const [h, m] = time.split(':').map(Number)
  const suffix = h < 12 ? 'AM' : 'PM'
  const hour = h % 12 === 0 ? 12 : h % 12
  return m ? `${hour}:${String(m).padStart(2, '0')} ${suffix}` : `${hour} ${suffix}`
}

function dayText(d: DayHours): string {
  return d.enabled ? `${to12h(d.open)} – ${to12h(d.close)}` : 'Closed'
}

/**
 * The hours section: days with the same times are grouped
 * ("Mon–Fri: 9 AM – 6 PM"), and a week with no open day says so.
 */
export function formatProfileHours(hours: WeeklyHours): string {
  if (!WEEKDAYS.some((d) => hours[d].enabled)) return `${PROFILE_HOURS_HEADING}\nClosed`
  const lines: string[] = []
  let start = 0
  for (let i = 1; i <= WEEKDAYS.length; i++) {
    const same = i < WEEKDAYS.length && dayText(hours[WEEKDAYS[i]]) === dayText(hours[WEEKDAYS[start]])
    if (same) continue
    const first = DAY_LABEL[WEEKDAYS[start]]
    const last = DAY_LABEL[WEEKDAYS[i - 1]]
    const days = i - 1 === start ? first : i - 1 === start + 1 ? `${first}, ${last}` : `${first}–${last}`
    lines.push(`${days}: ${dayText(hours[WEEKDAYS[start]])}`)
    start = i
  }
  return [PROFILE_HOURS_HEADING, ...lines].join('\n')
}

/** Whether the description already carries DevilX's hours section. */
export function hasProfileHours(description: string): boolean {
  return description.includes(PROFILE_HOURS_HEADING)
}

/** The description without DevilX's hours section. */
export function stripProfileHours(description: string): string {
  const at = description.indexOf(PROFILE_HOURS_HEADING)
  return (at === -1 ? description : description.slice(0, at)).replace(/\s+$/, '')
}

/**
 * The description with the hours section added (or replaced), or
 * removed when `section` is null. Fails when the result would pass
 * Meta's 512-character limit, saying how many characters too long.
 */
export function withProfileHours(
  description: string,
  section: string | null,
): { ok: true; description: string } | { ok: false; over: number } {
  const own = stripProfileHours(description)
  const next = section ? (own ? `${own}\n\n${section}` : section) : own
  if (next.length > DESCRIPTION_MAX) return { ok: false, over: next.length - DESCRIPTION_MAX }
  return { ok: true, description: next }
}
