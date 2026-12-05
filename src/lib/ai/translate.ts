/** Language names for the translate prompt, from an app locale code. */
const NAMES: Record<string, string> = {
  en: 'English',
  es: 'Spanish',
  pt: 'Portuguese',
  ko: 'Korean',
  hi: 'Hindi',
  te: 'Telugu',
  ta: 'Tamil',
  fr: 'French',
  de: 'German',
  ar: 'Arabic',
}

export function languageName(code: string): string {
  const base = (code || 'en').toLowerCase().split(/[-_]/)[0]
  return NAMES[base] ?? 'English'
}
