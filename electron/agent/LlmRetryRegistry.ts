import { RetryPolicy, type BreakerSnapshot, type RetryPolicyOptions } from './RetryPolicy'

export interface LlmRetryRoute {
  provider: string
  apiBaseUrl?: string
}

type RegistryOptions = Partial<RetryPolicyOptions> & {
  defaultMaxAttempts?: number
}

const DEFAULT_MAX_ATTEMPTS = 3
const HARD_MAX_ATTEMPTS = 6

function normalizeAttempts(value: number | undefined): number {
  if (!Number.isFinite(value)) return DEFAULT_MAX_ATTEMPTS
  return Math.max(1, Math.min(Math.trunc(value as number), HARD_MAX_ATTEMPTS))
}

function normalizeBaseUrl(value: string | undefined): string {
  return (value ?? '').trim().replace(/\/+$/, '').toLowerCase()
}

export function llmRetryRouteKey(route: LlmRetryRoute, maxAttempts = DEFAULT_MAX_ATTEMPTS): string {
  const provider = route.provider.trim().toLowerCase() || 'unspecified'
  return `${provider}|${normalizeBaseUrl(route.apiBaseUrl)}|${normalizeAttempts(maxAttempts)}`
}

/**
 * Keeps circuit-breaker state isolated per provider endpoint.
 *
 * A shared breaker lets one unavailable provider block every other provider in
 * the same process. The key intentionally excludes credentials and model names:
 * the limit belongs to the upstream endpoint, not to a single conversation.
 */
export class LlmRetryRegistry {
  private readonly policies = new Map<string, RetryPolicy>()
  private readonly retryOptions: Partial<RetryPolicyOptions>
  private readonly defaultMaxAttempts: number

  constructor(options: RegistryOptions = {}) {
    const { defaultMaxAttempts, ...retryOptions } = options
    this.defaultMaxAttempts = normalizeAttempts(defaultMaxAttempts)
    this.retryOptions = retryOptions
  }

  get(route: LlmRetryRoute, maxAttempts = this.defaultMaxAttempts): RetryPolicy {
    const attempts = normalizeAttempts(maxAttempts)
    const key = llmRetryRouteKey(route, attempts)
    let policy = this.policies.get(key)
    if (!policy) {
      policy = new RetryPolicy({
        ...this.retryOptions,
        maxAttempts: attempts,
      })
      this.policies.set(key, policy)
    }
    return policy
  }

  breakerState(route: LlmRetryRoute, maxAttempts = this.defaultMaxAttempts): BreakerSnapshot {
    return this.get(route, maxAttempts).breakerState()
  }

  reset(): void {
    this.policies.clear()
  }
}
