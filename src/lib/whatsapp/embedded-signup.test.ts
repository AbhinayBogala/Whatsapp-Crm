import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  embeddedSignupCredentials,
  exchangeCodeForToken,
  generateRegistrationPin,
  isEmbeddedSignupFinishEvent,
  isNumberOnBusinessApp,
  listGrantedWabaIds,
  pickSignupPhoneNumber,
  shouldRegisterNumber,
  __resetSignupCodeClaimsForTests,
  claimSignupCode,
  chooseExchangeRedirectUri,
} from './embedded-signup'

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('embeddedSignupCredentials', () => {
  it('needs both an app id and a secret', () => {
    expect(embeddedSignupCredentials({})).toBeNull()
    expect(embeddedSignupCredentials({ META_APP_ID: '1' })).toBeNull()
    expect(embeddedSignupCredentials({ META_APP_SECRET: 's' })).toBeNull()
  })

  it('falls back to the public app id and splits a secret list', () => {
    expect(
      embeddedSignupCredentials({
        NEXT_PUBLIC_META_APP_ID: ' 123 ',
        META_APP_SECRET: 'one, two ,',
      }),
    ).toEqual({ appId: '123', appSecrets: ['one', 'two'] })
  })

  it('uses the same app id variable as the browser, with META_APP_ID only as a fallback', () => {
    expect(
      embeddedSignupCredentials({
        META_APP_ID: 'server',
        NEXT_PUBLIC_META_APP_ID: 'public',
        META_APP_SECRET: 's',
      })?.appId,
    ).toBe('public')
    expect(
      embeddedSignupCredentials({ META_APP_ID: 'server', META_APP_SECRET: 's' })?.appId,
    ).toBe('server')
  })
})

describe('chooseExchangeRedirectUri', () => {
  const site = ['https://app.example.com']
  const page = 'https://app.example.com/settings?tab=whatsapp'

  it('omits redirect_uri when the popup handed its session info to the page', () => {
    expect(
      chooseExchangeRedirectUri({
        sessionInfoReceived: true,
        pageUrl: page,
        allowedOrigins: site,
        env: {},
      }),
    ).toEqual({ redirectUri: null, reason: 'session_info_received' })
  })

  it('sends the page URL when no session info arrived (the popup fell back to a redirect)', () => {
    expect(
      chooseExchangeRedirectUri({
        sessionInfoReceived: false,
        pageUrl: page,
        allowedOrigins: site,
        env: {},
      }),
    ).toEqual({ redirectUri: page, reason: 'no_session_info_page_url' })
  })

  it("prefers the dialog's own fallback_redirect_uri over the address bar", () => {
    expect(
      chooseExchangeRedirectUri({
        sessionInfoReceived: false,
        dialogFallbackRedirectUri: 'https://app.example.com/settings?tab=whatsapp&x=1',
        pageUrl: page,
        allowedOrigins: site,
        env: {},
      }).redirectUri,
    ).toBe('https://app.example.com/settings?tab=whatsapp&x=1')
  })

  it('never sends a URL from another site', () => {
    expect(
      chooseExchangeRedirectUri({
        sessionInfoReceived: false,
        dialogFallbackRedirectUri: 'https://evil.example.net/x',
        pageUrl: 'https://evil.example.net/y',
        allowedOrigins: site,
        env: {},
      }),
    ).toEqual({ redirectUri: null, reason: 'no_session_info_no_page_url' })
  })

  it('obeys META_OAUTH_REDIRECT_URI', () => {
    const base = { sessionInfoReceived: true, pageUrl: page, allowedOrigins: site }
    expect(
      chooseExchangeRedirectUri({ ...base, env: { META_OAUTH_REDIRECT_URI: ' OMIT ' } }),
    ).toEqual({ redirectUri: null, reason: 'env_omit' })
    expect(
      chooseExchangeRedirectUri({ ...base, env: { META_OAUTH_REDIRECT_URI: 'empty' } }),
    ).toEqual({ redirectUri: '', reason: 'env_empty' })
    expect(
      chooseExchangeRedirectUri({ ...base, env: { META_OAUTH_REDIRECT_URI: 'page' } }),
    ).toEqual({ redirectUri: page, reason: 'env_page' })
    expect(
      chooseExchangeRedirectUri({
        ...base,
        env: { META_OAUTH_REDIRECT_URI: 'https://other.example.org/cb' },
      }),
    ).toEqual({ redirectUri: 'https://other.example.org/cb', reason: 'env_value' })
    expect(
      chooseExchangeRedirectUri({
        ...base,
        dialogRedirectUri: 'https://staticxx.facebook.com/x/connect/xd_arbiter/?version=46#cb=f1',
        env: { META_OAUTH_REDIRECT_URI: 'dialog' },
      }),
    ).toEqual({
      redirectUri: 'https://staticxx.facebook.com/x/connect/xd_arbiter/?version=46#cb=f1',
      reason: 'env_dialog',
    })
    expect(
      chooseExchangeRedirectUri({ ...base, env: { META_OAUTH_REDIRECT_URI: 'auto' } }).reason,
    ).toBe('session_info_received')
  })
})

