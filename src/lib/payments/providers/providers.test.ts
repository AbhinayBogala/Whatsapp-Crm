import { describe, expect, it } from 'vitest'

import { hmacBase64, hmacHex } from '../money'
import type { GatewayCredentials } from '../types'
import { cashfree, cashfreePhone } from './cashfree'
import { getGateway } from './index'
import { razorpay } from './razorpay'
import { clampStripeExpiry, stripe } from './stripe'

const creds = (over: Partial<GatewayCredentials> = {}): GatewayCredentials => ({
  keyId: 'rzp_test_abc',
  keySecret: 'secret_key',
  webhookSecret: 'whsec_test',
  mode: 'test',
  ...over,
})

describe('razorpay', () => {
  const body = JSON.stringify({
    event: 'payment_link.paid',
    payload: {
      payment_link: { entity: { id: 'plink_1', reference_id: 'ABCDEFGH23', amount_paid: 49950, currency: 'INR' } },
      payment: { entity: { id: 'pay_9', amount: 49950, currency: 'INR' } },
    },
  })

  it('detects test and live keys', () => {
    expect(razorpay.detectMode('rzp_live_x', '')).toBe('live')
    expect(razorpay.detectMode('rzp_test_x', '')).toBe('test')
    expect(razorpay.detectMode('other', '')).toBeNull()
  })

  it('accepts a correctly signed webhook and refuses others', () => {
    const good = new Headers({ 'x-razorpay-signature': hmacHex('whsec_test', body) })
    expect(razorpay.verifyWebhook(creds(), body, good)).toBe(true)
    expect(razorpay.verifyWebhook(creds({ webhookSecret: 'wrong' }), body, good)).toBe(false)
    expect(razorpay.verifyWebhook(creds(), body + ' ', good)).toBe(false)
    expect(razorpay.verifyWebhook(creds(), body, new Headers())).toBe(false)
    expect(razorpay.verifyWebhook(creds({ webhookSecret: null }), body, good)).toBe(false)
  })

  it('parses a paid event', () => {
    const p = razorpay.parseWebhook(body, new Headers({ 'x-razorpay-event-id': 'evt_1' }))
    expect(p).toMatchObject({
      outcome: 'paid',
      eventKey: 'evt_1',
      linkId: 'plink_1',
      reference: 'ABCDEFGH23',
      paymentId: 'pay_9',
      amountPaid: 499.5,
    })
  })

  it('maps expired / cancelled and ignores unknown events', () => {
    const ev = (event: string) => razorpay.parseWebhook(JSON.stringify({ event, payload: {} }), new Headers()).outcome
    expect(ev('payment_link.expired')).toBe('expired')
    expect(ev('payment_link.cancelled')).toBe('cancelled')
    expect(ev('payment.captured')).toBe('ignored')
  })

  it('uses a body hash as the event key when the id header is missing', () => {
    const a = razorpay.parseWebhook(body, new Headers())
    const b = razorpay.parseWebhook(body, new Headers())
    expect(a.eventKey).toMatch(/^[a-f0-9]{64}$/)
    expect(a.eventKey).toBe(b.eventKey)
  })
})

describe('cashfree', () => {
  const body = JSON.stringify({
    type: 'PAYMENT_LINK_EVENT',
    data: { link_id: 'DX_ABCDEFGH23', link_status: 'PAID', link_amount_paid: 250, order: { transaction_id: 778 } },
  })
  const now = new Date('2026-12-05T10:00:00Z')
  const ts = String(now.getTime())

  it('verifies the base64 signature over timestamp + body with the secret key', () => {
    const headers = new Headers({ 'x-webhook-signature': hmacBase64('secret_key', ts + body), 'x-webhook-timestamp': ts })
    expect(cashfree.verifyWebhook(creds(), body, headers, now)).toBe(true)
    expect(cashfree.verifyWebhook(creds({ keySecret: 'other' }), body, headers, now)).toBe(false)
  })

  it('refuses old timestamps', () => {
    const old = String(now.getTime() - 11 * 60_000)
    const headers = new Headers({ 'x-webhook-signature': hmacBase64('secret_key', old + body), 'x-webhook-timestamp': old })
    expect(cashfree.verifyWebhook(creds(), body, headers, now)).toBe(false)
  })

  it('parses link events', () => {
    const p = cashfree.parseWebhook(body, new Headers({ 'x-webhook-timestamp': ts }))
    expect(p).toMatchObject({ outcome: 'paid', linkId: 'DX_ABCDEFGH23', paymentId: '778', amountPaid: 250 })
    const other = cashfree.parseWebhook(JSON.stringify({ type: 'PAYMENT_SUCCESS_WEBHOOK', data: {} }), new Headers())
    expect(other.outcome).toBe('ignored')
  })

  it('formats phone numbers', () => {
    expect(cashfreePhone('+91 98765 43210')).toBe('9876543210')
    expect(cashfreePhone('15551234567')).toBe('15551234567')
    expect(cashfreePhone(null)).toBe('9999999999')
  })
})

