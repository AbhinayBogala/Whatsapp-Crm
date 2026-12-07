/**
 * Billing & usage for the connected WhatsApp account, read from Meta.
 *
 * What Meta lets an app read (and what it doesn't):
 *   - Spend so far this month, by pricing category — `pricing_analytics`
 *     on the WhatsApp Business Account (WABA). Cost is in the account's
 *     own currency and is approximate: Meta's invoice is final.
 *   - Messages sent / delivered — `analytics` on the WABA.
 *   - Per-template sent / delivered / read / clicked / cost —
 *     `/{waba}/template_analytics`. Needs Meta's template insights turned
 *     on for the account once (`is_enabled_for_insights`); 90-day lookback.
 *   - The account and its phone numbers (quality, limits, status).
 *   - Whether a payment method is attached (`primary_funding_id`), but
 *     not which card or bank it is.
 *   - NOT the balance: Meta has no API for it. The page links to Meta's
 *     Billing Hub instead.
 *
 * The Meta calls live here; the pure helpers below them shape the data
 * for the page and are unit-tested.
 */

/** Analytics fields need a newer Graph version than the rest of the app. */
const BILLING_API_VERSION = 'v25.0'
const GRAPH = `https://graph.facebook.com/${BILLING_API_VERSION}`

/** Meta's own billing page, where the balance and payment methods live. */
export const META_BILLING_URL = 'https://business.facebook.com/billing_hub/'

/** template_analytics only reaches this far back. */
export const TEMPLATE_LOOKBACK_DAYS = 90
/** template_analytics takes at most this many template ids per request. */
const TEMPLATE_IDS_PER_REQUEST = 10
/** Never ask Meta about more templates than this in one page load. */
const MAX_TEMPLATES = 100

// ============================================================
// Types
// ============================================================

export interface MonthRange {
  /** "YYYY-MM" */
  month: string
  /** UNIX seconds, start of the month (UTC). */
  start: number
  /** UNIX seconds: end of the month, or now for the current month. */
  end: number
  /** True when the month is the current one (the bill is still running). */
  current: boolean
}

export interface PricingPoint {
  start: number
  end: number
  pricing_category?: string
  pricing_type?: string
  volume?: number
  cost?: number
}

export interface CategorySpend {
  category: string
  /** All messages in this category, free ones included. */
  volume: number
  /** Messages that were charged. */
  paidVolume: number
  cost: number
  /** Average cost of one charged message, or null when none were charged. */
  costPerPaid: number | null
}

export interface DailyPoint {
  /** "YYYY-MM-DD" (UTC) */
  date: string
  cost: number
  volume: number
}

export interface PricingSummary {
  totalCost: number
  totalVolume: number
  paidVolume: number
  freeVolume: number
  /** False when Meta sent volumes but no costs (shared partner credit line). */
  costAvailable: boolean
  byCategory: CategorySpend[]
  daily: DailyPoint[]
}

export interface MessagingSummary {
  sent: number
  delivered: number
  daily: { date: string; sent: number; delivered: number }[]
}

export interface TemplateRef {
  metaTemplateId: string
  name: string
  language: string | null
  category: string | null
}

export interface TemplateUsage {
  templateId: string
  name: string
  language: string | null
  category: string | null
  sent: number
  delivered: number
  read: number
  clicked: number
  amountSpent: number | null
  costPerDelivered: number | null
}

export interface WabaInfo {
  id: string
  name: string | null
  currency: string | null
  timezoneId: string | null
  /** null when Meta didn't say (older field set) — "unknown", not "none". */
  hasPaymentMethod: boolean | null
  accountReviewStatus: string | null
  businessVerificationStatus: string | null
}

export interface PhoneNumberInfo {
  id: string
  displayPhoneNumber: string | null
  verifiedName: string | null
  qualityRating: string | null
  status: string | null
  nameStatus: string | null
  messagingLimit: string | null
  platformType: string | null
}

// ============================================================
// Pure helpers
// ============================================================

const MONTH_RE = /^(\d{4})-(0[1-9]|1[0-2])$/

/**
 * The UTC range of a "YYYY-MM" month, clipped to `now` for the current
 * month. Returns null for a bad value or a month in the future.
 */
export function monthRange(month: string, now: Date = new Date()): MonthRange | null {
  const m = MONTH_RE.exec(month)
  if (!m) return null
  const y = Number(m[1])
  const mo = Number(m[2]) - 1
  const startMs = Date.UTC(y, mo, 1)
  const endMs = Date.UTC(y, mo + 1, 1)
  const nowMs = now.getTime()
  if (startMs > nowMs) return null
  const current = nowMs < endMs
  return {
    month,
    start: Math.floor(startMs / 1000),
    end: Math.floor((current ? nowMs : endMs) / 1000),
    current,
  }
}

