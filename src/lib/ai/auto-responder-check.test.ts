import { describe, expect, it } from 'vitest'
import { automationRepliesNow, type ResponderStep } from './auto-responder-check'

const step = (
  id: string,
  step_type: string,
  step_config: Record<string, unknown> = {},
  parent_step_id: string | null = null,
  branch: 'yes' | 'no' | null = null,
  position = 0,
): ResponderStep => ({ id, automation_id: 'a', step_type, step_config, parent_step_id, branch, position })

const anyMsg = [{ id: 'a', trigger_type: 'new_message_received', trigger_config: {} }]

describe('automationRepliesNow', () => {
  it('is true for an immediate send', () => {
    expect(automationRepliesNow(anyMsg, [step('1', 'send_message')], 'hi')).toBe(true)
  })

  it('is false when a Wait comes before any send', () => {
    expect(
      automationRepliesNow(anyMsg, [step('1', 'wait', {}, null, null, 0), step('2', 'send_message', {}, null, null, 1)], 'hi'),
    ).toBe(false)
  })

  it('is false for an automation that only tags', () => {
    expect(automationRepliesNow(anyMsg, [step('1', 'add_tag', { tag_id: 't' })], 'hi')).toBe(false)
  })

  it('ignores a keyword automation whose keywords do not match', () => {
    const kw = [{ id: 'a', trigger_type: 'keyword_match', trigger_config: { keywords: ['price'], match_type: 'contains' } }]
    expect(automationRepliesNow(kw, [step('1', 'send_message')], 'hello')).toBe(false)
    expect(automationRepliesNow(kw, [step('1', 'send_message')], 'price please')).toBe(true)
  })

  it('checks out-of-office time windows against the current time', () => {
    const steps = [
      step('c', 'condition', { subject: 'time_of_day', operand: '18:00-09:00', timezone: 'UTC' }),
      step('s', 'send_message', {}, 'c', 'yes', 0),
    ]
    expect(automationRepliesNow(anyMsg, steps, 'hi', new Date('2026-01-05T12:00:00Z'))).toBe(false)
    expect(automationRepliesNow(anyMsg, steps, 'hi', new Date('2026-01-05T22:00:00Z'))).toBe(true)
  })

  it('counts a send in either branch of an unknown condition', () => {
    const steps = [
      step('c', 'condition', { subject: 'message_content', value: 'x' }),
      step('s', 'send_message', {}, 'c', 'no', 0),
    ]
    expect(automationRepliesNow(anyMsg, steps, 'hi')).toBe(true)
  })
})
