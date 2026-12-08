// ============================================================
// /api/bug-reports — a user reports a problem to the platform admin.
//
//   POST { title, body, attachments?, page_url? } → { id }
//
// Any signed-in account member may report. The row is written with the
// service role (bug_reports has no client policies, migration 083) and
// the platform admins get a push notification.
// ============================================================

import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/platform/admin-client'
import { checkRateLimit, rateLimitResponse } from '@/lib/rate-limit'
import { loadPushSubscriptions, sendPushToSubscriptions } from '@/lib/push/send'
import { BUG_BODY_MAX, BUG_TITLE_MAX, sanitizeAttachments } from '@/lib/bug-reports'
import { getT } from '@/lib/i18n/translate'

const t = getT('Api')
const REPORT_LIMIT = { limit: 5, windowMs: 10 * 60_000 }

export async function POST(request: Request) {
  try {
    const { supabase, accountId, userId } = await requireRole('viewer')

    const limit = checkRateLimit(`bug-report:${userId}`, REPORT_LIMIT)
    if (!limit.success) return rateLimitResponse(limit)

    const body = await request.json().catch(() => null)
    const title = typeof body?.title === 'string' ? body.title.trim().slice(0, BUG_TITLE_MAX) : ''
    const text = typeof body?.body === 'string' ? body.body.trim().slice(0, BUG_BODY_MAX) : ''
    if (!title) {
      return NextResponse.json({ error: t('bugReports.titleRequired') }, { status: 400 })
    }
    const attachments = sanitizeAttachments(body?.attachments, userId)
    const pageUrl = typeof body?.page_url === 'string' ? body.page_url.slice(0, 500) : null
    const userAgent = request.headers.get('user-agent')?.slice(0, 300) ?? null

    const { data: profile } = await supabase
      .from('profiles')
      .select('full_name, email')
      .eq('user_id', userId)
      .maybeSingle()

    const db = supabaseAdmin()
    const { data: row, error } = await db
      .from('bug_reports')
      .insert({
        account_id: accountId,
        user_id: userId,
        reporter_name: profile?.full_name ?? null,
        reporter_email: profile?.email ?? null,
        title,
        body: text,
        attachments,
        page_url: pageUrl,
        user_agent: userAgent,
      })
      .select('id')
      .single()
    if (error || !row) {
      console.error('[bug-reports] insert failed:', error?.message)
      return NextResponse.json({ error: t('bugReports.saveFailed') }, { status: 500 })
    }

    // Tell the platform admins right away (best-effort).
    try {
      const { data: admins } = await db.from('platform_admins').select('user_id')
      const ids = (admins ?? []).map((a: { user_id: string }) => a.user_id)
      if (ids.length > 0) {
        const { rows } = await loadPushSubscriptions(db, { userIds: ids })
        await sendPushToSubscriptions(db, rows, {
          title: `🐞 ${title}`.slice(0, 80),
          body: (text || title).slice(0, 140),
          url: '/admin#bug-reports',
          tag: `bug-${row.id}`,
          kind: 'bug-report',
        })
      }
    } catch (pushErr) {
      console.error('[bug-reports] admin push skipped:', pushErr)
    }

    return NextResponse.json({ id: row.id })
  } catch (err) {
    return toErrorResponse(err)
  }
}
