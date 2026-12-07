/**
 * AI help for writing WhatsApp message templates: draft a template for
 * a chosen category from a rough message, and analyse a template's
 * chances of Meta approval.
 *
 * The model is asked for strict JSON. Everything it returns is checked
 * and clamped here against Meta's limits (TEMPLATE_LIMITS) before it
 * reaches the form, so a careless answer can never produce a template
 * the submit route would reject for length, button counts or variable
 * numbering.
 */
import type { TemplateButton } from '@/types'
import {
  TEMPLATE_LIMITS,
  extractVariableIndices,
} from '@/lib/whatsapp/template-validators'

export type DraftCategory = 'Marketing' | 'Utility'

export const DRAFT_CATEGORIES: readonly DraftCategory[] = ['Marketing', 'Utility']

/** Longest rough message accepted from the user. */
export const IDEA_MAX_LENGTH = 2000

export interface TemplateDraft {
  name: string
  header_text: string
  body_text: string
  body_samples: string[]
  footer_text: string
  buttons: TemplateButton[]
  /** Utility only: promotional points left out of the message. */
  removed_points: string[]
  /** Utility only: nothing transactional was left, so Meta will class it Marketing. */
  not_utility: boolean
  /** Fix requests only: what the AI changed. */
  fix_summary: string
}

export interface TemplateForAnalysis {
  category: string
  language: string
  header_format: string
  header_text: string
  body_text: string
  body_samples: string[]
  footer_text: string
  buttons: TemplateButton[]
}

export type AnalysisVerdict = 'likely_approved' | 'needs_changes' | 'likely_rejected'
export type IssueSeverity = 'high' | 'medium' | 'low'

export interface AnalysisIssue {
  severity: IssueSeverity
  text: string
}

export interface TemplateAnalysis {
  score: number
  verdict: AnalysisVerdict
  suggested_category: 'Marketing' | 'Utility' | 'Authentication'
  category_ok: boolean
  summary: string
  issues: AnalysisIssue[]
  suggestions: string[]
}

// ─── Prompts ───────────────────────────────────────────────────────

const CATEGORY_RULES: Record<DraftCategory, string> = {
  Marketing: [
    'Category MARKETING. Rewrite the message so it is attractive, persuasive and professional:',
    '- Open with a warm, engaging line, present every point as a benefit for the customer, and end with a clear call to action.',
    '- Polished, confident, friendly, exciting tone. Use 3–6 emojis that match the content (e.g. 🎉 🔥 ✨ 🛍️ 🎁 🚚 ⏰ 👉).',
    '- If the message is a plain notice (an order or account update), keep every detail of it and present it in an engaging, brand-friendly way.',
    '- Buttons: QUICK_REPLY labels that invite action (e.g. "Shop Now", "View Offer", "Know More"). A COPY_CODE button only when the message gives a coupon code.',
  ].join('\n'),
  Utility: [
    'Category UTILITY. Produce a template Meta will APPROVE AS UTILITY. Meta\'s definition: a message about a specific transaction, account or request the customer already has with the business, with NO promotional content. Meta automatically re-classes any template containing an offer as Marketing.',
    '- Keep every informational point: order / booking / payment / delivery / account details, dates, amounts, timings, addresses, instructions, how to contact or reply, next steps.',
    '- LEAVE OUT promotional points completely: discounts, % off, offers, coupons, sales, free delivery/gifts, new collections or product launches pitched to buy, "shop now", upsell and cross-sell. Do not restate them in neutral words: remove them. List each point you left out, in short plain words, in "removed_points".',
    '- Anchor the message to the customer\'s own transaction or account using variables for its specifics (order or booking id, amount, date, tracking id), as the message allows. Do not invent a transaction that the message does not mention.',
    '- If, after removing the promotional points, nothing about an existing transaction, account or request remains (the message was purely an advertisement or announcement), set "not_utility": true and still return the best neutral informational version you can.',
    '- Courteous, professional, reassuring tone, like a well-designed bank, airline or courier notice. No hype words, no pressure, no exclamation marks.',
    '- Use 2–5 helpful emojis that label information (e.g. ✅ 📦 🚚 📅 ⏰ 💳 🧾 📍 📞 ℹ️), never excitement emojis like 🔥 🎉 🛍️.',
    '- header_text: a short factual label such as "Order Update", "Payment Received", "Appointment Reminder", "Account Update". Never "promotion", "offer", "sale", "discount" or "collection".',
    '- footer_text: neutral, e.g. "Reply HELP for support", or "".',
    '- Buttons: functional labels only, e.g. "Track Order", "View Details", "Contact Support", "Confirm", "Reschedule". Never "Shop Now", "Buy", "Place Order" or "View Offer". No COPY_CODE buttons.',
  ].join('\n'),
}

