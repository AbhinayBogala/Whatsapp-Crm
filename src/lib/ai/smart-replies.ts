import { extractJsonObject } from './template-assist'

/** How many tap-to-send suggestions the inbox shows. */
export const SMART_REPLY_COUNT = 3

/** WhatsApp text messages cap at 4096 chars; suggestions stay far shorter. */
export const SMART_REPLY_MAX_LENGTH = 600

/**
 * Extra instruction appended to the normal draft system prompt so the
 * model returns several short alternative replies instead of one.
 */
export function buildSmartRepliesInstruction(): string {
  return [
    `Instead of a single reply, write ${SMART_REPLY_COUNT} different possible next replies the business could send, so the agent can pick one with a tap.`,
    'Make them genuinely different (for example: a direct answer, a helpful follow-up question, and a friendly next step), each short — one to three sentences — and ready to send as-is.',
    'Each must follow every guideline above: same language and writing style as the customer (romanized stays romanized, native script stays native script, English stays English), no invented facts, prices or promises.',
    // A plain numbered list, not JSON: some providers (Groq gpt-oss)
    // fail with "Parsing failed" when asked for JSON here.
    `Answer with exactly ${SMART_REPLY_COUNT} lines and nothing else, each starting with its number, like:\n1. first reply\n2. second reply\n3. third reply\nKeep each reply on its one line.`,
  ].join(' ')
}

function cleanReply(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const text = value
    .replace(/\r/g, '')
    .replace(/^\s*(?:\d+[.)]|[-*•])\s+/, '')
    .replace(/^["'“”]+|["'“”]+$/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  if (!text) return null
  return text.length > SMART_REPLY_MAX_LENGTH
    ? text.slice(0, SMART_REPLY_MAX_LENGTH).trimEnd()
    : text
}

/**
 * Read the model's answer into up to {@link SMART_REPLY_COUNT} distinct
 * replies. Accepts the asked-for JSON, and falls back to a numbered or
 * bulleted list when the model ignored the format.
 */
export function parseSmartReplies(raw: string): string[] {
  const out: string[] = []
  const add = (value: unknown) => {
    const reply = cleanReply(value)
    if (!reply) return
    if (out.some((r) => r.toLowerCase() === reply.toLowerCase())) return
    if (out.length < SMART_REPLY_COUNT) out.push(reply)
  }

  const json = extractJsonObject(raw)
  const list = json && Array.isArray(json.replies) ? json.replies : null
  if (list) {
    list.forEach(add)
    return out
  }

  const text = raw.replace(/<think>[\s\S]*?<\/think>/gi, '').replace(/```\w*/g, '')
  const items = text.split('\n').filter((line) => /^\s*(?:\d+[.)]|[-*•])\s+\S/.test(line))
  items.forEach(add)
  if (out.length === 0) add(text)
  return out
}
