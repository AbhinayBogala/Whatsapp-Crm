import { fromMinor, hmacHex, safeEqual, sha256Hex, toMinor } from '../money'
import {
  GatewayError,
  type CreatedLink,
  type CreateLinkInput,
  type GatewayCredentials,
  type ParsedWebhook,
  type PaymentGateway,
  type WebhookOutcome,
} from '../types'

const API = 'https://api.razorpay.com/v1'

function authHeader(creds: GatewayCredentials): string {
  if (!creds.keyId) throw new GatewayError('auth', 'The Razorpay Key ID is missing.')
  return `Basic ${Buffer.from(`${creds.keyId}:${creds.keySecret}`).toString('base64')}`
}

async function fail(res: Response, what: string): Promise<never> {
  const data = (await res.json().catch(() => null)) as { error?: { description?: string } } | null
  const detail = data?.error?.description
  if (res.status === 401) throw new GatewayError('auth', 'Razorpay rejected these keys. Check the Key ID and Key Secret.')
  throw new GatewayError('request', `Razorpay ${what} failed${detail ? `: ${detail}` : ` (${res.status})`}`)
}

/** Razorpay wants the phone with its country code, as +<digits>. */
function contact(phone: string | null | undefined): string | undefined {
  const digits = (phone ?? '').replace(/\D/g, '')
  return digits.length >= 8 ? `+${digits}` : undefined
}

const EVENTS: Record<string, WebhookOutcome> = {
  'payment_link.paid': 'paid',
  'payment_link.expired': 'expired',
  'payment_link.cancelled': 'cancelled',
}

export const razorpay: PaymentGateway = {
  id: 'razorpay',
  label: 'Razorpay',

  detectMode(keyId) {
    if (keyId?.startsWith('rzp_live_')) return 'live'
    if (keyId?.startsWith('rzp_test_')) return 'test'
    return null
  },

  async testConnection(creds) {
    const res = await fetch(`${API}/payment_links?count=1`, { headers: { Authorization: authHeader(creds) } })
    if (!res.ok) await fail(res, 'connection test')
  },

  async createLink(creds, input: CreateLinkInput): Promise<CreatedLink> {
    // Razorpay needs the expiry at least 15 minutes ahead.
    const minExpiry = Date.now() + 16 * 60_000
    const expiresAt = new Date(Math.max(input.expiresAt.getTime(), minExpiry))
    const body = {
      amount: toMinor(input.amount, input.currency),
      currency: input.currency.toUpperCase(),
      accept_partial: false,
      reference_id: input.reference,
      description: input.description.slice(0, 2048),
      customer: {
        ...(input.customer.name ? { name: input.customer.name.slice(0, 100) } : {}),
        ...(contact(input.customer.phone) ? { contact: contact(input.customer.phone) } : {}),
      },
      // DevilX sends the link on WhatsApp; no SMS/email from Razorpay.
      notify: { sms: false, email: false },
      reminder_enable: false,
      notes: { order_id: input.orderId, pay_code: input.reference },
      callback_url: input.returnUrl,
      callback_method: 'get',
      expire_by: Math.floor(expiresAt.getTime() / 1000),
    }
    const res = await fetch(`${API}/payment_links`, {
      method: 'POST',
      headers: { Authorization: authHeader(creds), 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    if (!res.ok) await fail(res, 'payment link')
    const data = (await res.json()) as { id: string; short_url: string }
    return { id: data.id, url: data.short_url, expiresAt }
  },

  verifyWebhook(creds, rawBody, headers) {
    const signature = headers.get('x-razorpay-signature')
    if (!signature || !creds.webhookSecret) return false
    return safeEqual(hmacHex(creds.webhookSecret, rawBody), signature)
  },

  parseWebhook(rawBody, headers): ParsedWebhook {
    const data = JSON.parse(rawBody) as {
      event?: string
      payload?: {
        payment_link?: { entity?: { id?: string; reference_id?: string; amount_paid?: number; currency?: string } }
        payment?: { entity?: { id?: string; amount?: number; currency?: string } }
      }
    }
    const link = data.payload?.payment_link?.entity
    const payment = data.payload?.payment?.entity
    const currency = link?.currency ?? payment?.currency ?? 'INR'
    const paidMinor = link?.amount_paid ?? payment?.amount
    return {
      outcome: EVENTS[data.event ?? ''] ?? 'ignored',
      eventKey: headers.get('x-razorpay-event-id') ?? sha256Hex(rawBody),
      type: data.event ?? 'unknown',
      linkId: link?.id ?? null,
      reference: link?.reference_id ?? null,
      paymentId: payment?.id ?? null,
      amountPaid: typeof paidMinor === 'number' ? fromMinor(paidMinor, currency) : null,
    }
  },
}
