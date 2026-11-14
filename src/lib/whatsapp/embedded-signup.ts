/**
 * WhatsApp Embedded Signup — server-side pieces.
 *
 * Embedded Signup lets a customer connect their WhatsApp Business
 * Account from inside this app: Meta's popup (launched with FB.login in
 * the browser) returns
 *
 *   1. a short-lived `code` in the FB.login callback, and
 *   2. a `WA_EMBEDDED_SIGNUP` window message carrying the customer's
 *      `waba_id` and `phone_number_id`.
 *
 * The browser posts both here; the server exchanges the code for the
 * customer's business token, then subscribes the app to their WABA and
 * registers the number (POST /api/whatsapp/embedded-signup).
 *
 * Shapes follow Meta's Embedded Signup v4 docs:
 * https://developers.facebook.com/docs/whatsapp/embedded-signup/implementation
 */

import { createHash, randomInt } from 'node:crypto'

import { MetaApiError } from './meta-api'

/** Same Graph version the rest of the Cloud API helpers call. */
const GRAPH_VERSION = 'v21.0'

/**
 * `event` values of a successful `WA_EMBEDDED_SIGNUP` message.
 *
 *   FINISH                                   — Cloud API number onboarded
 *   FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING  — coexistence: the number
 *       stays on the WhatsApp Business app and is ALREADY registered,
 *       so /register must be skipped
 *   FINISH_ONLY_WABA                         — finished without a number
 *   FINISH_GRANT_ONLY_API_ACCESS             — access grant only
 */
export const EMBEDDED_SIGNUP_FINISH_EVENTS = [
  'FINISH',
  'FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING',
  'FINISH_ONLY_WABA',
  'FINISH_GRANT_ONLY_API_ACCESS',
] as const

/**
 * Any `FINISH…` event counts as a completed signup — the four above are
 * the ones Meta documents today, and a variant added later should not
 * turn a finished signup into "did not finish". What a variant leaves
 * out (a phone number, usually) is looked up from the token instead.
 */
export function isEmbeddedSignupFinishEvent(value: unknown): value is string {
  return typeof value === 'string' && /^FINISH(_[A-Z0-9_]+)?$/.test(value)
}

/** Coexistence numbers are already registered — Meta says to skip /register. */
export function shouldRegisterNumber(event: string): boolean {
  return event !== 'FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING'
}

/**
 * App credentials for the code exchange.
 *
 * The app id comes from `NEXT_PUBLIC_META_APP_ID` — the SAME variable
 * the browser hands to FB.init. A code is only redeemable by the app
 * that issued it, so the two must not be able to drift apart;
 * `META_APP_ID` is only a fallback for installs that never set the
 * public one.
 *
 * `META_APP_SECRET` may list several secrets (docs/multi-waba.md), and
 * nothing says which one belongs to the app id, so every listed secret
 * is returned and the exchange tries them in order.
 */
