import type { AutomationStepType, AutomationTriggerType } from '@/types'
import {
  validateInteractivePayload,
  type InteractiveMessagePayload,
} from '@/lib/whatsapp/interactive'
import {
  interpolate,
  triggerMatches,
  unsupportedPlaceholders,
  waitMs,
  type MatchContext,
} from './matching'
import { isValidTimeZone, isWithinTimeWindow, LEGACY_CONDITION_TIMEZONE, minutesInTimeZone } from './time-of-day'

// ------------------------------------------------------------
// Dry-run simulator behind the builder's live preview.
//
// Walks the builder's step tree against a hand-made test scenario and
// reports what the engine (`./engine.ts`) WOULD do, without touching the
// database, Meta or any webhook. It is a pure function of its inputs so
// the preview can re-run it on every edit.
//
// Fidelity rules mirrored from the engine (keep these in sync):
//   - Trigger matching, `{{…}}` interpolation and wait lengths come from
//     `./matching`, the same code the engine runs.
//   - A step that throws in the engine is a `failed` event here, and like
//     the engine it stops the WHOLE run (a failed branch aborts its parent).
//   - Steps the engine treats as soft no-ops ("no agent resolved", "field
//     not writable") succeed here too, with a note.
//   - A `wait` advances the simulated clock, so a later time-of-day
//     condition is evaluated at the time the engine would resume.
//   - A Send Buttons / Send List step with `wait_for_reply` parks the run;
//     the next scripted reply overwrites message_text and the tapped id,
//     exactly like `resumeAwaitingReply`.
// ------------------------------------------------------------

export interface SimStep {
  /** Builder client id — lets the UI map events back to step cards. */
  cid: string
  step_type: AutomationStepType
  step_config: Record<string, unknown>
  branches?: { yes: SimStep[]; no: SimStep[] }
}

export interface SimDefinition {
  trigger_type: AutomationTriggerType
  trigger_config: Record<string, unknown>
  steps: SimStep[]
}

export interface SimContact {
  name: string
  phone: string
  email: string
  company: string
  /** Tag ids the contact carries when the run starts. */
  tag_ids: string[]
}

export interface SimScenario {
  contact: SimContact
  /** Inbound text that fires a message-type trigger. */
  message_text: string
  /** Button / list-row id the customer tapped, for `interactive_reply`. */
  interactive_reply_id?: string
  /** Tag being added, for `tag_added`. */
  tag_id?: string
  /** Simulated wall clock at the moment the trigger fires. */
  now: Date
}

/** A customer answer to a `wait_for_reply` step (legacy wrapper input). */
export interface SimReply {
  text: string
  /** Set when the customer tapped a button / list row rather than typing. */
  reply_id?: string
}

/**
 * One thing that happens to the conversation, in order. A `message` is an
 * inbound WhatsApp message (typed or a button / list tap); an `event` is a
 * non-message trigger firing again (tag added, assignment, schedule).
 */
export type SimTurn =
  | {
      kind: 'message'
      text: string
      reply_id?: string
      /** Milliseconds after the scenario start the customer sent it. */
      offsetMs?: number
    }
  | { kind: 'event'; offsetMs?: number }

export interface SimConversationBase {
  contact: SimContact
  /** Simulated wall clock when the conversation starts. */
  now: Date
  /** Tag being added, for `tag_added` event turns. */
  tag_id?: string
}

/** Triggers whose event is an inbound customer message. */
export const MESSAGE_TRIGGERS: readonly AutomationTriggerType[] = [
  'new_message_received',
  'first_inbound_message',
  'keyword_match',
  'interactive_reply',
  'new_contact_created',
]

export function isMessageTrigger(t: AutomationTriggerType): boolean {
  return MESSAGE_TRIGGERS.includes(t)
}

/** Meta only accepts free-form (non-template) sends inside this window. */
export const CUSTOMER_SERVICE_WINDOW_MS = 24 * 60 * 60 * 1000

export type SimFailure =
  | { code: 'empty_text' }
  | { code: 'invalid_interactive'; message: string }
  | { code: 'needs_template' }
  | { code: 'needs_tag' }
  | { code: 'needs_pipeline_stage' }
  | { code: 'needs_url' }

