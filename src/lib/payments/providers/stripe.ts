import { fromMinor, hmacHex, safeEqual, toMinor } from '../money'
import {
  GatewayError,
  type CreatedLink,
  type CreateLinkInput,
  type GatewayCredentials,
  type ParsedWebhook,
  type PaymentGateway,
  type WebhookOutcome,
} from '../types'

const API = 'https://api.stripe.com/v1'
/** Stripe Checkout sessions last between 30 minutes and 24 hours. */
const MIN_EXPIRY_MS = 31 * 60_000
const MAX_EXPIRY_MS = 23.5 * 3_600_000
/** Refuse signatures older than this (Stripe's default tolerance). */
const TOLERANCE_S = 300

async function fail(res: Response, what: string): Promise<never> {
  const data = (await res.json().catch(() => null)) as { error?: { message?: string } } | null
  if (res.status === 401) throw new GatewayError('auth', 'Stripe rejected this secret key.')
  throw new GatewayError(
    'request',
    `Stripe ${what} failed${data?.error?.message ? `: ${data.error.message}` : ` (${res.status})`}`,
  )
}

function auth(creds: GatewayCredentials): Record<string, string> {
  return { Authorization: `Bearer ${creds.keySecret}` }
}

export function clampStripeExpiry(wanted: Date, now = Date.now()): Date {
  const ms = Math.min(Math.max(wanted.getTime() - now, MIN_EXPIRY_MS), MAX_EXPIRY_MS)
  return new Date(now + ms)
}

/** Parse "t=123,v1=abc,v1=def" into its parts. */
function parseSignatureHeader(header: string): { t: number | null; v1: string[] } {
  let t: number | null = null
  const v1: string[] = []
  for (const part of header.split(',')) {
    const [k, v] = part.split('=')
    if (k === 't') t = Number(v)
    else if (k === 'v1' && v) v1.push(v)
  }
  return { t, v1 }
}

const EVENTS: Record<string, WebhookOutcome> = {
  'checkout.session.completed': 'paid',
  'checkout.session.async_payment_succeeded': 'paid',
  'checkout.session.async_payment_failed': 'failed',
  'checkout.session.expired': 'expired',
}

export const stripe: PaymentGateway = {
  id: 'stripe',
  label: 'Stripe',

  detectMode(_keyId, keySecret) {
    if (/^(sk|rk)_live_/.test(keySecret)) return 'live'
    if (/^(sk|rk)_test_/.test(keySecret)) return 'test'
    return null
  },

  async testConnection(creds) {
    const res = await fetch(`${API}/balance`, { headers: auth(creds) })
    if (!res.ok) await fail(res, 'connection test')
  },

  async createLink(creds, input: CreateLinkInput): Promise<CreatedLink> {
    const expiresAt = clampStripeExpiry(input.expiresAt)
    const form = new URLSearchParams({
      mode: 'payment',
      'line_items[0][quantity]': '1',
      'line_items[0][price_data][currency]': input.currency.toLowerCase(),
      'line_items[0][price_data][unit_amount]': String(toMinor(input.amount, input.currency)),
      'line_items[0][price_data][product_data][name]': input.description.slice(0, 250),
      success_url: input.returnUrl,
      cancel_url: input.returnUrl,
      client_reference_id: input.reference,
      'metadata[order_id]': input.orderId,
      'metadata[pay_code]': input.reference,
      expires_at: String(Math.floor(expiresAt.getTime() / 1000)),
    })
    const res = await fetch(`${API}/checkout/sessions`, {
      method: 'POST',
      headers: { ...auth(creds), 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form,
    })
    if (!res.ok) await fail(res, 'checkout')
    const data = (await res.json()) as { id: string; url: string }
    return { id: data.id, url: data.url, expiresAt }
  },

  verifyWebhook(creds, rawBody, headers, now = new Date()) {
    const header = headers.get('stripe-signature')
    if (!header || !creds.webhookSecret) return false
    const { t, v1 } = parseSignatureHeader(header)
    if (t === null || !Number.isFinite(t) || v1.length === 0) return false
    if (Math.abs(now.getTime() / 1000 - t) > TOLERANCE_S) return false
    const expected = hmacHex(creds.webhookSecret, `${t}.${rawBody}`)
    return v1.some((sig) => safeEqual(expected, sig))
  },

  parseWebhook(rawBody): ParsedWebhook {
    const data = JSON.parse(rawBody) as {
      id?: string
      type?: string
      data?: {
        object?: {
          id?: string
          payment_status?: string
          amount_total?: number
          currency?: string
          payment_intent?: string | null
          client_reference_id?: string | null
        }
      }
    }
    const session = data.data?.object
    let outcome = EVENTS[data.type ?? ''] ?? 'ignored'
    // "completed" can arrive before a delayed method (e.g. bank debit)
    // settles; wait for async_payment_succeeded then.
    if (data.type === 'checkout.session.completed' && session?.payment_status !== 'paid') outcome = 'ignored'
    return {
      outcome,
      eventKey: data.id ?? `${data.type}:${session?.id}`,
      type: data.type ?? 'unknown',
      linkId: session?.id ?? null,
      reference: session?.client_reference_id ?? null,
      paymentId: session?.payment_intent ?? null,
      amountPaid:
        typeof session?.amount_total === 'number' && session.currency
          ? fromMinor(session.amount_total, session.currency)
          : null,
    }
  },
}
