import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  embeddedSignupCredentials,
  exchangeCodeForToken,
  generateRegistrationPin,
  isEmbeddedSignupFinishEvent,
  shouldRegisterNumber,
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

  it('prefers the server-side app id', () => {
    expect(
      embeddedSignupCredentials({
        META_APP_ID: 'server',
        NEXT_PUBLIC_META_APP_ID: 'public',
        META_APP_SECRET: 's',
      })?.appId,
    ).toBe('server')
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
  it('recognises the documented finish events only', () => {
    expect(isEmbeddedSignupFinishEvent('FINISH')).toBe(true)
    expect(isEmbeddedSignupFinishEvent('FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING')).toBe(true)
    expect(isEmbeddedSignupFinishEvent('CANCEL')).toBe(false)
    expect(isEmbeddedSignupFinishEvent(undefined)).toBe(false)
  })

  it('skips /register for coexistence numbers', () => {
    expect(shouldRegisterNumber('FINISH')).toBe(true)
    expect(shouldRegisterNumber('FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING')).toBe(false)
  })
})

describe('generateRegistrationPin', () => {
  it('always returns exactly six digits', () => {
    for (let i = 0; i < 200; i += 1) {
      expect(generateRegistrationPin()).toMatch(/^\d{6}$/)
    }
  })
})
