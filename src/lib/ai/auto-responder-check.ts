import { triggerMatches } from '@/lib/automations/matching'
import { isWithinTimeWindow } from '@/lib/automations/time-of-day'

// ------------------------------------------------------------
// Will an automation answer this inbound message right away?
//
// The AI auto-reply stands down when a message-level automation is
// going to reply, so the customer is not texted twice. It used to stand
// down whenever ANY active "new message" / "keyword" automation existed,
// which silently switched the bot off for good as soon as someone turned
// on, say, a Follow-up Reminder (it waits 23 hours before sending
// anything). Now only an automation that actually answers THIS message
// now counts:
//   - its trigger matches the message (keywords are checked), and
//   - it sends something before its first Wait / wait-for-reply.
// Time-of-day conditions are evaluated against the current time, so an
// out-of-office reply only blocks the bot out of hours.
// ------------------------------------------------------------

export interface ResponderAutomation {
  id: string
  trigger_type: string
  trigger_config: Record<string, unknown> | null
}

export interface ResponderStep {
  id?: string
  automation_id: string
  step_type: string
  step_config: Record<string, unknown> | null
  parent_step_id: string | null
  branch: 'yes' | 'no' | null
  position: number
}

const SEND_STEPS = new Set(['send_message', 'send_buttons', 'send_list', 'send_template'])

type Walk = 'sends' | 'paused' | 'none'

export function automationRepliesNow(
  automations: ResponderAutomation[],
  steps: ResponderStep[],
  messageText: string | undefined,
  now: Date = new Date(),
): boolean {
  return automations.some((a) => {
    if (
      a.trigger_type === 'keyword_match' &&
      messageText !== undefined &&
      !triggerMatches(
        { trigger_type: a.trigger_type, trigger_config: a.trigger_config ?? {} },
        { message_text: messageText },
      )
    ) {
      return false
    }
    const own = steps.filter((s) => s.automation_id === a.id)
    return walk(own, null, null, now) === 'sends'
  })
}

function walk(
  steps: ResponderStep[],
  parentId: string | null,
  branch: 'yes' | 'no' | null,
  now: Date,
): Walk {
  const scope = steps
    .filter((s) =>
      parentId === null
        ? s.parent_step_id === null
        : s.parent_step_id === parentId && (s.branch ?? 'yes') === branch,
    )
    .sort((a, b) => a.position - b.position)

  for (const s of scope) {
    const cfg = s.step_config ?? {}
    if (s.step_type === 'wait') return 'paused'
    if (SEND_STEPS.has(s.step_type)) return 'sends'
    if (s.step_type === 'condition' && s.id) {
      let yes: Walk
      let no: Walk
      if (cfg.subject === 'time_of_day') {
        // Known right now: only the branch that will run matters.
        const inWindow = isWithinTimeWindow(
          String(cfg.operand ?? ''),
          now,
          typeof cfg.timezone === 'string' ? cfg.timezone : undefined,
        )
        const taken = walk(steps, s.id, inWindow ? 'yes' : 'no', now)
        yes = taken
        no = taken
      } else {
        // Can't know which side runs: either one sending counts.
        yes = walk(steps, s.id, 'yes', now)
        no = walk(steps, s.id, 'no', now)
      }
      if (yes === 'sends' || no === 'sends') return 'sends'
      if (yes === 'paused' && no === 'paused') return 'paused'
    }
  }
  return 'none'
}
