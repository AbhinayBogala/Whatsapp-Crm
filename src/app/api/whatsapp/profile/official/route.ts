import { NextResponse } from 'next/server'
import { toErrorResponse } from '@/lib/auth/account'
import {
  applyOfficialAccount,
  validateOfficialApplication,
  type OfficialAccountApplication,
} from '@/lib/whatsapp/business-profile'
import { invalid, loadProfileContext, metaFailed } from '@/lib/whatsapp/profile-route-helpers'

/**
 * POST /api/whatsapp/profile/official
 * Applies for an Official Business Account (the green tick next to the
 * name). Meta decides; the status shows on the profile page. Owners and
 * admins only.
 */
export async function POST(request: Request) {
  try {
    const ctx = await loadProfileContext()
    if (!ctx.ok) return ctx.response
    const body = (await request.json().catch(() => null)) as OfficialAccountApplication | null
    if (!body) return invalid('badRequest')
    const checked = validateOfficialApplication({
      business_website_url: String(body.business_website_url ?? ''),
      primary_country_of_operation: String(body.primary_country_of_operation ?? ''),
      primary_language: typeof body.primary_language === 'string' ? body.primary_language : undefined,
      parent_business_or_brand:
        typeof body.parent_business_or_brand === 'string' ? body.parent_business_or_brand : undefined,
      supporting_links: Array.isArray(body.supporting_links)
        ? body.supporting_links.filter((l): l is string => typeof l === 'string')
        : undefined,
      additional_supporting_information:
        typeof body.additional_supporting_information === 'string'
          ? body.additional_supporting_information
          : undefined,
    })
    if (!checked.ok) return invalid(checked.error)
    try {
      const res = await applyOfficialAccount(ctx.phoneNumberId, ctx.accessToken, checked.body)
      return NextResponse.json({ ok: true, ...res })
    } catch (err) {
      return metaFailed(err)
    }
  } catch (err) {
    return toErrorResponse(err)
  }
}
