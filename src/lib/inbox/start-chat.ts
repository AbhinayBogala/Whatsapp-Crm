// ============================================================
// Start a chat from the inbox search box, like WhatsApp: type a number
// that isn't in the list and tap "Chat with +…". No contact form; the
// number is the name until the customer replies with theirs.
// ============================================================

import { isValidE164 } from '@/lib/whatsapp/phone-utils';

/**
 * Country code assumed for a 10-digit number typed without one (DevilX
 * businesses are in India). Anything else must carry its country code,
 * with or without the `+`.
 */
export const DEFAULT_DIAL_CODE = '91';

/**
 * Turn what was typed into the digits Meta wants (country code first), or
 * null when it can't be a phone number.
 *
 *   "+91 94811 16746" → "919481116746"
 *   "9481116746"      → "919481116746"   (10 digits: +91 assumed)
 *   "09481116746"     → "919481116746"   (leading trunk 0 dropped)
 *   "14155551212"     → "14155551212"
 */
export function parseChatNumber(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const compact = raw.trim().replace(/[\s().-]/g, '');
  if (!/^\+?\d+$/.test(compact)) return null;
  const hasPlus = compact.startsWith('+');
  let digits = hasPlus ? compact.slice(1) : compact;
  if (!hasPlus) {
    if (digits.length === 11 && digits.startsWith('0')) digits = digits.slice(1);
    if (digits.length === 10) digits = DEFAULT_DIAL_CODE + digits;
  }
  return isValidE164(digits) ? digits : null;
}

/** "919481116746" → "+91 94811 16746" for Indian numbers, else "+<digits>". */
export function formatChatNumber(digits: string): string {
  if (digits.startsWith('91') && digits.length === 12) {
    return `+91 ${digits.slice(2, 7)} ${digits.slice(7)}`;
  }
  return `+${digits}`;
}

/** Digits only, for matching "+91 94811…" against a stored "9194811…". */
export function phoneSearchDigits(value: string | null | undefined): string {
  return (value ?? '').replace(/\D/g, '');
}
