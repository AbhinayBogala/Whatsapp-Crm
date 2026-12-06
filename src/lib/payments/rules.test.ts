import { describe, expect, it } from 'vitest'

import { parseProductInput, parseMetaPrice, whatsappReviewStatus } from '@/lib/commerce/product-input'

import { fromMinor, PAY_CODE_RE, randomCode, randomToken, roundAmount, safeEqual, toMinor } from './money'
import { parseManualItems } from './orders'
import {
  canRequestPayment,
  cleanMessageTexts,
  DEFAULT_MESSAGES,
  deliveryFeeFor,
  checkDiscount,
  discountAmount,
  findDiscountCode,
  parseDiscountInput,
  priceOrder,
  gstForItems,
  isValidGstin,
  orderCharges,
  orderCancelledText,
  parseGstRate,
  withGstRates,
  itemsSubtotal,
  parseDeliveryFee,
  itemsSummary,
  messageText,
  renderMessage,
  fillCustomLink,
  greetingName,
  isValidHttpsUrl,
  isValidUpiId,
  isWindowOpen,
  nextReminderAt,
  orderLabel,
  PAYMENT_TEMPLATES,
  payButtonUrl,
  paymentRequestText,
  payUrl,
  templateBodyValues,
  upiPayUri,
} from './rules'

describe('money', () => {
  it('converts to and from minor units', () => {
    expect(toMinor(499.5, 'INR')).toBe(49950)
    expect(toMinor(0.1 + 0.2, 'USD')).toBe(30)
    expect(toMinor(1500, 'JPY')).toBe(1500)
    expect(fromMinor(49950, 'inr')).toBe(499.5)
    expect(roundAmount(10.005, 'INR')).toBeCloseTo(10.01, 2)
  })

  it('makes readable pay codes and tokens', () => {
    for (let i = 0; i < 50; i++) expect(randomCode()).toMatch(PAY_CODE_RE)
    expect(randomToken()).toMatch(/^[a-f0-9]{48}$/)
    expect(safeEqual('abc', 'abc')).toBe(true)
    expect(safeEqual('abc', 'abd')).toBe(false)
    expect(safeEqual('abc', 'abcd')).toBe(false)
  })
})

describe('24-hour window', () => {
  const now = new Date('2026-12-05T12:00:00Z')
  it('is open only within 24h of the last customer message', () => {
    expect(isWindowOpen(null, now)).toBe(false)
    expect(isWindowOpen('2026-12-05T01:00:00Z', now)).toBe(true)
    expect(isWindowOpen('2026-12-04T11:00:00Z', now)).toBe(false)
    expect(isWindowOpen('not a date', now)).toBe(false)
  })
})

describe('reminders', () => {
  const s = { reminders_enabled: true, reminder_1_hours: 2, reminder_2_hours: 24 }
  const sent = new Date('2026-12-05T10:00:00Z')
  const expires = new Date('2026-12-07T10:00:00Z')

  it('plans two reminders', () => {
    expect(nextReminderAt(s, 0, sent, expires)?.toISOString()).toBe('2026-12-05T12:00:00.000Z')
    expect(nextReminderAt(s, 1, sent, expires)?.toISOString()).toBe('2026-12-06T10:00:00.000Z')
    expect(nextReminderAt(s, 2, sent, expires)).toBeNull()
  })

  it('stops when disabled or after expiry', () => {
    expect(nextReminderAt({ ...s, reminders_enabled: false }, 0, sent, expires)).toBeNull()
    expect(nextReminderAt(s, 1, sent, new Date('2026-12-06T09:00:00Z'))).toBeNull()
  })

  it('keeps reminder 2 after reminder 1', () => {
    const at = nextReminderAt({ ...s, reminder_1_hours: 5, reminder_2_hours: 3 }, 1, sent, null)
    expect(at?.toISOString()).toBe('2026-12-05T16:00:00.000Z')
  })
})

