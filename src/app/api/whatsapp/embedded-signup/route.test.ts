import { beforeEach, describe, expect, it, vi } from 'vitest'

// ---- state the mocks read ------------------------------------
let callerRole = 'admin'
let signedIn = true
let platformAccess: 'granted' | 'pending' | 'revoked' | null = 'granted'
let existingConfig: {
  id: string
  phone_number_id?: string
  registered_at?: string | null
} | null = null
let claimedByOther = false
const configInserts: Record<string, unknown>[] = []
const configUpdates: Record<string, unknown>[] = []
const calls: string[] = []

function makeSupabaseMock() {
  function builder(table: string) {
    const result = () => {
      switch (table) {
        case 'profiles':
          return { data: { account_id: 'acct-1', account_role: callerRole }, error: null }
        case 'accounts':
          return { data: { id: 'acct-1', name: 'Acme' }, error: null }
        case 'account_access':
          return {
            data: platformAccess ? { whatsapp_access: platformAccess } : null,
            error: null,
          }
        case 'whatsapp_config':
          return { data: existingConfig, error: null }
        default:
          return { data: null, error: null }
      }
    }
    const b: Record<string, unknown> = {}
    for (const m of ['select', 'eq', 'neq']) b[m] = vi.fn(() => b)
    b.insert = vi.fn((row: Record<string, unknown>) => {
      configInserts.push(row)
      calls.push('save')
      return b
    })
    b.update = vi.fn((patch: Record<string, unknown>) => {
      configUpdates.push(patch)
      calls.push('save')
      return b
    })
    b.maybeSingle = vi.fn(async () => result())
    b.then = (resolve: (v: unknown) => unknown) => resolve({ data: null, error: null })
    return b
  }
  return {
    auth: {
      getUser: vi.fn(async () =>
        signedIn
          ? { data: { user: { id: 'user-1' } }, error: null }
          : { data: { user: null }, error: { message: 'no session' } },
      ),
    },
    from: vi.fn((table: string) => builder(table)),
  }
}

let supabaseMock = makeSupabaseMock()

vi.mock('@/lib/supabase/server', () => ({
  createClient: vi.fn(async () => supabaseMock),
}))

vi.mock('@/lib/platform/admin-client', () => ({
  supabaseAdmin: () => ({
    from: vi.fn(() => {
      const b: Record<string, unknown> = {}
      for (const m of ['select', 'eq', 'neq']) b[m] = vi.fn(() => b)
      b.maybeSingle = vi.fn(async () => ({
        data: claimedByOther ? { account_id: 'acct-other' } : null,
        error: null,
      }))
      return b
    }),
  }),
}))

vi.mock('@/lib/whatsapp/encryption', () => ({
  encrypt: vi.fn((value: string) => `enc(${value})`),
}))

const meta = vi.hoisted(() => ({
  verifyPhoneNumber: vi.fn(),
  listWabaPhoneNumbers: vi.fn(),
  subscribeWabaToApp: vi.fn(),
  registerPhoneNumber: vi.fn(),
}))

vi.mock('@/lib/whatsapp/meta-api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/whatsapp/meta-api')>()),
  ...meta,
}))

const signup = vi.hoisted(() => ({
  exchangeCodeForToken: vi.fn(),
  generateRegistrationPin: vi.fn(() => '654321'),
  listGrantedWabaIds: vi.fn(),
  isNumberOnBusinessApp: vi.fn(),
}))

vi.mock('@/lib/whatsapp/embedded-signup', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/whatsapp/embedded-signup')>()),
  ...signup,
}))

import { POST } from './route'
import { __resetSignupCodeClaimsForTests } from '@/lib/whatsapp/embedded-signup'
import { MetaApiError } from '@/lib/whatsapp/meta-api'
import { __resetRateLimitForTests } from '@/lib/rate-limit'

