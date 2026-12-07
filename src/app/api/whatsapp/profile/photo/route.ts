import { NextResponse } from 'next/server'
import { toErrorResponse } from '@/lib/auth/account'
import { uploadResumableMedia } from '@/lib/whatsapp/meta-api'
import {
  PHOTO_MAX_BYTES,
  PHOTO_TYPES,
  updateBusinessProfile,
} from '@/lib/whatsapp/business-profile'
import { invalid, loadProfileContext, metaFailed } from '@/lib/whatsapp/profile-route-helpers'

/**
 * POST /api/whatsapp/profile/photo  (multipart: file)
 * Uploads a new WhatsApp profile photo: Meta's resumable upload gives a
 * handle, which is then set on the business profile. JPEG or PNG, up to
 * 5 MB. Owners and admins only.
 */
export async function POST(request: Request) {
  try {
    const ctx = await loadProfileContext()
    if (!ctx.ok) return ctx.response

    const appId = process.env.META_APP_ID
    if (!appId) return invalid('photoUnavailable')

    const form = await request.formData().catch(() => null)
    const file = form?.get('file')
    if (!(file instanceof File)) return invalid('photoMissing')
    if (!(PHOTO_TYPES as readonly string[]).includes(file.type)) return invalid('photoType')
    if (file.size > PHOTO_MAX_BYTES) return invalid('photoTooBig', { max: 5 })

    try {
      const bytes = new Uint8Array(await file.arrayBuffer())
      const { handle } = await uploadResumableMedia({
        appId,
        accessToken: ctx.accessToken,
        fileName: file.name || 'profile.jpg',
        mimeType: file.type,
        bytes,
      })
      await updateBusinessProfile(ctx.phoneNumberId, ctx.accessToken, {
        profile_picture_handle: handle,
      })
    } catch (err) {
      return metaFailed(err)
    }
    return NextResponse.json({ ok: true })
  } catch (err) {
    return toErrorResponse(err)
  }
}
