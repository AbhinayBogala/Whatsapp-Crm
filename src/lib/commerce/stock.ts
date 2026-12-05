import type { SupabaseClient } from '@supabase/supabase-js'

import type { OrderItem } from '@/lib/commerce/catalog'
import { decrypt } from '@/lib/whatsapp/encryption'
import { listCatalogProducts, productStock, setCatalogProductStock } from '@/lib/whatsapp/meta-api'

/**
 * Stock follows orders:
 *   * taken when an order is paid, or moved to confirmed, packed,
 *     shipped or delivered (whichever comes first);
 *   * put back when an order whose stock was taken is cancelled.
 * `orders.stock_applied` (migration 069) records which way it went, so a
 * change is never counted twice. Products with no stock number set have
 * no limit and are left alone.
 */
export type StockDirection = 'take' | 'return'

/** Order statuses that take stock. */
export const STOCK_TAKING_STATUSES = ['confirmed', 'packed', 'shipped', 'delivered'] as const

export function stockDirectionFor(status: string | undefined, paid = false): StockDirection | null {
  if (status === 'cancelled') return 'return'
  if (paid || (STOCK_TAKING_STATUSES as readonly string[]).includes(status ?? '')) return 'take'
  return null
}

/** Units per product: the same product on two lines counts once, summed. */
export function quantitiesByProduct(items: OrderItem[] | null | undefined): Map<string, number> {
  const out = new Map<string, number>()
  for (const item of items ?? []) {
    const id = item.product_retailer_id?.trim()
    const qty = Math.floor(Number(item.quantity))
    if (!id || !Number.isFinite(qty) || qty <= 0) continue
    out.set(id, (out.get(id) ?? 0) + qty)
  }
  return out
}

/**
 * Units to put back per product when an order is cancelled: what was
 * actually taken (stock can't go below zero, so an order for more than
 * was left took less), else the quantity ordered.
 */
export function quantitiesToReturn(items: OrderItem[] | null | undefined): Map<string, number> {
  const ordered = quantitiesByProduct(items)
  const taken = new Map<string, number>()
  for (const item of items ?? []) {
    const id = item.product_retailer_id?.trim()
    if (!id || typeof item.stock_taken !== 'number') continue
    taken.set(id, (taken.get(id) ?? 0) + Math.max(0, Math.floor(item.stock_taken)))
  }
  const out = new Map<string, number>()
  for (const [id, qty] of ordered) {
    const n = taken.has(id) ? taken.get(id)! : qty
    if (n > 0) out.set(id, n)
  }
  return out
}

/** Record on the order's lines how many units each product gave. */
export function withStockTaken(items: OrderItem[], taken: Map<string, number>): OrderItem[] {
  const seen = new Set<string>()
  return items.map((item) => {
    const { stock_taken: _old, ...rest } = item
    void _old
    const id = item.product_retailer_id?.trim()
    // Once per product, on its first line.
    if (!id || seen.has(id) || !taken.has(id)) return rest
    seen.add(id)
    return { ...rest, stock_taken: taken.get(id)! }
  })
}

/** The stock after an order: never below zero. */
export function nextStock(current: number, qty: number, direction: StockDirection): number {
  return Math.max(0, direction === 'take' ? current - qty : current + qty)
}

export interface StockChange {
  retailerId: string
  name: string
  before: number
  after: number
}

export interface StockResult {
  /** False when nothing was done (already done, or migration 069 missing). */
  applied: boolean
  changes: StockChange[]
  errors: string[]
}

/**
 * Take or put back the stock for one order in the Meta catalog. Never
 * throws: an order must save even when Meta can't be reached.
 */
