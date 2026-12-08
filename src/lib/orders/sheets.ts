// ============================================================
// Optional Google Sheets copy of orders (migration 084).
//
// Orders always live in the database. When the merchant connects a
// sheet, each order is also written there as one row, updated in place
// when the order changes (address received, paid, shipped…).
//
// The merchant pastes a small Google Apps Script into their sheet and
// deploys it as a web app; DevilX posts each order to that URL. No
// Google login or keys are stored here — only the script's URL, which
// must be a script.google.com web app (nothing else is ever called).
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js'

import { cleanAddress } from '@/lib/orders/address'
import { formatMoney } from '@/lib/commerce/catalog'
import type { Order } from '@/types'

const SHEETS_URL_RE = /^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]{20,}\/exec$/

/** Only a deployed Apps Script web app URL is accepted. */
export function isValidSheetsUrl(url: string): boolean {
  return SHEETS_URL_RE.test(url.trim())
}

/** Column headings, in order. The script writes the same ones. */
export const SHEET_HEADERS = [
  'Order',
  'Date',
  'Customer',
  'Phone',
  'Items',
  'Total',
  'Payment',
  'Status',
  'Deliver to',
  'Delivery phone',
  'House / flat',
  'Area',
  'Landmark',
  'City',
  'State',
  'Pincode',
  'Full address',
  'Tracking',
  'Updated',
] as const

type OrderForSheet = Order

function when(iso: string | null | undefined, currency: string): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  if (currency === 'INR') {
    return d.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' })
  }
  return `${d.toISOString().slice(0, 16).replace('T', ' ')} UTC`
}

/** One order as a sheet row, keyed by the headings. */
export function orderSheetRow(order: OrderForSheet, now: Date = new Date()): Record<(typeof SHEET_HEADERS)[number], string> {
  const currency = order.currency || 'INR'
  const a = cleanAddress(order.shipping_address)
  const items = (Array.isArray(order.items) ? order.items : [])
    .map((i) => `${Number(i.quantity) || 1} × ${i.name || i.product_retailer_id}`)
    .join(', ')
  return {
    Order: order.order_number ? `#${order.order_number}` : order.id,
    Date: when(order.created_at, currency),
    Customer: order.contact?.name ?? '',
    Phone: order.contact?.phone ? `+${order.contact.phone.replace(/^\+/, '')}` : '',
    Items: items,
    Total: order.total == null ? '' : formatMoney(Number(order.total), currency),
    Payment: order.payment_status ?? 'unpaid',
    Status: order.status,
    'Deliver to': a?.name ?? '',
    'Delivery phone': a?.phone ?? '',
    'House / flat': a?.house ?? '',
    Area: a?.area ?? '',
    Landmark: a?.landmark ?? '',
    City: a?.city ?? '',
    State: a?.state ?? '',
    Pincode: a?.pincode ?? '',
    'Full address': a?.full ?? '',
    Tracking: order.tracking_url ?? '',
    Updated: when(now.toISOString(), currency),
  }
}

