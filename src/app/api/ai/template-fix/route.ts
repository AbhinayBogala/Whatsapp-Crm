import { NextResponse } from 'next/server'
import { toErrorResponse } from '@/lib/auth/account'
import { generateReply } from '@/lib/ai/generate'
import { AiError, type ChatMessage } from '@/lib/ai/types'
import {
  DRAFT_CATEGORIES,
  buildDraftRetryMessage,
  buildFixUserMessage,
  buildTemplateFixPrompt,
  parseTemplateDraft,
  type DraftCategory,
} from '@/lib/ai/template-assist'
import { readTemplateForAnalysis } from '@/lib/ai/template-request'
import { loadTemplateAiContext, logTemplateAiUsage } from '@/lib/ai/template-route-helpers'
import { getT } from '@/lib/i18n/translate'

const t = getT('Api')

/**
 * POST /api/ai/template-fix  (admin+)
 *
 * Body: the template as the form holds it (as for template-analyse),
 * plus `name` and `meta_error` — the reason Meta gave for refusing it.
 * Returns: { draft } — the corrected template for the admin to review
 * and submit again. Nothing is submitted here.
 */
export async function POST(request: Request) {
  try {
    const ctx = await loadTemplateAiContext()
    if (!ctx.ok) return ctx.response
    const { accountId, config } = ctx

    const body = await request.json().catch(() => null)
    const tpl = readTemplateForAnalysis(body)
    const category = tpl.category as DraftCategory
    if (!DRAFT_CATEGORIES.includes(category)) {
      return NextResponse.json({ error: t('ai.templateCategoryInvalid') }, { status: 400 })
    }
    const metaError = typeof body?.meta_error === 'string' ? body.meta_error.trim() : ''
    if (!tpl.body_text.trim() || !metaError) {
      return NextResponse.json({ error: t('ai.templateBodyRequired') }, { status: 400 })
    }
    const name = typeof body?.name === 'string' ? body.name.slice(0, 100) : ''

    const systemPrompt = buildTemplateFixPrompt(category, tpl.language)
    const messages: ChatMessage[] = [
      { role: 'user', content: buildFixUserMessage({ ...tpl, name }, metaError) },
    ]
    const first = await generateReply({ config, systemPrompt, messages })
    logTemplateAiUsage(accountId, config, first.usage)
    let draft = parseTemplateDraft(first.text, category)

    if (!draft) {
      const retry = await generateReply({
        config,
        systemPrompt,
        messages: [
          ...messages,
          { role: 'assistant', content: first.text.slice(0, 4000) },
          { role: 'user', content: buildDraftRetryMessage('unreadable') },
        ],
      })
      logTemplateAiUsage(accountId, config, retry.usage)
      draft = parseTemplateDraft(retry.text, category)
    }
    if (!draft) {
      return NextResponse.json(
        { error: t('ai.templateBadAnswer'), code: 'bad_answer' },
        { status: 502 },
      )
    }
    return NextResponse.json({ draft })
  } catch (err) {
    if (err instanceof AiError) {
      return NextResponse.json({ error: err.message, code: err.code }, { status: err.status })
    }
    return toErrorResponse(err)
  }
}
