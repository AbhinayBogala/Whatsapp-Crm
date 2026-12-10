import { describe, expect, it } from 'vitest'
import {
  simulateAutomation,
  simulateConversation,
  type SimResult,
  type SimTurn,
  type SimDefinition,
  type SimScenario,
  type SimEvent,
  type SimStep,
} from './simulate'
import { interpolate, unsupportedPlaceholders } from './matching'

let n = 0
function step(
  step_type: SimStep['step_type'],
  step_config: Record<string, unknown> = {},
  branches?: SimStep['branches'],
): SimStep {
  n += 1
  return { cid: `s${n}`, step_type, step_config, branches }
}

const buttons = (extra: Record<string, unknown> = {}) => ({
  kind: 'buttons',
  body: 'Pick one',
  buttons: [
    { id: 'sales', title: 'Sales' },
    { id: 'support', title: 'Support' },
  ],
  ...extra,
})

function scenario(over: Partial<SimScenario> = {}): SimScenario {
  return {
    contact: { name: 'Asha', phone: '+15550001', email: '', company: '', tag_ids: [] },
    message_text: 'hello there',
    now: new Date('2026-01-05T10:00:00Z'),
    ...over,
  }
}

/** Events produced by steps, skipping the inbound/trigger bookkeeping. */
function steps(r: { events: SimEvent[] }): SimEvent[] {
  return r.events.filter((e) => !['inbound', 'triggered', 'system_trigger', 'not_triggered'].includes(e.kind))
}

function def(steps: SimStep[], over: Partial<SimDefinition> = {}): SimDefinition {
  return { trigger_type: 'new_message_received', trigger_config: {}, steps, ...over }
}

describe('simulateAutomation — triggers', () => {
  it('fires on any message for new_message_received and echoes the inbound first', () => {
    const r = simulateAutomation(def([step('send_message', { text: 'Hi!' })]), scenario())
    expect(r.status).toBe('completed')
    expect(r.events[0]).toMatchObject({ kind: 'inbound', role: 'message', text: 'hello there' })
    expect(r.events[1]).toMatchObject({ kind: 'triggered', match: { type: 'any_message' } })
    expect(steps(r)[0]).toMatchObject({ kind: 'action', action: { type: 'send_message', text: 'Hi!' } })
  })

  it('treats an empty message as not triggered', () => {
    const r = simulateAutomation(def([step('send_message', { text: 'x' })]), scenario({ message_text: '  ' }))
    expect(r.status).toBe('not_triggered')
    expect(r.notTriggeredReason).toBe('empty_message')
  })

  it.each([
    ['contains', 'I want PRICING info', true],
    ['contains', 'nothing here', false],
    ['exact', 'pricing', true],
    ['exact', 'pricing please', false],
    ['word', 'k thanks', true],
    ['word', 'thanks', false],
  ])('keyword_match %s on %j → %s', (match_type, text, fires) => {
    const kw = match_type === 'word' ? ['k'] : ['pricing']
    const r = simulateAutomation(
      def([step('close_conversation')], {
        trigger_type: 'keyword_match',
        trigger_config: { keywords: kw, match_type },
      }),
      scenario({ message_text: text }),
    )
    expect(r.status).toBe(fires ? 'completed' : 'not_triggered')
    if (!fires) expect(r.notTriggeredReason).toBe('no_keyword_match')
  })

  it('reports missing keywords distinctly from a non-match', () => {
    const r = simulateAutomation(
      def([], { trigger_type: 'keyword_match', trigger_config: { keywords: [] } }),
      scenario(),
    )
    expect(r.notTriggeredReason).toBe('no_keywords')
  })

  it('matches interactive_reply on the exact tapped id', () => {
    const d = def([step('close_conversation')], {
      trigger_type: 'interactive_reply',
      trigger_config: { reply_ids: ['yes'] },
    })
    expect(simulateAutomation(d, scenario({ interactive_reply_id: 'yes' })).status).toBe('completed')
    expect(simulateAutomation(d, scenario({ interactive_reply_id: 'yes_please' })).notTriggeredReason).toBe(
      'reply_id_mismatch',
    )
  })

  it('matches tag_added only for the configured tag and shows a system event', () => {
    const d = def([step('close_conversation')], {
      trigger_type: 'tag_added',
      trigger_config: { tag_id: 'vip' },
    })
    const ok = simulateAutomation(d, scenario({ tag_id: 'vip' }))
    expect(ok.status).toBe('completed')
    expect(ok.events[0]).toMatchObject({ kind: 'system_trigger', trigger: 'tag_added', tag_id: 'vip' })
    expect(simulateAutomation(d, scenario({ tag_id: 'other' })).notTriggeredReason).toBe('tag_mismatch')
  })

  it('event triggers carry no message text into {{message.text}}', () => {
    const r = simulateAutomation(
      def([step('send_message', { text: 'Got: {{message.text}}!' })], {
        trigger_type: 'conversation_assigned',
      }),
      scenario({ message_text: 'should not leak' }),
    )
    expect(steps(r)[0]).toMatchObject({ action: { text: 'Got: !' } })
  })

  it('flags time_based as never dispatched but still previews its steps', () => {
    const r = simulateAutomation(
      def([step('close_conversation')], { trigger_type: 'time_based', trigger_config: { schedule: '09:00' } }),
      scenario(),
    )
    expect(r.triggerNeverDispatched).toBe(true)
    expect(r.status).toBe('completed')
  })
})