/** POST to the merchant's script. Throws with a readable reason. */
export async function postToSheet(url: string, payload: unknown, timeoutMs = 10_000): Promise<void> {
  if (!isValidSheetsUrl(url)) throw new Error('The Google Sheets link is not a script.google.com web app link.')
  let res: Response
  try {
    res = await fetch(url, {
      method: 'POST',
      // Apps Script answers with a redirect to the result page once the
      // row is written; not following it keeps the call on Google's
      // script host.
      redirect: 'manual',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch {
    throw new Error('Could not reach Google Sheets.')
  }
  const location = res.headers.get('location') ?? ''
  if (res.status === 401 || res.status === 403 || /accounts\.google\.com|ServiceLogin/i.test(location)) {
    throw new Error('Google refused the request. Deploy the script with "Who has access: Anyone".')
  }
  if (res.status === 404) throw new Error('Google could not find that script. Copy the web app URL again.')
  if (res.status >= 400) throw new Error(`Google Sheets answered with an error (${res.status}).`)
}

/**
 * Write one order to the account's sheet, when one is connected. Never
 * throws: the order is already saved, and the result is recorded on the
 * settings so the merchant can see when it last worked.
 */
export async function syncOrderToSheet(
  db: SupabaseClient,
  args: { accountId: string; orderId: string },
): Promise<{ synced: boolean; error?: string }> {
  try {
    const { data: settings } = await db
      .from('payment_settings')
      .select('sheets_webhook_url')
      .eq('account_id', args.accountId)
      .maybeSingle()
    const url = (settings as { sheets_webhook_url?: string | null } | null)?.sheets_webhook_url
    if (!url) return { synced: false }

    const { data: order } = await db
      .from('orders')
      .select('*, contact:contacts(id, name, phone)')
      .eq('id', args.orderId)
      .eq('account_id', args.accountId)
      .maybeSingle()
    if (!order) return { synced: false, error: 'Order not found.' }

    try {
      await postToSheet(url, { row: orderSheetRow(order as OrderForSheet) })
      await db
        .from('payment_settings')
        .update({ sheets_last_sync_at: new Date().toISOString(), sheets_last_error: null })
        .eq('account_id', args.accountId)
      return { synced: true }
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err)
      await db.from('payment_settings').update({ sheets_last_error: error.slice(0, 300) }).eq('account_id', args.accountId)
      console.warn('[sheets] order not written:', error)
      return { synced: false, error }
    }
  } catch (err) {
    console.warn('[sheets] sync skipped:', err instanceof Error ? err.message : err)
    return { synced: false }
  }
}

/** The Apps Script the merchant pastes into their sheet. */
export const SHEETS_APPS_SCRIPT = `// DevilX → Google Sheets
// 1. In your Google Sheet: Extensions → Apps Script. Delete what is there and paste this.
// 2. Click Deploy → New deployment → type "Web app".
//    Execute as: Me.  Who has access: Anyone.  Then Deploy and allow access.
// 3. Copy the Web app URL (ends in /exec) into DevilX → Settings → Payments → Google Sheets.

const SHEET_NAME = 'Orders';
const HEADERS = ${JSON.stringify(SHEET_HEADERS)};

function doPost(e) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const data = JSON.parse(e.postData.contents);
    const book = SpreadsheetApp.getActiveSpreadsheet();
    const sheet = book.getSheetByName(SHEET_NAME) || book.insertSheet(SHEET_NAME);
    if (sheet.getLastRow() === 0) {
      sheet.appendRow(HEADERS);
      sheet.getRange(1, 1, 1, HEADERS.length).setFontWeight('bold');
      sheet.setFrozenRows(1);
      // Plain text, so phone numbers (+91…) and pincodes stay as written.
      sheet.getRange(1, 1, sheet.getMaxRows(), HEADERS.length).setNumberFormat('@');
    }
    if (data.test) return ContentService.createTextOutput('ok');
    const incoming = data.rows || (data.row ? [data.row] : []);
    const last = sheet.getLastRow();
    const ids = last > 1 ? sheet.getRange(2, 1, last - 1, 1).getValues().map(function (r) { return String(r[0]); }) : [];
    incoming.forEach(function (item) {
      // A leading ' keeps text as text: no formulas, and +91… stays a phone number.
      const row = HEADERS.map(function (h) {
        const v = item[h] != null ? String(item[h]) : '';
        return /^[=+\\-@]/.test(v) ? "'" + v : v;
      });
      const at = ids.indexOf(row[0]);
      if (at >= 0) {
        sheet.getRange(at + 2, 1, 1, row.length).setValues([row]);
      } else {
        sheet.appendRow(row);
        ids.push(row[0]);
      }
    });
    return ContentService.createTextOutput('ok');
  } finally {
    lock.releaseLock();
  }
}
`