/** "YYYY-MM" for `now` (UTC). */
export function currentMonth(now: Date = new Date()): string {
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`
}

/** The last `count` months, newest first, as "YYYY-MM". */
export function recentMonths(count: number, now: Date = new Date()): string[] {
  const out: string[] = []
  for (let i = 0; i < count; i++) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1))
    out.push(currentMonth(d))
  }
  return out
}

function utcDate(seconds: number): string {
  return new Date(seconds * 1000).toISOString().slice(0, 10)
}

function num(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : 0
}

/** Round money to 4 places so float noise never shows. */
function money(v: number): number {
  return Math.round(v * 10000) / 10000
}

/** Meta's categories in the order a business thinks about them. */
const CATEGORY_ORDER = [
  'MARKETING',
  'MARKETING_LITE',
  'MARKETING_LITE_DYNAMIC',
  'UTILITY',
  'AUTHENTICATION',
  'AUTHENTICATION_INTERNATIONAL',
  'SERVICE',
  'AI_BOT',
  'REFERRAL_CONVERSION',
]

/**
 * Add up pricing_analytics points (dimensions PRICING_CATEGORY and
 * PRICING_TYPE, granularity DAILY) into totals, per-category spend and
 * a day-by-day series covering the whole range.
 */
export function summarizePricing(points: PricingPoint[], range?: MonthRange): PricingSummary {
  const byCat = new Map<string, CategorySpend>()
  const byDay = new Map<string, DailyPoint>()
  let totalCost = 0
  let totalVolume = 0
  let paidVolume = 0
  let costAvailable = false

  for (const p of points) {
    const volume = num(p.volume)
    const cost = num(p.cost)
    if (typeof p.cost === 'number') costAvailable = true
    const paid = (p.pricing_type ?? 'REGULAR') === 'REGULAR'
    const category = (p.pricing_category ?? 'OTHER').toUpperCase()

    totalCost += cost
    totalVolume += volume
    if (paid) paidVolume += volume

    const c = byCat.get(category) ?? {
      category,
      volume: 0,
      paidVolume: 0,
      cost: 0,
      costPerPaid: null,
    }
    c.volume += volume
    if (paid) c.paidVolume += volume
    c.cost += cost
    byCat.set(category, c)

    const date = utcDate(num(p.start))
    const d = byDay.get(date) ?? { date, cost: 0, volume: 0 }
    d.cost += cost
    d.volume += volume
    byDay.set(date, d)
  }

  // Every day of the range gets a bar, even a quiet one.
  if (range) {
    for (let s = range.start; s < range.end; s += 86400) {
      const date = utcDate(s)
      if (!byDay.has(date)) byDay.set(date, { date, cost: 0, volume: 0 })
    }
  }

  const rank = (c: string) => {
    const i = CATEGORY_ORDER.indexOf(c)
    return i === -1 ? CATEGORY_ORDER.length : i
  }
  const byCategory = [...byCat.values()]
    .map((c) => ({
      ...c,
      cost: money(c.cost),
      costPerPaid: c.paidVolume > 0 && costAvailable ? money(c.cost / c.paidVolume) : null,
    }))
    .sort((a, b) => b.cost - a.cost || rank(a.category) - rank(b.category))

  const daily = [...byDay.values()]
    .map((d) => ({ ...d, cost: money(d.cost) }))
    .sort((a, b) => a.date.localeCompare(b.date))

  return {
    totalCost: money(totalCost),
    totalVolume,
    paidVolume,
    freeVolume: totalVolume - paidVolume,
    costAvailable,
    byCategory,
    daily,
  }
}

/** Add up messaging `analytics` data points (granularity DAY). */
export function summarizeMessaging(
  points: { start?: number; sent?: number; delivered?: number }[],
): MessagingSummary {
  const byDay = new Map<string, { date: string; sent: number; delivered: number }>()
  let sent = 0
  let delivered = 0
  for (const p of points) {
    const s = num(p.sent)
    const d = num(p.delivered)
    sent += s
    delivered += d
    const date = utcDate(num(p.start))
    const row = byDay.get(date) ?? { date, sent: 0, delivered: 0 }
    row.sent += s
    row.delivered += d
    byDay.set(date, row)
  }
  return {
    sent,
    delivered,
    daily: [...byDay.values()].sort((a, b) => a.date.localeCompare(b.date)),
  }
}

interface TemplatePoint {
  template_id?: string
  sent?: number
  delivered?: number
  read?: number
  clicked?: { count?: number }[]
  cost?: { type?: string; value?: number }[]
}

/**
 * Add up template_analytics points into one row per template, joined
 * with the local template names. Busiest templates first.
 */
export function summarizeTemplates(points: TemplatePoint[], refs: TemplateRef[]): TemplateUsage[] {
  const byId = new Map<string, TemplateUsage>()
  const refById = new Map(refs.map((r) => [r.metaTemplateId, r]))
  for (const p of points) {
    const id = p.template_id
    if (!id) continue
    const ref = refById.get(id)
    const row = byId.get(id) ?? {
      templateId: id,
      name: ref?.name ?? id,
      language: ref?.language ?? null,
      category: ref?.category ?? null,
      sent: 0,
      delivered: 0,
      read: 0,
      clicked: 0,
      amountSpent: null,
      costPerDelivered: null,
    }
    row.sent += num(p.sent)
    row.delivered += num(p.delivered)
    row.read += num(p.read)
    for (const c of p.clicked ?? []) row.clicked += num(c.count)
    for (const c of p.cost ?? []) {
      if (c.type === 'amount_spent' && typeof c.value === 'number') {
        row.amountSpent = (row.amountSpent ?? 0) + c.value
      }
    }
    byId.set(id, row)
  }
  return [...byId.values()]
    .map((r) => ({
      ...r,
      amountSpent: r.amountSpent === null ? null : money(r.amountSpent),
      // Worked out over the whole month rather than averaging Meta's
      // per-day figures, so quiet days don't skew it.
      costPerDelivered:
        r.amountSpent !== null && r.delivered > 0 ? money(r.amountSpent / r.delivered) : null,
    }))
    .sort((a, b) => b.sent - a.sent || (b.amountSpent ?? 0) - (a.amountSpent ?? 0))
}

/** Split a list into chunks of `size`. */
export function chunk<T>(list: T[], size: number): T[][] {
  const out: T[][] = []
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size))
  return out
}

// ============================================================
// Meta calls
// ============================================================

export class BillingFetchError extends Error {
  readonly code: number | null
  constructor(message: string, code: number | null) {
    super(message)
    this.name = 'BillingFetchError'
    this.code = code
  }
}

async function graphGet<T>(url: string, accessToken: string): Promise<T> {
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${accessToken}` },
    cache: 'no-store',
  })
  const body = (await res.json().catch(() => null)) as
    | (T & { error?: { message?: string; code?: number } })
    | null
  if (!res.ok || !body || body.error) {
    throw new BillingFetchError(
      body?.error?.message ?? `Meta API error: ${res.status}`,
      typeof body?.error?.code === 'number' ? body.error.code : null,
    )
  }
  return body
}