export type SimAction =
  | { type: 'send_message'; text: string; unsupported: string[] }
  | { type: 'send_interactive'; payload: InteractiveMessagePayload; waitForReply: boolean }
  | { type: 'send_template'; template_name: string; language: string }
  | { type: 'add_tag'; tag_id: string; alreadyPresent: boolean }
  | { type: 'remove_tag'; tag_id: string; wasPresent: boolean }
  | { type: 'assign_conversation'; mode: 'round_robin' | 'specific'; agent_id?: string }
  | { type: 'update_contact_field'; field: string; value: string; writable: boolean; unsupported: string[] }
  | { type: 'create_deal'; pipeline_id: string; stage_id: string; title: string; value: number }
  | { type: 'send_webhook'; url: string; body: string }
  | { type: 'close_conversation' }

export type ConditionTrace =
  | { subject: 'tag_presence'; tag_id: string; has: boolean }
  | { subject: 'contact_field'; field: string; expected: string; actual: string | null }
  | { subject: 'message_content'; needle: string; text: string }
  | { subject: 'time_of_day'; window: string; timezone: string; localTime: string; validWindow: boolean }
  | { subject: 'no_reply'; replied: boolean }
  | { subject: 'unknown' }

/** Why a message / event DID fire the automation, for the chat. */
export type TriggerMatch =
  | { type: 'any_message' }
  | { type: 'first_message' }
  | { type: 'keyword'; keyword: string; match_type: 'exact' | 'contains' | 'word' }
  | { type: 'reply_id'; id: string }
  | { type: 'event' }

export type SimEvent =
  | {
      kind: 'inbound'
      /** `reply` = consumed by a parked wait-for-reply step. */
      role: 'message' | 'reply'
      text: string
      reply_id?: string
      at: Date
    }
  | { kind: 'system_trigger'; trigger: AutomationTriggerType; tag_id?: string; at: Date }
  | { kind: 'triggered'; run: number; match: TriggerMatch; at: Date }
  | { kind: 'not_triggered'; reason: NotTriggeredReason; text: string; reply_id?: string; at: Date }
  | {
      kind: 'action'
      cid: string
      step_type: AutomationStepType
      action: SimAction
      /** Free-form send more than 24h after the customer last wrote. */
      outsideWindow: boolean
      at: Date
    }
  | { kind: 'failed'; cid: string; step_type: AutomationStepType; failure: SimFailure; at: Date }
  | { kind: 'condition'; cid: string; result: boolean; trace: ConditionTrace; at: Date }
  | { kind: 'wait'; cid: string; amount: number; unit: string; resumeAt: Date }
  | { kind: 'awaiting_reply'; cid: string; at: Date }

export type NotTriggeredReason =
  | 'empty_message'
  | 'no_keywords'
  | 'no_keyword_match'
  | 'no_reply_ids'
  | 'reply_id_mismatch'
  | 'not_a_tap'
  | 'not_first_message'
  | 'not_message_trigger'
  | 'no_tag'
  | 'tag_mismatch'

export type SimStatus = 'idle' | 'not_triggered' | 'completed' | 'failed' | 'awaiting_reply'

export type StepRunState = 'ran' | 'failed' | 'waiting'

export interface SimResult {
  /** Outcome of the LAST turn: the state the conversation is left in. */
  status: SimStatus
  /** Reason of the last turn, when it didn't fire the automation. */
  notTriggeredReason?: NotTriggeredReason
  /** `time_based` automations are never dispatched by the engine today. */
  triggerNeverDispatched: boolean
  events: SimEvent[]
  /** Per step cid, for the most recent run. Unvisited steps are absent. */
  stepStates: Record<string, StepRunState>
  /** The interactive message the latest run is parked on, when `awaiting_reply`. */
  awaiting?: { cid: string; payload: InteractiveMessagePayload }
  /** How many times the automation fired across the conversation. */
  runs: number
  /** Contact as it looks after the conversation (tags/fields mutated by steps). */
  contact: SimContact
}

