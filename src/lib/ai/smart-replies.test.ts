import { describe, expect, it } from 'vitest'
import {
  buildSmartRepliesInstruction,
  parseSmartReplies,
  SMART_REPLY_COUNT,
  SMART_REPLY_MAX_LENGTH,
} from './smart-replies'

describe('parseSmartReplies', () => {
  it('reads the asked-for JSON', () => {
    const raw = '{"replies": ["Yes, it is in stock.", "Which size do you need?", "I can send the payment link now."]}'
    expect(parseSmartReplies(raw)).toEqual([
      'Yes, it is in stock.',
      'Which size do you need?',
      'I can send the payment link now.',
    ])
  })

  it('handles think blocks, code fences and raw newlines inside strings', () => {
    const raw = '<think>hmm</think>```json\n{"replies": ["Hi!\nThanks for waiting.", "Sure."],}\n```'
    expect(parseSmartReplies(raw)).toEqual(['Hi!\nThanks for waiting.', 'Sure.'])
  })

  it('keeps at most three, drops blanks and duplicates', () => {
    const raw = JSON.stringify({ replies: ['A', ' ', 'a', 'B', 'C', 'D', 42] })
    const out = parseSmartReplies(raw)
    expect(out).toEqual(['A', 'B', 'C'])
    expect(out.length).toBeLessThanOrEqual(SMART_REPLY_COUNT)
  })

  it('falls back to a numbered or bulleted list', () => {
    const raw = 'Here you go:\n1. Yes, we deliver.\n2) Delivery takes 2 days.\n- "Want me to book it?"'
    expect(parseSmartReplies(raw)).toEqual([
      'Yes, we deliver.',
      'Delivery takes 2 days.',
      'Want me to book it?',
    ])
  })

  it('reads the asked-for numbered lines', () => {
    const raw = buildSmartRepliesInstruction() && '1. Yes, it is in stock.\n2. Which size do you need?\n3. Shall I send the payment link?'
    expect(parseSmartReplies(raw)).toEqual([
      'Yes, it is in stock.',
      'Which size do you need?',
      'Shall I send the payment link?',
    ])
  })

  it('uses plain text as one reply when there is no list', () => {
    expect(parseSmartReplies('Thank you, we will check and get back to you.')).toEqual([
      'Thank you, we will check and get back to you.',
    ])
  })

  it('caps very long replies', () => {
    const long = 'x'.repeat(SMART_REPLY_MAX_LENGTH + 100)
    expect(parseSmartReplies(JSON.stringify({ replies: [long] }))[0]).toHaveLength(SMART_REPLY_MAX_LENGTH)
  })

  it('returns nothing for an empty answer', () => {
    expect(parseSmartReplies('   ')).toEqual([])
  })
})
