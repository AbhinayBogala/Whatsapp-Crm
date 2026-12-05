import { NextResponse } from 'next/server'

import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { decrypt } from '@/lib/whatsapp/encryption'
import { editMessageTemplate, submitMessageTemplate } from '@/lib/whatsapp/meta-api'
import { mediaUrlToHandle } from '@/lib/whatsapp/template-header-handle'
import { normalizeStatus } from '@/lib/whatsapp/template-status-normalize'
import {
  buildCarouselCreatePayload,
  toStoredCards,
  validateCarouselTemplate,
  type CarouselTemplateInput,
} from '@/lib/whatsapp/carousel'

/** Statuses Meta lets you edit; a never-submitted draft is submitted fresh. */
const EDITABLE_STATUSES = new Set(['APPROVED', 'REJECTED', 'PAUSED'])

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

interface ExistingRow {
  id: string
  name: string
  language: string | null
  status: string | null
  meta_template_id: string | null
  carousel_cards: unknown
}

/**
 * PUT /api/whatsapp/templates/carousel/[id]  (admin+)
 *
 * Save changes to a carousel template. The name and language stay as
 * they are (Meta does not allow changing them). An approved, rejected
 * or paused template is edited on Meta (POST /{template_id}) and goes
 * back to review; a draft Meta never accepted is submitted as new.
 * Nothing is marked approved here: Meta decides, and the result comes
 * back through the template webhook or "Sync from Meta".
 */
export async function PUT(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await context.params
    if (!UUID_RE.test(id)) {
      return NextResponse.json({ error: 'Invalid template id.' }, { status: 400 })
    }
    const { supabase, accountId, userId } = await requireRole('admin')
    const limit = checkRateLimit(`whatsapp-admin:${userId}`, RATE_LIMITS.whatsappAdmin)
    if (!limit.success) return rateLimitResponse(limit)

    const { data: existing } = await supabase
      .from('message_templates')
      .select('id, name, language, status, meta_template_id, carousel_cards')
      .eq('id', id)
      .eq('account_id', accountId)
      .maybeSingle<ExistingRow>()
    if (!existing) {
      return NextResponse.json({ error: 'Template not found.' }, { status: 404 })
    }
    if (!Array.isArray(existing.carousel_cards) || existing.carousel_cards.length === 0) {
      return NextResponse.json({ error: 'This is not a carousel template.' }, { status: 400 })
    }

    const status = existing.status ?? 'DRAFT'
    const isDraft = !existing.meta_template_id
    if (!isDraft && !EDITABLE_STATUSES.has(status)) {
      return NextResponse.json(
        {
          error:
            status === 'PENDING' || status === 'IN_APPEAL'
              ? 'Meta is still reviewing this template. You can edit it once Meta decides.'
              : `A template that is ${status.toLowerCase()} cannot be edited.`,
        },
        { status: 400 },
      )
    }

    let body: Partial<CarouselTemplateInput>
    try {
      body = (await request.json()) as Partial<CarouselTemplateInput>
    } catch {
      return NextResponse.json({ error: 'Invalid request.' }, { status: 400 })
    }
    if (!body || typeof body !== 'object') {
      return NextResponse.json({ error: 'Invalid request.' }, { status: 400 })
    }

    // Name and language are fixed once the template exists.
    const input: CarouselTemplateInput = {
      name: existing.name,
      language: existing.language ?? 'en_US',
      body_text: String(body.body_text ?? ''),
      body_samples: Array.isArray(body.body_samples) ? body.body_samples : [],
      cards: Array.isArray(body.cards) ? body.cards : [],
    }
    const issues = validateCarouselTemplate(input)
    if (issues.length > 0) {
      return NextResponse.json({ error: issues[0].message, issues }, { status: 400 })
    }

    const cards = toStoredCards(input.cards)
    const samples = (input.body_samples ?? []).map((s) => String(s ?? '').trim())
    const changes = {
      body_text: input.body_text,
      sample_values: samples.length ? { body: samples } : null,
      carousel_cards: cards,
      rejection_reason: null,
      last_submitted_at: new Date().toISOString(),
    }
    const save = (row: Record<string, unknown>) =>
      supabase
        .from('message_templates')
        .update(row)
        .eq('id', existing.id)
        .eq('account_id', accountId)
        .select()
        .single()

    const dryRun =
      process.env.WHATSAPP_TEMPLATES_DRY_RUN === 'true' ||
      process.env.WHATSAPP_TEMPLATES_DRY_RUN === '1'

    if (dryRun) {
      const { data: row, error } = await save({
        ...changes,
        status: 'PENDING',
        meta_template_id: existing.meta_template_id ?? `dry-run-${crypto.randomUUID()}`,
        submission_error: null,
      })
      if (error) return NextResponse.json({ error: error.message }, { status: 500 })
      return NextResponse.json({ success: true, template: row, dry_run: true })
    }

    const { data: config } = await supabase
      .from('whatsapp_config')
      .select('waba_id, access_token')
      .eq('account_id', accountId)
      .maybeSingle()
    if (!config?.access_token) {
      return NextResponse.json({ error: 'Connect WhatsApp in Settings first.' }, { status: 400 })
    }
    if (isDraft && !config.waba_id) {
      return NextResponse.json(
        { error: 'Your WhatsApp Business Account ID is missing in Settings → WhatsApp.' },
        { status: 400 },
      )
    }
    const accessToken = decrypt(config.access_token as string)

    // Meta needs a fresh Resumable-Upload handle for every card's media.
    const handles: string[] = []
    for (let i = 0; i < cards.length; i++) {
      try {
        handles.push(await mediaUrlToHandle(cards[i].media_url, cards[i].media_type, accessToken))
      } catch (e) {
        return NextResponse.json(
          { error: `Card ${i + 1}: ${e instanceof Error ? e.message : 'the media could not be uploaded to Meta.'}` },
          { status: 400 },
        )
      }
    }
    const payload = buildCarouselCreatePayload(
      { name: input.name, language: input.language, body_text: input.body_text, body_samples: samples },
      cards,
      handles,
    )

    let metaTemplateId = existing.meta_template_id
    let newStatus = 'PENDING'
    try {
      if (isDraft) {
        const meta = await submitMessageTemplate({
          wabaId: config.waba_id as string,
          accessToken,
          payload,
        })
        metaTemplateId = meta.id
        newStatus = normalizeStatus(meta.status)
      } else {
        await editMessageTemplate({
          metaTemplateId: existing.meta_template_id as string,
          accessToken,
          components: payload.components as unknown as Parameters<
            typeof editMessageTemplate
          >[0]['components'],
        })
      }
    } catch (e) {
      const message = e instanceof Error ? e.message : 'Meta did not accept the changes.'
      if (isDraft) await save({ ...changes, submission_error: message })
      const rateLimited = /\b429\b/.test(message)
      return NextResponse.json(
        {
          error: rateLimited
            ? 'Meta is rate-limiting template changes. Try again in a few minutes.'
            : message,
        },
        { status: rateLimited ? 429 : 502 },
      )
    }

    const { data: row, error: saveErr } = await save({
      ...changes,
      status: newStatus,
      meta_template_id: metaTemplateId,
      submission_error: null,
    })
    if (saveErr) {
      return NextResponse.json(
        {
          error: `Meta received the changes, but saving them here failed (${saveErr.message}). Use "Sync from Meta" on the Templates page.`,
        },
        { status: 500 },
      )
    }
    return NextResponse.json({ success: true, template: row, dry_run: false })
  } catch (error) {
    console.error('[carousel] edit failed:', error)
    return toErrorResponse(error)
  }
}