describe('simulateAutomation — steps', () => {
  it('interpolates message text and reports unsupported placeholders', () => {
    const r = simulateAutomation(
      def([step('send_message', { text: 'You said "{{ message.text }}", {{contact.name}}' })]),
      scenario({ message_text: 'hey' }),
    )
    expect(steps(r)[0]).toMatchObject({
      action: { type: 'send_message', text: 'You said "hey", ', unsupported: ['{{contact.name}}'] },
    })
  })

  it('fails and stops the run on empty text, like the engine', () => {
    const after = step('close_conversation')
    const bad = step('send_message', { text: '{{vars.missing}}' })
    const r = simulateAutomation(def([bad, after]), scenario())
    expect(r.status).toBe('failed')
    expect(r.stepStates[bad.cid]).toBe('failed')
    expect(r.stepStates[after.cid]).toBeUndefined()
    expect(r.events.at(-1)).toMatchObject({ kind: 'failed', failure: { code: 'empty_text' } })
  })

  it.each([
    ['send_template', {}, 'needs_template'],
    ['add_tag', { tag_id: '' }, 'needs_tag'],
    ['remove_tag', {}, 'needs_tag'],
    ['create_deal', { pipeline_id: 'p' }, 'needs_pipeline_stage'],
    ['send_webhook', { url: '' }, 'needs_url'],
  ] as const)('%s with %j fails with %s', (type, cfg, code) => {
    const r = simulateAutomation(def([step(type, cfg)]), scenario())
    expect(r.status).toBe('failed')
    expect(r.events.at(-1)).toMatchObject({ kind: 'failed', failure: { code } })
  })

  it('rejects an interactive payload Meta would refuse', () => {
    const r = simulateAutomation(def([step('send_buttons', buttons({ buttons: [] }))]), scenario())
    expect(r.events.at(-1)).toMatchObject({ kind: 'failed', failure: { code: 'invalid_interactive' } })
  })

  it('treats soft no-ops as successes (unknown field, unassigned specific agent)', () => {
    const r = simulateAutomation(
      def([
        step('update_contact_field', { field: 'phone', value: 'x' }),
        step('assign_conversation', { mode: 'specific' }),
      ]),
      scenario(),
    )
    expect(r.status).toBe('completed')
    expect(steps(r)[0]).toMatchObject({ action: { type: 'update_contact_field', writable: false } })
    expect(steps(r)[1]).toMatchObject({ action: { type: 'assign_conversation', mode: 'specific' } })
  })

  it('applies tag and field changes so later conditions see them', () => {
    const yes = step('send_message', { text: 'vip path' })
    const no = step('send_message', { text: 'regular path' })
    const r = simulateAutomation(
      def([
        step('add_tag', { tag_id: 'vip' }),
        step('update_contact_field', { field: 'company', value: '{{message.text}}' }),
        step('condition', { subject: 'tag_presence', operand: 'vip' }, { yes: [yes], no: [no] }),
      ]),
      scenario({ message_text: 'Acme' }),
    )
    expect(r.contact.tag_ids).toEqual(['vip'])
    expect(r.contact.company).toBe('Acme')
    expect(r.stepStates[yes.cid]).toBe('ran')
    expect(r.stepStates[no.cid]).toBeUndefined()
  })

  it('reports an add_tag on a tag the contact already has', () => {
    const r = simulateAutomation(
      def([step('add_tag', { tag_id: 'vip' })]),
      scenario({ contact: { ...scenario().contact, tag_ids: ['vip'] } }),
    )
    expect(steps(r)[0]).toMatchObject({ action: { type: 'add_tag', alreadyPresent: true } })
  })

  it('webhook body defaults to the JSON context', () => {
    const r = simulateAutomation(def([step('send_webhook', { url: 'https://x.test' })]), scenario())
    expect(steps(r)[0]).toMatchObject({
      action: { type: 'send_webhook', body: JSON.stringify({ message_text: 'hello there' }) },
    })
  })
})

