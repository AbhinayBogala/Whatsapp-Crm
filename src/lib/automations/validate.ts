import type { AutomationTriggerType } from '@/types'
import { validateInteractivePayload } from '@/lib/whatsapp/interactive'
import { getT } from '@/lib/i18n/translate'
import { isValidTimeZone } from './time-of-day'

const t = getT('Validation.automations')

// ------------------------------------------------------------
// Pre-flight config validation for automations about to be activated.
//
// Activating a broken automation (e.g. an add_tag step with tag_id="")
// used to succeed silently — every trigger then produced a failed log
// row with a cryptic "add_tag needs contact + tag_id" message, and
// users often didn't notice until reviewing logs. This module lets
// the API refuse activation with a useful 400 response instead.
//
// The rules here mirror the runtime checks in engine.ts's runStep;
// they're the same invariants, enforced one step earlier so failures
// surface at save time.
// ------------------------------------------------------------

export interface ValidationIssue {
  /** Dot-path for the UI to highlight; stable enough to build a table. */
  path: string
  message: string
}

interface StepLike {
  step_type: string
  step_config: Record<string, unknown>
  branches?: { yes?: StepLike[]; no?: StepLike[] }
}

/** WhatsApp's customer service window: normal messages only inside it. */
const SERVICE_WINDOW_MS = 24 * 60 * 60 * 1000

/** Triggers that fire on a brand-new chat ("welcome" automations). */
const WELCOME_TRIGGERS = new Set(['first_inbound_message', 'new_contact_created'])

/**
 * What the walk knows about everything that ran before a step, on the
 * path from the trigger down to it.
 */
interface PathState {
  /** Total Wait time since the customer last wrote (as far as we know). */
  waitedMs: number
  /** Any Wait or wait-for-reply so far, i.e. time passes before this step. */
  paused: boolean
}

export function validateStepsForActivation(
  steps: StepLike[],
  triggerType?: AutomationTriggerType | string,
): ValidationIssue[] {
  const issues: ValidationIssue[] = []
  if (!Array.isArray(steps) || steps.length === 0) {
    issues.push({
      path: 'steps',
      message: t('needsStep'),
    })
    return issues
  }
  walk(steps, '', issues, { waitedMs: 0, paused: false }, triggerType)
  return issues
}

function walk(
  steps: StepLike[],
  prefix: string,
  issues: ValidationIssue[],
  start: PathState,
  triggerType: string | undefined,
): PathState {
  let state = { ...start }
  steps.forEach((s, i) => {
    const path = `${prefix}steps[${i}]`
    validateOne(s, path, issues)
    const c = s.step_config ?? {}

    // A normal message after a day of waiting lands outside WhatsApp's
    // 24-hour window and Meta rejects it. Only a template can go then.
    if (
      (s.step_type === 'send_message' ||
        s.step_type === 'send_buttons' ||
        s.step_type === 'send_list') &&
      state.waitedMs >= SERVICE_WINDOW_MS
    ) {
      issues.push({ path, message: t('outsideServiceWindow') })
    }

    // Closing a brand-new chat straight after greeting it hides the
    // customer's first message from the team's inbox.
    if (
      s.step_type === 'close_conversation' &&
      !state.paused &&
      triggerType !== undefined &&
      WELCOME_TRIGGERS.has(triggerType)
    ) {
      issues.push({ path, message: t('closeClosesNewChat') })
    }

    if (s.step_type === 'wait') {
      const ms = waitMs(c.amount, c.unit)
      state = { waitedMs: state.waitedMs + ms, paused: true }
    } else if (
      (s.step_type === 'send_buttons' || s.step_type === 'send_list') &&
      c.wait_for_reply === true
    ) {
      // The run only carries on once the customer replies, which opens a
      // fresh 24-hour window.
      state = { waitedMs: 0, paused: true }
    } else if (s.step_type === 'condition' && s.branches) {
      const yes = walk(s.branches.yes ?? [], `${path}.yes.`, issues, state, triggerType)
      const no = walk(s.branches.no ?? [], `${path}.no.`, issues, state, triggerType)
      // After the condition either branch may have run: assume the worse.
      state = {
        waitedMs: Math.max(yes.waitedMs, no.waitedMs),
        paused: yes.paused && no.paused,
      }
    }
  })
  return state
}

function waitMs(amount: unknown, unit: unknown): number {
  const n = typeof amount === 'number' && Number.isFinite(amount) ? amount : 0
  const per = unit === 'days' ? 86_400_000 : unit === 'hours' ? 3_600_000 : 60_000
  return Math.max(0, n * per)
}

