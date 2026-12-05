import { NextResponse } from 'next/server'

import { supabaseAdmin } from '@/lib/automations/admin-client'
import { handleGatewayWebhook } from '@/lib/payments/server'

const TOKEN_RE = /^[a-f0-9]{48}$/

/**
 * POST /api/payments/webhook/<token>  — public, called by the gateway.
 *
 * <token> picks the account; the gateway's signature (checked with that
 * account's own secret) proves the call is genuine. Repeated deliveries
 * of one event are ignored. Always answers quickly so the gateway does
 * not retry needlessly.
 */
export async function POST(request: Request, context: { params: Promise<{ token: string }> }) {
  const { token } = await context.params
  if (!TOKEN_RE.test(token)) return NextResponse.json({ error: 'unknown webhook' }, { status: 404 })
  const rawBody = await request.text()
  if (rawBody.length > 256_000) return NextResponse.json({ error: 'too large' }, { status: 413 })
  try {
    const result = await handleGatewayWebhook(supabaseAdmin(), token, rawBody, request.headers)
    return NextResponse.json(result.body, { status: result.status })
  } catch (err) {
    console.error('[payments] webhook failed:', err instanceof Error ? err.message : err)
    return NextResponse.json({ error: 'internal error' }, { status: 500 })
  }
}