const SHARED_RULES = [
  'WhatsApp / Meta template rules you MUST follow:',
  `- body_text: at most ${TEMPLATE_LIMITS.bodyMaxLength} characters. Variables are written {{1}}, {{2}}, … numbered from 1 with no gaps, in order of first appearance.`,
  '- A variable must not be the very first or very last thing in the body, and two variables must never be next to each other.',
  '- Keep the number of variables proportionate: at most one variable per ~3 words of fixed text, and no more than 5 in total.',
  '- body_samples: one realistic example value for each variable, in order (e.g. a real-looking name, "ORD-10234", "12 Dec 2026").',
  `- header_text: optional, plain text, at most ${TEMPLATE_LIMITS.headerTextMaxLength} characters, no variables, no emojis, no line breaks. Use "" for none.`,
  `- footer_text: optional, at most ${TEMPLATE_LIMITS.footerMaxLength} characters, no variables. Use "" for none.`,
  `- buttons: 0–3 buttons. Each button text at most ${TEMPLATE_LIMITS.buttonTextMaxLength} characters, short, title case, unique, no emojis, no variables.`,
  '  Types: {"type":"QUICK_REPLY","text":"…"}; {"type":"URL","text":"…","url":"https://…"}; {"type":"PHONE_NUMBER","text":"…","phone_number":"+91…"}; {"type":"COPY_CODE","text":"Copy code","example":"CODE"}.',
  '  Only add a URL button if the user gave the actual web address, and only add a PHONE_NUMBER button if the user gave the actual phone number with country code. NEVER invent a link or number; use QUICK_REPLY buttons instead.',
  '- name: a template name of lowercase letters, digits and underscores only, at most 40 characters, describing the purpose (e.g. "order_shipped_update").',
  '- LAYOUT (important — never return one long paragraph): write the body in separate blocks with ONE blank line ("\\n\\n") between them:',
  '  1) a greeting line with the customer name;',
  '  2) one or two short lines saying the main message;',
  '  3) the key details, each on its OWN line starting with a fitting emoji (e.g. "📦 Order: {{2}}", "🎁 25% off on jackets and sweaters", "📅 Valid till 20 December"), lines separated by a single "\\n";',
  '  4) a closing line with the next step or call to action.',
  '  Use WhatsApp *bold* for the most important words (an amount, a date, the offer), at most 3 times. Never more than one blank line in a row.',
].join('\n')

function languageInstruction(language: string): string {
  const code = language.trim() || 'en_US'
  return `Write every text (header, body, footer, button labels, samples) in the language with code "${code}".`
}

/** System prompt for writing or converting a template. */
export function buildTemplateDraftPrompt(category: DraftCategory, language: string): string {
  return [
    'You are an expert copywriter for WhatsApp Business message templates that pass Meta review.',
    'The user gives you a rough message, an idea, or an existing template, and a category. Your job is to REWORD it for that category, not to summarise it:',
    '- Keep ALL of the user\'s content: every fact, point, detail, number, date, name, link and instruction must still be in your version, with the same meaning (the only exception: what the UTILITY rules below tell you to leave out).',
    '- Do NOT shorten it, drop sentences, merge away details or add new claims. Your version should be about as long as the original, or longer if that makes it clearer.',
    '- Change the wording, tone, order and formatting so it is attractive, professional and fits the category.',
    '- Fix spelling and grammar. Never invent prices, dates, links, phone numbers or offers that are not in the message: use a variable for a specific detail the message only implies.',
    '',
    CATEGORY_RULES[category],
    '',
    SHARED_RULES,
    '',
    languageInstruction(language),
    '',
    'Reply with ONLY a JSON object, no markdown fences, no commentary, exactly this shape:',
    '{"name":"…","header_text":"…","body_text":"…","body_samples":["…"],"footer_text":"…","buttons":[{"type":"QUICK_REPLY","text":"…"}],"removed_points":[],"not_utility":false}',
  ].join('\n')
}