describe('simulateAutomation — conditions', () => {
  it('contact_field compares exact strings and treats blank as null', () => {
    const c = (operand: string, value: string) =>
      step('condition', { subject: 'contact_field', operand, value }, { yes: [], no: [] })
    const sc = scenario({ contact: { ...scenario().contact, email: 'a@b.co' } })
    const hit = simulateAutomation(def([c('email', 'a@b.co')]), sc)
    expect(steps(hit)[0]).toMatchObject({ result: true, trace: { actual: 'a@b.co' } })
    const blank = simulateAutomation(def([c('company', 'Acme')]), sc)
    expect(steps(blank)[0]).toMatchObject({ result: false, trace: { actual: null } })
    // Empty expected value is always false (engine guard).
    const empty = simulateAutomation(def([c('email', '  ')]), sc)
    expect(steps(empty)[0]).toMatchObject({ result: false })
  })

  it('message_content is a case-insensitive substring', () => {
    const r = simulateAutomation(
      def([step('condition', { subject: 'message_content', value: 'REFUND' }, { yes: [], no: [] })]),
      scenario({ message_text: 'I need a refund now' }),
    )
    expect(steps(r)[0]).toMatchObject({ result: true })
  })

  it('time_of_day uses the simulated clock, advanced by waits', () => {
    const cond = step(
      'condition',
      { subject: 'time_of_day', operand: '09:00-17:00', timezone: 'UTC' },
      { yes: [], no: [] },
    )
    const inHours = simulateAutomation(def([cond]), scenario())
    expect(steps(inHours)[0]).toMatchObject({ result: true, trace: { localTime: '10:00' } })

    const later = simulateAutomation(
      def([step('wait', { amount: 8, unit: 'hours' }), cond]),
      scenario(),
    )
    expect(steps(later)[0]).toMatchObject({ kind: 'wait', resumeAt: new Date('2026-01-05T18:00:00Z') })
    expect(steps(later)[1]).toMatchObject({ result: false, trace: { localTime: '18:00' } })
  })

  it('a failure inside a branch aborts the steps after the condition', () => {
    const after = step('close_conversation')
    const r = simulateAutomation(
      def([
        step(
          'condition',
          { subject: 'message_content', value: 'hello' },
          { yes: [step('send_template', {})], no: [] },
        ),
        after,
      ]),
      scenario(),
    )
    expect(r.status).toBe('failed')
    expect(r.stepStates[after.cid]).toBeUndefined()
  })
})