describe('orders', () => {
  it('decides when a payment can be requested', () => {
    expect(canRequestPayment({ status: 'new', payment_status: 'unpaid', total: 100 })).toBe(true)
    expect(canRequestPayment({ status: 'cancelled', payment_status: 'unpaid', total: 100 })).toBe(false)
    expect(canRequestPayment({ status: 'new', payment_status: 'paid', total: 100 })).toBe(false)
    expect(canRequestPayment({ status: 'new', payment_status: 'expired', total: 100 })).toBe(true)
    expect(canRequestPayment({ status: 'new', payment_status: null, total: 0 })).toBe(false)
  })

  it('labels orders', () => {
    expect(orderLabel({ order_number: 1042, id: 'x' })).toBe('#1042')
    expect(orderLabel({ order_number: null, id: 'abcdef123' })).toBe('#ABCDEF')
  })

  it('greets by first name', () => {
    expect(greetingName('Priya Sharma')).toBe('Priya')
    expect(greetingName('+919876543210')).toBe('there')
    expect(greetingName(null)).toBe('there')
  })

  it('parses manual items', () => {
    const ok = parseManualItems([{ name: ' Tea ', quantity: '2', price: '99.999' }], 'INR')
    expect(ok).toEqual({
      items: [{ product_retailer_id: 'manual-1', name: 'Tea', quantity: 2, item_price: 100, currency: 'INR' }],
    })
    expect(parseManualItems([], 'INR')).toHaveProperty('error')
    expect(parseManualItems([{ name: '', quantity: 1, price: 1 }], 'INR')).toHaveProperty('error')
    expect(parseManualItems([{ name: 'x', quantity: 0, price: 1 }], 'INR')).toHaveProperty('error')
    expect(parseManualItems([{ name: 'x', quantity: 1, price: -1 }], 'INR')).toHaveProperty('error')
  })
})

describe('payments without a gateway', () => {
  it('validates UPI ids', () => {
    expect(isValidUpiId('shop@okicici')).toBe(true)
    expect(isValidUpiId('98765.43210@ybl')).toBe(true)
    expect(isValidUpiId('not-an-id')).toBe(false)
    expect(isValidUpiId('a@1bank')).toBe(false)
  })

  it('builds a UPI pay link', () => {
    const uri = upiPayUri({ upiId: 'shop@okicici', payee: 'My Shop', amount: 499.5, note: 'Order #1042', reference: 'ABCDEFGH23' })
    expect(uri.startsWith('upi://pay?')).toBe(true)
    const params = new URLSearchParams(uri.slice('upi://pay?'.length))
    expect(params.get('pa')).toBe('shop@okicici')
    expect(params.get('pn')).toBe('My Shop')
    expect(params.get('am')).toBe('499.50')
    expect(params.get('cu')).toBe('INR')
    expect(params.get('tr')).toBe('ABCDEFGH23')
    expect(uri).not.toContain('+')
  })

  it('fills custom link placeholders', () => {
    expect(fillCustomLink('https://pay.me/x?amt={amount}&ref={order}-{code}', { amount: 10, order: '#1042', code: 'ABC' })).toBe(
      'https://pay.me/x?amt=10.00&ref=%231042-ABC',
    )
    expect(isValidHttpsUrl('https://pay.me/{amount}')).toBe(true)
    expect(isValidHttpsUrl('http://pay.me')).toBe(false)
    expect(isValidHttpsUrl('nope')).toBe(false)
  })
})

describe('messages and templates', () => {
  const v = { name: 'Priya Sharma', order: '#1042', amount: 499.5, currency: 'INR' }

  it('writes the payment request', () => {
    const text = paymentRequestText(v)
    expect(text).toContain('Hi Priya')
    expect(text).toContain('#1042')
    expect(text).not.toContain('reply here')
    expect(paymentRequestText({ ...v, manualConfirm: true })).toContain('reply here')
  })

  it('fills template values in order', () => {
    expect(templateBodyValues('request', v)[0]).toBe('Priya')
    expect(templateBodyValues('request', v)[1]).toBe('#1042')
    expect(templateBodyValues('received', v)[2]).toBe('#1042')
    expect(templateBodyValues('shipped', { ...v, tracking: '' })[2]).toBe('shared separately')
  })

  it('has Meta-safe template bodies', () => {
    for (const t of PAYMENT_TEMPLATES) {
      expect(t.samples.length).toBe((t.body.match(/\{\{\d+\}\}/g) ?? []).length)
      expect(t.body.trim()).not.toMatch(/^\{\{/)
      expect(t.body.trim()).not.toMatch(/\}\}$/)
      const vars = [...t.body.matchAll(/\{\{(\d+)\}\}/g)].map((m) => Number(m[1]))
      expect(vars).toEqual(vars.map((_, i) => i + 1))
    }
  })

  it('builds pay links', () => {
    expect(payButtonUrl('https://app.devilx.in/')).toBe('https://app.devilx.in/pay/{{1}}')
    expect(payUrl('https://app.devilx.in', 'ABCDEFGH23')).toBe('https://app.devilx.in/pay/ABCDEFGH23')
  })
})

