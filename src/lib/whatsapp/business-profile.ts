/**
 * The WhatsApp profile customers see, and the number's other settings,
 * through Meta's Cloud API:
 *   - business profile: photo, about (bio), description, address,
 *     email, up to 2 websites and the business category
 *     (`/{phone}/whatsapp_business_profile`)
 *   - display name: request a change (Meta reviews it) and read its
 *     status (`/{phone}?new_display_name=`)
 *   - Official Business Account (green tick): status and application
 *     (`/{phone}/official_business_account`)
 *   - ice breakers and commands (`/{phone}/conversational_automation`)
 *   - read receipts: marking a customer's message as read
 *
 * Validation lives here too, so the API refuses bad input with a clear
 * message before Meta does with a vague one.
 */

const GRAPH = 'https://graph.facebook.com/v25.0'

// ============================================================
// Limits (from Meta's business profile reference)
// ============================================================

export const PROFILE_LIMITS = {
  about: 139,
  address: 256,
  description: 512,
  email: 128,
  website: 256,
  websites: 2,
} as const

export const AUTOMATION_LIMITS = {
  prompts: 4,
  promptLength: 80,
  commands: 30,
  commandName: 32,
  commandDescription: 256,
} as const

/** Profile photo: Meta takes JPEG or PNG; WhatsApp shows it square. */
export const PHOTO_TYPES = ['image/jpeg', 'image/png'] as const
export const PHOTO_MAX_BYTES = 5 * 1024 * 1024

/** Meta's business categories (`vertical`). */
export const BUSINESS_CATEGORIES = [
  'ALCOHOL',
  'APPAREL',
  'AUTO',
  'BEAUTY',
  'EDU',
  'ENTERTAIN',
  'EVENT_PLAN',
  'FINANCE',
  'GOVT',
  'GROCERY',
  'HEALTH',
  'HOTEL',
  'NONPROFIT',
  'ONLINE_GAMBLING',
  'OTC_DRUGS',
  'OTHER',
  'PHYSICAL_GAMBLING',
  'PROF_SERVICES',
  'RESTAURANT',
  'RETAIL',
  'TRAVEL',
] as const
export type BusinessCategory = (typeof BUSINESS_CATEGORIES)[number]

// ============================================================
// Types
// ============================================================

export interface BusinessProfile {
  about: string
  address: string
  description: string
  email: string
  websites: string[]
  vertical: string
  profilePictureUrl: string | null
}

export interface DisplayNameInfo {
  verifiedName: string | null
  /** APPROVED, AVAILABLE_WITHOUT_REVIEW, DECLINED, EXPIRED, PENDING_REVIEW, NONE */
  nameStatus: string | null
  /** A requested new name, while Meta reviews it. */
  newDisplayName: string | null
  newNameStatus: string | null
}

export interface OfficialAccountInfo {
  /** PENDING, APPROVED, REJECTED, UNDER_REVIEW, EXPIRED, CANCELLED (or NOT_STARTED) */
  status: string | null
  message: string | null
  /**
   * False when Meta doesn't offer the application endpoint for this
   * number; the page then sends the owner to WhatsApp Manager to apply.
   */
  canApplyHere: boolean
}

/** Where to apply for the green tick when the API can't. */
export const WHATSAPP_MANAGER_URL = 'https://business.facebook.com/wa/manage/phone-numbers/'

export interface Command {
  command_name: string
  command_description: string
}

export interface ConversationalAutomation {
  prompts: string[]
  commands: Command[]
}

export interface OfficialAccountApplication {
  business_website_url: string
  primary_country_of_operation: string
  primary_language?: string
  parent_business_or_brand?: string
  supporting_links?: string[]
  additional_supporting_information?: string
}

// ============================================================
// Validation (pure, unit-tested)
// ============================================================

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export function isHttpUrl(value: string): boolean {
  try {
    const u = new URL(value)
    return u.protocol === 'http:' || u.protocol === 'https:'
  } catch {
    return false
  }
}

export type ProfileInput = Partial<
  Pick<BusinessProfile, 'about' | 'address' | 'description' | 'email' | 'websites' | 'vertical'>
>