// ------------------------------------------------------------

interface ConvState {
  start: number
  clock: number
  /** When the current run started; `no_reply` looks for messages after it. */
  runStart: number
  lastInboundAt: number | null
  context: MatchContext
  contact: SimContact
  /** Turns not yet processed; a parked step takes the next message from here. */
  queue: SimTurn[]
  events: SimEvent[]
  stepStates: Record<string, StepRunState>
  awaiting?: { cid: string; payload: InteractiveMessagePayload }
}

type Outcome = 'completed' | 'failed' | 'suspended'

/** Advance the clock to when a turn happens (never backwards). */
function turnTime(state: ConvState, turn: SimTurn): number {
  state.clock = Math.max(state.clock, state.start + (turn.offsetMs ?? 0))
  return state.clock
}

/**
 * Play a whole conversation through the automation, the way the webhook
 * would: each inbound message first goes to a run parked on
 * "wait for reply" (resumeAwaitingReply), and only otherwise is matched
 * against the trigger (runAutomationsForTrigger). Tags and fields a run
 * changes stay changed for the next message.
 */
export function simulateConversation(
  def: SimDefinition,
  base: SimConversationBase,
  turns: SimTurn[],
): SimResult {
  const start = base.now.getTime()
  const state: ConvState = {
    start,
    clock: start,
    runStart: start,
    lastInboundAt: null,
    context: {},
    contact: { ...base.contact, tag_ids: [...base.contact.tag_ids] },
    queue: [...turns],
    events: [],
    stepStates: {},
  }
  const messageTrigger = isMessageTrigger(def.trigger_type)
  let status: SimStatus = 'idle'
  let lastReason: NotTriggeredReason | undefined
  let runs = 0
  let messagesSeen = 0

  while (state.queue.length > 0) {
    const turn = state.queue.shift()!
    const at = turnTime(state, turn)

    let ctx: MatchContext
    if (turn.kind === 'message') {
      state.lastInboundAt = at
      const isFirst = messagesSeen === 0
      messagesSeen += 1
      ctx = { message_text: turn.text, interactive_reply_id: turn.reply_id || undefined }
      state.events.push({
        kind: 'inbound',
        role: 'message',
        text: turn.text,
        reply_id: ctx.interactive_reply_id,
        at: new Date(at),
      })
      const verdict = messageTrigger
        ? matchMessage(def, ctx, isFirst)
        : ({ reason: 'not_message_trigger' } as const)
      if ('reason' in verdict) {
        state.events.push({
          kind: 'not_triggered',
          reason: verdict.reason,
          text: turn.text,
          reply_id: ctx.interactive_reply_id,
          at: new Date(at),
        })
        status = 'not_triggered'
        lastReason = verdict.reason
        continue
      }
      runs += 1
      state.events.push({ kind: 'triggered', run: runs, match: verdict.match, at: new Date(at) })
    } else {
      if (messageTrigger) continue
      ctx = def.trigger_type === 'tag_added' ? { tag_id: base.tag_id || undefined } : {}
      state.events.push({
        kind: 'system_trigger',
        trigger: def.trigger_type,
        tag_id: ctx.tag_id,
        at: new Date(at),
      })
      if (def.trigger_type === 'tag_added' && !triggerMatches(def, ctx)) {
        const reason: NotTriggeredReason = def.trigger_config.tag_id ? 'tag_mismatch' : 'no_tag'
        state.events.push({ kind: 'not_triggered', reason, text: '', at: new Date(at) })
        status = 'not_triggered'
        lastReason = reason
        continue
      }
      runs += 1
      state.events.push({ kind: 'triggered', run: runs, match: { type: 'event' }, at: new Date(at) })
    }

    // A fresh run: new context and step trace; the contact carries over.
    state.runStart = at
    state.context = ctx
    state.stepStates = {}
    state.awaiting = undefined
    lastReason = undefined
    const outcome = runScope(def.steps, state)
    status = outcome === 'suspended' ? 'awaiting_reply' : outcome === 'failed' ? 'failed' : 'completed'
  }

  return {
    status,
    notTriggeredReason: status === 'not_triggered' ? lastReason : undefined,
    triggerNeverDispatched: def.trigger_type === 'time_based',
    events: state.events,
    stepStates: state.stepStates,
    awaiting: status === 'awaiting_reply' ? state.awaiting : undefined,
    runs,
    contact: state.contact,
  }
}

