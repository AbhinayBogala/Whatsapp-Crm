import { describe, expect, it } from 'vitest'

import { DEFAULT_WEEKLY_HOURS, type WeeklyHours } from './business-hours'
import {
  DESCRIPTION_MAX,
  formatProfileHours,
  hasProfileHours,
  PROFILE_HOURS_HEADING,
  stripProfileHours,
  to12h,
  withProfileHours,
} from './profile-hours'

const closed = { enabled: false, open: '10:00', close: '14:00' }

describe('to12h', () => {
  it('formats 24-hour times', () => {
    expect(to12h('09:00')).toBe('9 AM')
    expect(to12h('13:30')).toBe('1:30 PM')
    expect(to12h('00:00')).toBe('12 AM')
    expect(to12h('12:05')).toBe('12:05 PM')
  })
})

describe('formatProfileHours', () => {
  it('groups days with the same hours', () => {
    expect(formatProfileHours(DEFAULT_WEEKLY_HOURS)).toBe(`${PROFILE_HOURS_HEADING}\nMon–Fri: 9 AM – 6 PM\nSat, Sun: Closed`)
  })

  it('lists single days and odd weeks', () => {
    const week: WeeklyHours = {
      ...DEFAULT_WEEKLY_HOURS,
      wed: closed,
      sat: { enabled: true, open: '10:00', close: '14:00' },
      sun: closed,
    }
    expect(formatProfileHours(week)).toBe(
      `${PROFILE_HOURS_HEADING}\nMon, Tue: 9 AM – 6 PM\nWed: Closed\nThu, Fri: 9 AM – 6 PM\nSat: 10 AM – 2 PM\nSun: Closed`,
    )
  })

  it('says Closed when no day is open', () => {
    const week = Object.fromEntries(Object.keys(DEFAULT_WEEKLY_HOURS).map((d) => [d, closed])) as WeeklyHours
    expect(formatProfileHours(week)).toBe(`${PROFILE_HOURS_HEADING}\nClosed`)
  })
})

describe('withProfileHours', () => {
  const section = formatProfileHours(DEFAULT_WEEKLY_HOURS)

  it('adds the section after the merchant’s own text', () => {
    const r = withProfileHours('Handmade sarees from Hyderabad.', section)
    expect(r).toEqual({ ok: true, description: `Handmade sarees from Hyderabad.\n\n${section}` })
  })

  it('replaces an old section and keeps the rest', () => {
    const old = `Shop text\n\n${PROFILE_HOURS_HEADING}\nMon–Sun: 8 AM – 8 PM`
    const r = withProfileHours(old, section)
    expect(r.ok && r.description).toBe(`Shop text\n\n${section}`)
    expect(hasProfileHours(old)).toBe(true)
    expect(stripProfileHours(old)).toBe('Shop text')
  })

  it('removes the section', () => {
    expect(withProfileHours(`Shop text\n\n${section}`, null)).toEqual({ ok: true, description: 'Shop text' })
    expect(withProfileHours('', section)).toEqual({ ok: true, description: section })
  })

  it('refuses to pass Meta’s 512-character limit', () => {
    const r = withProfileHours('x'.repeat(DESCRIPTION_MAX), section)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.over).toBe(2 + section.length)
  })
})
