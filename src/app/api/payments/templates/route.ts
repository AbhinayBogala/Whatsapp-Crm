import { NextResponse } from 'next/server'

import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { PAYMENT_TEMPLATES, payButtonUrl, payUrl } from '@/lib/payments/rules'
import { loadPaymentSettings, publicOrigin } from '@/lib/payments/server'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { decrypt } from '@/lib/whatsapp/encryption'
import { submitMessageTemplate } from '@/lib/whatsapp/meta-api'
import { buildMetaTemplatePayload } from '@/lib/whatsapp/template-components'
import { normalizeStatus } from '@/lib/whatsapp/template-status-normalize'
import type { TemplateButton } from '@/types'

interface TemplateRow {
  name: string
  language: string | null
  status: string | null
  rejection_reason: string | null
}

/**
 * GET /api/payments/templates  (admin+)
 * The four payment templates and where each stands with Meta.
 */
export async function GET() {
  try {
    const { supabase, accountId } = await requireRole('admin')
    const settings = await loadPaymentSettings(supabaseAdmin(), accountId)
    const language = settings?.template_language ?? 'en_US'
    const { data } = await supabase
      .from('message_templates')
      .select('name, language, status, rejection_reason')
      .eq('account_id', accountId)
      .in('name', PAYMENT_TEMPLATES.map((t) => t.name))
    const rows = (data ?? []) as TemplateRow[]
    return NextResponse.json({
      language,
      templates: PAYMENT_TEMPLATES.map((def) => {
        const row = rows.find((r) => r.name === def.name && r.language === language) ?? rows.find((r) => r.name === def.name)
        return {
          key: def.key,
          name: def.name,
          body: def.body,
          status: row?.status ?? null,
          language: row?.language ?? null,
          rejection_reason: row?.rejection_reason ?? null,
        }
      }),
    })
  } catch (error) {
    return toErrorResponse(error)
  }
}

/**
 * POST /api/payments/templates  (admin+)
 * Submit the payment templates this account doesn't have yet to Meta,
 * as Utility templates in the account's template language. Each goes
 * to Meta's review like any template; nothing is marked approved here.
 */
export async function POST(request: Request) {
  try {
    const { supabase, accountId, userId } = await requireRole('admin')
    const limit = checkRateLimit(`whatsapp-admin:${userId}`, RATE_LIMITS.whatsappAdmin)
    if (!limit.success) return rateLimitResponse(limit)

    const settings = await loadPaymentSettings(supabaseAdmin(), accountId)
    const language = settings?.template_language ?? 'en_US'
    const origin = publicOrigin(request.url)
    if (!origin.startsWith('https://')) {
      return NextResponse.json(
        { error: 'Payment templates need your public https:// address. Set NEXT_PUBLIC_SITE_URL to your domain.' },
        { status: 400 },
      )
    }

    const { data: config } = await supabase
      .from('whatsapp_config')
      .select('waba_id, access_token')
      .eq('account_id', accountId)
      .maybeSingle()
    if (!config?.access_token || !config.waba_id) {
      return NextResponse.json({ error: 'Connect WhatsApp in Settings first.' }, { status: 400 })
    }
    const accessToken = decrypt(config.access_token as string)

    const { data: existingRows } = await supabase
      .from('message_templates')
      .select('name, language, status')
      .eq('account_id', accountId)
      .eq('language', language)
      .in('name', PAYMENT_TEMPLATES.map((t) => t.name))
    const existing = new Set(((existingRows ?? []) as TemplateRow[]).map((r) => r.name))

    const dryRun =
      process.env.WHATSAPP_TEMPLATES_DRY_RUN === 'true' || process.env.WHATSAPP_TEMPLATES_DRY_RUN === '1'
    const results: { name: string; ok: boolean; status?: string; error?: string; skipped?: boolean }[] = []

    for (const def of PAYMENT_TEMPLATES) {
      if (existing.has(def.name)) {
        results.push({ name: def.name, ok: true, skipped: true })
        continue
      }
      const buttons: TemplateButton[] | undefined = def.payButton
        ? [{ type: 'URL', text: 'Pay now', url: payButtonUrl(origin), example: payUrl(origin, 'AB2CD3EF4G') }]
        : undefined
      const payload = {
        name: def.name,
        category: 'Utility' as const,
        language,
        body_text: def.body,
        sample_values: { body: def.samples },
        buttons,
      }
      let status = 'PENDING'
      let metaId: string
      let submissionError: string | null = null
      if (dryRun) {
        metaId = `dry-run-${crypto.randomUUID()}`
      } else {
        try {
          const meta = await submitMessageTemplate({
            wabaId: config.waba_id as string,
            accessToken,
            payload: buildMetaTemplatePayload(payload as Parameters<typeof buildMetaTemplatePayload>[0]),
          })
          metaId = meta.id
          status = normalizeStatus(meta.status)
        } catch (err) {
          submissionError = err instanceof Error ? err.message : 'Meta did not accept the template.'
          results.push({ name: def.name, ok: false, error: submissionError })
          continue
        }
      }
      const { error } = await supabase.from('message_templates').insert({
        account_id: accountId,
        user_id: userId,
        name: def.name,
        category: 'Utility',
        language,
        body_text: def.body,
        buttons: buttons ?? null,
        sample_values: { body: def.samples },
        status,
        meta_template_id: metaId,
        submission_error: null,
        last_submitted_at: new Date().toISOString(),
      })
      if (error) {
        results.push({ name: def.name, ok: false, error: `Sent to Meta, but not saved here (${error.message}). Use "Sync from Meta".` })
      } else {
        results.push({ name: def.name, ok: true, status })
      }
    }
    return NextResponse.json({ results, dry_run: dryRun })
  } catch (error) {
    return toErrorResponse(error)
  }
}
