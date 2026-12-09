import { DEFAULT_API_BASE, type LlmProvider } from './types'

const LOOPBACK_HOSTNAMES = new Set([
  'localhost',
  '127.0.0.1',
  '[::1]',
  '::1',
])

export interface ProviderCredentialState {
  provider: LlmProvider
  enabled: boolean
  apiKey?: string
  apiBaseUrl?: string
}

/** OpenAI-compatible services on loopback commonly run without authentication. */
export function isLoopbackOpenAiCompatibleEndpoint(apiBaseUrl?: string): boolean {
  const candidate = apiBaseUrl?.trim() || DEFAULT_API_BASE['openai-compatible']
  try {
    const url = new URL(candidate)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false
    return LOOPBACK_HOSTNAMES.has(url.hostname.toLowerCase())
  } catch {
    return false
  }
}

/**
 * A stored provider is selectable only when enabled and either authenticated
 * or an explicitly local OpenAI-compatible endpoint.
 */
export function isProviderReadyForRequest(config: ProviderCredentialState): boolean {
  if (!config.enabled) return false
  if (config.apiKey?.trim()) return true
  return config.provider === 'openai-compatible'
    && isLoopbackOpenAiCompatibleEndpoint(config.apiBaseUrl)
}
