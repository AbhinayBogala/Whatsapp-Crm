import { describe, expect, it, vi } from 'vitest'
import {
  generateOpenAiCompatible,
  normalizeOpenAiCompatibleBaseUrl,
  readFailedGeneration,
  reasoningParams,
} from './openai-compatible'

describe('normalizeOpenAiCompatibleBaseUrl', () => {
  it('appends /chat/completions to a base URL', () => {
    expect(normalizeOpenAiCompatibleBaseUrl('https://8.8.8.8/v1')).toBe(
      'https://8.8.8.8/v1/chat/completions',
    )
  })

  it('does not duplicate an existing endpoint path', () => {
    expect(
      normalizeOpenAiCompatibleBaseUrl('https://8.8.8.8/v1/chat/completions'),
    ).toBe('https://8.8.8.8/v1/chat/completions')
  })

  it('accepts http for explicitly allow-listed self-hosted servers', () => {
    const previous = process.env.AI_PROVIDER_ALLOWED_PRIVATE_HOSTS
    process.env.AI_PROVIDER_ALLOWED_PRIVATE_HOSTS = '127.0.0.1'
    try {
      expect(normalizeOpenAiCompatibleBaseUrl('http://127.0.0.1:11434/v1')).toBe(
        'http://127.0.0.1:11434/v1/chat/completions',
      )
    } finally {
      if (previous === undefined) delete process.env.AI_PROVIDER_ALLOWED_PRIVATE_HOSTS
      else process.env.AI_PROVIDER_ALLOWED_PRIVATE_HOSTS = previous
    }
  })

  it('rejects plain http for a host that is not allow-listed', () => {
    const previous = process.env.AI_PROVIDER_ALLOWED_PRIVATE_HOSTS
    process.env.AI_PROVIDER_ALLOWED_PRIVATE_HOSTS = '127.0.0.1'
    try {
      expect(() => normalizeOpenAiCompatibleBaseUrl('http://8.8.8.8/v1')).toThrow(
        /must use https:\/\//,
      )
      expect(() => normalizeOpenAiCompatibleBaseUrl('http://api.groq.com/openai/v1')).toThrow(
        /must use https:\/\//,
      )
      expect(() => normalizeOpenAiCompatibleBaseUrl('http://127.0.0.2:11434/v1')).toThrow(
        /must use https:\/\//,
      )
      expect(normalizeOpenAiCompatibleBaseUrl('https://api.groq.com/openai/v1')).toBe(
        'https://api.groq.com/openai/v1/chat/completions',
      )
    } finally {
      if (previous === undefined) delete process.env.AI_PROVIDER_ALLOWED_PRIVATE_HOSTS
      else process.env.AI_PROVIDER_ALLOWED_PRIVATE_HOSTS = previous
    }
  })

  it('rejects plain http when no allow-list is configured', () => {
    const previous = process.env.AI_PROVIDER_ALLOWED_PRIVATE_HOSTS
    delete process.env.AI_PROVIDER_ALLOWED_PRIVATE_HOSTS
    try {
      expect(() => normalizeOpenAiCompatibleBaseUrl('http://127.0.0.1:11434/v1')).toThrow(
        /must use https:\/\//,
      )
    } finally {
      if (previous === undefined) delete process.env.AI_PROVIDER_ALLOWED_PRIVATE_HOSTS
      else process.env.AI_PROVIDER_ALLOWED_PRIVATE_HOSTS = previous
    }
  })

  it('rejects credentials, query strings, fragments, and unsupported protocols', () => {
    expect(() => normalizeOpenAiCompatibleBaseUrl('https://user:pass@8.8.8.8/v1')).toThrow(
      /embedded credentials/,
    )
    expect(() => normalizeOpenAiCompatibleBaseUrl('https://8.8.8.8/v1?x=1')).toThrow(
      /query string or fragment/,
    )
    expect(() => normalizeOpenAiCompatibleBaseUrl('https://8.8.8.8/v1#x')).toThrow(
      /query string or fragment/,
    )
    expect(() => normalizeOpenAiCompatibleBaseUrl('ftp://8.8.8.8/v1')).toThrow(
      /http:\/\/ or https:\/\//,
    )
  })
})

