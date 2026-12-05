import { NextResponse } from 'next/server'

import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { explainCatalogError, parseProductInput } from '@/lib/commerce/product-input'
import { publicOrigin } from '@/lib/payments/server'
import { decrypt } from '@/lib/whatsapp/encryption'
import { deleteCatalogProduct, updateCatalogProduct } from '@/lib/whatsapp/meta-api'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { recordStockSet } from '@/lib/commerce/stock'
import { gstRateInput, saveProductGstRate } from '@/lib/payments/server'

const PRODUCT_ID_RE = /^\d{5,30}$/

async function context(id: string) {
  if (!PRODUCT_ID_RE.test(id)) return { error: NextResponse.json({ error: 'Invalid product.' }, { status: 400 }) }
  const ctx = await requireRole('admin')
  const limit = checkRateLimit(`whatsapp-admin:${ctx.userId}`, RATE_LIMITS.whatsappAdmin)
  if (!limit.success) return { error: rateLimitResponse(limit) }
  const { data: config } = await ctx.supabase
    .from('whatsapp_config')
    .select('catalog_id, access_token')
    .eq('account_id', ctx.accountId)
    .maybeSingle()
  if (!config?.catalog_id || !config.access_token) {
    return { error: NextResponse.json({ error: 'Connect your catalog first.' }, { status: 400 }) }
  }
  return { accessToken: decrypt(config.access_token as string), accountId: ctx.accountId }
}

/** PATCH /api/whatsapp/catalog/products/[id]  (admin+) — change a product. */
export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params
    const ctx = await context(id)
    if ('error' in ctx) return ctx.error
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
    const parsed = parseProductInput(body, publicOrigin(request.url))
    if ('error' in parsed) return NextResponse.json({ error: parsed.error }, { status: 400 })
    const gst = gstRateInput(body?.gst_rate)
    if (gst && 'error' in gst) return NextResponse.json({ error: gst.error }, { status: 400 })
    try {
      await updateCatalogProduct({ productId: id, accessToken: ctx.accessToken, product: parsed.product })
      // A new stock number starts the sold count again; other edits keep it.
      if (body?.stock_changed === true && parsed.retailerId) {
        await recordStockSet(supabaseAdmin(), {
          accountId: ctx.accountId,
          retailerId: parsed.retailerId,
          stock: parsed.product.inventory ?? null,
        })
      }
      const warning =
        gst && parsed.retailerId
          ? await saveProductGstRate(supabaseAdmin(), { accountId: ctx.accountId, retailerId: parsed.retailerId, rate: gst.rate })
          : null
      return NextResponse.json({ ok: true, warning })
    } catch (err) {
      return NextResponse.json({ error: explainCatalogError(err) }, { status: 502 })
    }
  } catch (error) {
    return toErrorResponse(error)
  }
}

/** DELETE /api/whatsapp/catalog/products/[id]  (admin+) — remove a product. */
export async function DELETE(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params
    const ctx = await context(id)
    if ('error' in ctx) return ctx.error
    try {
      await deleteCatalogProduct({ productId: id, accessToken: ctx.accessToken })
      return NextResponse.json({ ok: true })
    } catch (err) {
      return NextResponse.json({ error: explainCatalogError(err) }, { status: 502 })
    }
  } catch (error) {
    return toErrorResponse(error)
  }
}
