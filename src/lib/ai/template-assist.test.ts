import { describe, expect, it } from 'vitest'
import {
  buildDraftUserMessage,
  buildTemplateDraftPrompt,
  extractJsonObject,
  findPromoWords,
  normalizeBodyVariables,
  parseTemplateAnalysis,
  parseTemplateDraft,
  repairVariablePlacement,
  ruleCheckTemplate,
  toTemplateName,
  type TemplateForAnalysis,
} from './template-assist'

describe('extractJsonObject', () => {
  it('reads JSON wrapped in fences or prose', () => {
    expect(extractJsonObject('```json\n{"a":1}\n```')).toEqual({ a: 1 })
    expect(extractJsonObject('Here you go: {"a":2} hope it helps')).toEqual({ a: 2 })
    expect(extractJsonObject('no json')).toBeNull()
    expect(extractJsonObject('{broken')).toBeNull()
  })
})

describe('normalizeBodyVariables', () => {
  it('renumbers gaps and named variables in order of appearance', () => {
    const r = normalizeBodyVariables('Hi {{name}}, order {{3}} ships {{date}}. Again {{name}}.', [
      'Asha',
      'ORD-1',
      '12 Dec',
    ])
    expect(r.body).toBe('Hi {{1}}, order {{2}} ships {{3}}. Again {{1}}.')
    expect(r.samples).toHaveLength(3)
  })

  it('keeps positional samples matched to their variable', () => {
    const r = normalizeBodyVariables('Order {{2}} for {{1}} now.', ['Asha', 'ORD-1'])
    expect(r.body).toBe('Order {{1}} for {{2}} now.')
    expect(r.samples).toEqual(['ORD-1', 'Asha'])
  })
})

describe('repairVariablePlacement', () => {
  it('fixes start, end and adjacent variables', () => {
    expect(repairVariablePlacement('{{1}}, your order is ready')).toBe('Hi {{1}}, your order is ready')
    expect(repairVariablePlacement('Your code is {{1}}')).toBe('Your code is {{1}}.')
    expect(repairVariablePlacement('Hi {{1}} {{2}} welcome.')).toBe('Hi {{1}} - {{2}} welcome.')
  })
})

describe('toTemplateName', () => {
  it('makes a Meta-valid name', () => {
    expect(toTemplateName('Order Shipped Update!')).toBe('order_shipped_update')
    expect(toTemplateName('  ')).toBe('')
  })
})

describe('parseTemplateDraft', () => {
  const answer = JSON.stringify({
    name: 'Diwali Sale 2026',
    header_text: 'Diwali Sale {{1}} 🎉',
    body_text: 'Hi {{1}}, enjoy {{2}} off on all kurtas till Sunday. Use the code at checkout.',
    body_samples: ['Asha', '20%'],
    footer_text: 'Reply STOP to opt out',
    buttons: [
      { type: 'QUICK_REPLY', text: 'Shop now and save big today!!' },
      { type: 'URL', text: 'Visit store', url: 'https://shop.example.in' },
      { type: 'URL', text: 'Invented', url: 'not a link' },
      { type: 'PHONE_NUMBER', text: 'Call us', phone_number: '+91 98765 43210' },
      { type: 'COPY_CODE', text: 'Copy code', example: 'DIWALI20' },
    ],
  })

  it('returns a clamped, valid draft', () => {
    const d = parseTemplateDraft(answer, 'Marketing')!
    expect(d.name).toBe('diwali_sale_2026')
    expect(d.header_text).not.toContain('{{')
    expect(d.body_samples).toEqual(['Asha', '20%'])
    // Capped at 3 buttons, invalid URL dropped, texts ≤ 25 chars.
    expect(d.buttons).toHaveLength(3)
    expect(d.buttons.every((b) => b.text.length <= 25)).toBe(true)
    expect(d.buttons.find((b) => b.type === 'PHONE_NUMBER')).toEqual({
      type: 'PHONE_NUMBER',
      text: 'Call us',
      phone_number: '+919876543210',
    })
  })

  it('drops COPY_CODE buttons for Utility', () => {
    const d = parseTemplateDraft(
      JSON.stringify({
        body_text: 'Your order {{1}} has shipped.',
        body_samples: ['ORD-1'],
        buttons: [
          { type: 'COPY_CODE', text: 'Copy', example: 'X' },
          { type: 'QUICK_REPLY', text: 'Track order' },
        ],
      }),
      'Utility',
    )!
    expect(d.buttons).toEqual([{ type: 'QUICK_REPLY', text: 'Track order' }])
  })

  it('clamps a long body and keeps samples in step', () => {
    const long = `Hello {{1}}, ${'word '.repeat(300)}then {{2}} here.`
    const d = parseTemplateDraft(JSON.stringify({ body_text: long, body_samples: ['a', 'b'] }), 'Marketing')!
    expect(d.body_text.length).toBeLessThanOrEqual(1024)
    expect(d.body_samples).toEqual(['a'])
  })

  it('returns null without a body', () => {
    expect(parseTemplateDraft('{"body_text":""}', 'Utility')).toBeNull()
    expect(parseTemplateDraft('sorry, I cannot', 'Utility')).toBeNull()
  })
})

