import { describe, expect, it } from 'vitest'
import { attachmentKind, bugAttachmentPath, isBugStatus, sanitizeAttachments } from './bug-reports'

const UID = '11111111-1111-1111-1111-111111111111'

describe('bug report helpers', () => {
  it('builds a path inside the reporter folder', () => {
    expect(bugAttachmentPath(UID, 'My Screen Shot.PNG', 5)).toBe(`user-${UID}/5-My_Screen_Shot.png`)
  })

  it('knows image and video types only', () => {
    expect(attachmentKind('image/png')).toBe('image')
    expect(attachmentKind('video/mp4')).toBe('video')
    expect(attachmentKind('application/pdf')).toBeNull()
  })

  it('keeps only attachments in the reporter own folder, max 3', () => {
    const own = (n: number) => ({ path: `user-${UID}/${n}.png`, type: 'image', name: `${n}.png`, size: 10 })
    const out = sanitizeAttachments(
      [
        own(1),
        { path: 'user-someone-else/x.png', type: 'image', name: 'x', size: 1 },
        { path: `user-${UID}/../x.png`, type: 'image', name: 'x', size: 1 },
        { path: `user-${UID}/v.mp4`, type: 'audio', name: 'v', size: 1 },
        own(2),
        own(3),
        own(4),
      ],
      UID,
    )
    expect(out.map((a) => a.name)).toEqual(['1.png', '2.png', '3.png'])
  })

  it('validates statuses', () => {
    expect(isBugStatus('in_progress')).toBe(true)
    expect(isBugStatus('closed')).toBe(false)
  })
})
