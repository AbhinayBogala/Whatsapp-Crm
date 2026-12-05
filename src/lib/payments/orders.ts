import type { OrderItem } from '@/lib/commerce/catalog'

import { roundAmount } from './money'

/**
 * Items typed by the team: a name, quantity and price each. Returns an
 * error message for the first bad line.
 */
export function parseManualItems(raw: unknown, currency: string): { items: OrderItem[] } | { error: string } {
  if (!Array.isArray(raw) || raw.length === 0) return { error: 'Add at least one item.' }
  if (raw.length > 100) return { error: 'An order can have at most 100 items.' }
  const items: OrderItem[] = []
  for (const [i, line] of raw.entries()) {
    const r = line as { name?: unknown; quantity?: unknown; price?: unknown; product_retailer_id?: unknown }
    const name = typeof r.name === 'string' ? r.name.trim().slice(0, 200) : ''
    const quantity = Math.round(Number(r.quantity))
    const price = Number(r.price)
    if (!name) return { error: `Item ${i + 1} needs a name.` }
    if (!Number.isFinite(quantity) || quantity < 1 || quantity > 100_000) {
      return { error: `Item ${i + 1}: quantity must be a whole number of at least 1.` }
    }
    if (!Number.isFinite(price) || price < 0 || price > 100_000_000) {
      return { error: `Item ${i + 1}: enter a price.` }
    }
    items.push({
      product_retailer_id:
        typeof r.product_retailer_id === 'string' && r.product_retailer_id.trim()
          ? r.product_retailer_id.trim().slice(0, 100)
          : `manual-${i + 1}`,
      name,
      quantity,
      item_price: roundAmount(price, currency),
      currency,
    })
  }
  return { items }
}
