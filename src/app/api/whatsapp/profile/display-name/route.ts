import { NextResponse } from 'next/server'
import { toErrorResponse } from '@/lib/auth/account'
import { reRegisterNumber, requestDisplayName } from '@/lib/whatsapp/business-profile'
import { invalid, loadProfileContext, metaFailed } from '@/lib/whatsapp/profile-route-helpers'

/**
 * POST /api/whatsapp/profile/display-name
 *   { name }             ask Meta to review a new display name
 *   { action: 'apply', pin }  after approval, re-register the number with
 *                        its two-step PIN so the new name goes live
 * Owners and admins only. The PIN is used for the one call, never stored.
 */
export async function POST(request: Request) {
  try {
    const ctx = await loadProfileContext()
    if (!ctx.ok) return ctx.response
    const body = (await request.json().catch(() => null)) as {
      name?: unknown
      action?: unknown
      pin?: unknown
    } | null
    if (!body) return invalid('badRequest')

    try {
      if (body.action === 'apply') {
        if (typeof body.pin !== 'string' || !/^\d{6}$/.test(body.pin)) return invalid('pinDigits')
        await reRegisterNumber(ctx.phoneNumberId, ctx.accessToken, body.pin)
        return NextResponse.json({ ok: true })
      }
      const name = typeof body.name === 'string' ? body.name.trim() : ''
      if (name.length < 3) return invalid('nameTooShort')
      if (name.length > 100) return invalid('nameTooLong', { max: 100 })
      await requestDisplayName(ctx.phoneNumberId, ctx.accessToken, name)
    } catch (err) {
      return metaFailed(err)
    }
    return NextResponse.json({ ok: true })
  } catch (err) {
    return toErrorResponse(err)
  }
}