function finishSignup(overrides: Record<string, unknown> = {}) {
  return POST(
    new Request('http://localhost/api/whatsapp/embedded-signup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        code: 'fb-code',
        waba_id: '444555666',
        phone_number_id: '111222333',
        event: 'FINISH',
        ...overrides,
      }),
    }),
  )
}

beforeEach(() => {
  __resetRateLimitForTests()
  __resetSignupCodeClaimsForTests()
  vi.stubEnv('NEXT_PUBLIC_META_APP_ID', '1379125850776717')
  vi.stubEnv('META_APP_ID', '1379125850776717')
  vi.stubEnv('META_APP_SECRET', 'app-secret')
  callerRole = 'admin'
  signedIn = true
  platformAccess = 'granted'
  existingConfig = null
  claimedByOther = false
  configInserts.length = 0
  configUpdates.length = 0
  calls.length = 0
  supabaseMock = makeSupabaseMock()

  signup.exchangeCodeForToken.mockReset().mockImplementation(async () => {
    calls.push('exchange')
    return { accessToken: 'biz-token', expiresIn: null }
  })
  signup.generateRegistrationPin.mockClear()
  signup.listGrantedWabaIds.mockReset().mockImplementation(async () => {
    calls.push('debug_token')
    return ['444555666']
  })
  signup.isNumberOnBusinessApp.mockReset().mockResolvedValue(false)
  meta.verifyPhoneNumber.mockReset().mockImplementation(async () => {
    calls.push('verify')
    return { id: '111222333', display_phone_number: '+1 555 0100' }
  })
  meta.listWabaPhoneNumbers.mockReset().mockImplementation(async () => {
    calls.push('list')
    return [{ id: '111222333' }]
  })
  meta.subscribeWabaToApp.mockReset().mockImplementation(async () => {
    calls.push('subscribe')
  })
  meta.registerPhoneNumber.mockReset().mockImplementation(async () => {
    calls.push('register')
    return { success: true, alreadyRegistered: false }
  })
})