export async function applyOrderStock(
  db: SupabaseClient,
  args: { accountId: string; orderId: string; direction: StockDirection },
): Promise<StockResult> {
  const none: StockResult = { applied: false, changes: [], errors: [] }
  try {
    // Claim the change first, so two requests can't both apply it.
    const { data: claimed, error: claimError } = await db
      .from('orders')
      .update({ stock_applied: args.direction === 'take' })
      .eq('id', args.orderId)
      .eq('account_id', args.accountId)
      .eq('stock_applied', args.direction !== 'take')
      .select('items')
      .maybeSingle()
    if (claimError) {
      // Most likely migration 069 isn't applied yet.
      console.warn('[stock] skipped:', claimError.message)
      return none
    }
    if (!claimed) return none

    const items = (claimed.items ?? []) as OrderItem[]
    const wanted = args.direction === 'take' ? quantitiesByProduct(items) : quantitiesToReturn(items)
    if (!wanted.size) return { applied: true, changes: [], errors: [] }

    const { data: config } = await db
      .from('whatsapp_config')
      .select('catalog_id, access_token')
      .eq('account_id', args.accountId)
      .maybeSingle()
    if (!config?.catalog_id || !config.access_token) {
      return { applied: true, changes: [], errors: ['No catalog connected.'] }
    }
    const accessToken = decrypt(config.access_token as string)

    const { products } = await listCatalogProducts({
      catalogId: config.catalog_id as string,
      accessToken,
      retailerIds: [...wanted.keys()].slice(0, 100),
      limit: 100,
      detailed: true,
    })

    const result: StockResult = { applied: true, changes: [], errors: [] }
    // What each product really gave, so a cancel puts back only that.
    const taken = new Map<string, number>()
    for (const p of products) {
      const qty = wanted.get(p.retailer_id)
      const before = productStock(p)
      if (!qty || before === null) continue
      const after = nextStock(before, qty, args.direction)
      if (args.direction === 'take') taken.set(p.retailer_id, before - after)
      if (after === before) continue
      try {
        await setCatalogProductStock({ productId: p.id, accessToken, inventory: after })
        result.changes.push({ retailerId: p.retailer_id, name: p.name, before, after })
        await recordSold(db, {
          accountId: args.accountId,
          retailerId: p.retailer_id,
          delta: args.direction === 'take' ? before - after : -(after - before),
          // First order for a product with no record yet: start from the
          // stock it was created with (Meta's inventory field).
          stockSetIfNew: typeof p.inventory === 'number' && p.inventory >= before ? p.inventory : before,
          after,
        })
      } catch (err) {
        result.errors.push(`${p.name}: ${err instanceof Error ? err.message : String(err)}`)
      }
    }
    if (result.errors.length) console.warn('[stock] some products not updated:', result.errors.join('; '))
    if (args.direction === 'take' && taken.size) {
      // A product Meta didn't update gave nothing.
      for (const e of products) if (!result.changes.some((c) => c.retailerId === e.retailer_id)) taken.set(e.retailer_id, 0)
      await db
        .from('orders')
        .update({ items: withStockTaken(items, taken) })
        .eq('id', args.orderId)
        .eq('account_id', args.accountId)
    }
    return result
  } catch (err) {
    console.warn('[stock] failed:', err instanceof Error ? err.message : String(err))
    return { ...none, errors: [err instanceof Error ? err.message : String(err)] }
  }
}

/** Stock as the Products page shows it: what was set, sold since, left now. */
export interface StockSummary {
  stockSet: number
  sold: number
  left: number
}

/**
 * Work out set / sold / left. `row` is our record (migration 070); without
 * one, Meta's first inventory value stands in for the stock set.
 */
export function stockSummary(
  row: { stock_set: number; sold: number } | null | undefined,
  metaInventory: number | null | undefined,
  left: number | null,
): StockSummary | null {
  if (left === null) return null
  if (row) return { stockSet: row.stock_set, sold: row.sold, left }
  const stockSet = typeof metaInventory === 'number' && metaInventory >= left ? metaInventory : left
  return { stockSet, sold: stockSet - left, left }
}

/**
 * The merchant set a product's stock by hand: start counting sales again.
 * `stock` null means no limit, so there is nothing to count. Never throws.
 */
export async function recordStockSet(
  db: SupabaseClient,
  args: { accountId: string; retailerId: string; stock: number | null },
): Promise<void> {
  try {
    if (args.stock === null) {
      await db.from('product_stock').delete().eq('account_id', args.accountId).eq('retailer_id', args.retailerId)
      return
    }
    const now = new Date().toISOString()
    const { error } = await db.from('product_stock').upsert(
      { account_id: args.accountId, retailer_id: args.retailerId, stock_set: args.stock, sold: 0, set_at: now, updated_at: now },
      { onConflict: 'account_id,retailer_id' },
    )
    if (error) console.warn('[stock] could not record the stock set:', error.message)
  } catch (err) {
    console.warn('[stock] could not record the stock set:', err instanceof Error ? err.message : String(err))
  }
}

/** Add (or, for a cancelled order, take back) units sold. Never throws. */
async function recordSold(
  db: SupabaseClient,
  args: { accountId: string; retailerId: string; delta: number; stockSetIfNew: number; after: number },
): Promise<void> {
  try {
    const { data, error } = await db
      .from('product_stock')
      .select('sold')
      .eq('account_id', args.accountId)
      .eq('retailer_id', args.retailerId)
      .maybeSingle()
    if (error) return // migration 070 not applied yet
    const now = new Date().toISOString()
    if (data) {
      await db
        .from('product_stock')
        .update({ sold: Math.max(0, Number(data.sold) + args.delta), updated_at: now })
        .eq('account_id', args.accountId)
        .eq('retailer_id', args.retailerId)
    } else if (args.delta > 0) {
      await db.from('product_stock').insert({
        account_id: args.accountId,
        retailer_id: args.retailerId,
        stock_set: args.stockSetIfNew,
        sold: Math.max(0, args.stockSetIfNew - args.after),
        updated_at: now,
      })
    }
  } catch (err) {
    console.warn('[stock] could not record the sale:', err instanceof Error ? err.message : String(err))
  }
}
