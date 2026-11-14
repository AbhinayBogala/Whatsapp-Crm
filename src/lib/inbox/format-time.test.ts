import { describe, expect, it } from 'vitest'

import { formatClockTime, formatListTime } from './format-time'

// Dates are built from local parts, so the tests pass in any timezone.
const now = new Date(2026, 10, 14, 16, 0) // Sat 14 Nov 2026, 16:00 local
const opts = { locale: 'en', yesterdayLabel: 'Yesterday' }

describe('formatClockTime', () => {
  const time = new Date(2026, 10, 14, 14, 5)

  it('shows the exact time in 12-hour form', () => {
    expect(formatClockTime(time, { locale: 'en', hour12: true })).toMatch(/^2:05\s?PM$/)
  })

  it('shows the exact time in 24-hour form', () => {
    expect(formatClockTime(time, { locale: 'en', hour12: false })).toBe('14:05')
  })
})

describe('formatListTime', () => {
  it('shows the exact time for a message from today, however recent', () => {
    const fiveMinutesAgo = new Date(2026, 10, 14, 15, 55)
    expect(formatListTime(fiveMinutesAgo, now, { ...opts, hour12: true })).toMatch(
      /^3:55\s?PM$/,
    )
    expect(formatListTime(new Date(2026, 10, 14, 0, 1), now, { ...opts, hour12: false })).toBe(
      '00:01',
    )
  })

  it('says "Yesterday" for the previous calendar day, even under 24 hours ago', () => {
    expect(formatListTime(new Date(2026, 10, 13, 23, 59), now, opts)).toBe('Yesterday')
  })

  it('shows the weekday for earlier this week', () => {
    expect(formatListTime(new Date(2026, 10, 9, 10, 0), now, opts)).toBe('Mon')
  })

  it('shows the date for anything older', () => {
    expect(formatListTime(new Date(2026, 10, 1, 10, 0), now, opts)).toMatch(/Nov/)
    expect(formatListTime(new Date(2026, 10, 1, 10, 0), now, opts)).not.toMatch(/2026/)
  })

  it('adds the year when it is not this year', () => {
    expect(formatListTime(new Date(2025, 11, 25, 10, 0), now, opts)).toMatch(/2025/)
  })
})
