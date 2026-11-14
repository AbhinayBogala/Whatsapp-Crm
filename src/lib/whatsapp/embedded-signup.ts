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

import { randomInt } from 'node:crypto'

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
 * `META_APP_SECRET` may list several secrets (docs/multi-waba.md), and
 * nothing says which one belongs to `META_APP_ID`, so every listed
 * secret is returned and the exchange tries them in order.
 */
export function embeddedSignupCredentials(
  env: Record<string, string | undefined> = process.env,
): { appId: string; appSecrets: string[] } | null {
  const appId = (env.META_APP_ID || env.NEXT_PUBLIC_META_APP_ID || '').trim()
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
 * Meta's "Error validating verification code. Please make sure your
 * redirect_uri is identical to the one you used in the OAuth dialog
 * request." — code 100, subcode 36008.
 */
function isRedirectUriMismatch(error: MetaApiError): boolean {
  return error.subcode === 36008 || /redirect_uri/i.test(error.message)
}

/**
 * Exchange the FB.login `code` for the customer's business token.
 *
 * GET /oauth/access_token with client_id, client_secret and code — and
 * NO redirect_uri parameter: a code issued through the JavaScript SDK
 * popup is not bound to a page URL.
 *
 * Some popups do bind the code to an EMPTY redirect_uri, and then Meta
 * refuses the request above with a redirect_uri mismatch. Only in that
 * case the exchange is sent once more with `redirect_uri=` (empty). A
 * mismatch is refused before the code is redeemed, so this is not a
 * second use of it.
 *
 * The code lives for about 30 seconds and is single-use, so callers
 * must get here without delay and must not call this twice for one
 * code.
 */
export async function exchangeCodeForToken(args: {
  code: string
  appId: string
  appSecrets: readonly string[]
}): Promise<ExchangedToken> {
  const { code, appId, appSecrets } = args

  /** One request. `redirectUri` undefined = the parameter is left out. */
  const request = async (
    secret: string,
    redirectUri?: string,
  ): Promise<ExchangedToken | MetaApiError> => {
    const url = new URL(`https://graph.facebook.com/${GRAPH_VERSION}/oauth/access_token`)
    url.searchParams.set('client_id', appId)
    url.searchParams.set('client_secret', secret)
    url.searchParams.set('code', code)
    if (redirectUri !== undefined) url.searchParams.set('redirect_uri', redirectUri)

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

    return new MetaApiError(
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
    )
  }

  let lastError: MetaApiError | null = null

  for (const secret of appSecrets) {
    let result = await request(secret)

    if (result instanceof MetaApiError && isRedirectUriMismatch(result)) {
      console.warn(
        '[embedded-signup] code exchange without redirect_uri was refused as a mismatch; retrying once with an empty redirect_uri',
        { fbtrace_id: result.fbtraceId },
      )
      result = await request(secret, '')
      if (!(result instanceof MetaApiError)) {
        console.warn('[embedded-signup] code exchange succeeded with an empty redirect_uri')
      }
    }

    if (!(result instanceof MetaApiError)) return result
    lastError = result

    // Only a wrong client_secret (code 1 / 101 "Error validating client
    // secret") is worth retrying with the next secret. Anything else —
    // above all an expired or already-used code — fails the same way
    // for every secret, and a code can only be redeemed once.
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
