import { NextResponse } from 'next/server'
import QRCode from 'qrcode'

import { formatMoney } from '@/lib/commerce/catalog'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { PAY_CODE_RE } from '@/lib/payments/money'
import { orderLabel, upiPayUri } from '@/lib/payments/rules'

type Params = { params: Promise<{ code: string }> }

// Link-preview fetchers open links when they are shared; don't count them.
const PREVIEW_AGENT = /bot|crawl|spider|preview|facebookexternalhit|whatsapp|slack|discord|telegram|twitter|linkedin|skype/i

interface PayOrder {
  id: string
  account_id: string
  order_number: number | null
  total: number | null
  currency: string | null
  status: string
  payment_status: string
  payment_provider: string | null
  payment_url: string | null
  link_expires_at: string | null
  pay_clicks: number
}

/**
 * GET /pay/<code> — public. The "Pay now" button in WhatsApp opens this.
 * A gateway or custom link: count the click and go to the payment page.
 * UPI: show the amount with a UPI button and QR code. Paid, expired or
 * cancelled links show a short page saying so.
 */
export async function GET(request: Request, { params }: Params) {
  const { code } = await params
  if (!PAY_CODE_RE.test(code)) return page('Payment link not found', '<p>This payment link does not exist.</p>', 404)

  const db = supabaseAdmin()
  const { data } = await db
    .from('orders')
    .select(
      'id, account_id, order_number, total, currency, status, payment_status, payment_provider, payment_url, link_expires_at, pay_clicks',
    )
    .eq('pay_code', code)
    .maybeSingle()
  const order = data as PayOrder | null
  if (!order) return page('Payment link not found', '<p>This payment link does not exist.</p>', 404)

  const { data: account } = await db.from('accounts').select('name').eq('id', order.account_id).maybeSingle()
  const business = escapeHtml((account as { name?: string } | null)?.name || 'the business')
  const label = escapeHtml(orderLabel({ id: order.id, order_number: order.order_number }))
  const amount = escapeHtml(formatMoney(Number(order.total ?? 0), order.currency || 'INR'))
  const done = new URL(request.url).searchParams.get('done') === '1'

  if (order.payment_status === 'paid') {
    return page('Paid', `<div class="ok">✓</div><h1>Payment received</h1><p>${amount} for order ${label}. Thank you!</p>`)
  }
  if (done) {
    return page(
      'Thank you',
      `<div class="ok">✓</div><h1>Thank you!</h1><p>${business} is confirming your payment for order ${label}. You'll get a message on WhatsApp.</p>`,
    )
  }
  if (order.status === 'cancelled' || order.payment_status === 'cancelled' || order.payment_status === 'refunded') {
    return page(
      'Link not active',
      `<h1>This payment link is no longer active</h1><p>Order ${label} was cancelled or changed. Message ${business} on WhatsApp if you have any questions.</p>`,
      410,
    )
  }
  const expired =
    order.payment_status !== 'link_sent' ||
    order.status === 'cancelled' ||
    (order.link_expires_at !== null && new Date(order.link_expires_at).getTime() < Date.now())
  if (expired) {
    return page(
      'Link expired',
      `<h1>This payment link has expired</h1><p>Message ${business} on WhatsApp for a new link for order ${label}.</p>`,
      410,
    )
  }

  const isPreview = PREVIEW_AGENT.test(request.headers.get('user-agent') ?? '')
  if (!isPreview) {
    await db
      .from('orders')
      .update({ pay_clicks: (order.pay_clicks ?? 0) + 1 })
      .eq('id', order.id)
  }

  if (order.payment_provider === 'upi') {
    const { data: settings } = await db
      .from('payment_settings')
      .select('upi_id, payee_name')
      .eq('account_id', order.account_id)
      .maybeSingle()
    const s = settings as { upi_id: string | null; payee_name: string | null } | null
    if (!s?.upi_id) return page('Payment unavailable', `<p>${business} has not set up UPI payments.</p>`, 404)
    const uri = upiPayUri({
      upiId: s.upi_id,
      payee: s.payee_name || (account as { name?: string } | null)?.name || 'Merchant',
      amount: Number(order.total ?? 0),
      note: `Order ${orderLabel({ id: order.id, order_number: order.order_number })}`,
      reference: code,
    })
    const qr = await QRCode.toDataURL(uri, { margin: 1, width: 240 })
    return page(
      `Pay ${business}`,
      `<p class="muted">Order ${label}</p>
       <h1>${amount}</h1>
       <p class="muted">to ${escapeHtml(s.payee_name || '')} <span class="mono">${escapeHtml(s.upi_id)}</span></p>
       <a class="btn" href="${escapeHtml(uri)}">Pay with UPI app</a>
       <img src="${qr}" width="200" height="200" alt="UPI QR code">
       <p class="muted small">On a computer, scan the QR code with any UPI app. After paying, reply to ${business} on WhatsApp so they can confirm.</p>`,
    )
  }

  if (!order.payment_url) return page('Payment unavailable', `<p>Message ${business} on WhatsApp for help.</p>`, 404)
  const response = NextResponse.redirect(order.payment_url, 302)
  response.headers.set('Cache-Control', 'no-store')
  return response
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
}

function page(title: string, body: string, status = 200) {
  return new NextResponse(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${escapeHtml(title)}</title>
<style>
body{font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:#0b0b0f;color:#eee;margin:0;min-height:100vh;display:grid;place-items:center}
main{max-width:360px;width:calc(100% - 40px);text-align:center;padding:28px 20px;background:#15151c;border:1px solid #2a2a35;border-radius:16px}
h1{font-size:26px;margin:6px 0 10px}p{line-height:1.5;margin:8px 0}.muted{color:#a3a3b2}.small{font-size:13px}
.mono{font-family:ui-monospace,monospace;color:#ddd}
.btn{display:block;margin:18px 0;padding:13px;border-radius:10px;background:#25d366;color:#08120b;font-weight:700;text-decoration:none}
img{background:#fff;border-radius:12px;padding:8px;margin:6px auto;display:block}
.ok{width:56px;height:56px;margin:0 auto;border-radius:50%;background:#25d36622;color:#25d366;font-size:30px;line-height:56px}
</style></head><body><main>${body}</main></body></html>`,
    { status, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } },
  )
}
