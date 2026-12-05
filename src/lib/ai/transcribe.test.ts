import { describe, expect, it } from 'vitest'
import { audioFileName, transcribeTarget } from './transcribe'
import { languageName } from './translate'
import type { AiConfig } from './types'

const base: AiConfig = {
  provider: 'openai',
  model: 'gpt-4o-mini',
  baseUrl: null,
  apiKey: 'sk-main',
  systemPrompt: null,
  isActive: true,
  autoReplyEnabled: false,
  autoReplyMaxPerConversation: 3,
  autoReplyDelaySeconds: 0,
  handoffAgentId: null,
  embeddingsApiKey: null,
}

describe('transcribeTarget', () => {
  it('uses OpenAI with the main key', () => {
    expect(transcribeTarget(base)).toEqual({
      url: 'https://api.openai.com/v1/audio/transcriptions',
      apiKey: 'sk-main',
    })
  })
  it('uses an OpenAI-compatible base URL', () => {
    const target = transcribeTarget({ ...base, provider: 'openai_compatible', baseUrl: 'https://api.groq.com/openai/v1' })
    expect(target?.url).toBe('https://api.groq.com/openai/v1/audio/transcriptions')
  })
  it('falls back to the embeddings key for Anthropic, or gives up', () => {
    expect(transcribeTarget({ ...base, provider: 'anthropic', embeddingsApiKey: 'sk-emb' })?.apiKey).toBe('sk-emb')
    expect(transcribeTarget({ ...base, provider: 'anthropic' })).toBeNull()
  })
})

describe('audioFileName', () => {
  it('maps WhatsApp audio types to extensions', () => {
    expect(audioFileName('audio/ogg; codecs=opus')).toBe('voice.ogg')
    expect(audioFileName('audio/mpeg')).toBe('voice.mp3')
    expect(audioFileName('audio/mp4')).toBe('voice.m4a')
    expect(audioFileName('application/octet-stream')).toBe('voice.ogg')
  })
})

describe('languageName', () => {
  it('names app locales and defaults to English', () => {
    expect(languageName('es')).toBe('Spanish')
    expect(languageName('pt-BR')).toBe('Portuguese')
    expect(languageName('xx')).toBe('English')
  })
})
