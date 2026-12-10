// ------------------------------------------------------------
// Markdown → WhatsApp formatting.
//
// AI models write Markdown (**bold**, ## headings, [text](url)), but
// WhatsApp has its own, smaller syntax: *bold*, _italic_, ~strike~.
// Sent as-is, a customer sees the raw ** symbols. Telling the model in
// its prompt is not reliable, so every AI reply that can reach a
// customer goes through this first.
//
// Code spans and blocks (`x`, ```x```) are left alone: WhatsApp renders
// those the same way Markdown does.
// ------------------------------------------------------------

const CODE = /(```[\s\S]*?```|`[^`\n]*`)/g

export function markdownToWhatsApp(input: string): string {
  if (!input) return input
  // Split out code so its contents are never rewritten. Odd indexes are
  // code; even indexes are prose.
  return input
    .split(CODE)
    .map((part, i) => (i % 2 === 1 ? part : convertProse(part)))
    .join('')
}

function convertProse(text: string): string {
  let s = text

  // Headings: "## Title" → "*Title*" (WhatsApp has no headings).
  s = s.replace(/^[ \t]{0,3}#{1,6}[ \t]+(.+?)[ \t]*#*[ \t]*$/gm, (_, title: string) => {
    const plain = title.replace(/\*\*|__/g, '').replace(/^\*(.*)\*$/, '$1').trim()
    return plain ? `*${plain}*` : ''
  })

  // Bold + italic: ***x*** / ___x___ → *_x_*
  s = s.replace(/\*\*\*(?=\S)([^\n]*?\S)\*\*\*/g, '*_$1_*')
  s = s.replace(/___(?=\S)([^\n]*?\S)___/g, '*_$1_*')

  // Bold: **x** / __x__ → *x*
  s = s.replace(/\*\*(?=\S)([^\n]*?\S)\*\*/g, '*$1*')
  s = s.replace(/__(?=\S)([^\n]*?\S)__/g, '*$1*')

  // Strikethrough: ~~x~~ → ~x~
  s = s.replace(/~~(?=\S)([^\n]*?\S)~~/g, '~$1~')

  // Links: [text](https://…) → "text: https://…" (WhatsApp shows bare
  // URLs as links; the Markdown brackets would show literally).
  s = s.replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, (_, label: string, url: string) =>
    label.trim() === url ? url : `${label}: ${url}`,
  )

  // Horizontal rules render as a literal line of dashes; drop them.
  s = s.replace(/^[ \t]*([-*_])([ \t]*\1){2,}[ \t]*$/gm, '')

  // Any ** left over (unbalanced, or spanning lines) would still show as
  // two asterisks; a single one is far less noisy.
  s = s.replace(/\*\*/g, '*')

  // Collapse the blank lines left behind by removed rules.
  s = s.replace(/\n{3,}/g, '\n\n')

  return s
}