describe('product input', () => {
  const base = { name: 'Mug', description: 'Ceramic', price: '249.5', currency: 'inr', image_url: 'https://x/a.jpg', url: 'https://shop/x' }

  it('accepts a valid product', () => {
    const r = parseProductInput(base)
    expect(r).toMatchObject({ retailerId: null, product: { price_minor: 24950, currency: 'INR', availability: 'in stock' } })
  })

  it('falls back to the site link when none is given', () => {
    const r = parseProductInput({ ...base, url: '' }, 'https://app.devilx.in')
    expect(r).toMatchObject({ product: { url: 'https://app.devilx.in' } })
    expect(parseProductInput({ ...base, url: '' })).toHaveProperty('error')
  })

  it('refuses bad input', () => {
    expect(parseProductInput({ ...base, name: '' })).toHaveProperty('error')
    expect(parseProductInput({ ...base, price: 0 })).toHaveProperty('error')
    expect(parseProductInput({ ...base, image_url: 'http://x/a.jpg' })).toHaveProperty('error')
    expect(parseProductInput({ ...base, retailer_id: 'bad id!' })).toHaveProperty('error')
  })

  it('reads Meta prices', () => {
    expect(parseMetaPrice('₹1,499.00')).toBe(1499)
    expect(parseMetaPrice(null)).toBeNull()
  })
})

describe('product stock quantity', () => {
  const base = { name: 'Mug', description: 'Ceramic', price: 100, image_url: 'https://x/a.jpg', url: 'https://shop/x' }

  it('sends stock when given and treats blank as no limit', () => {
    expect(parseProductInput({ ...base, inventory: '12' })).toMatchObject({ product: { inventory: 12, availability: 'in stock' } })
    const none = parseProductInput({ ...base, inventory: '' })
    expect(none).not.toHaveProperty('product.inventory')
  })

  it('marks zero stock as out of stock', () => {
    expect(parseProductInput({ ...base, inventory: 0 })).toMatchObject({ product: { inventory: 0, availability: 'out of stock' } })
  })

  it('refuses bad stock numbers', () => {
    expect(parseProductInput({ ...base, inventory: '-1' })).toHaveProperty('error')
    expect(parseProductInput({ ...base, inventory: '2.5' })).toHaveProperty('error')
  })
})

describe('whatsapp review status', () => {
  it('reads the WHATSAPP channel when review_status is empty', () => {
    expect(
      whatsappReviewStatus({
        review_status: '',
        capability_to_review_status: [
          { key: 'MARKETPLACE', value: 'NO_REVIEW' },
          { key: 'WHATSAPP', value: 'APPROVED' },
        ],
      }),
    ).toBe('approved')
    expect(whatsappReviewStatus({ capability_to_review_status: [{ key: 'WHATSAPP', value: 'REJECTED' }] })).toBe('rejected')
    expect(whatsappReviewStatus({ review_status: 'pending' })).toBe('pending')
    expect(whatsappReviewStatus({ review_status: '' })).toBe('unreviewed')
  })
})

describe('bill messages', () => {
  const v = {
    name: 'Priya Sharma',
    order: '#1042',
    amount: 648,
    currency: 'INR',
    items: [
      { product_retailer_id: 'a', name: 'Cotton T-shirt', quantity: 2, item_price: 249.5, currency: 'INR' },
      { product_retailer_id: 'b', name: 'Coffee mug', quantity: 1, item_price: 149, currency: 'INR' },
    ],
  }

  it('lists every item and the total in the bill', () => {
    const text = paymentRequestText(v)
    expect(text).toContain('2 × Cotton T-shirt')
    expect(text).toContain('1 × Coffee mug')
    expect(text).toMatch(/Total: ₹648/)
  })

  it('uses the merchant wording and drops lines with nothing to show', () => {
    expect(renderMessage('Hi {name}\nTrack: {tracking}\nBye', v)).toBe('Hi Priya\nBye')
    expect(messageText('shipped', { ...v, texts: { shipped: 'Sent {order}!' } })).toBe('Sent #1042!')
  })

  it('keeps template values on one line', () => {
    const summary = itemsSummary(v.items)
    expect(summary).toBe('2 × Cotton T-shirt, 1 × Coffee mug')
    expect(templateBodyValues('request', v)[2]).toBe(summary)
    const many = Array.from({ length: 40 }, (_, i) => ({ ...v.items[0], name: `Item number ${i}` }))
    expect(itemsSummary(many).length).toBeLessThanOrEqual(200)
    expect(itemsSummary(many)).toMatch(/more$/)
  })

  it('checks saved texts', () => {
    expect(cleanMessageTexts({ request: '  Pay {total}  ', bogus: 'x' })).toEqual({ texts: { request: 'Pay {total}' } })
    expect(cleanMessageTexts({ request: 'x'.repeat(901) })).toHaveProperty('error')
  })
})