describe('stripe', () => {
  const session = (type: string, payment_status = 'paid') =>
    JSON.stringify({
      id: 'evt_1',
      type,
      data: { object: { id: 'cs_1', payment_status, amount_total: 1999, currency: 'usd', payment_intent: 'pi_1', client_reference_id: 'ABCDEFGH23' } },
    })
  const now = new Date('2026-12-05T10:00:00Z')
  const t = Math.floor(now.getTime() / 1000)

  it('verifies the t/v1 signature header', () => {
    const body = session('checkout.session.completed')
    const sig = hmacHex('whsec_test', `${t}.${body}`)
    expect(stripe.verifyWebhook(creds(), body, new Headers({ 'stripe-signature': `t=${t},v1=${sig}` }), now)).toBe(true)
    expect(stripe.verifyWebhook(creds(), body, new Headers({ 'stripe-signature': `t=${t},v1=bad,v1=${sig}` }), now)).toBe(true)
    expect(stripe.verifyWebhook(creds(), body, new Headers({ 'stripe-signature': `t=${t},v1=bad` }), now)).toBe(false)
    const late = new Date(now.getTime() + 301_000)
    expect(stripe.verifyWebhook(creds(), body, new Headers({ 'stripe-signature': `t=${t},v1=${sig}` }), late)).toBe(false)
    expect(stripe.verifyWebhook(creds(), body, new Headers(), now)).toBe(false)
  })

  it('parses checkout events', () => {
    expect(stripe.parseWebhook(session('checkout.session.completed'), new Headers())).toMatchObject({
      outcome: 'paid',
      eventKey: 'evt_1',
      linkId: 'cs_1',
      reference: 'ABCDEFGH23',
      paymentId: 'pi_1',
      amountPaid: 19.99,
    })
    // Delayed methods: wait for async_payment_succeeded.
    expect(stripe.parseWebhook(session('checkout.session.completed', 'unpaid'), new Headers()).outcome).toBe('ignored')
    expect(stripe.parseWebhook(session('checkout.session.async_payment_succeeded'), new Headers()).outcome).toBe('paid')
    expect(stripe.parseWebhook(session('checkout.session.expired', 'unpaid'), new Headers()).outcome).toBe('expired')
  })

  it('detects mode from the secret key', () => {
    expect(stripe.detectMode(null, 'sk_live_x')).toBe('live')
    expect(stripe.detectMode(null, 'sk_test_x')).toBe('test')
  })

  it('clamps checkout expiry between 30 minutes and 24 hours', () => {
    const base = now.getTime()
    expect(clampStripeExpiry(new Date(base + 5 * 60_000), base).getTime() - base).toBeGreaterThanOrEqual(30 * 60_000)
    expect(clampStripeExpiry(new Date(base + 72 * 3_600_000), base).getTime() - base).toBeLessThanOrEqual(24 * 3_600_000)
    expect(clampStripeExpiry(new Date(base + 2 * 3_600_000), base).getTime() - base).toBe(2 * 3_600_000)
  })
})

describe('registry', () => {
  it('returns each gateway by id', () => {
    expect(getGateway('razorpay').id).toBe('razorpay')
    expect(getGateway('cashfree').id).toBe('cashfree')
    expect(getGateway('stripe').id).toBe('stripe')
  })
})
