/**
 * WhatsApp text formatting, so the inbox shows messages the way the
 * customer sees them: *bold*, _italic_, ~strikethrough~ and ```monospace```.
 *
 * Like WhatsApp, a marker only counts at a word edge (so snake_case,
 * 2*3*4 and links with underscores stay as they are), the text inside
 * can't start or end with a space, and it never crosses a line break
 * (except monospace).
 */

export interface FormatToken {
  text: string
  bold?: boolean
  italic?: boolean
  strike?: boolean
  mono?: boolean
}

type Style = Omit<FormatToken, 'text'>

/** What may sit right before an opening marker or after a closing one. */
const EDGE = `[\\s.,;:!?'"()\\[\\]{}<>\\-]`

const PATTERN = new RegExp(
  `(^|${EDGE})` +
    '(?:' +
    '```([\\s\\S]+?)```' + // 2: monospace
    '|\\*([^\\s*](?:[^*\\n]*?[^\\s*])?)\\*' + // 3: bold
    '|_([^\\s_](?:[^_\\n]*?[^\\s_])?)_' + // 4: italic
    '|~([^\\s~](?:[^~\\n]*?[^\\s~])?)~' + // 5: strikethrough
    ')' +
    `(?=$|${EDGE})`,
)

export function parseWhatsAppFormatting(text: string, style: Style = {}): FormatToken[] {
  const out: FormatToken[] = []
  let rest = text
  while (rest) {
    const m = PATTERN.exec(rest)
    if (!m) break
    const start = m.index + m[1].length
    if (start > 0) push(out, { ...style, text: rest.slice(0, start) })
    if (m[2] !== undefined) {
      push(out, { ...style, mono: true, text: m[2] })
    } else {
      const inner = m[3] ?? m[4] ?? m[5] ?? ''
      const add: Style = m[3] !== undefined ? { bold: true } : m[4] !== undefined ? { italic: true } : { strike: true }
      for (const token of parseWhatsAppFormatting(inner, { ...style, ...add })) push(out, token)
    }
    rest = rest.slice(m.index + m[0].length)
  }
  if (rest) push(out, { ...style, text: rest })
  return out
}

/** Join neighbours with the same style, so the output stays small. */
function push(out: FormatToken[], token: FormatToken) {
  const last = out[out.length - 1]
  if (
    last &&
    !!last.bold === !!token.bold &&
    !!last.italic === !!token.italic &&
    !!last.strike === !!token.strike &&
    !!last.mono === !!token.mono
  ) {
    last.text += token.text
  } else {
    out.push({ ...token })
  }
}