function validateOne(step: StepLike, path: string, issues: ValidationIssue[]): void {
  const c = step.step_config ?? {}
  switch (step.step_type) {
    case 'send_message':
      if (!nonEmpty(c.text)) {
        issues.push({ path: `${path}.text`, message: t('messageTextRequired') })
      }
      break
    case 'send_buttons':
    case 'send_list': {
      // The whole step_config IS the interactive payload; validate it
      // against Meta's limits (same check the engine runs before send).
      const result = validateInteractivePayload(c)
      if (!result.ok) {
        issues.push({ path: `${path}.interactive`, message: result.error })
      }
      break
    }
    case 'send_template':
      if (!nonEmpty(c.template_name)) {
        issues.push({ path: `${path}.template_name`, message: t('templateNameRequired') })
      }
      break
    case 'add_tag':
    case 'remove_tag':
      if (!nonEmpty(c.tag_id)) {
        issues.push({ path: `${path}.tag_id`, message: t('tagRequired') })
      }
      break
    case 'assign_conversation':
      if (c.mode === 'specific' && !nonEmpty(c.agent_id)) {
        issues.push({
          path: `${path}.agent_id`,
          message: t('agentRequired'),
        })
      }
      break
    case 'update_contact_field':
      if (!nonEmpty(c.field)) {
        issues.push({ path: `${path}.field`, message: t('fieldNameRequired') })
      }
      if (c.value === undefined || c.value === null || c.value === '') {
        issues.push({ path: `${path}.value`, message: t('fieldValueRequired') })
      }
      break
    case 'create_deal':
      if (!nonEmpty(c.pipeline_id)) {
        issues.push({ path: `${path}.pipeline_id`, message: t('pipelineRequired') })
      }
      if (!nonEmpty(c.stage_id)) {
        issues.push({ path: `${path}.stage_id`, message: t('stageRequired') })
      }
      if (!nonEmpty(c.title)) {
        issues.push({ path: `${path}.title`, message: t('titleRequired') })
      }
      break
    case 'wait':
      if (typeof c.amount !== 'number' || !Number.isFinite(c.amount) || c.amount <= 0) {
        issues.push({ path: `${path}.amount`, message: t('waitAmountInvalid') })
      }
      if (!['minutes', 'hours', 'days'].includes(String(c.unit))) {
        issues.push({
          path: `${path}.unit`,
          message: t('waitUnitInvalid'),
        })
      }
      break
    case 'condition':
      if (!nonEmpty(c.subject)) {
        issues.push({ path: `${path}.subject`, message: t('conditionSubjectRequired') })
      }
      if (
        c.subject !== 'message_content' &&
        c.subject !== 'no_reply' &&
        !nonEmpty(c.operand)
      ) {
        issues.push({ path: `${path}.operand`, message: t('conditionOperandRequired') })
      }
      if (
        (c.subject === 'message_content' || c.subject === 'contact_field') &&
        !nonEmpty(c.value)
      ) {
        issues.push({ path: `${path}.value`, message: t('conditionValueRequired') })
      }
      if (c.subject === 'time_of_day' && c.timezone !== undefined && !isValidTimeZone(c.timezone)) {
        issues.push({ path: `${path}.timezone`, message: t('conditionTimezoneInvalid') })
      }
      break
    case 'send_webhook':
      if (!nonEmpty(c.url)) {
        issues.push({ path: `${path}.url`, message: t('webhookUrlRequired') })
        break
      }
      try {
        const u = new URL(String(c.url))
        if (u.protocol !== 'http:' && u.protocol !== 'https:') {
          issues.push({
            path: `${path}.url`,
            message: t('webhookUrlScheme'),
          })
        }
      } catch {
        issues.push({ path: `${path}.url`, message: t('webhookUrlInvalid') })
      }
      break
    case 'close_conversation':
      // No config required.
      break
    default:
      issues.push({ path, message: t('unknownStepType', { type: step.step_type }) })
  }
}

export function validateTriggerForActivation(
  triggerType: AutomationTriggerType | string,
  triggerConfig: unknown,
): ValidationIssue[] {
  const issues: ValidationIssue[] = []
  const cfg = (triggerConfig ?? {}) as Record<string, unknown>

  if (triggerType === 'keyword_match') {
    const k = cfg.keywords
    if (!Array.isArray(k) || k.length === 0) {
      issues.push({ path: 'trigger.keywords', message: t('keywordRequired') })
    } else if (k.some((v) => typeof v !== 'string' || v.trim() === '')) {
      issues.push({ path: 'trigger.keywords', message: t('keywordsEmpty') })
    }
    // A missing match_type defaults to "contains" at runtime (see
    // automations/engine.ts and flows/engine.ts, which both read
    // `match_type ?? "contains"`), so only an explicit, unrecognised
    // value is invalid here. This keeps activation validation in step
    // with the engine and with the builder's "Contains" default — an
    // automation that shows the default in the UI must not be rejected.
    if (
      cfg.match_type != null &&
      cfg.match_type !== 'exact' &&
      cfg.match_type !== 'contains' &&
      cfg.match_type !== 'word'
    ) {
      issues.push({
        path: 'trigger.match_type',
        message: t('matchTypeInvalid'),
      })
    }
  } else if (triggerType === 'time_based') {
    if (!nonEmpty(cfg.schedule)) {
      issues.push({ path: 'trigger.schedule', message: t('scheduleRequired') })
    }
  } else if (triggerType === 'tag_added') {
    if (!nonEmpty(cfg.tag_id)) {
      issues.push({ path: 'trigger.tag_id', message: t('tagRequired') })
    }
  } else if (triggerType === 'interactive_reply') {
    const ids = cfg.reply_ids
    if (!Array.isArray(ids) || ids.length === 0) {
      issues.push({
        path: 'trigger.reply_ids',
        message: t('replyIdRequired'),
      })
    } else if (ids.some((v) => typeof v !== 'string' || v.trim() === '')) {
      issues.push({
        path: 'trigger.reply_ids',
        message: t('replyIdsEmpty'),
      })
    }
  }

  return issues
}

function nonEmpty(v: unknown): boolean {
  return typeof v === 'string' && v.trim().length > 0
}
