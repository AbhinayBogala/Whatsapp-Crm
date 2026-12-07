import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { decrypt } from '@/lib/whatsapp/encryption'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import {
  META_BILLING_URL,
  TEMPLATE_LOOKBACK_DAYS,
  currentMonth,
  fetchMessagingPoints,
  fetchPhoneNumbers,
  fetchPricingPoints,
  fetchTemplatePoints,
  fetchWabaInfo,
  monthRange,
  summarizeMessaging,
  summarizePricing,
  summarizeTemplates,
  type TemplateRef,
} from '@/lib/whatsapp/billing'

/**
 * GET /api/whatsapp/billing?month=YYYY-MM
 *
 * Billing & usage for the connected WhatsApp account, read live from
 * Meta: the running bill, spend by category, per-template usage, the
 * account and its numbers, and whether a payment method is attached.
 * Owners and admins only — it's the business's billing.
 *
 * Each part is fetched on its own, so one failing (say, template
 * insights not turned on) still shows the rest; a failed part comes
 * back as `{ error }`.
 */
export async function GET(request: Request) {
  try {
    const { supabase, accountId, userId } = await requireRole('admin')

    const limit = checkRateLimit(`whatsapp-admin:${userId}`, RATE_LIMITS.whatsappAdmin)
    if (!limit.success) return rateLimitResponse(limit)

    const month = new URL(request.url).searchParams.get('month') ?? currentMonth()
    const range = monthRange(month)
    if (!range) {
      return NextResponse.json({ error: 'Choose a valid month.' }, { status: 400 })
    }

    const { data: config } = await supabase
      .from('whatsapp_config')
      .select('waba_id, access_token')
      .eq('account_id', accountId)
      .maybeSingle()
    if (!config?.waba_id || !config.access_token) {
      return NextResponse.json({ connected: false, billingUrl: META_BILLING_URL })
    }
    const wabaId = config.waba_id as string
    const accessToken = decrypt(config.access_token as string)

    const { data: templateRows } = await supabase
      .from('message_templates')
      .select('meta_template_id, name, language, category')
      .eq('account_id', accountId)
      .not('meta_template_id', 'is', null)
    const refs: TemplateRef[] = (templateRows ?? []).map((r) => ({
      metaTemplateId: String(r.meta_template_id),
      name: String(r.name),
      language: (r.language as string | null) ?? null,
      category: (r.category as string | null) ?? null,
    }))

    const [waba, phones, pricing, messaging, templates] = await Promise.allSettled([
      fetchWabaInfo(wabaId, accessToken),
      fetchPhoneNumbers(wabaId, accessToken),
      fetchPricingPoints(wabaId, accessToken, range),
      fetchMessagingPoints(wabaId, accessToken, range),
      fetchTemplatePoints(wabaId, accessToken, range, refs),
    ])

    const part = <T, R>(r: PromiseSettledResult<T>, map: (v: T) => R) =>
      r.status === 'fulfilled'
        ? { data: map(r.value) }
        : { error: r.reason instanceof Error ? r.reason.message : 'Meta did not answer.' }

    const lookbackStart = Math.floor(Date.now() / 1000) - TEMPLATE_LOOKBACK_DAYS * 86400

    return NextResponse.json({
      connected: true,
      billingUrl: META_BILLING_URL,
      month: range.month,
      current: range.current,
      range: { start: range.start, end: range.end },
      waba: part(waba, (v) => v),
      phoneNumbers: part(phones, (v) => v),
      pricing: part(pricing, (v) => summarizePricing(v, range)),
      messaging: part(messaging, (v) => summarizeMessaging(v)),
      templates: part(templates, (v) => ({
        rows: summarizeTemplates(v, refs),
        // The month starts before Meta's 90-day window: figures are partial.
        partial: range.start < lookbackStart,
        tracked: refs.length,
      })),
    })
  } catch (err) {
    return toErrorResponse(err)
  }
}