describe('delivery charges', () => {
  it('charges the flat fee, free above the threshold', () => {
    expect(deliveryFeeFor(500, { delivery_fee: 50 })).toBe(50)
    expect(deliveryFeeFor(500, { delivery_fee: 50, free_delivery_above: 499 })).toBe(0)
    expect(deliveryFeeFor(400, { delivery_fee: '50', free_delivery_above: '499' })).toBe(50)
    expect(deliveryFeeFor(400, { delivery_fee: 0 })).toBe(0)
    expect(deliveryFeeFor(400, null)).toBe(0)
  })

  it('reads a typed charge', () => {
    expect(parseDeliveryFee('40')).toBe(40)
    expect(parseDeliveryFee(12.345)).toBe(12.35)
    expect(parseDeliveryFee(-1)).toBeNull()
    expect(parseDeliveryFee('abc')).toBeNull()
    expect(parseDeliveryFee('')).toBeNull()
  })

  it('adds up the items', () => {
    expect(itemsSubtotal([{ product_retailer_id: 'a', quantity: 2, item_price: 249.5, currency: 'INR' }])).toBe(499)
  })

  it('shows subtotal and delivery in the bill only when the shop charges delivery', () => {
    const base = {
      name: 'Priya Sharma',
      order: '#1042',
      currency: 'INR',
      items: [{ product_retailer_id: 'a', name: 'Tee', quantity: 2, item_price: 249.5, currency: 'INR' }],
    }
    const paid = renderMessage(DEFAULT_MESSAGES.request, { ...base, amount: 539, delivery: 40 })
    expect(paid).toContain('Subtotal: ₹499.00')
    expect(paid).toContain('Delivery: ₹40.00')
    expect(paid).toContain('*Total: ₹539.00*')
    expect(renderMessage(DEFAULT_MESSAGES.request, { ...base, amount: 499, delivery: 0 })).toContain('Delivery: Free')
    const none = renderMessage(DEFAULT_MESSAGES.request, { ...base, amount: 499, delivery: null })
    expect(none).not.toContain('Subtotal')
    expect(none).not.toContain('Delivery')
  })
})

describe('GST', () => {
  const items = [
    { product_retailer_id: 'tee', name: 'T-shirt', quantity: 2, item_price: 500, currency: 'INR', gst_rate: 5 },
    { product_retailer_id: 'mug', name: 'Mug', quantity: 1, item_price: 1180, currency: 'INR' },
  ]

  it('is 0 when off', () => {
    expect(gstForItems(items, 'off', 18)).toBe(0)
  })

  it('adds each line at its own rate, else the default, on top', () => {
    // 1000 × 5% + 1180 × 18%
    expect(gstForItems(items, 'exclusive', 18)).toBe(262.4)
  })

  it('finds the GST inside prices that include it', () => {
    // 1000 − 1000/1.05 + 1180 − 1180/1.18
    expect(gstForItems(items, 'inclusive', 18)).toBe(227.62)
  })

  it('puts GST on top into the total, but not GST already in the prices', () => {
    const s = { delivery_fee: 40, gst_mode: 'exclusive', gst_default_rate: 18 }
    expect(orderCharges(items, s)).toEqual({ subtotal: 2180, discount: 0, deliveryFee: 40, gst: 262.4, gstMode: 'exclusive', total: 2482.4 })
    expect(orderCharges(items, { ...s, gst_mode: 'inclusive' }).total).toBe(2220)
    expect(orderCharges(items, { ...s, gst_mode: 'nonsense' })).toMatchObject({ gst: 0, gstMode: 'off', total: 2220 })
  })

  it('stamps rates from the products, else the default', () => {
    const out = withGstRates(items, new Map([['mug', 12]]), 18)
    expect(out.map((i) => i.gst_rate)).toEqual([18, 12])
  })

  it('parses rates and GSTINs', () => {
    expect(parseGstRate('18%')).toBe(18)
    expect(parseGstRate(-1)).toBeNull()
    expect(parseGstRate('')).toBeNull()
    expect(isValidGstin('36ABCDE1234F1Z5')).toBe(true)
    expect(isValidGstin('36ABCDE1234F1Z')).toBe(false)
  })

  it('shows GST and GSTIN on the bill', () => {
    const text = messageText('request', {
      name: 'Priya',
      order: '#1',
      amount: 1180,
      currency: 'INR',
      gst: 180,
      gstin: '36ABCDE1234F1Z5',
      items: [{ product_retailer_id: 'x', name: 'Lamp', quantity: 1, item_price: 1000, currency: 'INR' }],
    })
    expect(text).toContain('Subtotal: ₹1,000.00')
    expect(text).toContain('GST: ₹180.00')
    expect(text).toContain('GSTIN: 36ABCDE1234F1Z5')
    const included = messageText('request', { name: 'Priya', order: '#1', amount: 1000, currency: 'INR', gst: 152.54, gstIncluded: true })
    expect(included).toContain('GST: ₹152.54 (included)')
    expect(included).not.toContain('Subtotal')
    expect(included).not.toContain('GSTIN')
  })
})

