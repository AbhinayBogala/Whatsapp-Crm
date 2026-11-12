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

export type EmbeddedSignupFinishEvent =
  (typeof EMBEDDED_SIGNUP_FINISH_EVENTS)[number]

export function isEmbeddedSignupFinishEvent(
  value: unknown,
): value is EmbeddedSignupFinishEvent {
  return (
    typeof value === 'string' &&
    (EMBEDDED_SIGNUP_FINISH_EVENTS as readonly string[]).includes(value)
  )
}

/** Coexistence numbers are already registered — Meta says to skip /register. */
export function shouldRegisterNumber(event: EmbeddedSignupFinishEvent): boolean {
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
 * Exchange the FB.login `code` for the customer's business token.
 *
 * GET /oauth/access_token with client_id, client_secret and code — and
 * deliberately NO redirect_uri: codes issued through the JavaScript SDK
 * popup are not bound to one, and sending it makes Meta reject the
 * exchange. The code lives for about 30 seconds, so callers must get
 * here without delay.
 */
export async function exchangeCodeForToken(args: {
  code: string
  appId: string
  appSecrets: readonly string[]
}): Promise<ExchangedToken> {
  const { code, appId, appSecrets } = args
  let lastError: MetaApiError | null = null

  for (const secret of appSecrets) {
    const url = new URL(`https://graph.facebook.com/${GRAPH_VERSION}/oauth/access_token`)
    url.searchParams.set('client_id', appId)
    url.searchParams.set('client_secret', secret)
    url.searchParams.set('code', code)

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

    lastError = new MetaApiError(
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

/** A random 6-digit two-step verification PIN (leading zeros allowed). */
export function generateRegistrationPin(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, '0')
}
