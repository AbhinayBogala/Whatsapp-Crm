import { NextResponse } from 'next/server'

import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { decrypt } from '@/lib/whatsapp/encryption'
import { updateCommerceSettings } from '@/lib/whatsapp/meta-api'

/**
 * PUT /api/account/shop  (admin+)
 * Body: { enabled: boolean }
 *
 * Turns the shop on or off for the account: Products and Orders in the
 * menu, and the WhatsApp cart and shop icon at Meta, so customers can't
 * keep ordering from a shop the business has closed.
 */
export async function PUT(request: Request) {
  try {
    const { accountId, userId } = await requireRole('admin')
    const limit = checkRateLimit(`whatsapp-admin:${userId}`, RATE_LIMITS.whatsappAdmin)
    if (!limit.success) return rateLimitResponse(limit)

    const body = (await request.json().catch(() => null)) as { enabled?: unknown } | null
    if (typeof body?.enabled !== 'boolean') {
      return NextResponse.json({ error: 'Say whether the shop is on or off.' }, { status: 400 })
    }
    const enabled = body.enabled
    const db = supabaseAdmin()

    const { error } = await db.from('accounts').update({ shop_enabled: enabled }).eq('id', accountId)
    if (error) {
      if (/shop_enabled/.test(error.message)) {
        return NextResponse.json({ error: 'Run migration 070 in Supabase first.' }, { status: 409 })
      }
      return NextResponse.json({ error: 'Could not change the shop setting.' }, { status: 500 })
    }

    // WhatsApp follows: off hides the cart and shop icon; on shows them
    // again when a catalog is connected.
    const { data: config } = await db
      .from('whatsapp_config')
      .select('phone_number_id, access_token, catalog_id')
      .eq('account_id', accountId)
      .maybeSingle()
    let whatsapp: 'updated' | 'skipped' | 'failed' = 'skipped'
    let whatsappError: string | null = null
    if (config?.phone_number_id && config.access_token && (config.catalog_id || !enabled)) {
      try {
        await updateCommerceSettings({
          phoneNumberId: config.phone_number_id as string,
          accessToken: decrypt(config.access_token as string),
          settings: { is_cart_enabled: enabled, is_catalog_visible: enabled },
        })
        whatsapp = 'updated'
      } catch (err) {
        whatsapp = 'failed'
        whatsappError = err instanceof Error ? err.message : String(err)
      }
    }
    return NextResponse.json({ shop_enabled: enabled, whatsapp, whatsappError })
  } catch (error) {
    return toErrorResponse(error)
  }
}