describe('cancelled message', () => {
  it('names the order and the refund', () => {
    const text = orderCancelledText({ name: 'Priya Sharma', order: '#7', amount: 499, currency: 'INR' })
    expect(text).toContain('#7 has been cancelled')
    expect(text).toContain('₹499.00')
    expect(text).toMatch(/^Hi Priya,/)
  })
})

describe('discount codes', () => {
  const pct = {
    id: '1',
    code: 'DIWALI10',
    kind: 'percent' as const,
    value: 10,
    min_order: 500,
    max_discount: 100,
    expires_at: null,
    usage_limit: 2,
    once_per_customer: true,
    active: true,
  }
  const now = new Date('2026-12-06T10:00:00Z')

  it('works out the amount, capped and never above the items', () => {
    expect(discountAmount(pct, 747)).toBe(74.7)
    expect(discountAmount(pct, 5000)).toBe(100)
    expect(discountAmount({ kind: 'amount', value: 900, max_discount: null }, 747)).toBe(747)
  })

  it('checks every rule', () => {
    const ok = { subtotal: 747, now, timesUsed: 0, timesUsedByCustomer: 0 }
    expect(checkDiscount(pct, ok)).toEqual({ ok: true, amount: 74.7 })
    expect(checkDiscount({ ...pct, active: false }, ok)).toMatchObject({ problem: 'inactive' })
    expect(checkDiscount({ ...pct, expires_at: '2026-12-01T00:00:00Z' }, ok)).toMatchObject({ problem: 'expired' })
    expect(checkDiscount(pct, { ...ok, timesUsed: 2 })).toMatchObject({ problem: 'used_up' })
    expect(checkDiscount(pct, { ...ok, timesUsedByCustomer: 1 })).toMatchObject({ problem: 'already_used' })
    expect(checkDiscount(pct, { ...ok, subtotal: 499 })).toMatchObject({ problem: 'min_order' })
  })

  it('finds a code as a whole word, any case', () => {
    expect(findDiscountCode('please apply diwali10 thanks', ['DIWALI10'])).toBe('DIWALI10')
    expect(findDiscountCode('XDIWALI10', ['DIWALI10'])).toBeNull()
    expect(findDiscountCode(null, ['DIWALI10'])).toBeNull()
  })

  it('charges GST on the discounted price and adds it on top', () => {
    const items = [{ product_retailer_id: 'a', quantity: 3, item_price: 249, currency: 'INR', gst_rate: 18 }]
    expect(priceOrder({ items, gstMode: 'exclusive', defaultRate: 18, deliveryFee: 0, discount: 74.7 })).toEqual({
      subtotal: 747,
      discount: 74.7,
      deliveryFee: 0,
      gst: 121.01,
      gstMode: 'exclusive',
      total: 793.31,
    })
  })

  it('shows the discount on the bill', () => {
    const text = messageText('request', {
      name: 'Priya',
      order: '#1',
      amount: 793.31,
      currency: 'INR',
      gst: 121.01,
      discount: 74.7,
      discountCode: 'DIWALI10',
    })
    expect(text).toContain('Subtotal: ₹747.00')
    expect(text).toContain('Discount: −₹74.70 (DIWALI10)')
    expect(text).toContain('*Total: ₹793.31*')
  })

  it('validates codes typed in Settings', () => {
    expect(parseDiscountInput({ code: 'diwali10', kind: 'percent', value: 10 })).toMatchObject({ code: { code: 'DIWALI10', value: 10 } })
    expect(parseDiscountInput({ code: 'x', kind: 'percent', value: 10 })).toHaveProperty('error')
    expect(parseDiscountInput({ code: 'BIG', kind: 'percent', value: 150 })).toHaveProperty('error')
  })
})
