// ============================================================
// Payments (migration 068) — shared types.
//
// Each account connects its OWN payment method; the money goes straight
// to the business. DevilX creates payment links, sends them on WhatsApp
// and reads the gateway's payment updates.
//
//   gateway       — Razorpay, Cashfree, Stripe: a link per order, and a
//                   signed webhook marks the order paid automatically.
//   upi           — the business's UPI ID: DevilX shows a pay page with
//                   the amount and a UPI button/QR; the team confirms.
//   custom_link   — any other gateway's payment page; the team confirms.
// ============================================================

export const GATEWAY_IDS = ['razorpay', 'cashfree', 'stripe'] as const
export type GatewayId = (typeof GATEWAY_IDS)[number]

export const PROVIDER_IDS = ['none', ...GATEWAY_IDS, 'upi', 'custom_link'] as const
export type PaymentProviderId = (typeof PROVIDER_IDS)[number]

export type PaymentMode = 'test' | 'live'

export function isGateway(id: string | null | undefined): id is GatewayId {
  return !!id && (GATEWAY_IDS as readonly string[]).includes(id)
}

export function isProviderId(id: unknown): id is PaymentProviderId {
  return typeof id === 'string' && (PROVIDER_IDS as readonly string[]).includes(id)
}

/** Decrypted credentials, server-side only. */
export interface GatewayCredentials {
  /** Razorpay key id / Cashfree app id. Unused by Stripe. */
  keyId: string | null
  /** Razorpay key secret / Cashfree secret key / Stripe secret key. */
  keySecret: string
  /** Webhook signing secret (Razorpay, Stripe). Cashfree signs with keySecret. */
  webhookSecret: string | null
  mode: PaymentMode
}

export interface CreateLinkInput {
  /** Amount in major units (rupees, dollars). */
  amount: number
  currency: string
  /** Our order id. */
  orderId: string
  orderNumber: number | null
  /** Unique per link: our pay code (a re-sent link gets a new one). */
  reference: string
  description: string
  customer: { name?: string | null; phone?: string | null }
  expiresAt: Date
  /** Where the gateway sends the customer after paying. */
  returnUrl: string
}

export interface CreatedLink {
  /** The gateway's id for this link / checkout session. */
  id: string
  url: string
  /** The gateway may shorten the expiry (Stripe allows 24 h at most). */
  expiresAt: Date
}

export type WebhookOutcome = 'paid' | 'failed' | 'expired' | 'cancelled' | 'ignored'

export interface ParsedWebhook {
  outcome: WebhookOutcome
  /** Stable id of this event, for ignoring repeats. */
  eventKey: string
  /** Gateway type, for the trail. */
  type: string
  /** The gateway's link / session id. */
  linkId: string | null
  /** Our pay code or order id, when the gateway echoes it. */
  reference: string | null
  paymentId: string | null
  /** Amount paid in major units, when known. */
  amountPaid: number | null
}

export class GatewayError extends Error {
  /** 'auth' — the keys were refused; 'request' — anything else. */
  readonly kind: 'auth' | 'request'
  constructor(kind: 'auth' | 'request', message: string) {
    super(message)
    this.name = 'GatewayError'
    this.kind = kind
  }
}

export interface PaymentGateway {
  id: GatewayId
  label: string
  /** Test or live, from the keys; null when the keys don't say. */
  detectMode(keyId: string | null, keySecret: string): PaymentMode | null
  /** Throws GatewayError('auth') when the gateway refuses the keys. */
  testConnection(creds: GatewayCredentials): Promise<void>
  createLink(creds: GatewayCredentials, input: CreateLinkInput): Promise<CreatedLink>
  /** True when the webhook really comes from the gateway. */
  verifyWebhook(creds: GatewayCredentials, rawBody: string, headers: Headers, now?: Date): boolean
  parseWebhook(rawBody: string, headers: Headers): ParsedWebhook
}
