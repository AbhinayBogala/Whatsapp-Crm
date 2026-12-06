import { toMinor } from '@/lib/payments/money'
import type { CatalogProductInput } from '@/lib/whatsapp/meta-api'

export const RETAILER_ID_RE = /^[A-Za-z0-9._-]{1,100}$/

/**
 * Check a product typed in DevilX before sending it to Meta's catalog.
 * Meta needs a name, description, price, image, link and availability.
 */
export function parseProductInput(
  raw: unknown,
  fallbackUrl?: string,
): { product: CatalogProductInput; retailerId: string | null } | { error: string } {
  if (!raw || typeof raw !== 'object') return { error: 'Invalid product.' }
  const r = raw as Record<string, unknown>
  const str = (k: string, max: number) => (typeof r[k] === 'string' ? (r[k] as string).trim().slice(0, max) : '')
  const name = str('name', 150)
  const description = str('description', 5000)
  const currency = (str('currency', 3) || 'INR').toUpperCase()
  const price = Number(r.price)
  const imageUrl = str('image_url', 2000)
  const url = str('url', 2000) || (fallbackUrl ?? '')
  const brand = str('brand', 100)
  const retailerId = str('retailer_id', 100)
  // Units in stock; blank means no limit.
  const rawStock = typeof r.inventory === 'number' ? String(r.inventory) : str('inventory', 12)
  const inventory = rawStock === '' ? null : Number(rawStock)
  if (!name) return { error: 'Give the product a name.' }
  if (!description) return { error: 'Add a short description.' }
  if (!/^[A-Z]{3}$/.test(currency)) return { error: 'Currency must be a 3-letter code like INR.' }
  if (!Number.isFinite(price) || price <= 0 || price > 100_000_000) return { error: 'Enter a price above 0.' }
  if (!/^https:\/\/\S+$/i.test(imageUrl)) return { error: 'Add a product image.' }
  if (!/^https?:\/\/\S+$/i.test(url)) return { error: 'Add a link to the product (your website or store page).' }
  if (inventory !== null && (!Number.isInteger(inventory) || inventory < 0 || inventory > 1_000_000)) {
    return { error: 'Stock quantity must be a whole number from 0 to 1,000,000, or blank for no limit.' }
  }
  // Sale price: a number below the price; '' or null stops a sale.
  let sale: CatalogProductInput['sale'] | undefined
  if (r.sale_price === '' || r.sale_price === null) sale = 'end'
  else if (r.sale_price !== undefined) {
    const salePrice = Number(r.sale_price)
    if (!Number.isFinite(salePrice) || salePrice <= 0) return { error: 'Enter a sale price above 0, or leave it blank.' }
    if (salePrice >= price) return { error: 'The sale price must be lower than the regular price.' }
    let ends: string | null = null
    if (typeof r.sale_ends === 'string' && r.sale_ends.trim()) {
      const d = new Date(r.sale_ends)
      if (Number.isNaN(d.getTime())) return { error: 'Pick a valid sale end date.' }
      if (d.getTime() <= Date.now()) return { error: 'The sale end date must be in the future.' }
      ends = d.toISOString()
    }
    sale = { price_minor: toMinor(salePrice, currency), ends }
  }
  if (retailerId && !RETAILER_ID_RE.test(retailerId)) {
    return { error: 'The product code can use letters, numbers, dots, dashes and underscores.' }
  }
  return {
    retailerId: retailerId || null,
    product: {
      name,
      description,
      price_minor: toMinor(price, currency),
      currency,
      image_url: imageUrl,
      url,
      // No stock left means out of stock, whatever was picked.
      availability: inventory === 0 || r.availability === 'out of stock' ? 'out of stock' : 'in stock',
      ...(inventory !== null ? { inventory } : {}),
      ...(brand ? { brand } : {}),
      ...(sale ? { sale } : {}),
    },
  }
}

/** Meta reports prices as text like "₹1,499.00"; read the number back. */
export function parseMetaPrice(price: string | null | undefined): number | null {
  if (!price) return null
  const n = Number(price.replace(/[^0-9.]/g, ''))
  return Number.isFinite(n) ? n : null
}

/** Meta's catalog errors, in words an admin can act on. */
export function explainCatalogError(err: unknown): string {
  const message = err instanceof Error ? err.message : 'Meta did not accept the product.'
  if (/permission|#10|#200|catalog_management/i.test(message)) {
    return 'Meta refused: your WhatsApp access token needs the catalog_management permission. Create a new token with it and save it in Settings → WhatsApp.'
  }
  return message
}

/** Errors from creating or linking a catalog, in words an admin can act on. */
export function explainCatalogSetupError(err: unknown): string {
  const message = err instanceof Error ? err.message : 'Meta did not create the catalog.'
  if (/terms|tos|commerce manager/i.test(message)) {
    return 'Meta needs your business to accept its commerce terms first. Open Commerce Manager (business.facebook.com/commerce) once, create any catalog to accept the terms, then try again.'
  }
  if (/permission|#10|#200|#100.*business|catalog_management|business_management/i.test(message)) {
    return 'Meta refused: your WhatsApp access token needs the catalog_management and business_management permissions. Create a new System User token with both and save it in Settings → WhatsApp. Meta said: ' + message
  }
  return message
}

/**
 * A product's review for WhatsApp. Meta keeps the general review_status
 * empty and reports each channel in capability_to_review_status, so the
 * WHATSAPP entry wins. Returns approved, pending, rejected, outdated or
 * unreviewed.
 */
export function whatsappReviewStatus(p: {
  review_status?: string | null
  capability_to_review_status?: { key?: string; value?: string }[] | null
}): string {
  const channel = p.capability_to_review_status?.find((c) => c.key === 'WHATSAPP')?.value
  const raw = (channel || p.review_status || '').toLowerCase()
  if (raw === 'approved') return 'approved'
  if (raw === 'rejected') return 'rejected'
  if (raw === 'outdated') return 'outdated'
  if (raw === 'pending' || raw === 'in_review') return 'pending'
  return 'unreviewed'
}