/**
 * Single-run convenience wrapper: the scenario's message (or event) fires
 * the automation, then `replies` follow as further customer messages.
 */
export function simulateAutomation(
  def: SimDefinition,
  scenario: SimScenario,
  replies: SimReply[] = [],
): SimResult {
  const first: SimTurn = isMessageTrigger(def.trigger_type)
    ? { kind: 'message', text: scenario.message_text, reply_id: scenario.interactive_reply_id }
    : { kind: 'event' }
  return simulateConversation(
    def,
    { contact: scenario.contact, now: scenario.now, tag_id: scenario.tag_id },
    [first, ...replies.map((r): SimTurn => ({ kind: 'message', text: r.text, reply_id: r.reply_id }))],
  )
}

/** Whether an inbound message fires a message-type trigger, and why (not). */
function matchMessage(
  def: SimDefinition,
  ctx: MatchContext,
  isFirstMessage: boolean,
): { match: TriggerMatch } | { reason: NotTriggeredReason } {
  const text = ctx.message_text ?? ''
  const cfg = def.trigger_config
  switch (def.trigger_type) {
    case 'keyword_match': {
      const kws = Array.isArray(cfg.keywords) ? (cfg.keywords as string[]) : []
      if (kws.length === 0) return { reason: 'no_keywords' }
      if (!text.trim()) return { reason: 'empty_message' }
      // Same engine code, one keyword at a time, to say WHICH one matched.
      const hit = kws.find((k) =>
        triggerMatches({ ...def, trigger_config: { ...cfg, keywords: [k] } }, ctx),
      )
      if (hit === undefined) return { reason: 'no_keyword_match' }
      const mt = cfg.match_type
      return {
        match: {
          type: 'keyword',
          keyword: hit,
          match_type: mt === 'exact' || mt === 'word' ? mt : 'contains',
        },
      }
    }
    case 'interactive_reply': {
      const ids = cfg.reply_ids
      if (!Array.isArray(ids) || ids.length === 0) return { reason: 'no_reply_ids' }
      if (!ctx.interactive_reply_id) return { reason: 'not_a_tap' }
      if (!triggerMatches(def, ctx)) return { reason: 'reply_id_mismatch' }
      return { match: { type: 'reply_id', id: ctx.interactive_reply_id } }
    }
    case 'first_inbound_message':
    case 'new_contact_created':
      // The webhook only dispatches these for the contact's first message.
      if (!isFirstMessage) return { reason: 'not_first_message' }
      if (!text.trim()) return { reason: 'empty_message' }
      return { match: { type: 'first_message' } }
    default:
      if (!text.trim()) return { reason: 'empty_message' }
      return { match: { type: 'any_message' } }
  }
}