export async function fetchWabaInfo(wabaId: string, accessToken: string): Promise<WabaInfo> {
  type Raw = {
    id: string
    name?: string
    currency?: string
    timezone_id?: string
    primary_funding_id?: string
    account_review_status?: string
    business_verification_status?: string
  }
  // The basics first; each extra field on its own, because Meta rejects
  // the whole request when one field isn't available to this token.
  const raw = await graphGet<Raw>(
    `${GRAPH}/${wabaId}?fields=id,name,currency,timezone_id`,
    accessToken,
  )
  const extra = <K extends keyof Raw>(field: K) =>
    graphGet<Raw>(`${GRAPH}/${wabaId}?fields=${field}`, accessToken).then(
      (r) => ({ ok: true as const, value: r[field] }),
      () => ({ ok: false as const, value: undefined }),
    )
  const [funding, review, verification] = await Promise.all([
    extra('primary_funding_id'),
    extra('account_review_status'),
    extra('business_verification_status'),
  ])
  return {
    id: raw.id,
    name: raw.name ?? null,
    currency: raw.currency ?? null,
    timezoneId: raw.timezone_id ?? null,
    // A failed read is "unknown"; a read without the field means none.
    hasPaymentMethod: funding.ok ? !!funding.value : null,
    accountReviewStatus: (review.value as string | undefined) ?? null,
    businessVerificationStatus: (verification.value as string | undefined) ?? null,
  }
}