export function embeddedSignupCredentials(
  env: Record<string, string | undefined> = process.env,
): { appId: string; appSecrets: string[] } | null {
  const appId = (env.NEXT_PUBLIC_META_APP_ID || env.META_APP_ID || '').trim()
  const appSecrets = (env.META_APP_SECRET || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  if (!appId || appSecrets.length === 0) return null
  return { appId, appSecrets }
}

export interface ExchangedToken {
  accessToken: string
  /** Seconds until the token expires; null when Meta reports no expiry. */
  expiresIn: number | null
}

interface TokenResponse {
  access_token?: string
  expires_in?: number
  error?: {
    message?: string
    code?: number
    error_subcode?: number
    type?: string
    fbtrace_id?: string
  }
}

/**
 * A failed code exchange, carrying what was actually sent — parameter
 * NAMES only, never the secret or the code — and for which app. Lets
 * the operator check a "redirect_uri" complaint from Meta against the
 * real request.
 */
export class CodeExchangeError extends MetaApiError {
  readonly sentParams: string[]
  readonly clientId: string
  /** The redirect_uri value sent; null when the parameter was left out. */
  readonly redirectUri: string | null
  constructor(
    message: string,
    fields: ConstructorParameters<typeof MetaApiError>[1],
    sent: { params: string[]; clientId: string; redirectUri: string | null },
  ) {
    super(message, fields)
    this.name = 'MetaApiError'
    this.sentParams = sent.params
    this.clientId = sent.clientId
    this.redirectUri = sent.redirectUri
  }
}

/**
 * Which `redirect_uri` the code exchange must send.
 *
 * Meta ties a code to the redirect_uri of the dialog that issued it,
 * and the JavaScript SDK popup can finish in two ways:
 *
 *   - Normal: the popup hands the code straight back to the page that
 *     opened it. The code is bound to no page URL and the exchange
 *     sends NO redirect_uri. The popup's WA_EMBEDDED_SIGNUP message
 *     travels the same way, so its arrival marks this path.
 *   - Fallback: the popup cannot reach its opener (typical after a
 *     Facebook sign-in inside the popup), so Meta redirects it to the
 *     dialog's `fallback_redirect_uri` — the page that called FB.login
 *     — and binds the code to THAT URL. The exchange must then send it
 *     exactly, or Meta answers error 100 / 36008 "redirect_uri is
 *     identical". No session-info message arrives on this path.
 *
 * So: session info received → omit; not received → the page URL.
 *
 * `META_OAUTH_REDIRECT_URI` overrides the choice without a code change:
 *   "auto" / unset → as above
 *   "omit"         → no redirect_uri parameter
 *   "empty"        → `redirect_uri=`
 *   "page"         → always the page URL the browser reported
 *   "dialog"       → the redirect_uri the SDK opened the dialog with
 *   any URL        → that exact value
 *
 * The page URL comes from the browser, so it is only used when it is on
 * one of `allowedOrigins` (this site).
 */
export interface ExchangeRedirectChoice {
  /** null = leave the parameter out. */
  redirectUri: string | null
  /** Why — logged and shown with any exchange error. */
  reason:
    | 'session_info_received'
    | 'no_session_info_page_url'
    | 'no_session_info_no_page_url'
    | 'env_omit'
    | 'env_empty'
    | 'env_page'
    | 'env_page_unavailable'
    | 'env_dialog'
    | 'env_dialog_unavailable'
    | 'env_value'
}

export function chooseExchangeRedirectUri(args: {
  sessionInfoReceived: boolean
  /** `redirect_uri` read from the dialog URL the SDK opened. */
  dialogRedirectUri?: string | null
  /** `fallback_redirect_uri` read from the dialog URL the SDK opened. */
  dialogFallbackRedirectUri?: string | null
  /** `window.location.href` when FB.login was called. */
  pageUrl?: string | null
  allowedOrigins: readonly string[]
  env?: Record<string, string | undefined>
}): ExchangeRedirectChoice {
  const env = args.env ?? process.env

  const onThisSite = (value: string | null | undefined): string | null => {
    if (!value) return null
    try {
      return args.allowedOrigins.includes(new URL(value).origin) ? value : null
    } catch {
      return null
    }
  }
  // What the SDK actually put in the dialog wins over our own reading
  // of the address bar — it is the string Meta compares against.
  const page = onThisSite(args.dialogFallbackRedirectUri) ?? onThisSite(args.pageUrl)

  const setting = (env.META_OAUTH_REDIRECT_URI ?? '').trim()
  const mode = setting.toLowerCase()

  if (mode === 'omit') return { redirectUri: null, reason: 'env_omit' }
  if (mode === 'empty') return { redirectUri: '', reason: 'env_empty' }
  if (mode === 'page') {
    return page
      ? { redirectUri: page, reason: 'env_page' }
      : { redirectUri: null, reason: 'env_page_unavailable' }
  }
  if (mode === 'dialog') {
    // Meta's own relay URL, exactly as the SDK put it in the dialog.
    return args.dialogRedirectUri
      ? { redirectUri: args.dialogRedirectUri, reason: 'env_dialog' }
      : { redirectUri: null, reason: 'env_dialog_unavailable' }
  }
  if (setting && mode !== 'auto') return { redirectUri: setting, reason: 'env_value' }

  if (args.sessionInfoReceived) {
    return { redirectUri: null, reason: 'session_info_received' }
  }
  return page
    ? { redirectUri: page, reason: 'no_session_info_page_url' }
    : { redirectUri: null, reason: 'no_session_info_no_page_url' }
}

// ------------------------------------------------------------
// One code, one exchange.
//
// A code is single-use: a second exchange of the same code can only
// fail, and may be what makes the first one look refused. The browser
// already posts each code once; this is the server-side backstop for a
// duplicated request (double click, a proxy or the browser replaying
// the POST). In-memory and per process — enough to stop a repeat that
// arrives while or just after the first is handled.
// ------------------------------------------------------------
const CLAIM_TTL_MS = 5 * 60 * 1000
const claimedCodes = new Map<string, number>()

/** True the first time a code is seen; false for every repeat. */
export function claimSignupCode(code: string, now: number = Date.now()): boolean {
  for (const [key, at] of claimedCodes) {
    if (now - at > CLAIM_TTL_MS) claimedCodes.delete(key)
  }
  // Hashed: the code itself is never kept.
  const key = createHash('sha256').update(code).digest('hex')
  if (claimedCodes.has(key)) return false
  claimedCodes.set(key, now)
  return true
}

export function __resetSignupCodeClaimsForTests(): void {
  claimedCodes.clear()
}

/**
 * Exchange the FB.login `code` for the customer's business token.
 *
 * GET /oauth/access_token with client_id, client_secret and code, plus
 * `redirect_uri` when the caller passes one — an empty string sends
 * `redirect_uri=`, null/undefined leaves the parameter out (see
 * `chooseExchangeRedirectUri`).
 *
 * The code lives for about 30 seconds and is single-use, so it is sent
 * ONCE. Nothing here retries it: not on a redirect_uri complaint, not
 * on a timeout. The only repeat is the multi-secret case below, where
 * Meta refused the client_secret itself and so never looked at the
 * code. With one secret in META_APP_SECRET this is one request.
 *
 * Every request logs the parameter names it sent and the app id.
 */
export async function exchangeCodeForToken(args: {
  code: string
  appId: string
  appSecrets: readonly string[]
  /** '' sends an empty redirect_uri; null/undefined omits the parameter. */
  redirectUri?: string | null
}): Promise<ExchangedToken> {
  const { code, appId, appSecrets, redirectUri } = args
  let lastError: CodeExchangeError | null = null

  for (const secret of appSecrets) {
    const url = new URL(`https://graph.facebook.com/${GRAPH_VERSION}/oauth/access_token`)
    url.searchParams.set('client_id', appId)
    url.searchParams.set('client_secret', secret)
    url.searchParams.set('code', code)
    if (redirectUri !== undefined && redirectUri !== null) {
      url.searchParams.set('redirect_uri', redirectUri)
    }

    // Names only — the secret and the code never reach the log. The
    // redirect_uri is not a secret, so its value is shown.
    const sentParams = [...url.searchParams.keys()]
    console.log('[embedded-signup] code exchange request', {
      endpoint: url.origin + url.pathname,
      method: 'GET',
      params: sentParams,
      has_redirect_uri: url.searchParams.has('redirect_uri'),
      redirect_uri: url.searchParams.get('redirect_uri'),
      client_id: appId,
    })

    const response = await fetch(url, { method: 'GET', cache: 'no-store' })
    let body: TokenResponse = {}
    try {
      body = (await response.json()) as TokenResponse
    } catch {
      // non-JSON body — handled as a failure below
    }

    if (response.ok && body.access_token) {
      return {
        accessToken: body.access_token,
        expiresIn: typeof body.expires_in === 'number' ? body.expires_in : null,
      }
    }

    lastError = new CodeExchangeError(
      body.error?.message || `Meta API error: ${response.status}`,
      {
        code: typeof body.error?.code === 'number' ? body.error.code : null,
        subcode:
          typeof body.error?.error_subcode === 'number'
            ? body.error.error_subcode
            : null,
        type: body.error?.type ?? null,
        fbtraceId: body.error?.fbtrace_id ?? null,
        httpStatus: response.status,
      },
      {
        params: sentParams,
        clientId: appId,
        redirectUri: url.searchParams.get('redirect_uri'),
      },
    )

    // Only a wrong client_secret (code 1 / 101 "Error validating client
    // secret") is worth trying the next secret for. Anything else —
    // an expired or used code, a redirect_uri complaint — fails the
    // same way for every secret, and a code can only be redeemed once.
    const wrongSecret =
      /client secret/i.test(lastError.message) ||
      lastError.code === 1 ||
      lastError.code === 101
    if (!wrongSecret) break
  }

  throw lastError ?? new MetaApiError('No app secret configured', { httpStatus: 500 })
}

// ============================================================
// Fallback: find the WABA and phone number from the token itself.
//
// The popup is supposed to post a WA_EMBEDDED_SIGNUP message with
// `waba_id` and `phone_number_id`. Sometimes it never reaches the page
// (or a FINISH variant carries no phone number). The exchanged token
// still knows which assets the customer granted, so the server can
// recover both ids without the browser's help.
// ============================================================

/** Scopes whose `target_ids` are WhatsApp Business Account ids. */
const WABA_SCOPES = new Set([
  'whatsapp_business_management',
  'whatsapp_business_messaging',
])

interface DebugTokenResponse {
  data?: {
    is_valid?: boolean
    granular_scopes?: Array<{ scope?: string; target_ids?: unknown[] }>
    error?: { message?: string; code?: number; subcode?: number }
  }
  error?: TokenResponse['error']
}

/**
 * WABA ids the customer granted to this token.
 *
 * GET /debug_token?input_token=<business token>, authenticated with the
 * app access token (`<app id>|<app secret>`). The answer's
 * `granular_scopes` lists, per permission, the asset ids the customer
 * ticked in the popup — for the two WhatsApp scopes those are WABA ids.
 *
 * Returns [] when the token names no WABA: Meta omits `target_ids` when
 * the customer granted "all current and future" accounts instead of
 * picking some.
 *
 * Unlike the code exchange this call can be repeated, so every listed
 * secret is tried until one is accepted.
 */
export async function listGrantedWabaIds(args: {
  accessToken: string
  appId: string
  appSecrets: readonly string[]
}): Promise<string[]> {
  const { accessToken, appId, appSecrets } = args
  let lastError: MetaApiError | null = null

  for (const secret of appSecrets) {
    const url = new URL(`https://graph.facebook.com/${GRAPH_VERSION}/debug_token`)
    url.searchParams.set('input_token', accessToken)
    url.searchParams.set('access_token', `${appId}|${secret}`)

    const response = await fetch(url, { method: 'GET', cache: 'no-store' })
    let body: DebugTokenResponse = {}
    try {
      body = (await response.json()) as DebugTokenResponse
    } catch {
      // non-JSON body — handled as a failure below
    }

    if (response.ok && body.data && !body.data.error) {
      const ids = new Set<string>()
      for (const entry of body.data.granular_scopes ?? []) {
        if (!entry.scope || !WABA_SCOPES.has(entry.scope)) continue
        for (const id of entry.target_ids ?? []) {
          const text = typeof id === 'number' ? String(id) : id
          if (typeof text === 'string' && /^\d+$/.test(text)) ids.add(text)
        }
      }
      return [...ids]
    }

    const envelope = body.error
    lastError = new MetaApiError(
      envelope?.message || body.data?.error?.message || `Meta API error: ${response.status}`,
      {
        code:
          typeof envelope?.code === 'number'
            ? envelope.code
            : typeof body.data?.error?.code === 'number'
              ? body.data.error.code
              : null,
        subcode:
          typeof envelope?.error_subcode === 'number' ? envelope.error_subcode : null,
        type: envelope?.type ?? null,
        fbtraceId: envelope?.fbtrace_id ?? null,
        httpStatus: response.ok ? 400 : response.status,
      },
    )
  }

  throw lastError ?? new MetaApiError('No app secret configured', { httpStatus: 500 })
}

export interface SignupPhoneCandidate {
  wabaId: string
  phoneNumberId: string
  displayPhoneNumber: string | null
}

export type SignupPhoneChoice =
  | { kind: 'found'; candidate: SignupPhoneCandidate }
  | { kind: 'none' }
  | { kind: 'ambiguous'; candidates: SignupPhoneCandidate[] }

/**
 * Decide which of the numbers the token can see is the one being
 * connected. In order:
 *
 *   1. the number the popup named, when it named one;
 *   2. the number this account already has connected (a reconnect);
 *   3. the only number there is.
 *
 * Several numbers and no hint is `ambiguous` — guessing would risk
 * routing a customer's messages to the wrong number.
 */
export function pickSignupPhoneNumber(
  candidates: readonly SignupPhoneCandidate[],
  hints: { requestedPhoneNumberId?: string | null; currentPhoneNumberId?: string | null },
): SignupPhoneChoice {
  if (hints.requestedPhoneNumberId) {
    // The popup named a number: it is that one or nothing.
    const requested = candidates.find(
      (c) => c.phoneNumberId === hints.requestedPhoneNumberId,
    )
    return requested ? { kind: 'found', candidate: requested } : { kind: 'none' }
  }
  if (candidates.length === 0) return { kind: 'none' }
  const current = candidates.find(
    (c) => c.phoneNumberId === hints.currentPhoneNumberId,
  )
  if (current) return { kind: 'found', candidate: current }
  if (candidates.length === 1) return { kind: 'found', candidate: candidates[0] }
  return { kind: 'ambiguous', candidates: [...candidates] }
}

/**
 * Best-effort: is this number still on the WhatsApp Business app
 * (coexistence)? Such a number is already registered and must not be
 * sent to /register. Only asked when the popup's event — which normally
 * says so — never arrived. Any failure answers false.
 */
export async function isNumberOnBusinessApp(args: {
  phoneNumberId: string
  accessToken: string
}): Promise<boolean> {
  try {
    const response = await fetch(
      `https://graph.facebook.com/${GRAPH_VERSION}/${args.phoneNumberId}?fields=is_on_biz_app`,
      { headers: { Authorization: `Bearer ${args.accessToken}` }, cache: 'no-store' },
    )
    if (!response.ok) return false
    const body = (await response.json()) as { is_on_biz_app?: unknown }
    return body.is_on_biz_app === true
  } catch {
    return false
  }
}

/** A random 6-digit two-step verification PIN (leading zeros allowed). */
export function generateRegistrationPin(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, '0')
}