function runScope(steps: SimStep[], state: ConvState): Outcome {
  for (const step of steps) {
    const at = () => new Date(state.clock)

    if (step.step_type === 'wait') {
      const amount = Number(step.step_config.amount ?? 0)
      const unit = String(step.step_config.unit ?? 'hours')
      state.clock += waitMs({ amount, unit: unit as 'minutes' | 'hours' | 'days' })
      state.stepStates[step.cid] = 'ran'
      state.events.push({ kind: 'wait', cid: step.cid, amount, unit, resumeAt: at() })
      continue
    }

    if (step.step_type === 'condition') {
      const { result, trace } = evaluateCondition(step.step_config, state)
      state.stepStates[step.cid] = 'ran'
      state.events.push({ kind: 'condition', cid: step.cid, result, trace, at: at() })
      const branch = result ? step.branches?.yes : step.branches?.no
      const outcome = runScope(branch ?? [], state)
      if (outcome !== 'completed') return outcome
      continue
    }

    const res = runAction(step, state)
    if ('failure' in res) {
      state.stepStates[step.cid] = 'failed'
      state.events.push({
        kind: 'failed',
        cid: step.cid,
        step_type: step.step_type,
        failure: res.failure,
        at: at(),
      })
      return 'failed'
    }

    const isFreeForm =
      res.action.type === 'send_message' || res.action.type === 'send_interactive'
    state.stepStates[step.cid] = 'ran'
    state.events.push({
      kind: 'action',
      cid: step.cid,
      step_type: step.step_type,
      action: res.action,
      outsideWindow:
        isFreeForm &&
        state.lastInboundAt !== null &&
        state.clock - state.lastInboundAt > CUSTOMER_SERVICE_WINDOW_MS,
      at: at(),
    })

    if (res.action.type === 'send_interactive' && res.action.waitForReply) {
      // The next inbound MESSAGE answers the menu. Anything else (or
      // nothing yet) leaves the run parked.
      const next = state.queue[0]
      if (!next || next.kind !== 'message') {
        state.stepStates[step.cid] = 'waiting'
        state.awaiting = { cid: step.cid, payload: res.action.payload }
        state.events.push({ kind: 'awaiting_reply', cid: step.cid, at: at() })
        return 'suspended'
      }
      state.queue.shift()
      const replyAt = turnTime(state, next)
      state.lastInboundAt = replyAt
      // resumeAwaitingReply overwrites both fields, so a typed reply never
      // inherits a stale tap id from the message that started the run.
      state.context = {
        ...state.context,
        message_text: next.text,
        interactive_reply_id: next.reply_id || undefined,
      }
      state.events.push({
        kind: 'inbound',
        role: 'reply',
        text: next.text,
        reply_id: next.reply_id || undefined,
        at: new Date(replyAt),
      })
    }
  }
  return 'completed'
}

function str(v: unknown): string {
  return typeof v === 'string' ? v : v == null ? '' : String(v)
}

function runAction(
  step: SimStep,
  state: ConvState,
): { action: SimAction } | { failure: SimFailure } {
  const cfg = step.step_config
  switch (step.step_type) {
    case 'send_message': {
      const raw = str(cfg.text)
      const text = interpolate(raw, state.context)
      if (!text.trim()) return { failure: { code: 'empty_text' } }
      return { action: { type: 'send_message', text, unsupported: unsupportedPlaceholders(raw) } }
    }
    case 'send_buttons':
    case 'send_list': {
      const check = validateInteractivePayload(cfg)
      if (!check.ok) return { failure: { code: 'invalid_interactive', message: check.error } }
      return {
        action: {
          type: 'send_interactive',
          payload: cfg as unknown as InteractiveMessagePayload,
          waitForReply: cfg.wait_for_reply === true,
        },
      }
    }
    case 'send_template': {
      const name = str(cfg.template_name)
      if (!name) return { failure: { code: 'needs_template' } }
      return { action: { type: 'send_template', template_name: name, language: str(cfg.language) } }
    }
    case 'add_tag': {
      const tagId = str(cfg.tag_id)
      if (!tagId) return { failure: { code: 'needs_tag' } }
      const alreadyPresent = state.contact.tag_ids.includes(tagId)
      if (!alreadyPresent) state.contact.tag_ids.push(tagId)
      return { action: { type: 'add_tag', tag_id: tagId, alreadyPresent } }
    }
    case 'remove_tag': {
      const tagId = str(cfg.tag_id)
      if (!tagId) return { failure: { code: 'needs_tag' } }
      const wasPresent = state.contact.tag_ids.includes(tagId)
      state.contact.tag_ids = state.contact.tag_ids.filter((t) => t !== tagId)
      return { action: { type: 'remove_tag', tag_id: tagId, wasPresent } }
    }
    case 'assign_conversation': {
      const mode = cfg.mode === 'specific' ? 'specific' : 'round_robin'
      const agentId = str(cfg.agent_id)
      return {
        action: {
          type: 'assign_conversation',
          mode,
          agent_id: mode === 'specific' ? agentId || undefined : undefined,
        },
      }
    }
    case 'update_contact_field': {
      const field = str(cfg.field)
      const raw = str(cfg.value)
      const value = interpolate(raw, state.context)
      const builtIn = field === 'name' || field === 'email' || field === 'company'
      const writable = builtIn || (field.startsWith('custom:') && field.length > 'custom:'.length)
      if (builtIn) state.contact = { ...state.contact, [field]: value }
      return {
        action: {
          type: 'update_contact_field',
          field,
          value,
          writable,
          unsupported: unsupportedPlaceholders(raw),
        },
      }
    }
    case 'create_deal': {
      const pipelineId = str(cfg.pipeline_id)
      const stageId = str(cfg.stage_id)
      if (!pipelineId || !stageId) return { failure: { code: 'needs_pipeline_stage' } }
      return {
        action: {
          type: 'create_deal',
          pipeline_id: pipelineId,
          stage_id: stageId,
          title: interpolate(str(cfg.title), state.context),
          value: Number(cfg.value ?? 0) || 0,
        },
      }
    }
    case 'send_webhook': {
      const url = str(cfg.url)
      if (!url) return { failure: { code: 'needs_url' } }
      const tmpl = str(cfg.body_template)
      const body = tmpl ? interpolate(tmpl, state.context) : JSON.stringify(state.context)
      return { action: { type: 'send_webhook', url, body } }
    }
    case 'close_conversation':
      return { action: { type: 'close_conversation' } }
    default:
      return { action: { type: 'close_conversation' } }
  }
}