/**
 * Check and tidy profile input. Returns the body for Meta, or the first
 * problem as a message key with its values (the API turns it into text).
 */
export function validateProfile(
  input: ProfileInput,
): { ok: true; body: Record<string, unknown> } | { ok: false; error: string; values?: Record<string, number> } {
  const body: Record<string, unknown> = { messaging_product: 'whatsapp' }

  if (input.about !== undefined) {
    const about = input.about.trim()
    if (!about) return { ok: false, error: 'aboutRequired' }
    if (about.length > PROFILE_LIMITS.about) {
      return { ok: false, error: 'aboutTooLong', values: { max: PROFILE_LIMITS.about } }
    }
    body.about = about
  }
  for (const key of ['address', 'description'] as const) {
    const v = input[key]
    if (v === undefined) continue
    const trimmed = v.trim()
    if (trimmed.length > PROFILE_LIMITS[key]) {
      return { ok: false, error: `${key}TooLong`, values: { max: PROFILE_LIMITS[key] } }
    }
    body[key] = trimmed
  }
  if (input.email !== undefined) {
    const email = input.email.trim()
    if (email && !EMAIL_RE.test(email)) return { ok: false, error: 'emailInvalid' }
    if (email.length > PROFILE_LIMITS.email) {
      return { ok: false, error: 'emailTooLong', values: { max: PROFILE_LIMITS.email } }
    }
    body.email = email
  }
  if (input.websites !== undefined) {
    const sites = input.websites.map((w) => w.trim()).filter(Boolean)
    if (sites.length > PROFILE_LIMITS.websites) {
      return { ok: false, error: 'tooManyWebsites', values: { max: PROFILE_LIMITS.websites } }
    }
    for (const s of sites) {
      if (!isHttpUrl(s)) return { ok: false, error: 'websiteInvalid' }
      if (s.length > PROFILE_LIMITS.website) {
        return { ok: false, error: 'websiteTooLong', values: { max: PROFILE_LIMITS.website } }
      }
    }
    body.websites = sites
  }
  if (input.vertical !== undefined) {
    const v = input.vertical.trim().toUpperCase()
    if (v && !(BUSINESS_CATEGORIES as readonly string[]).includes(v)) {
      return { ok: false, error: 'categoryInvalid' }
    }
    body.vertical = v
  }
  return { ok: true, body }
}

/** WhatsApp doesn't allow emoji in ice breakers or commands. */
const EMOJI_RE = /\p{Extended_Pictographic}/u

