import { NextResponse } from 'next/server'

import { supabaseAdmin } from '@/lib/automations/admin-client'
import { buildLinkMessage, isValidLinkCode, waMeUrl } from '@/lib/wa-links/link'

type Params = { params: Promise<{ code: string }> }

// Link-preview fetchers (WhatsApp, Facebook, Slack…) open the link when
// someone shares it; counting those would inflate the click numbers.
const PREVIEW_AGENT = /bot|crawl|spider|preview|facebookexternalhit|whatsapp|slack|discord|telegram|twitter|linkedin|skype/i

/**
 * GET /w/<code> — public. Counts the click and opens WhatsApp with the
 * link's pre-filled message (plus its ref tag, which credits the chat
 * to this link when the customer sends it).
 */
export async function GET(request: Request, { params }: Params) {
  const { code } = await params
  if (!isValidLinkCode(code)) return notFound()

  const db = supabaseAdmin()
  const isPreview = PREVIEW_AGENT.test(request.headers.get('user-agent') ?? '')

  let link: { phone: string; message: string } | null = null
  if (isPreview) {
    const { data } = await db.from('wa_links').select('phone, message').eq('code', code).maybeSingle()
    link = data
  } else {
    const { data, error } = await db.rpc('wa_link_hit', { p_code: code })
    if (error) console.error('[wa-links] hit failed:', error.message)
    link = Array.isArray(data) ? (data[0] ?? null) : null
  }
  if (!link) return notFound()

  const target = waMeUrl(link.phone, buildLinkMessage(link.message, code))
  const response = NextResponse.redirect(target, 302)
  response.headers.set('Cache-Control', 'no-store')
  return response
}

function notFound() {
  return new NextResponse(
    '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Link not found</title><body style="font-family:system-ui;background:#0b0b0f;color:#eee;display:grid;place-items:center;height:100vh;margin:0"><p>This WhatsApp link no longer exists.</p></body>',
    { status: 404, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } },
  )
}
