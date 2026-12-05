// ============================================================
// Voice note to text (migration 066). Uses the OpenAI audio
// transcription API (or an OpenAI-compatible one that offers it).
//
// Anthropic has no speech-to-text, so an Anthropic account can still
// transcribe if it saved an OpenAI key for knowledge-base embeddings.
// ============================================================

import { normalizeOpenAiCompatibleBaseUrl } from './providers/openai-compatible'
import { AiError, type AiConfig } from './types'

const OPENAI_TRANSCRIBE_URL = 'https://api.openai.com/v1/audio/transcriptions'

/** WhatsApp voice notes are small; this is the OpenAI upload limit. */
export const MAX_AUDIO_BYTES = 25 * 1024 * 1024

export interface TranscribeTarget {
  url: string
  apiKey: string
}

/** Where to send the audio for this account, or null when it can't transcribe. */
export function transcribeTarget(config: AiConfig): TranscribeTarget | null {
  if (config.provider === 'openai') {
    return { url: OPENAI_TRANSCRIBE_URL, apiKey: config.apiKey }
  }
  if (config.provider === 'openai_compatible' && config.baseUrl) {
    const chat = normalizeOpenAiCompatibleBaseUrl(config.baseUrl)
    return {
      url: chat.replace(/\/chat\/completions$/, '/audio/transcriptions'),
      apiKey: config.apiKey,
    }
  }
  if (config.embeddingsApiKey) {
    return { url: OPENAI_TRANSCRIBE_URL, apiKey: config.embeddingsApiKey }
  }
  return null
}

/** File name with an extension the API recognises, from the audio type. */
export function audioFileName(contentType: string): string {
  const type = contentType.split(';')[0].trim().toLowerCase()
  const ext: Record<string, string> = {
    'audio/ogg': 'ogg',
    'audio/opus': 'ogg',
    'audio/mpeg': 'mp3',
    'audio/mp3': 'mp3',
    'audio/mp4': 'm4a',
    'audio/m4a': 'm4a',
    'audio/x-m4a': 'm4a',
    'audio/aac': 'm4a',
    'audio/wav': 'wav',
    'audio/x-wav': 'wav',
    'audio/webm': 'webm',
    'audio/amr': 'ogg',
  }
  return `voice.${ext[type] ?? 'ogg'}`
}

export async function transcribeAudio(args: {
  target: TranscribeTarget
  audio: ArrayBuffer
  contentType: string
  model?: string
  timeoutMs?: number
}): Promise<string> {
  if (args.audio.byteLength > MAX_AUDIO_BYTES) {
    throw new AiError('This voice note is too long to turn into text.', {
      code: 'audio_too_large',
      status: 400,
    })
  }
  const form = new FormData()
  form.append(
    'file',
    new Blob([args.audio], { type: args.contentType || 'audio/ogg' }),
    audioFileName(args.contentType),
  )
  form.append('model', args.model || process.env.AI_TRANSCRIBE_MODEL || 'whisper-1')
  form.append('response_format', 'json')

  let res: Response
  try {
    res = await fetch(args.target.url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${args.target.apiKey}` },
      body: form,
      signal: AbortSignal.timeout(args.timeoutMs ?? 60_000),
    })
  } catch {
    throw new AiError('Could not reach the AI provider to turn the voice note into text.', {
      code: 'network_error',
      status: 502,
    })
  }
  if (!res.ok) {
    const detail = await res.text().catch(() => '')
    console.error('[ai/transcribe] provider error', res.status, detail.slice(0, 300))
    throw new AiError(
      res.status === 401
        ? 'The AI key was rejected. Check it in Settings → AI.'
        : res.status === 404
          ? 'Your AI provider does not offer voice-to-text.'
          : `The AI provider could not turn this voice note into text (HTTP ${res.status}).`,
      { code: 'transcribe_failed', status: 502 },
    )
  }
  const data = (await res.json().catch(() => null)) as { text?: string } | null
  return (data?.text ?? '').trim()
}
