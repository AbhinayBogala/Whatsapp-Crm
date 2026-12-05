import { NextResponse } from 'next/server'

import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { loadAiConfig } from '@/lib/ai/config'
import { generateReply } from '@/lib/ai/generate'
import { logAiUsage } from '@/lib/ai/usage'
import { supabaseAdmin } from '@/lib/ai/admin-client'
import { AiError } from '@/lib/ai/types'
import { languageName } from '@/lib/ai/translate'

/**
 * POST /api/ai/translate  (agent+)
 *
 * Two directions:
 *   - { text, to: "agent", language }: a customer's message into the
 *     agent's language (e.g. "en"). Returns { translation }.
 *   - { text, to: "customer", conversation_id }: the agent's reply into
 *     the language the customer writes in. Returns { translation }.
 *
 * Read-only: nothing is sent or stored.
 */
export async function POST(request: Request) {
  try {
    const { supabase, accountId, userId } = await requireRole('agent')

    const userLimit = checkRateLimit(`ai-translate:${userId}`, RATE_LIMITS.aiDraft)
    if (!userLimit.success) return rateLimitResponse(userLimit)
    const accountLimit = checkRateLimit(`ai-draft-acct:${accountId}`, RATE_LIMITS.aiDraftAccount)
    if (!accountLimit.success) return rateLimitResponse(accountLimit)

    const body = await request.json().catch(() => null)
    const text = body && typeof body.text === 'string' ? body.text.trim().slice(0, 4096) : ''
    const to = body?.to === 'customer' ? 'customer' : 'agent'
    if (!text) return NextResponse.json({ error: 'Nothing to translate.' }, { status: 400 })

    const config = await loadAiConfig(supabase, accountId)
    if (!config) {
      return NextResponse.json(
        { error: 'Set up AI in Settings → AI first.', code: 'ai_not_configured' },
        { status: 400 },
      )
    }

    let systemPrompt: string
    let conversationId: string | null = null
    if (to === 'agent') {
      const target = languageName(typeof body?.language === 'string' ? body.language : 'en')
      systemPrompt =
        `Translate the user's message into ${target}. Keep the meaning, tone, names, ` +
        `numbers and emoji. If it is already in ${target}, return it unchanged. ` +
        `Reply with the translation only, no notes or quotes.`
    } else {
      conversationId = typeof body?.conversation_id === 'string' ? body.conversation_id : null
      if (!conversationId) {
        return NextResponse.json({ error: 'conversation_id is required.' }, { status: 400 })
      }
      // RLS limits this to the caller's account.
      const { data: recent, error } = await supabase
        .from('messages')
        .select('content_text')
        .eq('conversation_id', conversationId)
        .eq('sender_type', 'customer')
        .not('content_text', 'is', null)
        .order('created_at', { ascending: false })
        .limit(5)
      if (error) {
        console.error('[ai/translate] message lookup error:', error)
        return NextResponse.json({ error: 'Could not load the chat.' }, { status: 500 })
      }
      const samples = (recent ?? [])
        .map((m: { content_text: string | null }) => m.content_text?.trim())
        .filter(Boolean)
        .join('\n---\n')
        .slice(0, 2000)
      if (!samples) {
        return NextResponse.json(
          { error: 'The customer has not written anything yet, so their language is unknown.', code: 'no_customer_text' },
          { status: 400 },
        )
      }
      systemPrompt =
        `You translate a business's WhatsApp reply into the customer's language. ` +
        `These are the customer's recent messages:\n<customer>\n${samples}\n</customer>\n` +
        `Work out the language the customer writes in, then translate the user's message into it. ` +
        `Keep the meaning, tone, names, numbers, links and emoji. If it is already in that language, ` +
        `return it unchanged. Reply with the translation only, no notes or quotes.`
    }

    const { text: translation, usage } = await generateReply({
      config,
      systemPrompt,
      messages: [{ role: 'user', content: text }],
    })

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
      console.error('[ai/translate] usage log skipped:', logErr)
    }

    return NextResponse.json({ translation: translation.trim() || text })
  } catch (err) {
    if (err instanceof AiError) {
      return NextResponse.json({ error: err.message, code: err.code }, { status: err.status })
    }
    return toErrorResponse(err)
  }
}