/**
 * System prompt for fixing a template Meta refused. The draft rules
 * still apply; the job is the smallest change that clears Meta's error.
 */
export function buildTemplateFixPrompt(category: DraftCategory, language: string): string {
  return [
    'You fix WhatsApp Business message templates that Meta refused to accept.',
    'You get the template exactly as submitted and Meta\'s error. Return a corrected template that removes the cause of that error.',
    '- Change only what is needed to fix the error (and any other clear breach of the rules below). Keep the content, meaning, tone, layout and emojis otherwise as they are.',
    '- Common causes: too many variables for the amount of text (add fixed words around variables or merge details into fewer variables), a variable at the start or end of the body, two variables next to each other, variables not numbered {{1}}, {{2}}… in order, missing or unrealistic sample values, more than one blank line in a row, emojis or line breaks in the header, a header or footer with a variable, a button label over 25 characters or repeated, a URL button without a valid https link, promotional content in a Utility template, a template name already used (then suggest a new name).',
    '',
    CATEGORY_RULES[category],
    '',
    SHARED_RULES,
    '',
    languageInstruction(language),
    '',
    'Reply with ONLY a JSON object, no markdown fences, no commentary, exactly this shape ("fix_summary" says in one short sentence what you changed):',
    '{"name":"…","header_text":"…","body_text":"…","body_samples":["…"],"footer_text":"…","buttons":[{"type":"QUICK_REPLY","text":"…"}],"removed_points":[],"not_utility":false,"fix_summary":"…"}',
  ].join('\n')
}

/** The user turn for a fix request: the template as submitted plus Meta's error. */
export function buildFixUserMessage(tpl: TemplateForAnalysis & { name: string }, metaError: string): string {
  return [
    `Meta's error: ${metaError.slice(0, 1000)}`,
    '',
    `Template name: ${tpl.name}`,
    buildAnalyseUserMessage(tpl),
  ].join('\n')
}

/** System prompt for analysing a template. */
export function buildTemplateAnalysePrompt(uiLanguage: string): string {
  return [
    'You are a reviewer of WhatsApp Business message templates and know Meta\'s template guidelines and category definitions well.',
    'Assess the template the user gives you: how likely Meta is to approve it, whether the chosen category is right, and what to change.',
    'Category definitions: UTILITY = about a specific existing transaction, order, account or request, with no promotional content. MARKETING = anything promotional, or anything that does not qualify as utility or authentication. AUTHENTICATION = one-time passcodes only.',
    'Common rejection causes to check: wrong category (promotional words in a Utility template), variables at the start or end of the body, adjacent variables, too many variables for the amount of text, missing or unrealistic samples, vague content, spelling or grammar mistakes, threatening or abusive tone, requests for sensitive data (card numbers, passwords, full ID numbers), misleading claims, URL shorteners, and button labels that do not match what the button does.',
    '',
    `Write "summary", every issue "text" and every suggestion in the language with code "${uiLanguage || 'en'}". Keep each one to one or two short sentences.`,
    '',
    'Reply with ONLY a JSON object, no markdown fences, no commentary, exactly this shape:',
    '{"score":0-100,"verdict":"likely_approved"|"needs_changes"|"likely_rejected","suggested_category":"Marketing"|"Utility"|"Authentication","category_ok":true|false,"summary":"…","issues":[{"severity":"high"|"medium"|"low","text":"…"}],"suggestions":["…"]}',
  ].join('\n')
}