describe('claimSignupCode', () => {
  it('lets a code through once and refuses every repeat', () => {
    __resetSignupCodeClaimsForTests()
    expect(claimSignupCode('code-a', 1000)).toBe(true)
    expect(claimSignupCode('code-a', 2000)).toBe(false)
    expect(claimSignupCode('code-b', 2000)).toBe(true)
  })
})

describe('exchangeCodeForToken', () => {
  it('GETs the token endpoint with client_id, client_secret and code — no redirect_uri', async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({ access_token: 'biz-token', token_type: 'bearer', expires_in: 5184000 }),
    )
    vi.stubGlobal('fetch', fetchMock)

    const result = await exchangeCodeForToken({
      code: 'the-code',
      appId: '123',
      appSecrets: ['secret'],
    })

    expect(result).toEqual({ accessToken: 'biz-token', expiresIn: 5184000 })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0] as unknown as [URL, RequestInit]
    expect(init.method).toBe('GET')
    expect(url.origin + url.pathname).toBe(
      'https://graph.facebook.com/v21.0/oauth/access_token',
    )
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: '123',
      client_secret: 'secret',
      code: 'the-code',
    })
  })

  it('sends an empty redirect_uri when asked to, in a single request', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ access_token: 'biz-token' }))
    vi.stubGlobal('fetch', fetchMock)

    await exchangeCodeForToken({ code: 'c', appId: '1', appSecrets: ['s'], redirectUri: '' })

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url] = fetchMock.mock.calls[0] as unknown as [URL]
    expect([...url.searchParams.keys()]).toEqual([
      'client_id',
      'client_secret',
      'code',
      'redirect_uri',
    ])
    expect(url.searchParams.get('redirect_uri')).toBe('')
  })

  it('reports a token with no expiry as null', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ access_token: 't', token_type: 'bearer' })),
    )

    const result = await exchangeCodeForToken({ code: 'c', appId: '1', appSecrets: ['s'] })

    expect(result.expiresIn).toBeNull()
  })

  it('tries the next secret only when Meta rejects the client secret', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({ error: { message: 'Error validating client secret.', code: 1 } }, 400),
      )
      .mockResolvedValueOnce(jsonResponse({ access_token: 'ok' }))
    vi.stubGlobal('fetch', fetchMock)

    const result = await exchangeCodeForToken({
      code: 'c',
      appId: '1',
      appSecrets: ['wrong', 'right'],
    })

    expect(result.accessToken).toBe('ok')
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('sends the code once, with no redirect_uri, even when Meta reports a redirect_uri mismatch', async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse(
        { error: { message: 'Error validating verification code. Please make sure your redirect_uri is identical to the one you used in the OAuth dialog request', code: 100, error_subcode: 36008, fbtrace_id: 'T' } },
        400,
      ),
    )
    vi.stubGlobal('fetch', fetchMock)
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})

    const error = await exchangeCodeForToken({
      code: 'the-code',
      appId: '123',
      appSecrets: ['secret-a', 'secret-b'],
    }).catch((e: unknown) => e)

    // One request: no retry, no empty redirect_uri, no second secret.
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url] = fetchMock.mock.calls[0] as unknown as [URL]
    expect([...url.searchParams.keys()]).toEqual(['client_id', 'client_secret', 'code'])
    expect(url.searchParams.has('redirect_uri')).toBe(false)

    // The error says what was sent — names only.
    expect(error).toMatchObject({
      name: 'MetaApiError',
      code: 100,
      subcode: 36008,
      sentParams: ['client_id', 'client_secret', 'code'],
      clientId: '123',
    })

    // The log names the parameters and never carries the secret or code.
    const logged = JSON.stringify(log.mock.calls)
    expect(logged).toContain('"params":["client_id","client_secret","code"]')
    expect(logged).toContain('"has_redirect_uri":false')
    expect(logged).not.toContain('secret-a')
    expect(logged).not.toContain('the-code')
    log.mockRestore()
  })

  it('does not burn the remaining secrets on an expired code', async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse(
        { error: { message: 'This authorization code has expired.', code: 100, fbtrace_id: 'T' } },
        400,
      ),
    )
    vi.stubGlobal('fetch', fetchMock)

    await expect(
      exchangeCodeForToken({ code: 'c', appId: '1', appSecrets: ['a', 'b'] }),
    ).rejects.toMatchObject({
      name: 'MetaApiError',
      code: 100,
      fbtraceId: 'T',
      message: 'This authorization code has expired.',
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})

