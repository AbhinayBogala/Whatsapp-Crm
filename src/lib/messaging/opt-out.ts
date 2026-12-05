// ============================================================
// Opt-out keywords (STOP / START).
//
// A customer who replies STOP is marked opted out and is skipped by
// broadcasts. START (or SUBSCRIBE) opts them back in. Only a message
// that is the keyword on its own counts: "please stop calling me" or
// "don't stop" is ordinary conversation and is left alone.
// ============================================================

export type OptKeyword = 'opt_out' | 'opt_in';

const OPT_OUT_KEYWORDS = new Set([
  'STOP',
  'STOPALL',
  'STOP ALL',
  'UNSUBSCRIBE',
  'OPTOUT',
  'OPT OUT',
]);

const OPT_IN_KEYWORDS = new Set([
  'START',
  'UNSTOP',
  'SUBSCRIBE',
  'OPTIN',
  'OPT IN',
]);

export const DEFAULT_OPT_OUT_REPLY =
  "You've been unsubscribed and won't receive promotional messages from us. Reply START to subscribe again.";

export const DEFAULT_OPT_IN_REPLY =
  "You're subscribed again. Reply STOP at any time to unsubscribe.";

/** Upper-case, drop punctuation/emoji, and collapse whitespace and dashes. */
function normalize(text: string): string {
  return text
    .normalize('NFKC')
    .toUpperCase()
    .replace(/[-_]+/g, ' ')
    .replace(/[^\p{L}\p{N} ]+/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Whether an inbound text is an opt-out or opt-in keyword. Returns null
 * for anything else, including longer messages that merely contain one.
 */
export function classifyOptKeyword(text: string | null | undefined): OptKeyword | null {
  if (!text) return null;
  // Cheap guard: keywords are short, so skip normalising long messages.
  if (text.length > 40) return null;
  const word = normalize(text);
  if (OPT_OUT_KEYWORDS.has(word)) return 'opt_out';
  if (OPT_IN_KEYWORDS.has(word)) return 'opt_in';
  return null;
}

/** Whether a contact row is currently opted out. */
export function isOptedOut(contact: { opted_out_at?: string | null } | null | undefined): boolean {
  return Boolean(contact?.opted_out_at);
}