export async function fetchPhoneNumbers(
  wabaId: string,
  accessToken: string,
): Promise<PhoneNumberInfo[]> {
  type Raw = {
    id: string
    display_phone_number?: string
    verified_name?: string
    quality_rating?: string
    status?: string
    name_status?: string
    platform_type?: string
    messaging_limit_tier?: string
    whatsapp_business_manager_messaging_limit?: string
  }
  let rows: Raw[]
  try {
    rows = (
      await graphGet<{ data?: Raw[] }>(
        `${GRAPH}/${wabaId}/phone_numbers?fields=id,display_phone_number,verified_name,quality_rating,status,name_status,platform_type,messaging_limit_tier&limit=100`,
        accessToken,
      )
    ).data ?? []
  } catch {
    rows = (
      await graphGet<{ data?: Raw[] }>(
        `${GRAPH}/${wabaId}/phone_numbers?fields=id,display_phone_number,verified_name,quality_rating&limit=100`,
        accessToken,
      )
    ).data ?? []
  }
  // The newer limit field, per number; a miss just leaves the old one.
  const limits = await Promise.all(
    rows.map((r) =>
      graphGet<{ whatsapp_business_manager_messaging_limit?: string }>(
        `${GRAPH}/${r.id}?fields=whatsapp_business_manager_messaging_limit`,
        accessToken,
      ).catch(() => null),
    ),
  )
  return rows.map((r, i) => ({
    id: r.id,
    displayPhoneNumber: r.display_phone_number ?? null,
    verifiedName: r.verified_name ?? null,
    qualityRating: r.quality_rating ?? null,
    status: r.status ?? null,
    nameStatus: r.name_status ?? null,
    messagingLimit:
      limits[i]?.whatsapp_business_manager_messaging_limit ?? r.messaging_limit_tier ?? null,
    platformType: r.platform_type ?? null,
  }))
}

export async function fetchPricingPoints(
  wabaId: string,
  accessToken: string,
  range: MonthRange,
): Promise<PricingPoint[]> {
  type Page = { data?: { data_points?: PricingPoint[] }[]; paging?: { next?: string } }
  const field =
    `pricing_analytics.start(${range.start}).end(${range.end})` +
    `.granularity(DAILY).dimensions(PRICING_CATEGORY,PRICING_TYPE)`
  const first = await graphGet<{ pricing_analytics?: Page }>(
    `${GRAPH}/${wabaId}?fields=${encodeURIComponent(field)}`,
    accessToken,
  )
  const points: PricingPoint[] = []
  let page: Page | undefined = first.pricing_analytics
  for (let i = 0; page && i < 10; i++) {
    for (const d of page.data ?? []) points.push(...(d.data_points ?? []))
    const next: string | undefined = page.paging?.next
    page = next ? await graphGet<Page>(next, accessToken) : undefined
  }
  return points
}

export async function fetchMessagingPoints(
  wabaId: string,
  accessToken: string,
  range: MonthRange,
): Promise<{ start?: number; sent?: number; delivered?: number }[]> {
  const field = `analytics.start(${range.start}).end(${range.end}).granularity(DAY)`
  const body = await graphGet<{
    analytics?: { data_points?: { start?: number; sent?: number; delivered?: number }[] }
  }>(`${GRAPH}/${wabaId}?fields=${encodeURIComponent(field)}`, accessToken)
  return body.analytics?.data_points ?? []
}

export async function fetchTemplatePoints(
  wabaId: string,
  accessToken: string,
  range: MonthRange,
  refs: TemplateRef[],
): Promise<TemplatePoint[]> {
  const ids = refs.slice(0, MAX_TEMPLATES).map((r) => r.metaTemplateId)
  // Template insights only reach back 90 days.
  const floor = Math.floor(Date.now() / 1000) - TEMPLATE_LOOKBACK_DAYS * 86400 + 3600
  const start = Math.max(range.start, floor)
  if (ids.length === 0 || start >= range.end) return []
  const metrics = encodeURIComponent(JSON.stringify(['SENT', 'DELIVERED', 'READ', 'CLICKED', 'COST']))
  const batches = await Promise.all(
    chunk(ids, TEMPLATE_IDS_PER_REQUEST).map(async (batch) => {
      const points: TemplatePoint[] = []
      let url: string | undefined =
        `${GRAPH}/${wabaId}/template_analytics?start=${start}&end=${range.end}` +
        `&granularity=DAILY&metric_types=${metrics}` +
        `&template_ids=${encodeURIComponent(JSON.stringify(batch))}&limit=1000`
      for (let i = 0; url && i < 10; i++) {
        const body: {
          data?: { data_points?: TemplatePoint[] }[]
          paging?: { next?: string }
        } = await graphGet(url, accessToken)
        for (const d of body.data ?? []) points.push(...(d.data_points ?? []))
        url = body.paging?.next
      }
      return points
    }),
  )
  return batches.flat()
}

/**
 * Turn on Meta's template insights for the account. Meta notes this
 * can't be turned off again; the page says so before the owner confirms.
 */
export async function enableTemplateInsights(wabaId: string, accessToken: string): Promise<void> {
  const res = await fetch(`${GRAPH}/${wabaId}?is_enabled_for_insights=true`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}` },
  })
  const body = (await res.json().catch(() => null)) as { error?: { message?: string; code?: number } } | null
  if (!res.ok || body?.error) {
    throw new BillingFetchError(
      body?.error?.message ?? `Meta API error: ${res.status}`,
      typeof body?.error?.code === 'number' ? body.error.code : null,
    )
  }
}