describe('generateOpenAiCompatible', () => {
  it('blocks private addresses by default', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    const previous = process.env.AI_PROVIDER_ALLOWED_PRIVATE_HOSTS
    delete process.env.AI_PROVIDER_ALLOWED_PRIVATE_HOSTS
    try {
      await expect(
        generateOpenAiCompatible({
          apiKey: 'test-key',
          model: 'llama3.2',
          systemPrompt: 'sys',
          messages: [{ role: 'user', content: 'Hi' }],
          timeoutMs: 1000,
          baseUrl: 'https://127.0.0.1:11434/v1',
        }),
      ).rejects.toMatchObject({ code: 'blocked_url', status: 400 })
      expect(fetchMock).not.toHaveBeenCalled()
    } finally {
      if (previous === undefined) delete process.env.AI_PROVIDER_ALLOWED_PRIVATE_HOSTS
      else process.env.AI_PROVIDER_ALLOWED_PRIVATE_HOSTS = previous
    }
  })

  it('allows a private address only when the operator explicitly allow-lists it', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          choices: [{ message: { content: 'Local reply' } }],
          usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    )
    vi.stubGlobal('fetch', fetchMock)

    const previous = process.env.AI_PROVIDER_ALLOWED_PRIVATE_HOSTS
    process.env.AI_PROVIDER_ALLOWED_PRIVATE_HOSTS = '127.0.0.1'
    try {
      const result = await generateOpenAiCompatible({
        apiKey: 'test-key',
        model: 'llama3.2',
        systemPrompt: 'sys',
        messages: [{ role: 'user', content: 'Hi' }],
        timeoutMs: 1000,
        baseUrl: 'http://127.0.0.1:11434/v1',
      })
      expect(result).toEqual({
        text: 'Local reply',
        usage: { promptTokens: 3, completionTokens: 2, totalTokens: 5 },
      })
      expect(fetchMock).toHaveBeenCalledOnce()
    } finally {
      if (previous === undefined) delete process.env.AI_PROVIDER_ALLOWED_PRIVATE_HOSTS
      else process.env.AI_PROVIDER_ALLOWED_PRIVATE_HOSTS = previous
    }
  })

  it('uses manual redirects', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 302 }))
    vi.stubGlobal('fetch', fetchMock)

    await expect(
      generateOpenAiCompatible({
        apiKey: 'test-key',
        model: 'llama3.2',
        systemPrompt: 'sys',
        messages: [{ role: 'user', content: 'Hi' }],
        timeoutMs: 1000,
        baseUrl: 'https://8.8.8.8/v1',
      }),
    ).rejects.toMatchObject({ code: 'provider_error' })

    expect(fetchMock.mock.calls[0][1].redirect).toBe('manual')
  })
})

describe('Groq "Parsing failed" errors', () => {
  const parsingFailed = (failed?: string) =>
    new Response(
      JSON.stringify({
        error: {
          message:
            "Parsing failed. The model generated output that could not be parsed. Please adjust your prompt. See 'failed_generation' for more details.",
          type: 'invalid_request_error',
          ...(failed === undefined ? {} : { failed_generation: failed }),
        },
      }),
      { status: 400, headers: { 'Content-Type': 'application/json' } },
    )
  const ok = (content: string) =>
    new Response(JSON.stringify({ choices: [{ message: { content } }] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })
  const args = {
    apiKey: 'test-key',
    model: 'openai/gpt-oss-120b',
    systemPrompt: 'sys',
    messages: [{ role: 'user' as const, content: 'Hi' }],
    timeoutMs: 1000,
    baseUrl: 'https://8.8.8.8/v1',
  }

  it('readFailedGeneration strips gpt-oss markers', async () => {
    await expect(
      readFailedGeneration(
        parsingFailed('<|channel|>analysis<|message|>think<|end|><|channel|>final<|message|>1. Hello!\n2. Hi'),
      ),
    ).resolves.toBe('1. Hello!\n2. Hi')
    await expect(readFailedGeneration(parsingFailed())).resolves.toBe('')
    await expect(
      readFailedGeneration(new Response(JSON.stringify({ error: { message: 'bad model' } }), { status: 400 })),
    ).resolves.toBeNull()
  })

  it('uses the failed generation text instead of failing', async () => {
    const fetchMock = vi.fn().mockImplementation(async () => parsingFailed('Thanks, we will check.'))
    vi.stubGlobal('fetch', fetchMock)
    const result = await generateOpenAiCompatible(args)
    expect(result.text).toBe('Thanks, we will check.')
    expect(fetchMock).toHaveBeenCalledOnce()
  })

  it('retries once when nothing usable came back', async () => {
    const fetchMock = vi
      .fn()
      .mockImplementationOnce(async () => parsingFailed())
      .mockImplementationOnce(async () => ok('Second try'))
    vi.stubGlobal('fetch', fetchMock)
    await expect(generateOpenAiCompatible(args)).resolves.toMatchObject({ text: 'Second try' })
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('still fails after one retry, and leaves other 400s alone', async () => {
    const fetchMock = vi.fn().mockImplementation(async () => parsingFailed())
    vi.stubGlobal('fetch', fetchMock)
    await expect(generateOpenAiCompatible(args)).rejects.toMatchObject({ code: 'provider_error' })
    expect(fetchMock).toHaveBeenCalledTimes(2)

    const other = vi.fn().mockImplementation(
      async () => new Response(JSON.stringify({ error: { message: 'model not found' } }), { status: 400 }),
    )
    vi.stubGlobal('fetch', other)
    await expect(generateOpenAiCompatible(args)).rejects.toMatchObject({ code: 'provider_error' })
    expect(other).toHaveBeenCalledOnce()
  })
})

describe('reasoningParams', () => {
  it('asks gpt-oss models for low reasoning effort, so short replies come back fast', () => {
    expect(reasoningParams('openai/gpt-oss-120b')).toEqual({ reasoning_effort: 'low' })
    expect(reasoningParams('GPT-OSS-20B')).toEqual({ reasoning_effort: 'low' })
  })

  it('adds nothing for other models', () => {
    expect(reasoningParams('llama-3.3-70b-versatile')).toEqual({})
    expect(reasoningParams('gpt-4o-mini')).toEqual({})
  })
})
