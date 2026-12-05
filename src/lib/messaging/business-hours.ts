// ============================================================
// Business hours + away message.
//
// Each weekday has an on/off switch and an open/close time ("HH:MM",
// 24-hour) in the account's time zone. A close time earlier than the
// open time means the shift runs past midnight (e.g. 20:00–02:00).
// ============================================================

export const WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
export type Weekday = (typeof WEEKDAYS)[number];

export interface DayHours {
  enabled: boolean;
  open: string;
  close: string;
}

export type WeeklyHours = Record<Weekday, DayHours>;

/** Hours between two away messages in the same conversation. */
export const AWAY_MESSAGE_COOLDOWN_HOURS = 12;

export const AWAY_MESSAGE_MAX_LENGTH = 1024;

export const DEFAULT_AWAY_MESSAGE =
  "Thanks for your message! We're closed right now, but we'll get back to you as soon as we're open.";

export const DEFAULT_WEEKLY_HOURS: WeeklyHours = {
  mon: { enabled: true, open: '09:00', close: '18:00' },
  tue: { enabled: true, open: '09:00', close: '18:00' },
  wed: { enabled: true, open: '09:00', close: '18:00' },
  thu: { enabled: true, open: '09:00', close: '18:00' },
  fri: { enabled: true, open: '09:00', close: '18:00' },
  sat: { enabled: false, open: '10:00', close: '14:00' },
  sun: { enabled: false, open: '10:00', close: '14:00' },
};

const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function isValidTime(value: unknown): value is string {
  return typeof value === 'string' && TIME_RE.test(value);
}

function toMinutes(time: string): number {
  const [h, m] = time.split(':').map(Number);
  return h * 60 + m;
}

/**
 * Read a stored schedule defensively: anything missing or malformed
 * falls back to the default for that day, so a bad row never throws in
 * the webhook.
 */
export function parseWeeklyHours(raw: unknown): WeeklyHours {
  const out = { ...DEFAULT_WEEKLY_HOURS };
  if (!raw || typeof raw !== 'object') return out;
  const obj = raw as Record<string, unknown>;
  for (const day of WEEKDAYS) {
    const d = obj[day] as Partial<DayHours> | undefined;
    if (!d || typeof d !== 'object') continue;
    out[day] = {
      enabled: typeof d.enabled === 'boolean' ? d.enabled : DEFAULT_WEEKLY_HOURS[day].enabled,
      open: isValidTime(d.open) ? d.open : DEFAULT_WEEKLY_HOURS[day].open,
      close: isValidTime(d.close) ? d.close : DEFAULT_WEEKLY_HOURS[day].close,
    };
  }
  return out;
}

/** Whether `tz` is an IANA time zone this runtime understands. */
export function isValidTimeZone(tz: unknown): tz is string {
  if (typeof tz !== 'string' || !tz) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

const WEEKDAY_BY_SHORT: Record<string, Weekday> = {
  Mon: 'mon',
  Tue: 'tue',
  Wed: 'wed',
  Thu: 'thu',
  Fri: 'fri',
  Sat: 'sat',
  Sun: 'sun',
};

/** Weekday and minutes-since-midnight of `now` in time zone `tz`. */
export function localDayAndMinutes(
  now: Date,
  tz: string,
): { day: Weekday; minutes: number } {
  const zone = isValidTimeZone(tz) ? tz : 'UTC';
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  const day = WEEKDAY_BY_SHORT[get('weekday')] ?? 'mon';
  const minutes = Number(get('hour')) * 60 + Number(get('minute'));
  return { day, minutes };
}

function previousDay(day: Weekday): Weekday {
  const i = WEEKDAYS.indexOf(day);
  return WEEKDAYS[(i + WEEKDAYS.length - 1) % WEEKDAYS.length];
}

/**
 * Whether the business is open at `now`.
 *
 * A same-day shift (open < close) covers [open, close). An overnight
 * shift (close <= open) covers [open, midnight) on its own day and
 * [midnight, close) on the next morning. open == close means the whole
 * day.
 */
export function isWithinBusinessHours(
  hours: WeeklyHours,
  tz: string,
  now: Date = new Date(),
): boolean {
  const { day, minutes } = localDayAndMinutes(now, tz);

  const today = hours[day];
  if (today.enabled) {
    const open = toMinutes(today.open);
    const close = toMinutes(today.close);
    if (open === close) return true;
    if (open < close && minutes >= open && minutes < close) return true;
    if (close < open && minutes >= open) return true;
  }

  // The tail of yesterday's overnight shift.
  const yesterday = hours[previousDay(day)];
  if (yesterday.enabled) {
    const open = toMinutes(yesterday.open);
    const close = toMinutes(yesterday.close);
    if (close < open && minutes < close) return true;
  }

  return false;
}

/** Whether enough time has passed since the last away message. */
export function awayMessageCooldownOver(
  lastSentAt: string | null | undefined,
  now: Date = new Date(),
): boolean {
  if (!lastSentAt) return true;
  const last = new Date(lastSentAt).getTime();
  if (Number.isNaN(last)) return true;
  return now.getTime() - last >= AWAY_MESSAGE_COOLDOWN_HOURS * 60 * 60 * 1000;
}
