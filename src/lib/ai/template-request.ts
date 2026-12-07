import type { TemplateButton } from '@/types'
import type { TemplateForAnalysis } from '@/lib/ai/template-assist'

function s(v: unknown, max: number): string {
  return typeof v === 'string' ? v.slice(0, max) : ''
}

function readButtons(v: unknown): TemplateButton[] {
  if (!Array.isArray(v)) return []
  return v.slice(0, 10).flatMap((item): TemplateButton[] => {
    if (!item || typeof item !== 'object') return []
    const b = item as Record<string, unknown>
    const text = s(b.text, 40)
    switch (b.type) {
      case 'QUICK_REPLY':
        return [{ type: 'QUICK_REPLY', text }]
      case 'URL':
        return [{ type: 'URL', text, url: s(b.url, 2000) }]
      case 'PHONE_NUMBER':
        return [{ type: 'PHONE_NUMBER', text, phone_number: s(b.phone_number, 30) }]
      case 'COPY_CODE':
        return [{ type: 'COPY_CODE', text, example: s(b.example, 30) }]
      default:
        return []
    }
  })
}

/** The template form as the client posted it, bounded and typed. */
export function readTemplateForAnalysis(body: Record<string, unknown> | null): TemplateForAnalysis {
  return {
    category: s(body?.category, 20) || 'Marketing',
    language: s(body?.language, 10) || 'en_US',
    header_format: s(body?.header_format, 10) || 'none',
    header_text: s(body?.header_text, 200),
    body_text: s(body?.body_text, 2000),
    body_samples: Array.isArray(body?.body_samples)
      ? body.body_samples.slice(0, 20).map((v: unknown) => s(v, 200))
      : [],
    footer_text: s(body?.footer_text, 200),
    buttons: readButtons(body?.buttons),
  }
}
