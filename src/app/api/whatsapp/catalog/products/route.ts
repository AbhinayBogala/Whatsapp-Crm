import { NextResponse } from 'next/server'

import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { decrypt } from '@/lib/whatsapp/encryption'
import { listCatalogProducts } from '@/lib/whatsapp/meta-api'
import type { CatalogProduct } from '@/lib/commerce/catalog'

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
        { error: 'No catalog connected. An admin can add it in Settings → WhatsApp.', code: 'no_catalog' },
        { status: 400 },
      )
    }

    const after = new URL(request.url).searchParams.get('after')
    try {
      const page = await listCatalogProducts({
        catalogId: config.catalog_id as string,
        accessToken: decrypt(config.access_token as string),
        after,
        limit: 100,
      })
      const products: CatalogProduct[] = page.products
        .filter((p) => p.retailer_id)
        .map((p) => ({
          retailer_id: p.retailer_id,
          name: p.name,
          price: p.price ?? null,
          image_url: p.image_url ?? null,
          availability: p.availability ?? null,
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
