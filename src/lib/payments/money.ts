import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'

/** Currencies with no minor unit (Stripe/Razorpay take whole amounts). */
const ZERO_DECIMAL = new Set([
  'BIF', 'CLP', 'DJF', 'GNF', 'JPY', 'KMF', 'KRW', 'MGA', 'PYG', 'RWF',
  'UGX', 'VND', 'VUV', 'XAF', 'XOF', 'XPF',
])

/** Major units (₹499.50) → minor units (49950). */
export function toMinor(amount: number, currency: string): number {
  const factor = ZERO_DECIMAL.has(currency.toUpperCase()) ? 1 : 100
  return Math.round(amount * factor)
}

/** Minor units → major units. */
export function fromMinor(minor: number, currency: string): number {
  const factor = ZERO_DECIMAL.has(currency.toUpperCase()) ? 1 : 100
  return minor / factor
}

/** Round to the currency's precision (two decimals, or none). */
export function roundAmount(amount: number, currency: string): number {
  return fromMinor(toMinor(amount, currency), currency)
}

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'

/** Random code without look-alike characters (no 0/O, 1/I). */
export function randomCode(length = 10): string {
  const bytes = randomBytes(length)
  let out = ''
  for (let i = 0; i < length; i++) out += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length]
  return out
}

export const PAY_CODE_RE = /^[A-Z2-9]{10}$/

/** Long random token for a webhook URL. */
export function randomToken(): string {
  return randomBytes(24).toString('hex')
}

export function hmacHex(secret: string, data: string): string {
  return createHmac('sha256', secret).update(data, 'utf8').digest('hex')
}

export function hmacBase64(secret: string, data: string): string {
  return createHmac('sha256', secret).update(data, 'utf8').digest('base64')
}

export function sha256Hex(data: string): string {
  return createHash('sha256').update(data, 'utf8').digest('hex')
}

/** Constant-time string compare. */
export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a)
  const bb = Buffer.from(b)
  return ab.length === bb.length && timingSafeEqual(ab, bb)
}
