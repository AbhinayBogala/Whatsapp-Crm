import { NextResponse } from 'next/server'

import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { decrypt } from '@/lib/whatsapp/encryption'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { explainCatalogSetupError } from '@/lib/commerce/product-input'
import {
  connectCatalogToWaba,
  createBusinessCatalog,
  getWabaOwnerBusiness,
  listWabaCatalogs,
  updateCommerceSettings,
} from '@/lib/whatsapp/meta-api'

const CATALOG_ID_RE = /^\d{5,30}$/

/**
 * GET /api/whatsapp/catalog  (agent+)
 * The catalog connected in Settings. With ?detect=1 (admin+) it also
 * asks Meta which catalogs are linked to the WhatsApp Business Account.
 */
export async function GET(request: Request) {
  try {
    const url = new URL(request.url)
    const detect = url.searchParams.get('detect') === '1'
    const { supabase, accountId } = await requireRole(detect ? 'admin' : 'agent')

    const { data: config } = await supabase
      .from('whatsapp_config')
      .select('catalog_id, waba_id, access_token')
      .eq('account_id', accountId)
      .maybeSingle()
    if (!config) {
      return NextResponse.json({ catalogId: null, connected: false, catalogs: [] })
    }

    let catalogs: { id: string; name?: string }[] = []
    let detectError: string | null = null
    if (detect) {
      if (!config.waba_id) {
        detectError = 'Your WhatsApp Business Account ID is missing in WhatsApp settings.'
      } else {
        try {
          catalogs = await listWabaCatalogs({
            wabaId: config.waba_id as string,
            accessToken: decrypt(config.access_token as string),
          })
        } catch (err) {
          detectError = err instanceof Error ? err.message : 'Meta did not return your catalogs.'
        }
      }
    }

    return NextResponse.json({
      catalogId: (config.catalog_id as string | null) ?? null,
      connected: true,
      catalogs,
      detectError,
    })
  } catch (error) {
    return toErrorResponse(error)
  }
}

/**
 * PUT /api/whatsapp/catalog  (admin+)
 * Body: { catalog_id: string | null }
 */
export async function PUT(request: Request) {
  try {
    const { supabase, accountId } = await requireRole('admin')
    const body = await request.json().catch(() => null)
    const raw = body?.catalog_id
    const catalogId = typeof raw === 'string' && raw.trim() ? raw.trim() : null
    if (catalogId && !CATALOG_ID_RE.test(catalogId)) {
      return NextResponse.json(
        { error: 'A catalog ID is a long number, like 1234567890123456.' },
        { status: 400 },
      )
    }
    const { data, error } = await supabase
      .from('whatsapp_config')
      .update({ catalog_id: catalogId })
      .eq('account_id', accountId)
      .select('catalog_id')
      .maybeSingle()
    if (error) {
      console.error('[catalog] save failed:', error.message)
      return NextResponse.json(
        { error: 'Could not save the catalog. Is migration 065 applied?' },
        { status: 500 },
      )
    }
    if (!data) {
      return NextResponse.json({ error: 'Connect WhatsApp first.' }, { status: 400 })
    }
    return NextResponse.json({ catalogId: data.catalog_id ?? null })
  } catch (error) {
    return toErrorResponse(error)
  }
}

/**
 * POST /api/whatsapp/catalog  (admin+)
 * Body: { name?: string }
 * Create a catalog in the business that owns the WhatsApp account, link
 * it to the account, save it here and turn on the shop icon and cart.
 * If the account already has a linked catalog, that one is used.
 */
export async function POST(request: Request) {
  try {
    const { supabase, accountId, userId } = await requireRole('admin')
    const limit = checkRateLimit(`whatsapp-admin:${userId}`, RATE_LIMITS.whatsappAdmin)
    if (!limit.success) return rateLimitResponse(limit)

    const body = await request.json().catch(() => null)
    const wanted = typeof body?.name === 'string' ? body.name.trim().slice(0, 100) : ''

    const { data: config } = await supabase
      .from('whatsapp_config')
      .select('waba_id, phone_number_id, access_token')
      .eq('account_id', accountId)
      .maybeSingle()
    if (!config?.access_token) {
      return NextResponse.json({ error: 'Connect WhatsApp first.' }, { status: 400 })
    }
    if (!config.waba_id) {
      return NextResponse.json(
        { error: 'Your WhatsApp Business Account ID is missing in WhatsApp settings.' },
        { status: 400 },
      )
    }
    const wabaId = config.waba_id as string
    const accessToken = decrypt(config.access_token as string)

    let catalogId: string
    let created = false
    let step = 'checking the linked catalog'
    try {
      // WhatsApp allows one catalog per account: reuse a linked one.
      const linked = await listWabaCatalogs({ wabaId, accessToken })
      if (linked.length > 0) {
        catalogId = linked[0].id
      } else {
        step = 'finding your Meta business'
        const business = await getWabaOwnerBusiness({ wabaId, accessToken })
        const name = wanted || `${business.name ?? 'DevilX'} Catalog`
        step = 'creating the catalog'
        const catalog = await createBusinessCatalog({ businessId: business.id, accessToken, name })
        step = 'linking the catalog to WhatsApp'
        await connectCatalogToWaba({ wabaId, catalogId: catalog.id, accessToken })
        catalogId = catalog.id
        created = true
      }
    } catch (err) {
      console.error(`[catalog] setup failed while ${step}:`, err instanceof Error ? err.message : err)
      return NextResponse.json({ error: `Failed while ${step}. ${explainCatalogSetupError(err)}` }, { status: 400 })
    }

    const { error } = await supabase
      .from('whatsapp_config')
      .update({ catalog_id: catalogId })
      .eq('account_id', accountId)
    if (error) {
      console.error('[catalog] save failed:', error.message)
      return NextResponse.json({ error: 'The catalog was made in Meta but could not be saved here.', catalogId }, { status: 500 })
    }

    // Show the shop icon and allow the cart. Not fatal: the admin can
    // switch these on below if Meta refuses now.
    let shopError: string | null = null
    if (config.phone_number_id) {
      try {
        await updateCommerceSettings({
          phoneNumberId: config.phone_number_id as string,
          accessToken,
          settings: { is_catalog_visible: true, is_cart_enabled: true },
        })
      } catch (err) {
        shopError = err instanceof Error ? err.message : 'Could not turn on the shop.'
      }
    }

    return NextResponse.json({ catalogId, created, shopError })
  } catch (error) {
    return toErrorResponse(error)
  }
}
