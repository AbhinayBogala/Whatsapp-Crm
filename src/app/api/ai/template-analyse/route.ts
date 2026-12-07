import { NextResponse } from 'next/server'
import { toErrorResponse } from '@/lib/auth/account'
import { generateReply } from '@/lib/ai/generate'
import { AiError } from '@/lib/ai/types'
import {
  buildAnalyseUserMessage,
  buildDraftRetryMessage,
  buildTemplateAnalysePrompt,
  parseTemplateAnalysis,
  ruleCheckTemplate,
} from '@/lib/ai/template-assist'
import { readTemplateForAnalysis } from '@/lib/ai/template-request'
import { loadTemplateAiContext, logTemplateAiUsage } from '@/lib/ai/template-route-helpers'
import { getT } from '@/lib/i18n/translate'

const t = getT('Api')

/**
 * POST /api/ai/template-analyse  (admin+)
 *
 * Body: the template as the form holds it, plus ui_locale.
 * Returns: { analysis, rule_issues } — the AI's view of approval
 * chances, category fit and fixes, and the hard Meta rules the
 * template breaks for certain (checked without the AI).
 */
export async function POST(request: Request) {
  try {
    const ctx = await loadTemplateAiContext()
    if (!ctx.ok) return ctx.response
    const { accountId, config } = ctx

    const body = await request.json().catch(() => null)
    const tpl = readTemplateForAnalysis(body)
    if (!tpl.body_text.trim()) {
      return NextResponse.json({ error: t('ai.templateBodyRequired') }, { status: 400 })
    }
    const rawLocale = typeof body?.ui_locale === 'string' ? body.ui_locale : ''
    const uiLocale = /^[a-z]{2}$/.test(rawLocale) ? rawLocale : 'en'

    const systemPrompt = buildTemplateAnalysePrompt(uiLocale)
    const question = buildAnalyseUserMessage(tpl)
    const first = await generateReply({
      config,
      systemPrompt,
      messages: [{ role: 'user', content: question }],
    })
    logTemplateAiUsage(accountId, config, first.usage)

    let analysis = parseTemplateAnalysis(first.text, tpl.category)
    if (!analysis) {
      const retry = await generateReply({
        config,
        systemPrompt,
        messages: [
          { role: 'user', content: question },
          { role: 'assistant', content: first.text.slice(0, 4000) },
          { role: 'user', content: buildDraftRetryMessage('unreadable') },
        ],
      })
      logTemplateAiUsage(accountId, config, retry.usage)
      analysis = parseTemplateAnalysis(retry.text, tpl.category)
      if (!analysis) {
        console.warn('[ai/template-analyse] unreadable answer:', JSON.stringify(retry.text.slice(0, 600)))
      }
    }
    if (!analysis) {
      return NextResponse.json(
        { error: t('ai.templateBadAnswer'), code: 'bad_answer' },
        { status: 502 },
      )
    }
    return NextResponse.json({ analysis, rule_issues: ruleCheckTemplate(tpl) })
  } catch (err) {
    if (err instanceof AiError) {
      return NextResponse.json({ error: err.message, code: err.code }, { status: err.status })
    }
    return toErrorResponse(err)
  }
}
