import { NextResponse } from 'next/server'

import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { loadAiConfig } from '@/lib/ai/config'
import { supabaseAdmin } from '@/lib/ai/admin-client'
import { transcribeAudio, transcribeTarget, MAX_AUDIO_BYTES } from '@/lib/ai/transcribe'
import { AiError } from '@/lib/ai/types'
import { decrypt } from '@/lib/whatsapp/encryption'
import { downloadMedia, getMediaUrl } from '@/lib/whatsapp/meta-api'

/**
 * POST /api/ai/transcribe  (agent+)
 *
 * Body: { message_id }
 * Returns: { transcript } — a voice note as text. Saved on the message
 * (messages.transcript, migration 066) so it is only paid for once and
 * the whole team sees it.
 */
export async function POST(request: Request) {
  try {
    const { supabase, accountId, userId } = await requireRole('agent')

    const userLimit = checkRateLimit(`ai-transcribe:${userId}`, RATE_LIMITS.aiDraft)
    if (!userLimit.success) return rateLimitResponse(userLimit)
    const accountLimit = checkRateLimit(`ai-draft-acct:${accountId}`, RATE_LIMITS.aiDraftAccount)
    if (!accountLimit.success) return rateLimitResponse(accountLimit)

    const body = await request.json().catch(() => null)
    const messageId = body && typeof body.message_id === 'string' ? body.message_id : ''
    if (!messageId) {
      return NextResponse.json({ error: 'message_id is required.' }, { status: 400 })
    }

    // RLS limits this to the caller's account.
    const { data: message, error: msgErr } = await supabase
      .from('messages')
      .select('id, content_type, media_url, transcript')
      .eq('id', messageId)
      .maybeSingle()
    if (msgErr) {
      console.error('[ai/transcribe] message lookup error:', msgErr)
      return NextResponse.json({ error: 'Could not load the message.' }, { status: 500 })
    }
    if (!message) {
      return NextResponse.json({ error: 'Message not found.' }, { status: 404 })
    }
    if (message.transcript) {
      return NextResponse.json({ transcript: message.transcript })
    }
    if (message.content_type !== 'audio' || !message.media_url) {
      return NextResponse.json({ error: 'Only voice notes can be turned into text.' }, { status: 400 })
    }

    const config = await loadAiConfig(supabase, accountId)
    if (!config) {
      return NextResponse.json(
        { error: 'Set up AI in Settings → AI first.', code: 'ai_not_configured' },
        { status: 400 },
      )
    }
    const target = transcribeTarget(config)
    if (!target) {
      return NextResponse.json(
        {
          error:
            'Voice-to-text needs an OpenAI key. Add one in Settings → AI (as the main key or the knowledge-base key).',
          code: 'transcribe_unsupported',
        },
        { status: 400 },
      )
    }

    const audio = await loadAudio(supabase, accountId, message.media_url as string)
    const transcript = await transcribeAudio({
      target,
      audio: audio.buffer,
      contentType: audio.contentType,
    })

    if (transcript) {
      const { error: saveErr } = await supabaseAdmin()
        .from('messages')
        .update({ transcript })
        .eq('id', messageId)
      if (saveErr) console.error('[ai/transcribe] save failed:', saveErr.message)
    }
    return NextResponse.json({ transcript })
  } catch (err) {
    if (err instanceof AiError) {
      return NextResponse.json({ error: err.message, code: err.code }, { status: err.status })
    }
    return toErrorResponse(err)
  }
}

/**
 * The voice note's bytes. Inbound media is either mirrored to our own
 * storage (a public URL on the Supabase project) or still on Meta
 * (the /api/whatsapp/media/<id> proxy path). Nothing else is fetched,
 * so a stored URL can't be used to make the server call other hosts.
 */
async function loadAudio(
  supabase: Awaited<ReturnType<typeof requireRole>>['supabase'],
  accountId: string,
  mediaUrl: string,
): Promise<{ buffer: ArrayBuffer; contentType: string }> {
  const proxy = /^\/api\/whatsapp\/media\/([A-Za-z0-9_-]+)$/.exec(mediaUrl)
  if (proxy) {
    const { data: config } = await supabase
      .from('whatsapp_config')
      .select('access_token')
      .eq('account_id', accountId)
      .maybeSingle()
    if (!config?.access_token) {
      throw new AiError('WhatsApp is not connected.', { code: 'whatsapp_not_configured', status: 400 })
    }
    const accessToken = decrypt(config.access_token as string)
    const info = await getMediaUrl({ mediaId: proxy[1], accessToken })
    const { buffer, contentType } = await downloadMedia({ downloadUrl: info.url, accessToken })
    const bytes = new Uint8Array(buffer)
    return { buffer: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), contentType }
  }

  const storageOrigin = process.env.NEXT_PUBLIC_SUPABASE_URL
    ? new URL(process.env.NEXT_PUBLIC_SUPABASE_URL).origin
    : null
  let url: URL
  try {
    url = new URL(mediaUrl)
  } catch {
    throw new AiError('This voice note is not available.', { code: 'audio_unavailable', status: 400 })
  }
  if (!storageOrigin || url.origin !== storageOrigin) {
    throw new AiError('This voice note is not available.', { code: 'audio_unavailable', status: 400 })
  }
  const res = await fetch(url, { signal: AbortSignal.timeout(30_000) })
  if (!res.ok) {
    throw new AiError('This voice note is not available.', { code: 'audio_unavailable', status: 400 })
  }
  const size = Number(res.headers.get('content-length') ?? 0)
  if (size > MAX_AUDIO_BYTES) {
    throw new AiError('This voice note is too long to turn into text.', { code: 'audio_too_large', status: 400 })
  }
  return { buffer: await res.arrayBuffer(), contentType: res.headers.get('content-type') ?? 'audio/ogg' }
}
