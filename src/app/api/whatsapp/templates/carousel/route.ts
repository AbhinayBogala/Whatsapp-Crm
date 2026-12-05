import { NextResponse } from 'next/server'

import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { decrypt } from '@/lib/whatsapp/encryption'
import { submitMessageTemplate } from '@/lib/whatsapp/meta-api'
import { mediaUrlToHandle } from '@/lib/whatsapp/template-header-handle'
import { normalizeStatus } from '@/lib/whatsapp/template-status-normalize'
import {
  buildCarouselCreatePayload,
  toStoredCards,
  validateCarouselTemplate,
  type CarouselTemplateInput,
} from '@/lib/whatsapp/carousel'

/**
 * POST /api/whatsapp/templates/carousel  (admin+)
 *
 * Submit a WhatsApp carousel template to Meta for approval and save it
 * (migration 067). Same rules as the other template submit route:
 * validated here first, each card's media turned into a Resumable-Upload
 * handle (Meta won't take a plain link at creation), then sent to
 * POST /{waba_id}/message_templates. Approval, rejection, pause and
 * disable arrive later through the template webhook or "Sync from Meta",
 * matched on meta_template_id.
 *
 * Nothing is marked approved here: the row gets whatever status Meta
 * returns (normally PENDING).
 */
export async function POST(request: Request) {
  try {
    const { supabase, accountId, userId } = await requireRole('admin')
    const limit = checkRateLimit(`whatsapp-admin:${userId}`, RATE_LIMITS.whatsappAdmin)
    if (!limit.success) return rateLimitResponse(limit)

    let input: CarouselTemplateInput
    try {
      input = (await request.json()) as CarouselTemplateInput
    } catch {
      return NextResponse.json({ error: 'Invalid request.' }, { status: 400 })
    }
    if (!input || typeof input !== 'object') {
      return NextResponse.json({ error: 'Invalid request.' }, { status: 400 })
    }
    input.name = String(input.name ?? '').trim()
    input.language = String(input.language ?? '').trim()

    const issues = validateCarouselTemplate(input)
    if (issues.length > 0) {
      return NextResponse.json({ error: issues[0].message, issues }, { status: 400 })
    }

    // Template names are unique per account + language (migration 057).
    const { data: existing } = await supabase
      .from('message_templates')
      .select('id, status, meta_template_id')
      .eq('account_id', accountId)
      .eq('name', input.name)
      .eq('language', input.language)
      .maybeSingle<{ id: string; status: string | null; meta_template_id: string | null }>()
    const reusableDraftId =
      existing && !existing.meta_template_id && (existing.status ?? 'DRAFT') === 'DRAFT'
        ? existing.id
        : null
    if (existing && !reusableDraftId) {
      return NextResponse.json(
        { error: `A template named "${input.name}" (${input.language}) already exists. Pick another name.` },
        { status: 409 },
      )
    }

    const cards = toStoredCards(input.cards)
    const samples = (input.body_samples ?? []).map((s) => String(s ?? '').trim())
    const baseRow = {
      account_id: accountId,
      name: input.name,
      category: 'Marketing' as const,
      language: input.language,
      header_type: null,
      header_content: null,
      header_media_url: null,
      header_handle: null,
      body_text: input.body_text,
      footer_text: null,
      buttons: null,
      sample_values: samples.length ? { body: samples } : null,
      carousel_cards: cards,
      rejection_reason: null,
      last_submitted_at: new Date().toISOString(),
    }
    const save = (row: Record<string, unknown>) =>
      reusableDraftId
        ? supabase
            .from('message_templates')
            .update(row)
            .eq('id', reusableDraftId)
            .eq('account_id', accountId)
            .is('meta_template_id', null)
            .select()
            .single()
        : supabase
            .from('message_templates')
            .insert({ ...row, user_id: userId })
            .select()
            .single()

    const dryRun =
      process.env.WHATSAPP_TEMPLATES_DRY_RUN === 'true' ||
      process.env.WHATSAPP_TEMPLATES_DRY_RUN === '1'

    let metaTemplateId: string
    let metaStatus: string
    if (dryRun) {
      metaTemplateId = `dry-run-${crypto.randomUUID()}`
      metaStatus = 'PENDING'
    } else {
      const { data: config } = await supabase
        .from('whatsapp_config')
        .select('waba_id, access_token')
        .eq('account_id', accountId)
        .maybeSingle()
      if (!config?.access_token) {
        return NextResponse.json(
          { error: 'Connect WhatsApp in Settings first.' },
          { status: 400 },
        )
      }
      if (!config.waba_id) {
        return NextResponse.json(
          { error: 'Your WhatsApp Business Account ID is missing in Settings → WhatsApp.' },
          { status: 400 },
        )
      }
      const accessToken = decrypt(config.access_token as string)

      // One Resumable-Upload handle per card, in card order.
      const handles: string[] = []
      for (let i = 0; i < cards.length; i++) {
        try {
          handles.push(await mediaUrlToHandle(cards[i].media_url, cards[i].media_type, accessToken))
        } catch (e) {
          return NextResponse.json(
            {
              error: `Card ${i + 1}: ${e instanceof Error ? e.message : 'the media could not be uploaded to Meta.'}`,
            },
            { status: 400 },
          )
        }
      }

      const payload = buildCarouselCreatePayload(
        { name: input.name, language: input.language, body_text: input.body_text, body_samples: samples },
        cards,
        handles,
      )
      try {
        const meta = await submitMessageTemplate({
          wabaId: config.waba_id as string,
          accessToken,
          payload,
        })
        metaTemplateId = meta.id
        metaStatus = meta.status
      } catch (e) {
        const message = e instanceof Error ? e.message : 'Meta did not accept the template.'
        // Keep the work as a draft so the user can fix it and submit again.
        await save({ ...baseRow, status: 'DRAFT', meta_template_id: null, submission_error: message })
        const rateLimited = /\b429\b/.test(message)
        return NextResponse.json(
          { error: rateLimited ? 'Meta is rate-limiting template submissions. Try again in a few minutes.' : message },
          { status: rateLimited ? 429 : 502 },
        )
      }
    }

    const { data: row, error: saveErr } = await save({
      ...baseRow,
      status: normalizeStatus(metaStatus),
      meta_template_id: metaTemplateId,
      submission_error: null,
    })
    if (saveErr) {
      return NextResponse.json(
        {
          error: `Meta received the template, but saving it here failed (${saveErr.message}). Use "Sync from Meta" on the Templates page to bring it in.`,
          meta_template_id: metaTemplateId,
        },
        { status: 500 },
      )
    }
    return NextResponse.json({ success: true, template: row, dry_run: dryRun })
  } catch (error) {
    console.error('[carousel] submit failed:', error)
    return toErrorResponse(error)
  }
}
