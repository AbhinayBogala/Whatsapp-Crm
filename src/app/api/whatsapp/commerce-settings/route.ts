import { NextResponse } from 'next/server'

import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { decrypt } from '@/lib/whatsapp/encryption'
import { getCommerceSettings, updateCommerceSettings } from '@/lib/whatsapp/meta-api'

async function loadConfig(supabase: Awaited<ReturnType<typeof requireRole>>['supabase'], accountId: string) {
  const { data } = await supabase
    .from('whatsapp_config')
    .select('phone_number_id, access_token, catalog_id')
    .eq('account_id', accountId)
    .maybeSingle()
  return data as { phone_number_id: string | null; access_token: string | null; catalog_id: string | null } | null
}

/**
 * GET /api/whatsapp/commerce-settings  (agent+)
 * Whether the shop icon and the cart are on for this WhatsApp number.
 */
export async function GET() {
  try {
    const { supabase, accountId } = await requireRole('agent')
    const config = await loadConfig(supabase, accountId)
    if (!config?.phone_number_id || !config.access_token) {
      return NextResponse.json({ error: 'Connect WhatsApp first.' }, { status: 400 })
    }
    try {
      const settings = await getCommerceSettings({
        phoneNumberId: config.phone_number_id,
        accessToken: decrypt(config.access_token),
      })
      return NextResponse.json(settings)
    } catch (err) {
      return NextResponse.json({ error: err instanceof Error ? err.message : 'Meta did not answer.' }, { status: 502 })
    }
  } catch (error) {
    return toErrorResponse(error)
  }
}

/**
 * PUT /api/whatsapp/commerce-settings  (admin+)
 * Body: { is_catalog_visible?: boolean, is_cart_enabled?: boolean }
 */
export async function PUT(request: Request) {
  try {
    const { supabase, accountId, userId } = await requireRole('admin')
    const limit = checkRateLimit(`whatsapp-admin:${userId}`, RATE_LIMITS.whatsappAdmin)
    if (!limit.success) return rateLimitResponse(limit)
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
    const settings: { is_catalog_visible?: boolean; is_cart_enabled?: boolean } = {}
    if (typeof body?.is_catalog_visible === 'boolean') settings.is_catalog_visible = body.is_catalog_visible
    if (typeof body?.is_cart_enabled === 'boolean') settings.is_cart_enabled = body.is_cart_enabled
    if (Object.keys(settings).length === 0) {
      return NextResponse.json({ error: 'Nothing to change.' }, { status: 400 })
    }
    const config = await loadConfig(supabase, accountId)
    if (!config?.phone_number_id || !config.access_token) {
      return NextResponse.json({ error: 'Connect WhatsApp first.' }, { status: 400 })
    }
    if ((settings.is_cart_enabled || settings.is_catalog_visible) && !config.catalog_id) {
      return NextResponse.json({ error: 'Connect your catalog first.' }, { status: 400 })
    }
    const accessToken = decrypt(config.access_token)
    try {
      await updateCommerceSettings({ phoneNumberId: config.phone_number_id, accessToken, settings })
      return NextResponse.json(
        await getCommerceSettings({ phoneNumberId: config.phone_number_id, accessToken }),
      )
    } catch (err) {
      return NextResponse.json({ error: err instanceof Error ? err.message : 'Meta did not accept the change.' }, { status: 502 })
    }
  } catch (error) {
    return toErrorResponse(error)
  }
}
