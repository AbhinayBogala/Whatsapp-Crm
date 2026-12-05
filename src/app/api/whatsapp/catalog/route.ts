import { NextResponse } from 'next/server'

import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { decrypt } from '@/lib/whatsapp/encryption'
import { listWabaCatalogs } from '@/lib/whatsapp/meta-api'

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
