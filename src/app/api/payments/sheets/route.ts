import { NextResponse } from 'next/server'

import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { checkRateLimit, rateLimitResponse } from '@/lib/rate-limit'
import { isValidSheetsUrl, orderSheetRow, postToSheet } from '@/lib/orders/sheets'
import { loadPaymentSettings } from '@/lib/payments/server'
import type { Order } from '@/types'

/** Orders sent by "Send all orders" — the newest first. */
const BACKFILL_LIMIT = 300
/** Rows per call to the script. */
const BATCH = 100

/**
 * POST /api/payments/sheets  (admin+)
 *   { action: 'test', url? }  — check the sheet answers (adds the
 *                               header row); url defaults to the saved one
 *   { action: 'sync_all' }    — write the newest orders to the sheet
 */
export async function POST(request: Request) {
  try {
    const { accountId, userId } = await requireRole('admin')
    const limit = checkRateLimit(`sheets:${userId}`, { limit: 6, windowMs: 60_000 })
    if (!limit.success) return rateLimitResponse(limit)

    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
    const db = supabaseAdmin()
    const settings = await loadPaymentSettings(db, accountId)
    const typed = typeof body?.url === 'string' ? body.url.trim() : ''
    const url = typed || settings?.sheets_webhook_url || ''
    if (!url) return NextResponse.json({ error: 'Paste your Google Sheets script link first.' }, { status: 400 })
    if (!isValidSheetsUrl(url)) {
      return NextResponse.json(
        { error: 'That is not a Google Apps Script web app link (https://script.google.com/macros/s/…/exec).' },
        { status: 400 },
      )
    }

    if (body?.action === 'test') {
      try {
        await postToSheet(url, { test: true })
        return NextResponse.json({ ok: true })
      } catch (err) {
        return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 502 })
      }
    }

    if (body?.action === 'sync_all') {
      if (!settings?.sheets_webhook_url) {
        return NextResponse.json({ error: 'Save the Google Sheets link first.' }, { status: 400 })
      }
      const { data: orders, error } = await db
        .from('orders')
        .select('*, contact:contacts(id, name, phone)')
        .eq('account_id', accountId)
        .order('created_at', { ascending: false })
        .limit(BACKFILL_LIMIT)
      if (error) return NextResponse.json({ error: `Could not load orders (${error.message}).` }, { status: 500 })
      let sent = 0
      // Oldest first, so the sheet reads in order; in batches, one call each.
      const rows = ((orders ?? []) as Order[]).reverse().map((o) => orderSheetRow(o))
      for (let i = 0; i < rows.length; i += BATCH) {
        const batch = rows.slice(i, i + BATCH)
        try {
          await postToSheet(url, { rows: batch }, 30_000)
          sent += batch.length
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err)
          await db.from('payment_settings').update({ sheets_last_error: message.slice(0, 300) }).eq('account_id', accountId)
          return NextResponse.json({ error: message, sent }, { status: 502 })
        }
      }
      await db
        .from('payment_settings')
        .update({ sheets_last_sync_at: new Date().toISOString(), sheets_last_error: null })
        .eq('account_id', accountId)
      return NextResponse.json({ ok: true, sent })
    }

    return NextResponse.json({ error: 'Unknown action.' }, { status: 400 })
  } catch (error) {
    return toErrorResponse(error)
  }
}