/** The user turn for a draft request. */
export function buildDraftUserMessage(args: {
  idea: string
  currentBody?: string
  /** The body the AI wrote last time: a click again asks for a fresh version. */
  previousDraft?: string
  businessName?: string
}): string {
  const parts: string[] = []
  const idea = args.idea.trim().slice(0, IDEA_MAX_LENGTH)
  const current = (args.currentBody ?? '').trim().slice(0, TEMPLATE_LIMITS.bodyMaxLength)
  const previous = (args.previousDraft ?? '').trim().slice(0, TEMPLATE_LIMITS.bodyMaxLength)
  if (idea) parts.push(`My message / idea:\n${idea}`)
  if (current && current !== idea && current !== previous) {
    parts.push(
      idea
        ? `Current template body (rewrite it using my message above):\n${current}`
        : `Convert this existing template body:\n${current}`,
    )
  }
  if (previous) {
    parts.push(
      `You already wrote this version:\n${previous}\n\nWrite a NEW, clearly different version: different opening, wording and sentence order (keep the same facts and category rules). Also give different button labels and header where it makes sense.`,
    )
  }
  if (args.businessName?.trim()) parts.push(`Business name: ${args.businessName.trim().slice(0, 100)}`)
  return parts.join('\n\n')
}

/** A follow-up turn after a draft broke a rule, so the model fixes it. */
export function buildDraftRetryMessage(problem: 'unreadable' | 'promotional', words: string[] = []): string {
  return problem === 'unreadable'
    ? 'Your answer was not valid JSON. Reply again with ONLY the JSON object in the exact shape asked, with line breaks inside strings written as \\n.'
    : `This is a UTILITY template but it still contains promotional content (${words.join(', ')}). Remove those promotional points completely (do not reword them), keep every informational point, and add what you removed to "removed_points". Reply with ONLY the JSON object.`
}

/** The user turn for an analysis request. */
export function buildAnalyseUserMessage(tpl: TemplateForAnalysis): string {
  const lines = [
    `Category chosen: ${tpl.category}`,
    `Language: ${tpl.language}`,
    `Header (${tpl.header_format}): ${tpl.header_format === 'text' ? tpl.header_text || '(empty)' : tpl.header_format === 'none' ? '(none)' : '(media)'}`,
    `Body:\n${tpl.body_text}`,
  ]
  if (tpl.body_samples.length > 0) {
    lines.push(
      `Body samples: ${tpl.body_samples.map((s, i) => `{{${i + 1}}} = "${s}"`).join(', ')}`,
    )
  }
  lines.push(`Footer: ${tpl.footer_text || '(none)'}`)
  if (tpl.buttons.length > 0) {
    lines.push(
      `Buttons: ${tpl.buttons
        .map((b) => {
          if (b.type === 'URL') return `[URL "${b.text}" → ${b.url}]`
          if (b.type === 'PHONE_NUMBER') return `[PHONE "${b.text}" → ${b.phone_number}]`
          if (b.type === 'COPY_CODE') return `[COPY_CODE "${b.text}" code ${b.example}]`
          return `[QUICK_REPLY "${b.text}"]`
        })
        .join(' ')}`,
    )
  } else {
    lines.push('Buttons: (none)')
  }
  return lines.join('\n')
}

// ─── Parsing ───────────────────────────────────────────────────────

/**
 * Repair the JSON mistakes models make most: raw line breaks and tabs
 * inside string values (a template body often has line breaks), smart
 * quotes around keys, and trailing commas.
 */
export function repairJsonText(json: string): string {
  let out = ''
  let inString = false
  let escaped = false
  for (const ch of json) {
    if (inString) {
      if (escaped) {
        escaped = false
        out += ch
      } else if (ch === '\\') {
        escaped = true
        out += ch
      } else if (ch === '"') {
        inString = false
        out += ch
      } else if (ch === '\n') out += '\\n'
      else if (ch === '\r') continue
      else if (ch === '\t') out += '\\t'
      else out += ch
    } else {
      if (ch === '"') inString = true
      out += ch
    }
  }
  return out.replace(/,\s*([}\]])/g, '$1')
}