describe('simulateAutomation — wait for reply', () => {
  const menu = () => step('send_buttons', buttons({ wait_for_reply: true }))

  it('parks on a wait_for_reply step until a reply is supplied', () => {
    const m = menu()
    const next = step('send_message', { text: 'Thanks' })
    const r = simulateAutomation(def([m, next]), scenario())
    expect(r.status).toBe('awaiting_reply')
    expect(r.awaiting?.cid).toBe(m.cid)
    expect(r.stepStates[m.cid]).toBe('waiting')
    expect(r.stepStates[next.cid]).toBeUndefined()
  })

  it('resumes with the reply as message text and tapped id', () => {
    const route = step(
      'condition',
      { subject: 'message_content', value: 'sales' },
      { yes: [step('send_message', { text: 'Routing {{message.text}}' })], no: [] },
    )
    const r = simulateAutomation(def([menu(), route]), scenario(), [{ text: 'Sales', reply_id: 'sales' }])
    expect(r.status).toBe('completed')
    expect(r.runs).toBe(1)
    const reply = r.events.find((e) => e.kind === 'inbound' && e.role === 'reply')
    expect(reply).toMatchObject({ text: 'Sales', reply_id: 'sales' })
    expect(r.events.at(-1)).toMatchObject({ action: { text: 'Routing Sales' } })
  })

  it('parks inside a branch and continues after the condition once replied', () => {
    const after = step('close_conversation')
    const d = def([
      step('condition', { subject: 'message_content', value: 'hello' }, { yes: [menu()], no: [] }),
      after,
    ])
    expect(simulateAutomation(d, scenario()).stepStates[after.cid]).toBeUndefined()
    expect(simulateAutomation(d, scenario(), [{ text: 'ok' }]).stepStates[after.cid]).toBe('ran')
  })

  it('treats a message nobody is waiting for as a new trigger', () => {
    const r = simulateAutomation(def([step('close_conversation')]), scenario(), [{ text: 'again' }])
    expect(r.runs).toBe(2)
    expect(r.events.filter((e) => e.kind === 'inbound').map((e) => e.kind === 'inbound' && e.role)).toEqual([
      'message',
      'message',
    ])
  })

  it('warns when a free-form send lands outside the 24h window', () => {
    const r = simulateAutomation(
      def([
        step('send_message', { text: 'now' }),
        step('wait', { amount: 2, unit: 'days' }),
        step('send_message', { text: 'later' }),
        step('send_template', { template_name: 'followup' }),
      ]),
      scenario(),
    )
    const actions = r.events.filter((e) => e.kind === 'action')
    expect(actions.map((a) => a.kind === 'action' && a.outsideWindow)).toEqual([false, true, false])
  })
})

describe('matching helpers', () => {
  it('interpolate resolves vars and blanks unknown namespaces', () => {
    expect(interpolate('{{vars.a}}-{{ message.text }}-{{x.y}}', { message_text: 'm', vars: { a: 1 } })).toBe(
      '1-m-',
    )
  })
  it('unsupportedPlaceholders lists each unknown token once', () => {
    expect(unsupportedPlaceholders('{{a.b}} {{a.b}} {{vars.ok}} {{message}}')).toEqual(['{{a.b}}', '{{message}}'])
  })
})

