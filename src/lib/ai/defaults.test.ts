import { describe, expect, it } from 'vitest'
import { buildAnotherVersionInstruction, buildSystemPrompt, LANGUAGE_MATCH_RULE } from './defaults'

describe('buildAnotherVersionInstruction', () => {
  it('lists the earlier drafts and asks for a different reply', () => {
    const text = buildAnotherVersionInstruction(['Avunu, delivery chestham.', 'Sure, cheppandi.'])
    expect(text).toContain('[1] Avunu, delivery chestham.')
    expect(text).toContain('[2] Sure, cheppandi.')
    expect(text).toMatch(/clearly different/)
  })
})

describe('buildSystemPrompt', () => {
  it('includes the language and Tenglish rule', () => {
    const prompt = buildSystemPrompt({ userPrompt: null, mode: 'draft' })
    expect(prompt).toContain(LANGUAGE_MATCH_RULE)
    expect(LANGUAGE_MATCH_RULE).toMatch(/Tenglish/)
  })
})