/** Pull the first JSON object out of a model answer (tolerates fences/prose). */
export function extractJsonObject(raw: string): Record<string, unknown> | null {
  const text = raw
    .trim()
    // Some models think out loud first.
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/```(?:json)?/gi, '')
    .replace(/[“”]/g, '"')
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start === -1 || end <= start) return null
  const slice = text.slice(start, end + 1)
  for (const candidate of [slice, repairJsonText(slice)]) {
    try {
      const parsed: unknown = JSON.parse(candidate)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>
      }
    } catch {
      // try the repaired text next
    }
  }
  return null
}

/** Promotional wording that makes Meta re-class a Utility template as Marketing. */
const PROMO_PATTERN =
  /\b(offers?|discounts?|sale|deals?|% ?off|off on|coupon|promo(?:tion)?|shop(?:ping)? now|buy now|order now|limited time|hurry|exclusive|best price|free (?:gifts?|delivery|shipping)|cashback|new (?:arrivals?|collection|launch)|don'?t miss|grab|save (?:big|up to|\d))\b|\d+ ?%/gi

/** Promotional words found in a text (lower-cased, unique). */
export function findPromoWords(text: string): string[] {
  return [...new Set((text.match(PROMO_PATTERN) ?? []).map((w) => w.toLowerCase().trim()))]
}

/** Offer wording still in a Utility draft's header, body, footer or buttons. */
export function utilityOfferWords(d: TemplateDraft): string[] {
  return findPromoWords(
    [d.header_text, d.body_text, d.footer_text, ...d.buttons.map((b) => b.text)].join(' '),
  )
}

const EMOJI_PATTERN = /[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}\u{FE0F}\u{200D}]/gu

/** Utility keeps its emojis and layout, but no "!!!" sales pressure. */
function calmText(s: string): string {
  return s.replace(/!{2,}/g, '!').replace(/[ \t]{2,}/g, ' ').trim()
}

/** Meta does not allow emojis in a text header. */
function stripEmojis(s: string): string {
  return s.replace(EMOJI_PATTERN, '').replace(/\s{2,}/g, ' ').trim()
}

function str(v: unknown): string {
  return typeof v === 'string' ? v : typeof v === 'number' ? String(v) : ''
}

function oneLine(s: string): string {
  return s.replace(/\s+/g, ' ').trim()
}

/** Cut at a word boundary so a clamp never leaves half a word. */
function clamp(s: string, max: number): string {
  if (s.length <= max) return s
  const cut = s.slice(0, max)
  const space = cut.lastIndexOf(' ')
  return (space > max * 0.6 ? cut.slice(0, space) : cut).trim()
}

function stripVariables(s: string): string {
  return s.replace(/\{\{\s*[^}]*\}\}/g, '').replace(/\s{2,}/g, ' ').trim()
}

/** A Meta-valid template name from whatever the model suggested. */
export function toTemplateName(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40)
    .replace(/_+$/g, '')
}

/**
 * Renumber body variables to {{1}}…{{n}} in order of first appearance
 * (also turning named `{{name}}` variables into numbers) and reorder the
 * samples to match. Meta requires contiguous positional variables.
 */
export function normalizeBodyVariables(
  body: string,
  samples: string[],
): { body: string; samples: string[] } {
  const order = new Map<string, number>()
  const out = body.replace(/\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g, (_m, key: string) => {
    if (!order.has(key)) order.set(key, order.size + 1)
    return `{{${order.get(key)}}}`
  })
  const nextSamples: string[] = []
  let i = 0
  for (const key of order.keys()) {
    // Positional keys point at their own sample; named ones take the
    // samples in the order they were given.
    const byIndex = /^\d+$/.test(key) ? samples[Number(key) - 1] : undefined
    nextSamples.push(oneLine(str(byIndex ?? samples[i] ?? '')))
    i++
  }
  return { body: out, samples: nextSamples }
}

/**
 * Meta rejects a body that starts or ends with a variable, or has two
 * variables side by side. Repair those cheaply rather than fail.
 */
export function repairVariablePlacement(body: string): string {
  let out = body.trim()
  // Adjacent variables: "{{1}} {{2}}" → "{{1}} - {{2}}"
  out = out.replace(/(\{\{\d+\}\})(\s*)(?=\{\{\d+\}\})/g, '$1 - ')
  if (/^\{\{\d+\}\}/.test(out)) out = `Hi ${out}`
  // Ending on a variable followed by punctuation is accepted by Meta;
  // ending on the bare variable is not.
  if (/\{\{\d+\}\}$/.test(out)) out = `${out}.`
  return out
}

function parseButtons(v: unknown, category: DraftCategory): TemplateButton[] {
  if (!Array.isArray(v)) return []
  const out: TemplateButton[] = []
  const seen = new Set<string>()
  let url = 0
  let phone = 0
  let code = 0
  for (const item of v) {
    if (!item || typeof item !== 'object') continue
    const b = item as Record<string, unknown>
    const type = str(b.type).toUpperCase()
    const text = clamp(oneLine(stripVariables(str(b.text))), TEMPLATE_LIMITS.buttonTextMaxLength)
    if (!text || seen.has(text.toLowerCase())) continue
    if (type === 'URL') {
      const link = str(b.url).trim()
      if (!/^https?:\/\/[^\s]+\.[^\s]+$/i.test(link) || url >= TEMPLATE_LIMITS.maxUrlButtons) continue
      out.push({ type: 'URL', text, url: link })
      url++
    } else if (type === 'PHONE_NUMBER') {
      const num = str(b.phone_number).replace(/[^\d+]/g, '')
      if (!/^\+\d{8,15}$/.test(num) || phone >= TEMPLATE_LIMITS.maxPhoneButtons) continue
      out.push({ type: 'PHONE_NUMBER', text, phone_number: num })
      phone++
    } else if (type === 'COPY_CODE') {
      const example = oneLine(str(b.example)).slice(0, 15)
      if (category !== 'Marketing' || !example || code >= TEMPLATE_LIMITS.maxCopyCodeButtons) continue
      out.push({ type: 'COPY_CODE', text, example })
      code++
    } else if (type === 'QUICK_REPLY') {
      out.push({ type: 'QUICK_REPLY', text })
    } else {
      continue
    }
    seen.add(text.toLowerCase())
    if (out.length >= 3) break
  }
  return out
}

/**
 * Turn a model answer into a draft that satisfies Meta's limits, or
 * null when the answer holds no usable body.
 */
export function parseTemplateDraft(raw: string, category: DraftCategory): TemplateDraft | null {
  const obj = extractJsonObject(raw)
  if (!obj) return null

  // Utility reads as a plain notice: emojis and "!" are what push Meta
  // to re-class it as Marketing.
  const tidy = (v: unknown) => (category === 'Utility' ? calmText(str(v)) : str(v))
  // At most one blank line between blocks: Meta rejects runs of newlines.
  let body = tidy(obj.body_text)
    .replace(/\r\n/g, '\n')
    // Markdown **bold** / __bold__ → WhatsApp *bold*.
    .replace(/\*\*([^*\n]+)\*\*/g, '*$1*')
    .replace(/__([^_\n]+)__/g, '_$1_')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  if (!body) return null
  const rawSamples = Array.isArray(obj.body_samples) ? obj.body_samples.map(str) : []
  const normalized = normalizeBodyVariables(body, rawSamples)
  body = repairVariablePlacement(normalized.body)
  if (body.length > TEMPLATE_LIMITS.bodyMaxLength) {
    body = clamp(body, TEMPLATE_LIMITS.bodyMaxLength)
  }
  // Clamping can drop trailing variables: keep only the samples still used.
  const used = extractVariableIndices(body).length
  const samples = normalized.samples.slice(0, used)
  while (samples.length < used) samples.push('')

  return {
    name: toTemplateName(str(obj.name)),
    header_text: clamp(
      stripEmojis(oneLine(stripVariables(tidy(obj.header_text)))),
      TEMPLATE_LIMITS.headerTextMaxLength,
    ),
    body_text: body,
    body_samples: samples.map((s) => s.slice(0, 200)),
    footer_text: clamp(
      oneLine(stripVariables(tidy(obj.footer_text))),
      TEMPLATE_LIMITS.footerMaxLength,
    ),
    buttons: parseButtons(obj.buttons, category),
    removed_points:
      category === 'Utility' && Array.isArray(obj.removed_points)
        ? obj.removed_points.map(str).map((x) => oneLine(x).slice(0, 120)).filter(Boolean).slice(0, 8)
        : [],
    not_utility: category === 'Utility' && obj.not_utility === true,
    fix_summary: oneLine(str(obj.fix_summary)).slice(0, 300),
  }
}

const VERDICTS: readonly AnalysisVerdict[] = ['likely_approved', 'needs_changes', 'likely_rejected']
const SEVERITIES: readonly IssueSeverity[] = ['high', 'medium', 'low']
const ALL_CATEGORIES = ['Marketing', 'Utility', 'Authentication'] as const

function normCategory(v: unknown): TemplateAnalysis['suggested_category'] | null {
  const s = str(v).toLowerCase()
  return ALL_CATEGORIES.find((c) => c.toLowerCase() === s) ?? null
}

/** Turn a model answer into a well-formed analysis, or null. */
export function parseTemplateAnalysis(
  raw: string,
  chosenCategory: string,
): TemplateAnalysis | null {
  const obj = extractJsonObject(raw)
  if (!obj) return null
  const scoreNum = Number(obj.score)
  const score = Number.isFinite(scoreNum) ? Math.max(0, Math.min(100, Math.round(scoreNum))) : 50
  const verdictRaw = str(obj.verdict).toLowerCase() as AnalysisVerdict
  const verdict: AnalysisVerdict = VERDICTS.includes(verdictRaw)
    ? verdictRaw
    : score >= 75
      ? 'likely_approved'
      : score >= 45
        ? 'needs_changes'
        : 'likely_rejected'
  const chosen = normCategory(chosenCategory) ?? 'Marketing'
  const suggested = normCategory(obj.suggested_category) ?? chosen
  const issues: AnalysisIssue[] = Array.isArray(obj.issues)
    ? obj.issues
        .map((it): AnalysisIssue | null => {
          if (typeof it === 'string') return it.trim() ? { severity: 'medium', text: it.trim() } : null
          if (!it || typeof it !== 'object') return null
          const r = it as Record<string, unknown>
          const text = str(r.text).trim()
          if (!text) return null
          const sev = str(r.severity).toLowerCase() as IssueSeverity
          return { severity: SEVERITIES.includes(sev) ? sev : 'medium', text: text.slice(0, 400) }
        })
        .filter((x): x is AnalysisIssue => x !== null)
        .slice(0, 10)
    : []
  const suggestions = Array.isArray(obj.suggestions)
    ? obj.suggestions.map(str).map((s) => s.trim().slice(0, 400)).filter(Boolean).slice(0, 8)
    : []
  return {
    score,
    verdict,
    suggested_category: suggested,
    // Trust the categories, not a free-floating boolean the model may
    // have got inconsistent with them.
    category_ok: suggested === chosen,
    summary: str(obj.summary).trim().slice(0, 600),
    issues,
    suggestions,
  }
}

// ─── Rule checks (no AI) ───────────────────────────────────────────

export type RuleIssueCode =
  | 'body_empty'
  | 'body_too_long'
  | 'var_not_contiguous'
  | 'var_at_start'
  | 'var_at_end'
  | 'var_adjacent'
  | 'sample_missing'
  | 'too_many_vars'
  | 'button_text_missing'
  | 'button_url_missing'
  | 'button_phone_missing'

/**
 * Checks we can make with certainty, without the model. They are shown
 * alongside the AI's opinion so a hard Meta rule is never missed.
 */
export function ruleCheckTemplate(tpl: TemplateForAnalysis): RuleIssueCode[] {
  const out: RuleIssueCode[] = []
  const body = tpl.body_text.trim()
  if (!body) return ['body_empty']
  if (body.length > TEMPLATE_LIMITS.bodyMaxLength) out.push('body_too_long')
  const idx = extractVariableIndices(body)
  if (idx.some((n, i) => n !== i + 1)) out.push('var_not_contiguous')
  if (/^\{\{\d+\}\}/.test(body)) out.push('var_at_start')
  if (/\{\{\d+\}\}$/.test(body)) out.push('var_at_end')
  if (/\{\{\d+\}\}\s*\{\{\d+\}\}/.test(body)) out.push('var_adjacent')
  if (idx.length > 0 && tpl.body_samples.slice(0, idx.length).filter((s) => s.trim()).length < idx.length) {
    out.push('sample_missing')
  }
  const words = body.replace(/\{\{\d+\}\}/g, ' ').split(/\s+/).filter(Boolean).length
  if (idx.length > 0 && words < idx.length * 3) out.push('too_many_vars')
  for (const b of tpl.buttons) {
    if (!b.text.trim()) out.push('button_text_missing')
    if (b.type === 'URL' && !b.url.trim()) out.push('button_url_missing')
    if (b.type === 'PHONE_NUMBER' && !b.phone_number.trim()) out.push('button_phone_missing')
  }
  return [...new Set(out)]
}
