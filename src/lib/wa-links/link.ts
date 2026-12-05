// ============================================================
// Trackable WhatsApp links / QR codes (migration 065). Pure helpers,
// shared by the dashboard, the public /w/<code> redirect and the
// webhook, so they are unit-tested directly.
//
// How tracking works: /w/<code> counts the click and opens WhatsApp
// with the link's message, nothing added. When a new chat's first
// message matches a link's message, the chat is credited to the link.
// Older links shared a "(ref: <code>)" tag; that is still read.
// ============================================================

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
export const LINK_CODE_LENGTH = 7;

/** Random short code without look-alike characters (0/O, 1/l/I). */
export function generateLinkCode(random: (n: number) => Uint8Array = defaultRandom): string {
  const bytes = random(LINK_CODE_LENGTH);
  let code = '';
  for (let i = 0; i < LINK_CODE_LENGTH; i++) {
    code += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  }
  return code;
}

function defaultRandom(n: number): Uint8Array {
  const out = new Uint8Array(n);
  globalThis.crypto.getRandomValues(out);
  return out;
}

export function isValidLinkCode(code: string): boolean {
  return /^[A-Za-z0-9]{4,16}$/.test(code);
}

/** Digits only, with country code; null when it can't be a phone number. */
export function normalizeLinkPhone(raw: string): string | null {
  const digits = (raw || '').replace(/\D/g, '');
  return digits.length >= 7 && digits.length <= 15 ? digits : null;
}

/** The message the customer sees pre-filled: just the link's message. */
export function buildLinkMessage(message: string): string {
  return (message || '').trim();
}

/** Text compared loosely: case, spacing and line breaks ignored. */
export function normalizeLinkText(text: string | null | undefined): string {
  return (text ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
}

/** The link whose message the customer sent unchanged, if any. */
export function matchLinkByMessage<T extends { message: string }>(
  links: T[],
  text: string | null | undefined,
): T | null {
  const sent = normalizeLinkText(text);
  if (!sent) return null;
  return links.find((l) => normalizeLinkText(l.message) === sent) ?? null;
}

/** The ref code in a customer's message (older links), if it has one. */
export function extractLinkRef(text: string | null | undefined): string | null {
  const match = /\(ref:\s*([A-Za-z0-9]{4,16})\)/i.exec(text ?? '');
  return match ? match[1] : null;
}

/** https://wa.me link that opens a chat with a pre-filled message. */
export function waMeUrl(phone: string, text: string): string {
  const base = `https://wa.me/${phone}`;
  return text ? `${base}?text=${encodeURIComponent(text)}` : base;
}

/** The short link we share: https://<site>/w/<code>. */
export function shortLinkUrl(origin: string, code: string): string {
  return `${origin.replace(/\/+$/, '')}/w/${code}`;
}

/** Share of clicks that turned into chats, as a whole percent. */
export function conversionRate(clicks: number, chats: number): number | null {
  if (!clicks) return null;
  return Math.min(100, Math.round((chats / clicks) * 100));
}
