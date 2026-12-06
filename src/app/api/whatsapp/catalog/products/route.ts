import { NextResponse } from 'next/server'

import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { decrypt } from '@/lib/whatsapp/encryption'
import { activeSale, createCatalogProduct, listCatalogProducts, productStock } from '@/lib/whatsapp/meta-api'
import { explainCatalogError, parseProductInput, whatsappReviewStatus } from '@/lib/commerce/product-input'
import { publicOrigin } from '@/lib/payments/server'
import { randomCode } from '@/lib/payments/money'
import type { CatalogProduct } from '@/lib/commerce/catalog'
import { recordStockSet, stockSummary } from '@/lib/commerce/stock'
import { gstRateInput, saveProductGstRate } from '@/lib/payments/server'
import { supabaseAdmin } from '@/lib/automations/admin-client'

/**
 * GET /api/whatsapp/catalog/products?after=<cursor>  (agent+)
 * One page of products from the connected catalog, for the inbox's
 * product picker.
 */
export async function GET(request: Request) {
  try {
    const { supabase, accountId, userId } = await requireRole('agent')
    const limit = checkRateLimit(`catalog:${userId}`, RATE_LIMITS.send)
    if (!limit.success) return rateLimitResponse(limit)

    const { data: config } = await supabase
      .from('whatsapp_config')
      .select('catalog_id, access_token')
      .eq('account_id', accountId)
      .maybeSingle()
    if (!config?.catalog_id) {
      return NextResponse.json(
        { error: 'No catalog connected. An admin can connect it on the Products page.', code: 'no_catalog' },
        { status: 400 },
      )
    }

    const search = new URL(request.url).searchParams
    const after = search.get('after')
    const detailed = search.get('detailed') === '1'
    try {
      const page = await listCatalogProducts({
        catalogId: config.catalog_id as string,
        accessToken: decrypt(config.access_token as string),
        after,
        limit: 100,
        detailed,
      })
      // Stock set by hand and sold since (migration 070; empty before it).
      const counts = new Map<string, { stock_set: number; sold: number }>()
      if (detailed) {
        const { data: rows } = await supabase
          .from('product_stock')
          .select('retailer_id, stock_set, sold')
          .eq('account_id', accountId)
        for (const r of rows ?? []) counts.set(r.retailer_id as string, { stock_set: Number(r.stock_set), sold: Number(r.sold) })
      }
      // Each product's own GST rate (migration 072; empty before it).
      const gstRates = new Map<string, number>()
      if (detailed) {
        const { data: rows } = await supabase.from('product_gst').select('retailer_id, rate').eq('account_id', accountId)
        for (const r of rows ?? []) gstRates.set(r.retailer_id as string, Number(r.rate))
      }
      const products: CatalogProduct[] = page.products
        .filter((p) => p.retailer_id)
        .map((p) => ({
          retailer_id: p.retailer_id,
          name: p.name,
          price: p.price ?? null,
          image_url: p.image_url ?? null,
          availability: p.availability ?? null,
          ...(detailed
            ? {
                id: p.id,
                description: p.description ?? null,
                url: p.url ?? null,
                currency: p.currency ?? null,
                brand: p.brand ?? null,
                inventory: productStock(p),
                ...(() => {
                  const s = stockSummary(counts.get(p.retailer_id), p.inventory, productStock(p))
                  return s ? { stock_set: s.stockSet, sold: s.sold } : { stock_set: null, sold: null }
                })(),
                review_status: whatsappReviewStatus(p),
                gst_rate: gstRates.get(p.retailer_id) ?? null,
                ...(() => {
                  const sale = activeSale(p)
                  return { sale_price: sale?.price ?? null, sale_ends: sale?.ends ?? null }
                })(),
              }
            : {}),
        }))
      return NextResponse.json({ catalogId: config.catalog_id, products, next: page.next })
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Meta did not return the products.'
      return NextResponse.json({ error: message }, { status: 502 })
    }
  } catch (error) {
    return toErrorResponse(error)
  }
}

/**
 * POST /api/whatsapp/catalog/products  (admin+)
 * Add a product to the connected catalog. Meta reviews every product
 * against its commerce policies before it shows in WhatsApp.
 */
export async function POST(request: Request) {
  try {
    const { supabase, accountId, userId } = await requireRole('admin')
    const limit = checkRateLimit(`whatsapp-admin:${userId}`, RATE_LIMITS.whatsappAdmin)
    if (!limit.success) return rateLimitResponse(limit)
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
    const parsed = parseProductInput(body, publicOrigin(request.url))
    if ('error' in parsed) return NextResponse.json({ error: parsed.error }, { status: 400 })
    const gst = gstRateInput(body?.gst_rate)
    if (gst && 'error' in gst) return NextResponse.json({ error: gst.error }, { status: 400 })

    const { data: config } = await supabase
      .from('whatsapp_config')
      .select('catalog_id, access_token')
      .eq('account_id', accountId)
      .maybeSingle()
    if (!config?.catalog_id) {
      return NextResponse.json({ error: 'Connect your catalog on the Products page first.' }, { status: 400 })
    }
    try {
      const retailerId = parsed.retailerId ?? `P${randomCode(8)}`
      const created = await createCatalogProduct({
        catalogId: config.catalog_id as string,
        accessToken: decrypt(config.access_token as string),
        retailerId,
        product: parsed.product,
      })
      await recordStockSet(supabaseAdmin(), { accountId, retailerId, stock: parsed.product.inventory ?? null })
      const warning =
        gst && gst.rate !== null ? await saveProductGstRate(supabaseAdmin(), { accountId, retailerId, rate: gst.rate }) : null
      return NextResponse.json({ id: created.id, warning })
    } catch (err) {
      return NextResponse.json({ error: explainCatalogError(err) }, { status: 502 })
    }
  } catch (error) {
    return toErrorResponse(error)
  }
}

