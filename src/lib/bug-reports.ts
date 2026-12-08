/**
 * Bug reports from users to the platform admin (migration 083).
 * Pure helpers shared by the report form, the API routes and tests.
 */

export const BUG_REPORT_BUCKET = 'bug-reports'
export const BUG_TITLE_MAX = 150
export const BUG_BODY_MAX = 5000
export const BUG_MAX_ATTACHMENTS = 3
/** Matches the bucket's file_size_limit (migration 083). */
export const BUG_ATTACHMENT_MAX_BYTES = 50 * 1024 * 1024

export const BUG_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] as const
export const BUG_VIDEO_TYPES = ['video/mp4', 'video/quicktime', 'video/webm'] as const

export type BugStatus = 'open' | 'in_progress' | 'resolved'
export const BUG_STATUSES: readonly BugStatus[] = ['open', 'in_progress', 'resolved']

export interface BugAttachment {
  path: string
  type: 'image' | 'video'
  name: string
  size: number
}

export function attachmentKind(mime: string): 'image' | 'video' | null {
  if ((BUG_IMAGE_TYPES as readonly string[]).includes(mime)) return 'image'
  if ((BUG_VIDEO_TYPES as readonly string[]).includes(mime)) return 'video'
  return null
}

/** Storage path for an upload: always inside the reporter's own folder. */
export function bugAttachmentPath(userId: string, fileName: string, now = Date.now()): string {
  const hasExt = /\.[^.]+$/.test(fileName)
  const ext = hasExt ? fileName.split('.').pop()!.toLowerCase().replace(/[^a-z0-9]/g, '') : 'bin'
  const base =
    fileName
      .replace(/\.[^.]+$/, '')
      .replace(/[^a-zA-Z0-9_-]+/g, '_')
      .slice(0, 40) || 'file'
  return `user-${userId}/${now}-${base}.${ext || 'bin'}`
}

/**
 * Attachments as the client sent them, kept only when they point into
 * the reporter's own folder (so a report can't reference someone
 * else's upload) and are a known kind.
 */
export function sanitizeAttachments(raw: unknown, userId: string): BugAttachment[] {
  if (!Array.isArray(raw)) return []
  const prefix = `user-${userId}/`
  const out: BugAttachment[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const a = item as Record<string, unknown>
    const path = typeof a.path === 'string' ? a.path : ''
    if (!path.startsWith(prefix) || path.includes('..') || path.length > 300) continue
    const type = a.type === 'image' || a.type === 'video' ? a.type : null
    if (!type) continue
    out.push({
      path,
      type,
      name: typeof a.name === 'string' ? a.name.slice(0, 120) : 'file',
      size: typeof a.size === 'number' && Number.isFinite(a.size) ? a.size : 0,
    })
    if (out.length >= BUG_MAX_ATTACHMENTS) break
  }
  return out
}

export function isBugStatus(v: unknown): v is BugStatus {
  return typeof v === 'string' && (BUG_STATUSES as readonly string[]).includes(v)
}
