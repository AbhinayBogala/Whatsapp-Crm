// GET /api/admin/bug-reports/count — platform admin only.
// { open } — reports nobody has picked up yet, for the header badge.

import { NextResponse } from 'next/server'
import { toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/platform/admin-client'
import { requirePlatformAdmin } from '@/lib/platform/admin'

export async function GET() {
  try {
    await requirePlatformAdmin()
    const { count, error } = await supabaseAdmin()
      .from('bug_reports')
      .select('id', { count: 'exact', head: true })
      .eq('status', 'open')
    // Migration 083 not run yet: nothing to show.
    return NextResponse.json({ open: error ? 0 : (count ?? 0) })
  } catch (err) {
    return toErrorResponse(err)
  }
}