describe('finish events', () => {
  it('recognises every FINISH variant, documented or not', () => {
    expect(isEmbeddedSignupFinishEvent('FINISH')).toBe(true)
    expect(isEmbeddedSignupFinishEvent('FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING')).toBe(true)
    expect(isEmbeddedSignupFinishEvent('FINISH_ONLY_WABA')).toBe(true)
    expect(isEmbeddedSignupFinishEvent('FINISH_GRANT_ONLY_API_ACCESS')).toBe(true)
    expect(isEmbeddedSignupFinishEvent('FINISH_SOMETHING_NEW')).toBe(true)
  })

  it('rejects everything else', () => {
    expect(isEmbeddedSignupFinishEvent('CANCEL')).toBe(false)
    expect(isEmbeddedSignupFinishEvent('ERROR')).toBe(false)
    expect(isEmbeddedSignupFinishEvent('FINISHED')).toBe(false)
    expect(isEmbeddedSignupFinishEvent('finish')).toBe(false)
    expect(isEmbeddedSignupFinishEvent(undefined)).toBe(false)
  })

  it('skips /register for coexistence numbers', () => {
    expect(shouldRegisterNumber('FINISH')).toBe(true)
    expect(shouldRegisterNumber('FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING')).toBe(false)
  })
})

