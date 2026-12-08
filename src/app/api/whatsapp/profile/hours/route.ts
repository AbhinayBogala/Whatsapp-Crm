import { NextResponse } from 'next/server'
import { toErrorResponse } from '@/lib/auth/account'
import { parseWeeklyHours } from '@/lib/messaging/business-hours'
import { formatProfileHours, hasProfileHours, withProfileHours } from '@/lib/messaging/profile-hours'
import { getBusinessProfile, updateBusinessProfile } from '@/lib/whatsapp/business-profile'
import { invalid, loadProfileContext, metaFailed } from '@/lib/whatsapp/profile-route-helpers'

/**
 * Business hours on the WhatsApp profile (owners and admins).
 *
 * Meta's API has no hours field, so the hours go in a "🕘 Business
 * hours" section at the end of the profile description. The rest of
 * the description is left as the merchant wrote it.
 *
 * GET  → { connected, onProfile, section, description }
 * POST { show: boolean } → writes (or removes) the section from the
 *       hours saved in Settings → Business hours.
 */
export async function GET() {
  try {
    const ctx = await loadProfileContext()
    if (!ctx.ok) {
      if (ctx.response.status === 400) return NextResponse.json({ connected: false })
      return ctx.response
    }
    const section = await savedSection(ctx)
    try {
      const profile = await getBusinessProfile(ctx.phoneNumberId, ctx.accessToken)
      return NextResponse.json({
        connected: true,
        onProfile: hasProfileHours(profile.description),
        section,
        description: profile.description,
      })
    } catch (err) {
      return metaFailed(err)
    }
  } catch (err) {
    return toErrorResponse(err)
  }
}

export async function POST(request: Request) {
  try {
    const ctx = await loadProfileContext()
    if (!ctx.ok) return ctx.response
    const body = (await request.json().catch(() => null)) as { show?: unknown } | null
    if (!body || typeof body.show !== 'boolean') return invalid('badRequest')

    const section = await savedSection(ctx)
    try {
      const profile = await getBusinessProfile(ctx.phoneNumberId, ctx.accessToken)
      const next = withProfileHours(profile.description, body.show ? section : null)
      if (!next.ok) return invalid('hoursTooLong', { over: next.over })
      if (next.description !== profile.description) {
        await updateBusinessProfile(ctx.phoneNumberId, ctx.accessToken, { description: next.description })
      }
      return NextResponse.json({ ok: true, onProfile: body.show, section, description: next.description })
    } catch (err) {
      return metaFailed(err)
    }
  } catch (err) {
    return toErrorResponse(err)
  }
}

/** The hours section, from the hours saved in DevilX. */
async function savedSection(ctx: ProfileContext): Promise<string> {
  const { data } = await ctx.supabase.from('accounts').select('business_hours').eq('id', ctx.accountId).maybeSingle()
  return formatProfileHours(parseWeeklyHours((data as { business_hours?: unknown } | null)?.business_hours))
}

type ProfileContext = Extract<Awaited<ReturnType<typeof loadProfileContext>>, { ok: true }>