function evaluateCondition(
  cfg: Record<string, unknown>,
  state: ConvState,
): { result: boolean; trace: ConditionTrace } {
  const operand = str(cfg.operand)
  switch (cfg.subject) {
    case 'tag_presence': {
      const has = !!operand && state.contact.tag_ids.includes(operand)
      return { result: has, trace: { subject: 'tag_presence', tag_id: operand, has } }
    }
    case 'contact_field': {
      const expected = str(cfg.value)
      const contact = state.contact as unknown as Record<string, unknown>
      const known = ['name', 'phone', 'email', 'company'].includes(operand)
      const raw = known ? contact[operand] : undefined
      // The engine reads the DB column; an empty test field stands in for NULL.
      const actual = raw == null || raw === '' ? null : String(raw)
      const result = !!operand && !!expected.trim() && actual !== null && actual === expected
      return { result, trace: { subject: 'contact_field', field: operand, expected, actual } }
    }
    case 'message_content': {
      const needle = str(cfg.value).trim().toLowerCase()
      const text = str(state.context.message_text)
      const result = !!needle && text.toLowerCase().includes(needle)
      return { result, trace: { subject: 'message_content', needle: str(cfg.value).trim(), text } }
    }
    case 'time_of_day': {
      const now = new Date(state.clock)
      const zone = typeof cfg.timezone === 'string' ? cfg.timezone : LEGACY_CONDITION_TIMEZONE
      const validZone = isValidTimeZone(zone)
      const [from, to] = operand.split('-')
      const mins = validZone ? minutesInTimeZone(now, zone) : 0
      const localTime = `${String(Math.floor(mins / 60)).padStart(2, '0')}:${String(mins % 60).padStart(2, '0')}`
      return {
        result: isWithinTimeWindow(operand, now, zone),
        trace: {
          subject: 'time_of_day',
          window: operand,
          timezone: zone,
          localTime,
          validWindow: !!from && !!to && validZone,
        },
      }
    }
    case 'no_reply': {
      // The customer "replied" if a scripted message is timed after the
      // run started and no later than now (the end of any Wait). A message
      // with no time set comes after the run, as in a live chat.
      const replied = state.queue.some((turn) => {
        if (turn.kind !== 'message' || turn.offsetMs === undefined) return false
        const sentAt = state.start + turn.offsetMs
        return sentAt > state.runStart && sentAt <= state.clock
      })
      return { result: !replied, trace: { subject: 'no_reply', replied } }
    }
    default:
      return { result: false, trace: { subject: 'unknown' } }
  }
}