describe('parseTemplateAnalysis', () => {
  it('normalises the answer and derives category fit from categories', () => {
    const a = parseTemplateAnalysis(
      JSON.stringify({
        score: 130,
        verdict: 'weird',
        suggested_category: 'marketing',
        category_ok: true,
        summary: 'Promotional wording.',
        issues: ['Uses "sale"', { severity: 'HIGH', text: 'Wrong category' }, { text: '' }],
        suggestions: ['Remove the offer'],
      }),
      'Utility',
    )!
    expect(a.score).toBe(100)
    expect(a.verdict).toBe('likely_approved')
    expect(a.suggested_category).toBe('Marketing')
    expect(a.category_ok).toBe(false)
    expect(a.issues).toEqual([
      { severity: 'medium', text: 'Uses "sale"' },
      { severity: 'high', text: 'Wrong category' },
    ])
  })
})

describe('ruleCheckTemplate', () => {
  const base: TemplateForAnalysis = {
    category: 'Utility',
    language: 'en_US',
    header_format: 'none',
    header_text: '',
    body_text: '',
    body_samples: [],
    footer_text: '',
    buttons: [],
  }

  it('flags hard Meta rule breaks', () => {
    const codes = ruleCheckTemplate({
      ...base,
      body_text: '{{1}} {{3}}',
      body_samples: ['a'],
      buttons: [{ type: 'URL', text: 'Open', url: '' }],
    })
    expect(codes).toEqual(
      expect.arrayContaining([
        'var_not_contiguous',
        'var_at_start',
        'var_at_end',
        'var_adjacent',
        'sample_missing',
        'too_many_vars',
        'button_url_missing',
      ]),
    )
  })

  it('passes a clean template', () => {
    expect(
      ruleCheckTemplate({
        ...base,
        body_text: 'Hi {{1}}, your order {{2}} has been shipped and will arrive soon.',
        body_samples: ['Asha', 'ORD-1'],
      }),
    ).toEqual([])
  })
})

describe('robust reading and Utility clean-up', () => {
  it('reads JSON with raw line breaks inside strings and trailing commas', () => {
    const raw = '<think>hmm</think>\n{"body_text":"Hi {{1}},\nyour order {{2}} shipped.","body_samples":["A","B",],}'
    const d = parseTemplateDraft(raw, 'Marketing')!
    expect(d.body_text).toBe('Hi {{1}},\nyour order {{2}} shipped.')
  })

  it('reads removed points and the not-utility flag for Utility only', () => {
    const raw = JSON.stringify({
      body_text: 'Hi {{1}}, our store hours have changed.',
      body_samples: ['A'],
      removed_points: ['25% off on jackets', ' Free delivery above Rs 999 '],
      not_utility: true,
    })
    const u = parseTemplateDraft(raw, 'Utility')!
    expect(u.removed_points).toEqual(['25% off on jackets', 'Free delivery above Rs 999'])
    expect(u.not_utility).toBe(true)
    const m = parseTemplateDraft(raw, 'Marketing')!
    expect(m.removed_points).toEqual([])
    expect(m.not_utility).toBe(false)
  })

  it('finds promotional wording', () => {
    expect(findPromoWords('Grab 30% OFF on our new collection, shop now')).toEqual(
      expect.arrayContaining(['grab', '30%', 'new collection', 'shop now']),
    )
    expect(findPromoWords('Your order {{1}} has been shipped.')).toEqual([])
  })

  it('keeps body emojis and layout, drops header emojis and extra blank lines', () => {
    const d = parseTemplateDraft(
      JSON.stringify({
        header_text: 'Order Update 🚚',
        body_text: 'Hi {{1}}!!\n\n\n\n📦 Order: {{2}}  \n📅 Arrives soon\n\nThank you.',
        body_samples: ['A', 'B'],
      }),
      'Utility',
    )!
    expect(d.header_text).toBe('Order Update')
    expect(d.body_text).toBe('Hi {{1}}!\n\n📦 Order: {{2}}\n📅 Arrives soon\n\nThank you.')
  })

  it('asks for a different version when a previous draft is given', () => {
    const m = buildDraftUserMessage({ idea: 'order shipped', currentBody: 'Old', previousDraft: 'Old' })
    expect(m).toContain('NEW, clearly different version')
    expect(m).not.toContain('Convert this existing')
  })
})

describe('prompts', () => {
  it('puts the category rules and language in the draft prompt', () => {
    const p = buildTemplateDraftPrompt('Utility', 'hi')
    expect(p).toContain('UTILITY')
    expect(p).toContain('"hi"')
    expect(p).toContain('NEVER invent a link')
    expect(p).toContain('Do NOT shorten it')
  })

  it('asks to convert the current body when no idea is given', () => {
    expect(buildDraftUserMessage({ idea: '', currentBody: 'Big sale!' })).toContain(
      'Convert this existing template body',
    )
  })
})