describe('POST /api/whatsapp/embedded-signup', () => {
  it('exchanges the code, subscribes, registers, then saves for the caller account', async () => {
    const res = await finishSignup()
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body).toMatchObject({ success: true, saved: true, registered: true })
    expect(calls).toEqual(['exchange', 'verify', 'list', 'subscribe', 'register', 'save'])
    expect(signup.exchangeCodeForToken).toHaveBeenCalledWith({
      code: 'fb-code',
      appId: '1379125850776717',
      appSecrets: ['app-secret'],
      // The popup's session info arrived, so no redirect_uri is sent.
      redirectUri: null,
    })
    expect(meta.subscribeWabaToApp).toHaveBeenCalledWith({
      wabaId: '444555666',
      accessToken: 'biz-token',
    })
    expect(configInserts).toHaveLength(1)
    expect(configInserts[0]).toMatchObject({
      account_id: 'acct-1',
      user_id: 'user-1',
      phone_number_id: '111222333',
      waba_id: '444555666',
      access_token: 'enc(biz-token)',
      status: 'connected',
    })
  })

  it('generates a PIN when none is supplied and returns it once', async () => {
    const res = await finishSignup()
    const body = await res.json()

    expect(meta.registerPhoneNumber).toHaveBeenCalledWith({
      phoneNumberId: '111222333',
      accessToken: 'biz-token',
      pin: '654321',
    })
    expect(body.generated_pin).toBe('654321')
  })

  it('registers with the PIN the customer supplied and echoes none back', async () => {
    const res = await finishSignup({ pin: '123456' })
    const body = await res.json()

    expect(meta.registerPhoneNumber).toHaveBeenCalledWith(
      expect.objectContaining({ pin: '123456' }),
    )
    expect(body.generated_pin).toBeNull()
  })

  it('skips /register for a WhatsApp Business app (coexistence) number', async () => {
    const res = await finishSignup({ event: 'FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING' })
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(meta.registerPhoneNumber).not.toHaveBeenCalled()
    expect(body).toMatchObject({ success: true, registered: true, generated_pin: null })
    expect(configInserts[0]).toMatchObject({ status: 'connected' })
  })

  it('updates the existing row instead of inserting a second one', async () => {
    existingConfig = { id: 'cfg-1' }

    await finishSignup()

    expect(configInserts).toHaveLength(0)
    expect(configUpdates).toHaveLength(1)
    // An existing webhook verify token must survive a reconnect.
    expect(configUpdates[0]).not.toHaveProperty('verify_token')
  })

  it('still saves when /register fails, flagged as not connected, without a PIN', async () => {
    meta.registerPhoneNumber.mockRejectedValueOnce(
      new MetaApiError('Two-step verification PIN mismatch', { httpStatus: 400, code: 133005 }),
    )

    const res = await finishSignup()
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body).toMatchObject({ success: false, saved: true, registered: false })
    expect(body.generated_pin).toBeNull()
    expect(configInserts[0]).toMatchObject({ status: 'disconnected', registered_at: null })
    expect(configInserts[0].last_registration_error).toEqual(expect.any(String))
  })

  it.each([null, 'pending', 'revoked'] as const)(
    'refuses while platform access is %s, before spending the code',
    async (access) => {
      platformAccess = access

      const res = await finishSignup()

      expect(res.status).toBe(403)
      expect(calls).toEqual([])
    },
  )

  it.each(['viewer', 'agent'])('refuses the %s role', async (role) => {
    callerRole = role

    const res = await finishSignup()

    expect(res.status).toBe(403)
    expect(calls).toEqual([])
  })

  it('answers 401 without a session', async () => {
    signedIn = false

    const res = await finishSignup()

    expect(res.status).toBe(401)
    expect(calls).toEqual([])
  })

  it('answers 503 when the app credentials are not configured', async () => {
    vi.stubEnv('META_APP_SECRET', '')

    const res = await finishSignup()

    expect(res.status).toBe(503)
    expect(calls).toEqual([])
  })

  it('rejects an event that is not a finished signup, before spending the code', async () => {
    const res = await finishSignup({ event: 'CANCEL' })

    expect(res.status).toBe(400)
    expect(calls).toEqual([])
  })

  describe('when the popup did not supply the ids', () => {
    const codeOnly = { waba_id: undefined, phone_number_id: undefined, event: undefined }

    it('finds the WABA and its number from the token and connects', async () => {
      const res = await finishSignup(codeOnly)
      const body = await res.json()

      expect(res.status).toBe(200)
      expect(body).toMatchObject({ success: true, saved: true, registered: true })
      // The WABA listing from the lookup is reused, not fetched twice.
      expect(calls).toEqual([
        'exchange',
        'debug_token',
        'list',
        'verify',
        'subscribe',
        'register',
        'save',
      ])
      expect(signup.listGrantedWabaIds).toHaveBeenCalledWith({
        accessToken: 'biz-token',
        appId: '1379125850776717',
        appSecrets: ['app-secret'],
      })
      expect(configInserts[0]).toMatchObject({
        phone_number_id: '111222333',
        waba_id: '444555666',
        status: 'connected',
      })
    })

    it('looks up the number under the WABA for FINISH_ONLY_WABA', async () => {
      const res = await finishSignup({ event: 'FINISH_ONLY_WABA', phone_number_id: undefined })

      expect(res.status).toBe(200)
      // The WABA is known, so debug_token is not needed.
      expect(signup.listGrantedWabaIds).not.toHaveBeenCalled()
      expect(configInserts[0]).toMatchObject({ phone_number_id: '111222333' })
    })

    it('accepts a FINISH variant it has never seen', async () => {
      const res = await finishSignup({ event: 'FINISH_SOMETHING_NEW', phone_number_id: undefined })

      expect(res.status).toBe(200)
      expect(configInserts).toHaveLength(1)
    })

    it('finds the WABA that holds the number the popup named', async () => {
      signup.listGrantedWabaIds.mockResolvedValueOnce(['900', '444555666'])
      meta.listWabaPhoneNumbers.mockImplementation(async ({ wabaId }: { wabaId: string }) =>
        wabaId === '900' ? [{ id: '901' }] : [{ id: '111222333' }],
      )

      const res = await finishSignup({ waba_id: undefined })

      expect(res.status).toBe(200)
      expect(configInserts[0]).toMatchObject({
        phone_number_id: '111222333',
        waba_id: '444555666',
      })
    })

    it('prefers the number the account already has connected', async () => {
      existingConfig = { id: 'cfg-1', phone_number_id: '222', registered_at: null }
      meta.listWabaPhoneNumbers.mockImplementation(async () => [{ id: '111' }, { id: '222' }])

      const res = await finishSignup(codeOnly)

      expect(res.status).toBe(200)
      expect(configUpdates[0]).toMatchObject({ phone_number_id: '222' })
    })

    it('refuses to guess between several numbers', async () => {
      meta.listWabaPhoneNumbers.mockImplementation(async () => [
        { id: '111', display_phone_number: '+1 555 0100' },
        { id: '222' },
      ])

      const res = await finishSignup(codeOnly)
      const body = await res.json()

      expect(res.status).toBe(400)
      expect(body.error).toContain('+1 555 0100 (111)')
      expect(body.error).toContain('222')
      expect(meta.subscribeWabaToApp).not.toHaveBeenCalled()
      expect(configInserts).toHaveLength(0)
    })

    it('reports a signup whose WABA has no phone number', async () => {
      meta.listWabaPhoneNumbers.mockImplementation(async () => [])

      const res = await finishSignup(codeOnly)

      expect(res.status).toBe(400)
      expect(configInserts).toHaveLength(0)
    })

    it('reports a token that names no WABA', async () => {
      signup.listGrantedWabaIds.mockResolvedValueOnce([])

      const res = await finishSignup(codeOnly)

      expect(res.status).toBe(400)
      expect(meta.listWabaPhoneNumbers).not.toHaveBeenCalled()
      expect(configInserts).toHaveLength(0)
    })

    it('reports a failed token lookup and saves nothing', async () => {
      signup.listGrantedWabaIds.mockRejectedValueOnce(
        new MetaApiError('Invalid OAuth access token.', { httpStatus: 400, code: 190 }),
      )

      const res = await finishSignup(codeOnly)
      const body = await res.json()

      expect(res.status).toBe(502)
      expect(body.meta).toMatchObject({ step: 'debug_token', code: 190 })
      expect(configInserts).toHaveLength(0)
    })

    it('skips /register when Meta says the number is on the WhatsApp Business app', async () => {
      signup.isNumberOnBusinessApp.mockResolvedValueOnce(true)

      const res = await finishSignup(codeOnly)
      const body = await res.json()

      expect(meta.registerPhoneNumber).not.toHaveBeenCalled()
      expect(body).toMatchObject({ success: true, registered: true, generated_pin: null })
    })
  })

  it('leaves the registration alone when reconnecting an already registered number', async () => {
    existingConfig = {
      id: 'cfg-1',
      phone_number_id: '111222333',
      registered_at: '2026-01-01T00:00:00.000Z',
    }

    const res = await finishSignup()
    const body = await res.json()

    expect(meta.registerPhoneNumber).not.toHaveBeenCalled()
    expect(body).toMatchObject({ success: true, registered: true, generated_pin: null })
    expect(configUpdates[0]).toMatchObject({
      status: 'connected',
      registered_at: '2026-01-01T00:00:00.000Z',
    })
  })

  it('registers again on a reconnect when a PIN is supplied', async () => {
    existingConfig = {
      id: 'cfg-1',
      phone_number_id: '111222333',
      registered_at: '2026-01-01T00:00:00.000Z',
    }

    await finishSignup({ pin: '123456' })

    expect(meta.registerPhoneNumber).toHaveBeenCalledWith(
      expect.objectContaining({ pin: '123456' }),
    )
  })

  it('reports a failed code exchange and saves nothing', async () => {
    signup.exchangeCodeForToken.mockRejectedValueOnce(
      new MetaApiError('This authorization code has expired.', { httpStatus: 400, code: 100 }),
    )

    const res = await finishSignup()
    const body = await res.json()

    expect(res.status).toBe(400)
    expect(body.meta).toMatchObject({ step: 'exchange_code', code: 100 })
    expect(configInserts).toHaveLength(0)
  })

  it('refuses a number another account already linked', async () => {
    claimedByOther = true

    const res = await finishSignup()

    expect(res.status).toBe(409)
    expect(calls).toEqual(['exchange'])
    expect(configInserts).toHaveLength(0)
  })

  it('refuses a phone number that is not under the WABA', async () => {
    meta.listWabaPhoneNumbers.mockImplementationOnce(async () => [{ id: '999' }])

    const res = await finishSignup()

    expect(res.status).toBe(400)
    expect(meta.subscribeWabaToApp).not.toHaveBeenCalled()
    expect(configInserts).toHaveLength(0)
  })

  it('fails the connect when the WABA subscription fails', async () => {
    meta.subscribeWabaToApp.mockRejectedValueOnce(
      new MetaApiError('(#200) Permissions error', { httpStatus: 403, code: 200 }),
    )

    const res = await finishSignup()

    expect(res.status).toBeGreaterThanOrEqual(400)
    expect(meta.registerPhoneNumber).not.toHaveBeenCalled()
    expect(configInserts).toHaveLength(0)
  })
})

