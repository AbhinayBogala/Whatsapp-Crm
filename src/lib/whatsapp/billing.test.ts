import { describe, expect, it } from 'vitest'
import {
  chunk,
  monthRange,
  recentMonths,
  summarizeMessaging,
  summarizePricing,
  summarizeTemplates,
} from './billing'

const day = (d: number) => Date.UTC(2026, 11, d) / 1000

describe('monthRange', () => {
  const now = new Date('2026-12-07T10:00:00Z')

  it('clips the current month to now', () => {
    const r = monthRange('2026-12', now)!
    expect(r.start).toBe(Date.UTC(2026, 11, 1) / 1000)
    expect(r.end).toBe(Math.floor(now.getTime() / 1000))
    expect(r.current).toBe(true)
  })

  it('covers a whole past month', () => {
    const r = monthRange('2026-11', now)!
    expect(r.start).toBe(Date.UTC(2026, 10, 1) / 1000)
    expect(r.end).toBe(Date.UTC(2026, 11, 1) / 1000)
    expect(r.current).toBe(false)
  })

  it('refuses bad values and future months', () => {
    expect(monthRange('2026-13', now)).toBeNull()
    expect(monthRange('12-2026', now)).toBeNull()
    expect(monthRange('2027-01', now)).toBeNull()
  })
})

describe('recentMonths', () => {
  it('lists months newest first across a year boundary', () => {
    expect(recentMonths(3, new Date('2026-01-15T00:00:00Z'))).toEqual([
      '2026-01',
      '2025-12',
      '2025-11',
    ])
  })
})

describe('summarizePricing', () => {
  it('adds up cost, paid and free messages by category and day', () => {
    const s = summarizePricing([
      { start: day(1), end: day(2), pricing_category: 'MARKETING', pricing_type: 'REGULAR', volume: 10, cost: 8.5 },
      { start: day(2), end: day(3), pricing_category: 'MARKETING', pricing_type: 'REGULAR', volume: 5, cost: 4.25 },
      { start: day(2), end: day(3), pricing_category: 'SERVICE', pricing_type: 'FREE_CUSTOMER_SERVICE', volume: 40, cost: 0 },
      { start: day(2), end: day(3), pricing_category: 'UTILITY', pricing_type: 'REGULAR', volume: 3, cost: 0.345 },
    ])
    expect(s.totalCost).toBe(13.095)
    expect(s.totalVolume).toBe(58)
    expect(s.paidVolume).toBe(18)
    expect(s.freeVolume).toBe(40)
    expect(s.costAvailable).toBe(true)
    expect(s.byCategory.map((c) => c.category)).toEqual(['MARKETING', 'UTILITY', 'SERVICE'])
    expect(s.byCategory[0]).toMatchObject({ volume: 15, paidVolume: 15, cost: 12.75, costPerPaid: 0.85 })
    expect(s.byCategory[2]).toMatchObject({ volume: 40, paidVolume: 0, costPerPaid: null })
    expect(s.daily).toEqual([
      { date: '2026-12-01', cost: 8.5, volume: 10 },
      { date: '2026-12-02', cost: 4.595, volume: 48 },
    ])
  })

  it('fills quiet days in the range', () => {
    const range = monthRange('2026-12', new Date('2026-12-04T12:00:00Z'))!
    const s = summarizePricing(
      [{ start: day(2), pricing_category: 'MARKETING', pricing_type: 'REGULAR', volume: 1, cost: 1 } as never],
      range,
    )
    expect(s.daily.map((d) => d.date)).toEqual(['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04'])
  })

  it('notices when Meta shares counts but no costs', () => {
    const s = summarizePricing([
      { start: day(1), end: day(2), pricing_category: 'MARKETING', pricing_type: 'REGULAR', volume: 4 },
    ])
    expect(s.costAvailable).toBe(false)
    expect(s.byCategory[0].costPerPaid).toBeNull()
  })
})

describe('summarizeMessaging', () => {
  it('totals sent and delivered', () => {
    const s = summarizeMessaging([
      { start: day(1), sent: 10, delivered: 9 },
      { start: day(2), sent: 5, delivered: 5 },
    ])
    expect(s).toMatchObject({ sent: 15, delivered: 14 })
    expect(s.daily).toHaveLength(2)
  })
})

describe('summarizeTemplates', () => {
  it('joins names and works out cost per delivered message', () => {
    const rows = summarizeTemplates(
      [
        {
          template_id: 't1',
          sent: 10,
          delivered: 8,
          read: 5,
          clicked: [{ count: 2 }, { count: 1 }],
          cost: [{ type: 'amount_spent', value: 6 }, { type: 'cost_per_delivered', value: 0.75 }],
        },
        { template_id: 't1', sent: 2, delivered: 2, read: 2, cost: [{ type: 'amount_spent', value: 1.5 }] },
        { template_id: 't2', sent: 1, delivered: 1, read: 0 },
      ],
      [{ metaTemplateId: 't1', name: 'order_update', language: 'en', category: 'UTILITY' }],
    )
    expect(rows[0]).toMatchObject({
      templateId: 't1',
      name: 'order_update',
      sent: 12,
      delivered: 10,
      read: 7,
      clicked: 3,
      amountSpent: 7.5,
      costPerDelivered: 0.75,
    })
    // Unknown locally: shown by id, no cost.
    expect(rows[1]).toMatchObject({ templateId: 't2', name: 't2', amountSpent: null, costPerDelivered: null })
  })
})

describe('chunk', () => {
  it('splits into groups of ten', () => {
    expect(chunk(Array.from({ length: 23 }, (_, i) => i), 10).map((c) => c.length)).toEqual([10, 10, 3])
  })
})