describe('listGrantedWabaIds', () => {
  it('asks debug_token with the app token and returns the WhatsApp target ids', async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        data: {
          is_valid: true,
          granular_scopes: [
            { scope: 'business_management', target_ids: ['999'] },
            { scope: 'whatsapp_business_management', target_ids: ['111', '222'] },
            { scope: 'whatsapp_business_messaging', target_ids: ['222', 333] },
          ],
        },
      }),
    )
    vi.stubGlobal('fetch', fetchMock)

    const ids = await listGrantedWabaIds({
      accessToken: 'biz-token',
      appId: '123',
      appSecrets: ['secret'],
    })

    expect(ids).toEqual(['111', '222', '333'])
    const [url] = fetchMock.mock.calls[0] as unknown as [URL]
    expect(url.origin + url.pathname).toBe('https://graph.facebook.com/v21.0/debug_token')
    expect(Object.fromEntries(url.searchParams)).toEqual({
      input_token: 'biz-token',
      access_token: '123|secret',
    })
  })

  it('returns nothing when the token names no WABA', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse({
          data: { is_valid: true, granular_scopes: [{ scope: 'whatsapp_business_management' }] },
        }),
      ),
    )

    expect(
      await listGrantedWabaIds({ accessToken: 't', appId: '1', appSecrets: ['s'] }),
    ).toEqual([])
  })

  it('tries the next secret when one is refused', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({ error: { message: 'Invalid OAuth access token signature.', code: 190 } }, 400),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          data: { granular_scopes: [{ scope: 'whatsapp_business_management', target_ids: ['7'] }] },
        }),
      )
    vi.stubGlobal('fetch', fetchMock)

    expect(
      await listGrantedWabaIds({ accessToken: 't', appId: '1', appSecrets: ['a', 'b'] }),
    ).toEqual(['7'])
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('throws the error from Meta when no secret is accepted', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse({ error: { message: 'Invalid OAuth access token.', code: 190, fbtrace_id: 'T' } }, 400),
      ),
    )

    await expect(
      listGrantedWabaIds({ accessToken: 't', appId: '1', appSecrets: ['a'] }),
    ).rejects.toMatchObject({ name: 'MetaApiError', code: 190, fbtraceId: 'T' })
  })
})

describe('pickSignupPhoneNumber', () => {
  const a = { wabaId: 'w1', phoneNumberId: '1', displayPhoneNumber: null }
  const b = { wabaId: 'w2', phoneNumberId: '2', displayPhoneNumber: null }

  it('takes the only number', () => {
    expect(pickSignupPhoneNumber([a], {})).toEqual({ kind: 'found', candidate: a })
  })

  it('reports none when there are no numbers', () => {
    expect(pickSignupPhoneNumber([], {})).toEqual({ kind: 'none' })
  })

  it('takes the number the popup named, and nothing else', () => {
    expect(pickSignupPhoneNumber([a, b], { requestedPhoneNumberId: '2' })).toEqual({
      kind: 'found',
      candidate: b,
    })
    expect(pickSignupPhoneNumber([a], { requestedPhoneNumberId: '9' })).toEqual({ kind: 'none' })
  })

  it('prefers the number already connected', () => {
    expect(pickSignupPhoneNumber([a, b], { currentPhoneNumberId: '2' })).toEqual({
      kind: 'found',
      candidate: b,
    })
  })

  it('does not guess between several numbers', () => {
    expect(pickSignupPhoneNumber([a, b], { currentPhoneNumberId: '9' })).toEqual({
      kind: 'ambiguous',
      candidates: [a, b],
    })
  })
})

describe('isNumberOnBusinessApp', () => {
  it('is true only when Meta says so', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ id: '1', is_on_biz_app: true })))
    expect(await isNumberOnBusinessApp({ phoneNumberId: '1', accessToken: 't' })).toBe(true)

    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ id: '1' })))
    expect(await isNumberOnBusinessApp({ phoneNumberId: '1', accessToken: 't' })).toBe(false)
  })

  it('answers false when the question fails', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ error: { message: 'nope' } }, 400)))
    expect(await isNumberOnBusinessApp({ phoneNumberId: '1', accessToken: 't' })).toBe(false)

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('network')
      }),
    )
    expect(await isNumberOnBusinessApp({ phoneNumberId: '1', accessToken: 't' })).toBe(false)
  })
})

describe('generateRegistrationPin', () => {
  it('always returns exactly six digits', () => {
    for (let i = 0; i < 200; i += 1) {
      expect(generateRegistrationPin()).toMatch(/^\d{6}$/)
    }
  })
})