describe('POST /api/whatsapp/embedded-signup — one code, one app', () => {
  it('refuses a repeated request for the same code without calling Meta again', async () => {
    const first = await finishSignup()
    expect(first.status).toBe(200)

    const second = await finishSignup()

    expect(second.status).toBe(409)
    expect((await second.json()).reason).toBe('duplicate_code')
    expect(signup.exchangeCodeForToken).toHaveBeenCalledTimes(1)
  })

  it('stops before the exchange when the browser app id differs from the server client_id', async () => {
    const res = await finishSignup({ app_id: '999' })
    const body = await res.json()

    expect(res.status).toBe(400)
    expect(body.meta).toMatchObject({
      step: 'app_id_check',
      browser_app_id: '999',
      client_id: '1379125850776717',
    })
    expect(signup.exchangeCodeForToken).not.toHaveBeenCalled()
  })
})

describe('POST /api/whatsapp/embedded-signup — redirect_uri', () => {
  it('sends the page URL when the popup returned no session info', async () => {
    signup.listGrantedWabaIds.mockResolvedValue(['444555666'])

    await finishSignup({
      waba_id: undefined,
      phone_number_id: undefined,
      event: undefined,
      page_url: 'http://localhost/settings?tab=whatsapp',
      dialog_fallback_redirect_uri: 'http://localhost/settings?tab=whatsapp',
    })

    expect(signup.exchangeCodeForToken).toHaveBeenCalledTimes(1)
    expect(signup.exchangeCodeForToken).toHaveBeenCalledWith(
      expect.objectContaining({ redirectUri: 'http://localhost/settings?tab=whatsapp' }),
    )
  })

  it('ignores a page URL that is not on this site', async () => {
    signup.listGrantedWabaIds.mockResolvedValue(['444555666'])

    await finishSignup({
      waba_id: undefined,
      phone_number_id: undefined,
      event: undefined,
      page_url: 'https://evil.example.net/settings',
    })

    expect(signup.exchangeCodeForToken).toHaveBeenCalledWith(
      expect.objectContaining({ redirectUri: null }),
    )
  })
})
