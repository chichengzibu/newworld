import { describe, expect, it } from 'vitest'
import {
  isLoopbackOpenAiCompatibleEndpoint,
  isProviderReadyForRequest,
} from '../../../electron/llm/providerCredentials'

describe('provider credentials', () => {
  it.each([
    undefined,
    'http://localhost:11434/v1',
    'http://127.0.0.1:11434/v1',
    'http://[::1]:11434/v1',
    'https://localhost:8443/v1',
  ])('accepts loopback OpenAI-compatible endpoint %s', apiBaseUrl => {
    expect(isLoopbackOpenAiCompatibleEndpoint(apiBaseUrl)).toBe(true)
  })

  it.each([
    'https://api.openai.com/v1',
    'http://127.0.0.1.evil.example/v1',
    'http://localhost.evil.example/v1',
    'ftp://localhost/v1',
    'not-a-url',
  ])('rejects non-loopback or malformed endpoint %s', apiBaseUrl => {
    expect(isLoopbackOpenAiCompatibleEndpoint(apiBaseUrl)).toBe(false)
  })

  it('accepts an enabled keyless local OpenAI-compatible provider', () => {
    expect(isProviderReadyForRequest({
      provider: 'openai-compatible',
      enabled: true,
      apiKey: '',
      apiBaseUrl: 'http://127.0.0.1:11434/v1',
    })).toBe(true)
  })

  it('rejects a keyless OpenAI-compatible provider on a remote endpoint', () => {
    expect(isProviderReadyForRequest({
      provider: 'openai-compatible',
      enabled: true,
      apiKey: '',
      apiBaseUrl: 'https://api.example.com/v1',
    })).toBe(false)
  })

  it('requires credentials for cloud-native providers even on loopback URLs', () => {
    for (const provider of ['openai', 'anthropic', 'zhipu'] as const) {
      expect(isProviderReadyForRequest({
        provider,
        enabled: true,
        apiKey: '',
        apiBaseUrl: 'http://127.0.0.1:11434/v1',
      })).toBe(false)
    }
  })

  it('treats whitespace-only credentials as missing', () => {
    expect(isProviderReadyForRequest({
      provider: 'openai',
      enabled: true,
      apiKey: '   ',
    })).toBe(false)
  })

  it('rejects disabled local providers', () => {
    expect(isProviderReadyForRequest({
      provider: 'openai-compatible',
      enabled: false,
      apiBaseUrl: 'http://localhost:11434/v1',
    })).toBe(false)
  })
})
