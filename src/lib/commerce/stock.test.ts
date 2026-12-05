import { describe, expect, it } from 'vitest'

import { nextStock, quantitiesByProduct, quantitiesToReturn, stockDirectionFor, stockSummary, withStockTaken } from './stock'

describe('stock follows orders', () => {
  it('takes stock on paid or confirmed-and-later, puts it back on cancel', () => {
    expect(stockDirectionFor('new')).toBeNull()
    expect(stockDirectionFor('new', true)).toBe('take')
    for (const s of ['confirmed', 'packed', 'shipped', 'delivered']) expect(stockDirectionFor(s)).toBe('take')
    expect(stockDirectionFor('cancelled')).toBe('return')
    expect(stockDirectionFor(undefined)).toBeNull()
  })

  it('adds up the same product across lines and skips bad lines', () => {
    const q = quantitiesByProduct([
      { product_retailer_id: 'A', quantity: 2, item_price: 1, currency: 'INR' },
      { product_retailer_id: 'B', quantity: 1, item_price: 1, currency: 'INR' },
      { product_retailer_id: 'A', quantity: 3, item_price: 1, currency: 'INR' },
      { product_retailer_id: '', quantity: 3, item_price: 1, currency: 'INR' },
      { product_retailer_id: 'C', quantity: 0, item_price: 1, currency: 'INR' },
    ])
    expect(Object.fromEntries(q)).toEqual({ A: 5, B: 1 })
    expect(quantitiesByProduct(null).size).toBe(0)
  })

  it('shows stock set, sold and left', () => {
    // Our record wins.
    expect(stockSummary({ stock_set: 50, sold: 3 }, 100, 47)).toEqual({ stockSet: 50, sold: 3, left: 47 })
    // No record: Meta's first inventory stands in for the stock set.
    expect(stockSummary(null, 100, 99)).toEqual({ stockSet: 100, sold: 1, left: 99 })
    // Meta's first value lower than what's left (restocked): no sales shown.
    expect(stockSummary(null, 10, 40)).toEqual({ stockSet: 40, sold: 0, left: 40 })
    // No limit: nothing to show.
    expect(stockSummary(null, 100, null)).toBeNull()
  })

  it('never goes below zero', () => {
    expect(nextStock(100, 2, 'take')).toBe(98)
    expect(nextStock(1, 5, 'take')).toBe(0)
    expect(nextStock(98, 2, 'return')).toBe(100)
  })
})

describe('cancel puts back only what was taken', () => {
  const line = (id: string, quantity: number) => ({ product_retailer_id: id, quantity, item_price: 10, currency: 'INR' })

  it('records what each product gave, once per product', () => {
    const items = withStockTaken([line('a', 2), line('a', 1), line('b', 3)], new Map([['a', 3], ['b', 1]]))
    expect(items.map((i) => i.stock_taken)).toEqual([3, undefined, 1])
  })

  it('returns what was taken, else the quantity ordered', () => {
    const taken = withStockTaken([line('a', 3), line('b', 2)], new Map([['a', 1], ['b', 0]]))
    expect([...quantitiesToReturn(taken)]).toEqual([['a', 1]])
    expect([...quantitiesToReturn([line('a', 3)])]).toEqual([['a', 3]])
  })
})
