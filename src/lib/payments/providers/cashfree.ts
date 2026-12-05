import { hmacBase64, safeEqual, sha256Hex } from '../money'
import {
  GatewayError,
  type CreatedLink,
  type CreateLinkInput,
  type GatewayCredentials,
  type ParsedWebhook,
  type PaymentGateway,
  type WebhookOutcome,
} from '../types'

const API_VERSION = '2023-08-01'

function base(creds: GatewayCredentials): string {
  return creds.mode === 'live' ? 'https://api.cashfree.com/pg' : 'https://sandbox.cashfree.com/pg'
}

function headers(creds: GatewayCredentials): Record<string, string> {
  if (!creds.keyId) throw new GatewayError('auth', 'The Cashfree App ID is missing.')
  return {
    'x-client-id': creds.keyId,
    'x-client-secret': creds.keySecret,
    'x-api-version': API_VERSION,
    'Content-Type': 'application/json',
  }
}

async function fail(res: Response, what: string): Promise<never> {
  const data = (await res.json().catch(() => null)) as { message?: string } | null
  if (res.status === 401 || res.status === 403) {
    throw new GatewayError(
      'auth',
      'Cashfree rejected these keys. Check the App ID, Secret Key and test/live mode.',
    )
  }
  throw new GatewayError('request', `Cashfree ${what} failed${data?.message ? `: ${data.message}` : ` (${res.status})`}`)
}

/** Cashfree takes a 10-digit Indian number; other numbers as digits. */
export function cashfreePhone(phone: string | null | undefined): string {
  const digits = (phone ?? '').replace(/\D/g, '')
  if (digits.length === 12 && digits.startsWith('91')) return digits.slice(2)
  return digits || '9999999999'
}

const STATUSES: Record<string, WebhookOutcome> = {
  PAID: 'paid',
  EXPIRED: 'expired',
  CANCELLED: 'cancelled',
}

export const cashfree: PaymentGateway = {
  id: 'cashfree',
  label: 'Cashfree',

  // Cashfree keys don't say test or live; the admin picks the mode.
  detectMode(keyId) {
    if (keyId?.toUpperCase().startsWith('TEST')) return 'test'
    return null
  },

  async testConnection(creds) {
    // A link that doesn't exist: 404 means the keys were accepted.
    const res = await fetch(`${base(creds)}/links/devilx_connection_check`, { headers: headers(creds) })
    if (res.status === 404 || res.ok) return
    await fail(res, 'connection test')
  },

  async createLink(creds, input: CreateLinkInput): Promise<CreatedLink> {
    const body = {
      link_id: input.reference,
      link_amount: input.amount,
      link_currency: input.currency.toUpperCase(),
      link_purpose: input.description.slice(0, 500),
      customer_details: {
        customer_phone: cashfreePhone(input.customer.phone),
        ...(input.customer.name ? { customer_name: input.customer.name.slice(0, 100) } : {}),
      },
      link_expiry_time: input.expiresAt.toISOString(),
      link_notify: { send_sms: false, send_email: false },
      link_auto_reminders: false,
      link_meta: { return_url: input.returnUrl },
      link_notes: { order_id: input.orderId },
    }
    const res = await fetch(`${base(creds)}/links`, {
      method: 'POST',
      headers: headers(creds),
      body: JSON.stringify(body),
    })
    if (!res.ok) await fail(res, 'payment link')
    const data = (await res.json()) as { link_id: string; link_url: string }
    return { id: data.link_id, url: data.link_url, expiresAt: input.expiresAt }
  },

  // Cashfree signs webhooks with the secret key:
  // base64(HMAC-SHA256(timestamp + rawBody)).
  verifyWebhook(creds, rawBody, hdrs, now = new Date()) {
    const signature = hdrs.get('x-webhook-signature')
    const timestamp = hdrs.get('x-webhook-timestamp')
    if (!signature || !timestamp) return false
    const ts = Number(timestamp)
    // Timestamps are in milliseconds; refuse anything over 10 minutes old.
    if (Number.isFinite(ts) && Math.abs(now.getTime() - ts) > 10 * 60_000) return false
    return safeEqual(hmacBase64(creds.keySecret, timestamp + rawBody), signature)
  },

  parseWebhook(rawBody, hdrs): ParsedWebhook {
    const data = JSON.parse(rawBody) as {
      type?: string
      data?: {
        link_id?: string
        link_status?: string
        link_amount_paid?: number
        order?: { transaction_id?: string | number; order_id?: string }
      }
    }
    const status = data.data?.link_status ?? ''
    const isLinkEvent = data.type === 'PAYMENT_LINK_EVENT'
    return {
      outcome: isLinkEvent ? (STATUSES[status] ?? 'ignored') : 'ignored',
      eventKey: sha256Hex(`${hdrs.get('x-webhook-timestamp') ?? ''}${rawBody}`),
      type: `${data.type ?? 'unknown'}:${status}`,
      linkId: data.data?.link_id ?? null,
      reference: data.data?.link_id ?? null,
      paymentId: data.data?.order?.transaction_id != null ? String(data.data.order.transaction_id) : null,
      amountPaid: typeof data.data?.link_amount_paid === 'number' ? data.data.link_amount_paid : null,
    }
  },
}
