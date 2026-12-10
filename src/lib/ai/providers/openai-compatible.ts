import { AiError, type ProviderResult } from '../types'
import { MAX_OUTPUT_TOKENS } from '../defaults'
import {
  mergeConsecutive,
  normalizeUsage,
  providerHttpError,
  toNetworkError,
  type ProviderArgs,
} from './shared'
import { isDeliverableUrl } from '@/lib/webhooks/ssrf'
import { getT } from '@/lib/i18n/translate'

const t = getT('LibErrors')

const PRIVATE_HOST_ALLOWLIST_ENV = 'AI_PROVIDER_ALLOWED_PRIVATE_HOSTS'

function normalizeHost(host: string): string {
  return host.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '')
}

function allowedPrivateHosts(): Set<string> {
  return new Set(
    (process.env[PRIVATE_HOST_ALLOWLIST_ENV] ?? '')
      .split(',')
      .map(normalizeHost)
      .filter(Boolean),
  )
}

export function normalizeOpenAiCompatibleBaseUrl(baseUrl: string): string {
  const value = baseUrl.trim().replace(/\/+$/, '')
  if (!value) {
    throw new AiError(t('ai.compatBaseUrlRequired'), {
      code: 'invalid_base_url',
      status: 400,
    })
  }

  let parsed: URL
  try {
    parsed = new URL(value)
  } catch {
    throw new AiError(t('ai.compatBaseUrlInvalid'), {
      code: 'invalid_base_url',
      status: 400,
    })
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new AiError(t('ai.compatBaseUrlProtocol'), {
      code: 'invalid_base_url',
      status: 400,
    })
  }

  if (parsed.protocol === 'http:' && !allowedPrivateHosts().has(normalizeHost(parsed.hostname))) {
    throw new AiError(t('ai.compatBaseUrlHttpsRequired', { envVar: PRIVATE_HOST_ALLOWLIST_ENV }), {
      code: 'invalid_base_url',
      status: 400,
    })
  }

  if (parsed.username || parsed.password) {
    throw new AiError(t('ai.compatBaseUrlCredentials'), {
      code: 'invalid_base_url',
      status: 400,
    })
  }

  if (parsed.search || parsed.hash) {
    throw new AiError(t('ai.compatBaseUrlQuery'), {
      code: 'invalid_base_url',
      status: 400,
    })
  }

  const normalized = parsed.toString().replace(/\/+$/, '')
  return normalized.endsWith('/chat/completions')
    ? normalized
    : `${normalized}/chat/completions`
}

interface OpenAiCompatibleResponse {
  choices?: { message?: { content?: string } }[]
  usage?: {
    prompt_tokens?: number
    completion_tokens?: number
    total_tokens?: number
  }
}

/**
 * Read Groq's "output could not be parsed" error. Returns null when the
 * error is something else, '' when it is that error but nothing usable
 * came back, and otherwise the generated text with gpt-oss's internal
 * markers (`<|channel|>final<|message|>…`) removed.
 */
export async function readFailedGeneration(res: Response): Promise<string | null> {
  let body: { error?: { message?: unknown; failed_generation?: unknown } } | null = null
  try {
    body = await res.json()
  } catch {
    return null
  }
  const err = body?.error
  const failed = err?.failed_generation
  const message = typeof err?.message === 'string' ? err.message : ''
  if (typeof failed !== 'string' && !/parsing failed|failed_generation/i.test(message)) return null
  if (typeof failed !== 'string') return ''
  const lastMessage = failed.lastIndexOf('<|message|>')
  const text = (lastMessage >= 0 ? failed.slice(lastMessage + '<|message|>'.length) : failed)
    .replace(/<\|[^|>]*\|>/g, '')
    .trim()
  return text
}

/**
 * gpt-oss models "think" before answering, at medium effort by default.
 * A short WhatsApp reply needs almost none of that: low effort answers
 * several times faster, and leaves more of `max_tokens` for the reply
 * itself (fewer cut-off answers and Groq "Parsing failed" errors). Every
 * host that serves gpt-oss (Groq, Cerebras, Together, Fireworks…) takes
 * the OpenAI `reasoning_effort` field; other models get nothing extra.
 */
export function reasoningParams(model: string): { reasoning_effort?: 'low' } {
  return /gpt-oss/i.test(model) ? { reasoning_effort: 'low' } : {}
}

export async function generateOpenAiCompatible(
  args: ProviderArgs,
): Promise<ProviderResult> {
  const { apiKey, model, systemPrompt, messages, timeoutMs, baseUrl } = args
  const endpoint = normalizeOpenAiCompatibleBaseUrl(baseUrl ?? '')

  let deliverable = false
  try {
    deliverable = await isDeliverableUrl(endpoint, {
      allowPrivateHosts: allowedPrivateHosts(),
    })
  } catch {
    deliverable = false
  }

  if (!deliverable) {
    throw new AiError(t('ai.compatBlockedUrl', { envVar: PRIVATE_HOST_ALLOWLIST_ENV }), {
      code: 'blocked_url',
      status: 400,
    })
  }

  const send = async (): Promise<Response> => {
    try {
      return await fetch(endpoint, {
        method: 'POST',
        redirect: 'manual',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model,
          messages: [{ role: 'system', content: systemPrompt }, ...mergeConsecutive(messages)],
          max_tokens: MAX_OUTPUT_TOKENS,
          ...reasoningParams(model),
        }),
        signal: AbortSignal.timeout(timeoutMs),
      })
    } catch (err) {
      throw toNetworkError(err)
    }
  }

  let res = await send()

  // Groq's gpt-oss models now and then write their answer in a shape
  // Groq's own parser rejects ("Parsing failed … see failed_generation").
  // The text is usually fine, so use it; otherwise ask once more.
  for (let attempt = 0; !res.ok && res.status === 400; attempt++) {
    const salvaged = await readFailedGeneration(res.clone())
    if (salvaged !== null) {
      if (salvaged) return { text: salvaged, usage: normalizeUsage({}) }
      if (attempt === 0) {
        res = await send()
        continue
      }
    }
    break
  }

  if (!res.ok) throw await providerHttpError('OpenAI-compatible provider', res)

  const data = (await res.json().catch(() => null)) as OpenAiCompatibleResponse | null
  const text = data?.choices?.[0]?.message?.content
  if (!text || typeof text !== 'string' || !text.trim()) {
    throw new AiError(t('ai.emptyResponse', { provider: 'OpenAI-compatible provider' }), {
      code: 'empty_response',
    })
  }

  return {
    text,
    usage: normalizeUsage({
      prompt: data?.usage?.prompt_tokens,
      completion: data?.usage?.completion_tokens,
      total: data?.usage?.total_tokens,
    }),
  }
}
