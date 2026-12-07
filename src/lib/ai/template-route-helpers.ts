import { NextResponse } from 'next/server'
import { requireRole } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { loadAiConfig } from '@/lib/ai/config'
import { logAiUsage } from '@/lib/ai/usage'
import { supabaseAdmin } from '@/lib/ai/admin-client'
import { AiError, type AiConfig, type AiUsage } from '@/lib/ai/types'
import { getT } from '@/lib/i18n/translate'

const t = getT('Api')

/**
 * Shared start of the template AI routes: admin only (creating
 * templates is), the same per-user and per-account limits as the inbox
 * draft, and the account's AI config. Returns a response to send back
 * instead when the caller can't go on.
 */
export async function loadTemplateAiContext(): Promise<
  | { ok: true; accountId: string; config: AiConfig }
  | { ok: false; response: NextResponse }
> {
  const { supabase, accountId, userId } = await requireRole('admin')

  const userLimit = checkRateLimit(`ai-draft:${userId}`, RATE_LIMITS.aiDraft)
  if (!userLimit.success) return { ok: false, response: rateLimitResponse(userLimit) }
  const accountLimit = checkRateLimit(`ai-draft-acct:${accountId}`, RATE_LIMITS.aiDraftAccount)
  if (!accountLimit.success) return { ok: false, response: rateLimitResponse(accountLimit) }

  const config = await loadAiConfig(supabase, accountId).catch((err) => {
    console.error('[ai/template] loadAiConfig error:', err)
    throw new AiError(t('ai.storedKeyUndecryptable'), {
      code: 'key_decrypt_failed',
      status: 400,
    })
  })
  if (!config) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: t('ai.notConfigured'), code: 'ai_not_configured' },
        { status: 400 },
      ),
    }
  }
  return { ok: true, accountId, config }
}

/** Best-effort spend record on the account's own key. */
export function logTemplateAiUsage(accountId: string, config: AiConfig, usage: AiUsage | null) {
  try {
    void logAiUsage(supabaseAdmin(), {
      accountId,
      conversationId: null,
      mode: 'draft',
      provider: config.provider,
      model: config.model,
      usage,
    })
  } catch (err) {
    console.error('[ai/template] usage log skipped:', err)
  }
}
