// ============================================================
// /api/admin/bug-reports — platform admin only.
//
//   GET                       → the latest reports, attachments as
//                               short-lived signed URLs
//   PATCH { id, status }      → mark open / in progress / resolved
// ============================================================

import { NextResponse } from 'next/server'
import { toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/platform/admin-client'
import { requirePlatformAdmin } from '@/lib/platform/admin'
import { BUG_REPORT_BUCKET, isBugStatus, type BugAttachment } from '@/lib/bug-reports'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const SIGNED_URL_SECONDS = 60 * 60

export async function GET() {
  try {
    await requirePlatformAdmin()
    const db = supabaseAdmin()
    const { data, error } = await db
      .from('bug_reports')
      .select('id, account_id, reporter_name, reporter_email, title, body, attachments, page_url, user_agent, status, created_at')
      .order('created_at', { ascending: false })
      .limit(200)
    if (error) {
      // Migration 083 not run yet: say so instead of failing the page.
      return NextResponse.json({ ready: false, reports: [] })
    }

    const accountIds = [...new Set((data ?? []).map((r) => r.account_id).filter(Boolean))]
    const names = new Map<string, string>()
    if (accountIds.length > 0) {
      const { data: accounts } = await db.from('accounts').select('id, name').in('id', accountIds)
      for (const a of accounts ?? []) names.set(a.id, a.name)
    }

    const paths = (data ?? []).flatMap((r) =>
      ((r.attachments ?? []) as BugAttachment[]).map((a) => a.path),
    )
    const signed = new Map<string, string>()
    if (paths.length > 0) {
      const { data: urls } = await db.storage
        .from(BUG_REPORT_BUCKET)
        .createSignedUrls(paths, SIGNED_URL_SECONDS)
      for (const u of urls ?? []) if (u.path && u.signedUrl) signed.set(u.path, u.signedUrl)
    }

    const reports = (data ?? []).map((r) => ({
      ...r,
      account_name: r.account_id ? (names.get(r.account_id) ?? null) : null,
      attachments: ((r.attachments ?? []) as BugAttachment[]).map((a) => ({
        ...a,
        url: signed.get(a.path) ?? null,
      })),
    }))
    return NextResponse.json({ ready: true, reports })
  } catch (err) {
    return toErrorResponse(err)
  }
}

export async function PATCH(request: Request) {
  try {
    await requirePlatformAdmin()
    const body = await request.json().catch(() => null)
    const id = typeof body?.id === 'string' ? body.id : ''
    if (!UUID_RE.test(id) || !isBugStatus(body?.status)) {
      return NextResponse.json({ error: 'id and a valid status are required' }, { status: 400 })
    }
    const { error } = await supabaseAdmin()
      .from('bug_reports')
      .update({ status: body.status, updated_at: new Date().toISOString() })
      .eq('id', id)
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    return NextResponse.json({ ok: true })
  } catch (err) {
    return toErrorResponse(err)
  }
}
