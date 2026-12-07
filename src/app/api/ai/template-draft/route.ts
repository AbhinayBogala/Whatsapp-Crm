import { NextResponse } from 'next/server'
import { toErrorResponse } from '@/lib/auth/account'
import { generateReply } from '@/lib/ai/generate'
import { AiError, type ChatMessage } from '@/lib/ai/types'
import {
  DRAFT_CATEGORIES,
  buildDraftRetryMessage,
  buildDraftUserMessage,
  utilityOfferWords,
  buildTemplateDraftPrompt,
  parseTemplateDraft,
  type DraftCategory,
} from '@/lib/ai/template-assist'
import { loadTemplateAiContext, logTemplateAiUsage } from '@/lib/ai/template-route-helpers'
import { getT } from '@/lib/i18n/translate'

const t = getT('Api')

/**
 * POST /api/ai/template-draft  (admin+)
 *
 * Body: { category: 'Marketing' | 'Utility', idea?, current_body?, language? }
 * Returns: { draft: TemplateDraft } — a full template (name, header,
 * body with {{n}} variables and samples, footer, buttons) written for
 * the chosen category and already clamped to Meta's limits. Nothing is
 * saved or submitted; the form is filled for the admin to review.
 */
export async function POST(request: Request) {
  try {
    const ctx = await loadTemplateAiContext()
    if (!ctx.ok) return ctx.response
    const { accountId, config } = ctx

    const body = await request.json().catch(() => null)
    const category = body?.category as DraftCategory
    if (!DRAFT_CATEGORIES.includes(category)) {
      return NextResponse.json({ error: t('ai.templateCategoryInvalid') }, { status: 400 })
    }
    const idea = typeof body?.idea === 'string' ? body.idea : ''
    const currentBody = typeof body?.current_body === 'string' ? body.current_body : ''
    if (!idea.trim() && !currentBody.trim()) {
      return NextResponse.json({ error: t('ai.templateIdeaRequired') }, { status: 400 })
    }
    const language =
      typeof body?.language === 'string' && /^[A-Za-z_]{2,10}$/.test(body.language)
        ? body.language
        : 'en_US'

    const previousDraft =
      typeof body?.previous_draft === 'string' ? body.previous_draft : ''

    const systemPrompt = buildTemplateDraftPrompt(category, language)
    const messages: ChatMessage[] = [
      { role: 'user', content: buildDraftUserMessage({ idea, currentBody, previousDraft }) },
    ]
    const first = await generateReply({ config, systemPrompt, messages })
    logTemplateAiUsage(accountId, config, first.usage)
    let draft = parseTemplateDraft(first.text, category)

    // One corrective round: an unreadable answer, or a Utility draft that
    // still carries an offer (Meta would re-class it as Marketing).
    const promo = draft && category === 'Utility' ? utilityOfferWords(draft) : []
    if (!draft || promo.length > 0) {
      const retry = await generateReply({
        config,
        systemPrompt,
        messages: [
          ...messages,
          { role: 'assistant', content: first.text.slice(0, 4000) },
          {
            role: 'user',
            content: buildDraftRetryMessage(draft ? 'promotional' : 'unreadable', promo),
          },
        ],
      })
      logTemplateAiUsage(accountId, config, retry.usage)
      const second = parseTemplateDraft(retry.text, category)
      if (second) {
        // Keep the list of points the first answer already left out.
        const removed = [...new Set([...(draft?.removed_points ?? []), ...second.removed_points])]
        draft = { ...second, removed_points: removed.slice(0, 8) }
      } else if (!draft) {
        console.warn(
          '[ai/template-draft] unreadable answers:',
          JSON.stringify(first.text.slice(0, 600)),
          JSON.stringify(retry.text.slice(0, 600)),
        )
      }
    }

    if (!draft) {
      return NextResponse.json(
        { error: t('ai.templateBadAnswer'), code: 'bad_answer' },
        { status: 502 },
      )
    }
    // An offer the model would not let go of: say so, Meta would class
    // the template as Marketing.
    const offerWords = category === 'Utility' ? utilityOfferWords(draft) : []
    return NextResponse.json({ draft, offer_words: offerWords })
  } catch (err) {
    if (err instanceof AiError) {
      return NextResponse.json({ error: err.message, code: err.code }, { status: err.status })
    }
    return toErrorResponse(err)
  }
}