describe('simulateConversation — a real chat', () => {
  const base = () => ({ contact: scenario().contact, now: new Date('2026-01-05T10:00:00Z') })
  const msg = (text: string, reply_id?: string): SimTurn => ({ kind: 'message', text, reply_id })
  const kinds = (r: SimResult) =>
    r.events.map((e) =>
      e.kind === 'triggered' ? `triggered:${e.match.type}` : e.kind === 'not_triggered' ? `skip:${e.reason}` : e.kind,
    )

  it('appends every message and re-checks the keyword trigger each time', () => {
    const r = simulateConversation(
      def([step('send_message', { text: 'Price list' })], {
        trigger_type: 'keyword_match',
        trigger_config: { keywords: ['price', 'cost'], match_type: 'contains' },
      }),
      base(),
      [msg('hello'), msg('what does it cost?'), msg('thanks')],
    )
    expect(kinds(r)).toEqual([
      'inbound', 'skip:no_keyword_match',
      'inbound', 'triggered:keyword', 'action',
      'inbound', 'skip:no_keyword_match',
    ])
    expect(r.events.find((e) => e.kind === 'triggered')).toMatchObject({
      match: { keyword: 'cost', match_type: 'contains' },
    })
    expect(r.runs).toBe(1)
    expect(r.status).toBe('not_triggered')
  })

  it('fires first-message triggers only once', () => {
    const r = simulateConversation(
      def([step('send_message', { text: 'Welcome!' })], { trigger_type: 'first_inbound_message' }),
      base(),
      [msg('hi'), msg('hi again')],
    )
    expect(r.runs).toBe(1)
    expect(r.notTriggeredReason).toBe('not_first_message')
  })

  it('a reply to a waiting menu is consumed, not treated as a new trigger', () => {
    const r = simulateConversation(
      def([step('send_buttons', buttons({ wait_for_reply: true })), step('send_message', { text: 'Got {{message.text}}' })]),
      base(),
      [msg('hi'), msg('Sales', 'sales'), msg('one more')],
    )
    expect(kinds(r)).toEqual([
      'inbound', 'triggered:any_message', 'action', 'inbound', 'action',
      'inbound', 'triggered:any_message', 'action', 'awaiting_reply',
    ])
    expect(r.runs).toBe(2)
    expect(r.status).toBe('awaiting_reply')
  })

  it('interactive_reply needs a tap with a matching id', () => {
    const d = def([step('close_conversation')], {
      trigger_type: 'interactive_reply',
      trigger_config: { reply_ids: ['sales'] },
    })
    const r = simulateConversation(d, base(), [msg('sales'), msg('Support', 'support'), msg('Sales', 'sales')])
    expect(kinds(r).filter((k) => k.startsWith('skip') || k.startsWith('triggered'))).toEqual([
      'skip:not_a_tap', 'skip:reply_id_mismatch', 'triggered:reply_id',
    ])
  })

  it('keeps contact changes between runs', () => {
    const tagThenCheck = def([
      step('condition', { subject: 'tag_presence', operand: 'seen' }, {
        yes: [step('send_message', { text: 'welcome back' })],
        no: [step('send_message', { text: 'first time' }), step('add_tag', { tag_id: 'seen' })],
      }),
    ])
    const r = simulateConversation(tagThenCheck, base(), [msg('a'), msg('b')])
    const texts = r.events.flatMap((e) =>
      e.kind === 'action' && e.action.type === 'send_message' ? [e.action.text] : [],
    )
    expect(texts).toEqual(['first time', 'welcome back'])
  })

  it('event triggers run per event; typed messages do not start them', () => {
    const d = def([step('add_tag', { tag_id: 'vip' })], { trigger_type: 'conversation_assigned' })
    const r = simulateConversation(d, base(), [{ kind: 'event' }, msg('hello'), { kind: 'event' }])
    expect(kinds(r)).toEqual([
      'system_trigger', 'triggered:event', 'action',
      'inbound', 'skip:not_message_trigger',
      'system_trigger', 'triggered:event', 'action',
    ])
    const tags = r.events.filter((e) => e.kind === 'action')
    expect(tags[1]).toMatchObject({ action: { alreadyPresent: true } })
  })

  it('later messages happen at their own time, after earlier waits', () => {
    const r = simulateConversation(
      def([step('wait', { amount: 1, unit: 'hours' })]),
      base(),
      [msg('a'), { kind: 'message', text: 'b', offsetMs: 60_000 }],
    )
    const inbound = r.events.filter((e) => e.kind === 'inbound')
    expect(inbound[1].at.toISOString()).toBe('2026-01-05T11:00:00.000Z')
  })

  it('an empty conversation is idle', () => {
    expect(simulateConversation(def([]), base(), []).status).toBe('idle')
  })
})

describe('simulateConversation — no_reply condition', () => {
  const base = () => ({
    contact: { name: 'Asha', phone: '+15550001', email: '', company: '', tag_ids: [] },
    now: new Date('2026-01-05T10:00:00Z'),
  })
  const followUp = () =>
    def([
      step('wait', { amount: 23, unit: 'hours' }),
      step('condition', { subject: 'no_reply' }, {
        yes: [step('send_message', { text: 'Still there?' })],
        no: [],
      }),
    ])
  const HOUR = 3_600_000

  it('sends the nudge when the customer stays quiet', () => {
    const r = simulateConversation(followUp(), base(), [{ kind: 'message', text: 'hi' }])
    const cond = r.events.find((e) => e.kind === 'condition')
    expect(cond).toMatchObject({ result: true, trace: { subject: 'no_reply', replied: false } })
    const send = r.events.find((e) => e.kind === 'action')
    expect(send).toMatchObject({ action: { type: 'send_message' }, outsideWindow: false })
  })

  it('skips the nudge when the customer wrote during the wait', () => {
    const r = simulateConversation(followUp(), base(), [
      { kind: 'message', text: 'hi' },
      { kind: 'message', text: 'one more thing', offsetMs: 2 * HOUR },
    ])
    const first = r.events.find((e) => e.kind === 'condition')
    expect(first).toMatchObject({ result: false, trace: { subject: 'no_reply', replied: true } })
  })
})
