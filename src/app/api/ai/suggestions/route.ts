import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { loadAiConfig } from '@/lib/ai/config'
import { buildConversationContext } from '@/lib/ai/context'
import { retrieveKnowledge } from '@/lib/ai/knowledge'
import { generateReply } from '@/lib/ai/generate'
import { buildSystemPrompt } from '@/lib/ai/defaults'
import { latestUserMessage } from '@/lib/ai/query'
import { logAiUsage } from '@/lib/ai/usage'
import { supabaseAdmin } from '@/lib/ai/admin-client'
import { AiError } from '@/lib/ai/types'
import { buildSmartRepliesInstruction, parseSmartReplies } from '@/lib/ai/smart-replies'
import { getT } from '@/lib/i18n/translate'

const t = getT('Api')

/**
 * POST /api/ai/suggestions  (agent+)
 *
 * Body: { conversation_id }
 * Returns: { suggestions: string[] } — up to three short replies the
 * agent can send with one tap. Read-only: nothing is sent or stored.
 * Shares the ✨ draft rate limits, since it draws on the same BYO key.
 */
export async function POST(request: Request) {
  try {
    const { supabase, accountId, userId } = await requireRole('agent')

    const userLimit = checkRateLimit(`ai-draft:${userId}`, RATE_LIMITS.aiDraft)
    if (!userLimit.success) return rateLimitResponse(userLimit)
    const accountLimit = checkRateLimit(`ai-draft-acct:${accountId}`, RATE_LIMITS.aiDraftAccount)
    if (!accountLimit.success) return rateLimitResponse(accountLimit)

    const body = await request.json().catch(() => null)
    const conversationId =
      body && typeof body.conversation_id === 'string' ? body.conversation_id : ''
    if (!conversationId) {
      return NextResponse.json({ error: t('ai.conversationIdRequired') }, { status: 400 })
    }

    const { data: conversation, error: convErr } = await supabase
      .from('conversations')
      .select('id')
      .eq('id', conversationId)
      .maybeSingle()
    if (convErr) {
      console.error('[ai/suggestions] conversation lookup error:', convErr)
      return NextResponse.json({ error: t('common.failedToLoadConversation') }, { status: 500 })
    }
    if (!conversation) {
      return NextResponse.json({ error: t('common.conversationNotFound') }, { status: 404 })
    }

    const config = await loadAiConfig(supabase, accountId).catch((err) => {
      console.error('[ai/suggestions] loadAiConfig error:', err)
      throw new AiError(t('ai.storedKeyUndecryptable'), { code: 'key_decrypt_failed', status: 400 })
    })
    if (!config) {
      return NextResponse.json({ error: t('ai.notConfigured'), code: 'ai_not_configured' }, { status: 400 })
    }

    const messages = await buildConversationContext(supabase, conversationId)
    if (messages.length === 0) {
      return NextResponse.json({ error: t('ai.noMessages'), code: 'no_messages' }, { status: 400 })
    }

    const knowledge = await retrieveKnowledge(supabase, accountId, config, latestUserMessage(messages))
    const systemPrompt = [
      buildSystemPrompt({ userPrompt: config.systemPrompt, mode: 'draft', knowledge }),
      buildSmartRepliesInstruction(),
    ].join('\n\n')

    const { text, usage } = await generateReply({ config, systemPrompt, messages })

    try {
      void logAiUsage(supabaseAdmin(), {
        accountId,
        conversationId,
        mode: 'draft',
        provider: config.provider,
        model: config.model,
        usage,
      })
    } catch (logErr) {
      console.error('[ai/suggestions] usage log skipped:', logErr)
    }

    const suggestions = parseSmartReplies(text)
    if (suggestions.length === 0) {
      console.error('[ai/suggestions] unreadable answer:', text.slice(0, 500))
      return NextResponse.json({ error: t('ai.suggestionsEmpty'), code: 'empty' }, { status: 502 })
    }
    return NextResponse.json({ suggestions })
  } catch (err) {
    if (err instanceof AiError) {
      return NextResponse.json({ error: err.message, code: err.code }, { status: err.status })
    }
    return toErrorResponse(err)
  }
}
