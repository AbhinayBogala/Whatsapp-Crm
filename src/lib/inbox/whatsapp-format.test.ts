import { describe, expect, it } from 'vitest'

import { parseWhatsAppFormatting as parse } from './whatsapp-format'

describe('WhatsApp formatting', () => {
  it('leaves plain text alone', () => {
    expect(parse('Hello there')).toEqual([{ text: 'Hello there' }])
  })

  it('reads bold, italic, strikethrough and monospace', () => {
    expect(parse('We got *₹249.00* for order #1003.')).toEqual([
      { text: 'We got ' },
      { text: '₹249.00', bold: true },
      { text: ' for order #1003.' },
    ])
    expect(parse('_soon_')).toEqual([{ text: 'soon', italic: true }])
    expect(parse('was ~₹300~ now')).toEqual([{ text: 'was ' }, { text: '₹300', strike: true }, { text: ' now' }])
    expect(parse('code ```a *b* c```')).toEqual([{ text: 'code ' }, { text: 'a *b* c', mono: true }])
  })

  it('handles a whole bold line and nesting', () => {
    expect(parse('*Total: ₹648.00*')).toEqual([{ text: 'Total: ₹648.00', bold: true }])
    expect(parse('*big _deal_*')).toEqual([
      { text: 'big ', bold: true },
      { text: 'deal', bold: true, italic: true },
    ])
  })

  it('ignores markers inside words, links and maths', () => {
    expect(parse('snake_case_name')).toEqual([{ text: 'snake_case_name' }])
    expect(parse('https://a.com/x_y_z')).toEqual([{ text: 'https://a.com/x_y_z' }])
    expect(parse('2*3*4')).toEqual([{ text: '2*3*4' }])
    expect(parse('* not bold *')).toEqual([{ text: '* not bold *' }])
  })

  it('never crosses a line break', () => {
    expect(parse('*one\ntwo*')).toEqual([{ text: '*one\ntwo*' }])
    expect(parse('Hi!\n\n*Total: ₹1*\n\nThanks')).toEqual([
      { text: 'Hi!\n\n' },
      { text: 'Total: ₹1', bold: true },
      { text: '\n\nThanks' },
    ])
  })
})
