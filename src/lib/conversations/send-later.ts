// "Send later" timing rules (migration 066). WhatsApp only allows
// free-form messages within 24 hours of the customer's last message,
// so a message can be scheduled at most 24 hours ahead.

export const SEND_LATER_MIN_MS = 60 * 1000;
export const SEND_LATER_MAX_MS = 24 * 60 * 60 * 1000;

export const SEND_LATER_PRESETS = ['1h', '3h', '8h', '24h'] as const;
export type SendLaterPreset = (typeof SEND_LATER_PRESETS)[number];

const PRESET_HOURS: Record<SendLaterPreset, number> = { '1h': 1, '3h': 3, '8h': 8, '24h': 24 };

/** When a preset sends, to the minute. "24h" is just under the cap. */
export function sendLaterPresetAt(preset: SendLaterPreset, now: Date = new Date()): Date {
  const at = new Date(now.getTime() + PRESET_HOURS[preset] * 60 * 60 * 1000);
  at.setSeconds(0, 0);
  return at;
}

export type SendLaterProblem = 'invalid' | 'past' | 'tooFar';

/** Why this time can't be used, or null when it's fine. */
export function validateSendLaterAt(at: Date, now: Date = new Date()): SendLaterProblem | null {
  if (Number.isNaN(at.getTime())) return 'invalid';
  if (at.getTime() <= now.getTime() + SEND_LATER_MIN_MS) return 'past';
  if (at.getTime() > now.getTime() + SEND_LATER_MAX_MS) return 'tooFar';
  return null;
}
