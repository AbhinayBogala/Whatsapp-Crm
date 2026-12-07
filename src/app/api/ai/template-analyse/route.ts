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
  type TemplateForAnalysis,
} from '@/lib/ai/template-assist'
import { loadTemplateAiContext, logTemplateAiUsage } from '@/lib/ai/template-route-helpers'
import { getT } from '@/lib/i18n/translate'
import type { TemplateButton } from '@/types'

const t = getT('Api')

function s(v: unknown, max: number): string {
  return typeof v === 'string' ? v.slice(0, max) : ''
}

function readButtons(v: unknown): TemplateButton[] {
  if (!Array.isArray(v)) return []
  return v.slice(0, 10).flatMap((item): TemplateButton[] => {
    if (!item || typeof item !== 'object') return []
    const b = item as Record<string, unknown>
    const text = s(b.text, 40)
    switch (b.type) {
      case 'QUICK_REPLY':
        return [{ type: 'QUICK_REPLY', text }]
      case 'URL':
        return [{ type: 'URL', text, url: s(b.url, 2000) }]
      case 'PHONE_NUMBER':
        return [{ type: 'PHONE_NUMBER', text, phone_number: s(b.phone_number, 30) }]
      case 'COPY_CODE':
        return [{ type: 'COPY_CODE', text, example: s(b.example, 30) }]
      default:
        return []
    }
  })
}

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
    const tpl: TemplateForAnalysis = {
      category: s(body?.category, 20) || 'Marketing',
      language: s(body?.language, 10) || 'en_US',
      header_format: s(body?.header_format, 10) || 'none',
      header_text: s(body?.header_text, 200),
      body_text: s(body?.body_text, 2000),
      body_samples: Array.isArray(body?.body_samples)
        ? body.body_samples.slice(0, 20).map((v: unknown) => s(v, 200))
        : [],
      footer_text: s(body?.footer_text, 200),
      buttons: readButtons(body?.buttons),
    }
    if (!tpl.body_text.trim()) {
      return NextResponse.json({ error: t('ai.templateBodyRequired') }, { status: 400 })
    }
    const uiLocale = /^[a-z]{2}$/.test(s(body?.ui_locale, 5)) ? s(body?.ui_locale, 5) : 'en'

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
