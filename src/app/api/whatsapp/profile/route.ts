import { NextResponse } from 'next/server'
import { toErrorResponse } from '@/lib/auth/account'
import {
  getBusinessProfile,
  getConversationalAutomation,
  getDisplayName,
  getOfficialAccount,
  updateBusinessProfile,
  validateProfile,
  type ProfileInput,
} from '@/lib/whatsapp/business-profile'
import { invalid, loadProfileContext, metaFailed } from '@/lib/whatsapp/profile-route-helpers'

/**
 * GET /api/whatsapp/profile
 * The WhatsApp profile and number settings, read live from Meta, plus
 * the read-receipts choice. Each part loads on its own; a failed part
 * comes back as `{ error }`.
 *
 * POST /api/whatsapp/profile  { profile?, readReceipts? }
 * Saves the business profile to Meta and/or the read-receipts choice.
 * Owners and admins only.
 */
export async function GET() {
  try {
    const ctx = await loadProfileContext()
    if (!ctx.ok) {
      // Not connected is a normal state for this page, not an error.
      if (ctx.response.status === 400) return NextResponse.json({ connected: false })
      return ctx.response
    }
    const { phoneNumberId, accessToken, supabase, accountId } = ctx

    const [profile, displayName, official, automation, account] = await Promise.allSettled([
      getBusinessProfile(phoneNumberId, accessToken),
      getDisplayName(phoneNumberId, accessToken),
      getOfficialAccount(phoneNumberId, accessToken),
      getConversationalAutomation(phoneNumberId, accessToken),
      supabase.from('accounts').select('send_read_receipts').eq('id', accountId).maybeSingle(),
    ])
    const part = <T>(r: PromiseSettledResult<T>) =>
      r.status === 'fulfilled'
        ? { data: r.value }
        : { error: r.reason instanceof Error ? r.reason.message : 'Meta did not answer.' }

    // Before migration 082 the column doesn't exist: read receipts were
    // never sent, so report "off" and say the setting needs the update.
    let readReceipts: { enabled: boolean; available: boolean } = { enabled: false, available: false }
    if (account.status === 'fulfilled' && !account.value.error && account.value.data) {
      readReceipts = {
        enabled: (account.value.data as { send_read_receipts?: boolean }).send_read_receipts !== false,
        available: true,
      }
    }

    return NextResponse.json({
      connected: true,
      profile: part(profile),
      displayName: part(displayName),
      official: part(official),
      automation: part(automation),
      readReceipts,
    })
  } catch (err) {
    return toErrorResponse(err)
  }
}

export async function POST(request: Request) {
  try {
    const ctx = await loadProfileContext()
    if (!ctx.ok) return ctx.response
    const body = (await request.json().catch(() => null)) as {
      profile?: ProfileInput
      readReceipts?: unknown
    } | null
    if (!body) return invalid('badRequest')

    if (body.readReceipts !== undefined) {
      if (typeof body.readReceipts !== 'boolean') return invalid('badRequest')
      const { error } = await ctx.supabase
        .from('accounts')
        .update({ send_read_receipts: body.readReceipts })
        .eq('id', ctx.accountId)
      if (error) return invalid('readReceiptsUnavailable')
    }

    if (body.profile) {
      const p = body.profile
      const input: ProfileInput = {}
      for (const k of ['about', 'address', 'description', 'email', 'vertical'] as const) {
        if (typeof p[k] === 'string') input[k] = p[k]
      }
      if (Array.isArray(p.websites)) {
        input.websites = p.websites.filter((w): w is string => typeof w === 'string')
      }
      const checked = validateProfile(input)
      if (!checked.ok) return invalid(checked.error, checked.values)
      try {
        await updateBusinessProfile(ctx.phoneNumberId, ctx.accessToken, checked.body)
      } catch (err) {
        return metaFailed(err)
      }
    }

    return NextResponse.json({ ok: true })
  } catch (err) {
    return toErrorResponse(err)
  }
}
