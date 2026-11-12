import type {
  AutomationTriggerConfig,
  AutomationTriggerType,
  InteractiveReplyTriggerConfig,
  KeywordMatchTriggerConfig,
  TagTriggerConfig,
  WaitStepConfig,
} from '@/types'

// ------------------------------------------------------------
// Pure automation semantics shared by the server engine
// (`./engine.ts`) and the builder's live preview (`./simulate.ts`).
//
// Nothing here may touch the database, the network or env vars: the
// preview runs this in the browser. Keeping a single copy is what lets
// the preview promise "this is what the engine will do" — a rule that
// changes here changes in both places at once.
// ------------------------------------------------------------

/** The slice of an inbound event the pure rules look at. */
export interface MatchContext {
  /** Raw message text, for keyword_match + message_content conditions. */
  message_text?: string
  /** Arbitrary variables accumulated during execution. */
  vars?: Record<string, unknown>
  /** The tag id that was added, for tag_added trigger. */
  tag_id?: string
  /** Button / list-row id the customer tapped, for interactive_reply. */
  interactive_reply_id?: string
}

/** Letter, digit or underscore in any script — the "inside a word" test. */
const WORD_CHAR = '[\\p{L}\\p{N}_]'

/**
 * Whole-word keyword test, behind `match_type: 'word'` (issue #409 — a
 * one-letter keyword under `contains` fires on every message containing
 * that letter, e.g. "k" on "thanks").
 *
 * Deliberately NOT `\b`, which is defined against `[A-Za-z0-9_]` and so
 * breaks two cases that matter for WhatsApp traffic:
 *
 *   - A keyword carrying punctuation: `/\bhi!\b/` demands a word character
 *     after the "!", so it never matches "say hi!".
 *   - Any non-Latin script: every character of "안녕" is a non-word
 *     character to `\b`, so `/\b안녕\b/` matches nothing at all.
 *
 * Unicode-aware lookarounds handle both. Note this really is word-based:
 * it won't find "안녕" inside "안녕하세요", because a language that doesn't
 * delimit words with spaces has no word edge there. That's what `contains`
 * is for, and it stays the default.
 *
 * Exported for direct unit testing of the escaping / boundary edges.
 */
export function matchesWholeWord(
  text: string,
  keyword: string,
  caseSensitive = false,
): boolean {
  if (!keyword) return false
  // The keyword is account-supplied free text, so metacharacters have to
  // be literal — otherwise "(" is an unterminated group and RegExp throws.
  const escaped = keyword.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const pattern = new RegExp(
    `(?<!${WORD_CHAR})${escaped}(?!${WORD_CHAR})`,
    caseSensitive ? 'u' : 'iu',
  )
  return pattern.test(text)
}

export interface TriggerLike {
  trigger_type: AutomationTriggerType | string
  trigger_config: AutomationTriggerConfig | Record<string, unknown>
}

export function triggerMatches(automation: TriggerLike, ctx: MatchContext | undefined): boolean {
  if (automation.trigger_type === 'keyword_match') {
    const cfg = automation.trigger_config as KeywordMatchTriggerConfig
    if (!cfg?.keywords || cfg.keywords.length === 0) return false
    const text = (ctx?.message_text ?? '').toString()
    if (!text) return false
    if (cfg.match_type === 'word') {
      return cfg.keywords.some((raw) =>
        matchesWholeWord(text, raw, cfg.case_sensitive),
      )
    }
    const haystack = cfg.case_sensitive ? text : text.toLowerCase()
    return cfg.keywords.some((raw) => {
      const k = cfg.case_sensitive ? raw : raw.toLowerCase()
      return cfg.match_type === 'exact' ? haystack === k : haystack.includes(k)
    })
  }

  // Match on the tapped button / list-row id (exact). Lets multi-step
  // menus be chained: automation A sends buttons, automation B fires on
  // the reply id and sends the next step.
  if (automation.trigger_type === 'interactive_reply') {
    const cfg = automation.trigger_config as InteractiveReplyTriggerConfig
    const replyId = ctx?.interactive_reply_id
    if (!replyId || !Array.isArray(cfg?.reply_ids) || cfg.reply_ids.length === 0) {
      return false
    }
    return cfg.reply_ids.includes(replyId)
  }

  if (automation.trigger_type === 'tag_added') {
    const cfg = automation.trigger_config as TagTriggerConfig
    const tagId = ctx?.tag_id
    return Boolean(tagId && cfg?.tag_id && cfg.tag_id === tagId)
  }

  return true
}

/** Delay a `wait` step schedules, floored at one second. */
export function waitMs(cfg: Pick<WaitStepConfig, 'amount' | 'unit'>): number {
  const unitMs = cfg.unit === 'days' ? 86_400_000 : cfg.unit === 'hours' ? 3_600_000 : 60_000
  return Math.max(1_000, cfg.amount * unitMs)
}

const PLACEHOLDER = /\{\{\s*([\w.]+)\s*\}\}/g

/**
 * Resolve `{{ message.text }}` and `{{ vars.<name> }}` placeholders.
 * Anything else resolves to an empty string — see
 * `unsupportedPlaceholders` for surfacing those to authors.
 */
export function interpolate(s: string, context: MatchContext): string {
  return s.replace(PLACEHOLDER, (_, key) => {
    const [ns, prop] = String(key).split('.')
    if (ns === 'message' && prop === 'text') return String(context.message_text ?? '')
    if (ns === 'vars' && prop) return String(context.vars?.[prop] ?? '')
    return ''
  })
}

/**
 * Placeholders `interpolate` does not understand (e.g. `{{contact.name}}`)
 * and therefore silently blanks. Returned as written, de-duplicated.
 */
export function unsupportedPlaceholders(s: string): string[] {
  const out = new Set<string>()
  for (const m of s.matchAll(PLACEHOLDER)) {
    const [ns, prop] = m[1].split('.')
    const supported = (ns === 'message' && prop === 'text') || (ns === 'vars' && !!prop)
    if (!supported) out.add(m[0])
  }
  return [...out]
}