export function validateAutomation(
  input: ConversationalAutomation,
): { ok: true; value: ConversationalAutomation } | { ok: false; error: string; values?: Record<string, number> } {
  const prompts = input.prompts.map((p) => p.trim()).filter(Boolean)
  if (prompts.length > AUTOMATION_LIMITS.prompts) {
    return { ok: false, error: 'tooManyPrompts', values: { max: AUTOMATION_LIMITS.prompts } }
  }
  for (const p of prompts) {
    if (p.length > AUTOMATION_LIMITS.promptLength) {
      return { ok: false, error: 'promptTooLong', values: { max: AUTOMATION_LIMITS.promptLength } }
    }
    if (EMOJI_RE.test(p)) return { ok: false, error: 'noEmoji' }
  }
  const commands: Command[] = []
  const seen = new Set<string>()
  for (const c of input.commands) {
    const name = c.command_name.trim().replace(/^\//, '')
    const description = c.command_description.trim()
    if (!name && !description) continue
    if (!name || !description) return { ok: false, error: 'commandIncomplete' }
    if (!/^[a-z0-9_]+$/i.test(name)) return { ok: false, error: 'commandNameInvalid' }
    if (name.length > AUTOMATION_LIMITS.commandName) {
      return { ok: false, error: 'commandNameTooLong', values: { max: AUTOMATION_LIMITS.commandName } }
    }
    if (description.length > AUTOMATION_LIMITS.commandDescription) {
      return {
        ok: false,
        error: 'commandDescriptionTooLong',
        values: { max: AUTOMATION_LIMITS.commandDescription },
      }
    }
    if (EMOJI_RE.test(description)) return { ok: false, error: 'noEmoji' }
    const key = name.toLowerCase()
    if (seen.has(key)) return { ok: false, error: 'commandDuplicate' }
    seen.add(key)
    commands.push({ command_name: name, command_description: description })
  }
  if (commands.length > AUTOMATION_LIMITS.commands) {
    return { ok: false, error: 'tooManyCommands', values: { max: AUTOMATION_LIMITS.commands } }
  }
  return { ok: true, value: { prompts, commands } }
}

export function validateOfficialApplication(
  input: OfficialAccountApplication,
): { ok: true; body: OfficialAccountApplication } | { ok: false; error: string } {
  const website = input.business_website_url?.trim() ?? ''
  const country = input.primary_country_of_operation?.trim() ?? ''
  if (!isHttpUrl(website)) return { ok: false, error: 'websiteInvalid' }
  if (!country) return { ok: false, error: 'countryRequired' }
  const links = (input.supporting_links ?? []).map((l) => l.trim()).filter(Boolean)
  // Meta asks for 5 to 10 links about the business when any are given.
  if (links.length > 0 && (links.length < 5 || links.length > 10)) {
    return { ok: false, error: 'linksCount' }
  }
  if (links.some((l) => !isHttpUrl(l))) return { ok: false, error: 'linkInvalid' }
  const body: OfficialAccountApplication = {
    business_website_url: website,
    primary_country_of_operation: country,
  }
  if (input.primary_language?.trim()) body.primary_language = input.primary_language.trim()
  if (input.parent_business_or_brand?.trim()) {
    body.parent_business_or_brand = input.parent_business_or_brand.trim()
  }
  if (links.length) body.supporting_links = links
  if (input.additional_supporting_information?.trim()) {
    body.additional_supporting_information = input.additional_supporting_information.trim()
  }
  return { ok: true, body }
}

// ============================================================
// Meta calls
// ============================================================

export class ProfileApiError extends Error {
  readonly code: number | null
  constructor(message: string, code: number | null) {
    super(message)
    this.name = 'ProfileApiError'
    this.code = code
  }
}

async function graph<T>(
  url: string,
  accessToken: string,
  init?: { method?: 'GET' | 'POST'; json?: unknown },
): Promise<T> {
  const res = await fetch(url, {
    method: init?.method ?? 'GET',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      ...(init?.json !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: init?.json !== undefined ? JSON.stringify(init.json) : undefined,
    cache: 'no-store',
  })
  const body = (await res.json().catch(() => null)) as
    | (T & { error?: { message?: string; code?: number; error_user_msg?: string } })
    | null
  if (!res.ok || !body || body.error) {
    throw new ProfileApiError(
      body?.error?.error_user_msg ?? body?.error?.message ?? `Meta API error: ${res.status}`,
      typeof body?.error?.code === 'number' ? body.error.code : null,
    )
  }
  return body
}

export async function getBusinessProfile(
  phoneNumberId: string,
  accessToken: string,
): Promise<BusinessProfile> {
  const body = await graph<{
    data?: {
      about?: string
      address?: string
      description?: string
      email?: string
      websites?: string[]
      vertical?: string
      profile_picture_url?: string
    }[]
  }>(
    `${GRAPH}/${phoneNumberId}/whatsapp_business_profile?fields=about,address,description,email,profile_picture_url,websites,vertical`,
    accessToken,
  )
  const p = body.data?.[0] ?? {}
  return {
    about: p.about ?? '',
    address: p.address ?? '',
    description: p.description ?? '',
    email: p.email ?? '',
    websites: p.websites ?? [],
    vertical: p.vertical && p.vertical !== 'UNDEFINED' ? p.vertical : '',
    profilePictureUrl: p.profile_picture_url ?? null,
  }
}

export async function updateBusinessProfile(
  phoneNumberId: string,
  accessToken: string,
  body: Record<string, unknown>,
): Promise<void> {
  await graph(`${GRAPH}/${phoneNumberId}/whatsapp_business_profile`, accessToken, {
    method: 'POST',
    json: { messaging_product: 'whatsapp', ...body },
  })
}

export async function getDisplayName(
  phoneNumberId: string,
  accessToken: string,
): Promise<DisplayNameInfo> {
  const base = await graph<{ verified_name?: string; name_status?: string }>(
    `${GRAPH}/${phoneNumberId}?fields=verified_name,name_status`,
    accessToken,
  )
  // The pending-change fields only exist while a change is in review;
  // a refusal here just means there isn't one.
  const pending = await graph<{ new_display_name?: string; new_name_status?: string }>(
    `${GRAPH}/${phoneNumberId}?fields=new_display_name,new_name_status`,
    accessToken,
  ).catch(() => ({}) as { new_display_name?: string; new_name_status?: string })
  return {
    verifiedName: base.verified_name ?? null,
    nameStatus: base.name_status ?? null,
    newDisplayName: pending.new_display_name ?? null,
    newNameStatus: pending.new_name_status ?? null,
  }
}

export async function requestDisplayName(
  phoneNumberId: string,
  accessToken: string,
  name: string,
): Promise<void> {
  const params = new URLSearchParams({ new_display_name: name })
  await graph(`${GRAPH}/${phoneNumberId}?${params.toString()}`, accessToken, { method: 'POST' })
}

/**
 * Re-register the number so an approved display name goes live. Meta
 * needs the number's two-step verification PIN; it is used for this one
 * call and never stored.
 */
export async function reRegisterNumber(
  phoneNumberId: string,
  accessToken: string,
  pin: string,
): Promise<void> {
  await graph(`${GRAPH}/${phoneNumberId}/register`, accessToken, {
    method: 'POST',
    json: { messaging_product: 'whatsapp', pin },
  })
}

export async function getOfficialAccount(
  phoneNumberId: string,
  accessToken: string,
): Promise<OfficialAccountInfo> {
  try {
    const body = await graph<{ oba_status?: string; status_message?: string }>(
      `${GRAPH}/${phoneNumberId}/official_business_account?fields=oba_status,status_message`,
      accessToken,
    )
    return {
      status: body.oba_status ?? null,
      message: body.status_message ?? null,
      canApplyHere: true,
    }
  } catch {
    // Not every number gets the application endpoint. The phone number
    // still says whether it already has the green tick.
    const body = await graph<{ is_official_business_account?: boolean }>(
      `${GRAPH}/${phoneNumberId}?fields=is_official_business_account`,
      accessToken,
    )
    return {
      status: body.is_official_business_account ? 'APPROVED' : 'NOT_STARTED',
      message: null,
      canApplyHere: false,
    }
  }
}

export async function applyOfficialAccount(
  phoneNumberId: string,
  accessToken: string,
  body: OfficialAccountApplication,
): Promise<{ status: string | null; message: string | null }> {
  const res = await graph<{ updated_status?: string; message?: string }>(
    `${GRAPH}/${phoneNumberId}/official_business_account`,
    accessToken,
    { method: 'POST', json: body },
  )
  return { status: res.updated_status ?? null, message: res.message ?? null }
}

export async function getConversationalAutomation(
  phoneNumberId: string,
  accessToken: string,
): Promise<ConversationalAutomation> {
  const body = await graph<{
    conversational_automation?: { prompts?: string[]; commands?: Command[] }
  }>(`${GRAPH}/${phoneNumberId}?fields=conversational_automation`, accessToken)
  return {
    prompts: body.conversational_automation?.prompts ?? [],
    commands: body.conversational_automation?.commands ?? [],
  }
}

export async function setConversationalAutomation(
  phoneNumberId: string,
  accessToken: string,
  value: ConversationalAutomation,
): Promise<void> {
  await graph(`${GRAPH}/${phoneNumberId}/conversational_automation`, accessToken, {
    method: 'POST',
    json: { prompts: value.prompts, commands: value.commands },
  })
}

/**
 * Mark a customer's message as read (blue ticks on their phone). Meta
 * also marks every earlier message in the chat as read.
 */
export async function markMessageRead(
  phoneNumberId: string,
  accessToken: string,
  messageId: string,
): Promise<void> {
  await graph(`${GRAPH}/${phoneNumberId}/messages`, accessToken, {
    method: 'POST',
    json: { messaging_product: 'whatsapp', status: 'read', message_id: messageId },
  })
}
