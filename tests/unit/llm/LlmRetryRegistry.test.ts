import { describe, expect, it } from 'vitest'
import { LlmRetryRegistry, llmRetryRouteKey } from '../../../electron/agent/LlmRetryRegistry'

const routeA = { provider: 'openai', apiBaseUrl: 'https://provider-a.example/v1/' }
const routeB = { provider: 'openai-compatible', apiBaseUrl: 'http://127.0.0.1:11434/v1' }

describe('LlmRetryRegistry', () => {
  it('normalizes route keys without credentials or model-specific state', () => {
    expect(llmRetryRouteKey(routeA)).toBe(
      llmRetryRouteKey({ provider: 'OPENAI', apiBaseUrl: 'https://provider-a.example/v1' }),
    )
    expect(llmRetryRouteKey(routeA)).not.toBe(llmRetryRouteKey(routeB))
  })

  it('uses the configured total-attempt budget', async () => {
    let calls = 0
    const registry = new LlmRetryRegistry({
      random: () => 0,
      sleep: async () => {},
    })
    const policy = registry.get(routeA, 2)

    await expect(policy.execute(async () => {
      calls++
      throw new Error('HTTP 503: unavailable')
    })).rejects.toThrow('HTTP 503')

    expect(calls).toBe(2)
  })

  it('keeps circuit breakers isolated per provider endpoint', async () => {
    const registry = new LlmRetryRegistry({
      failureThreshold: 1,
      recoveryTimeoutMs: 60_000,
      random: () => 0,
      sleep: async () => {},
    })

    await expect(registry.get(routeA, 1).execute(async () => {
      throw new Error('HTTP 500: provider A down')
    })).rejects.toThrow('provider A down')
    expect(registry.breakerState(routeA, 1).state).toBe('open')

    await expect(registry.get(routeB, 1).execute(async () => 'provider B ok'))
      .resolves.toBe('provider B ok')
    expect(registry.breakerState(routeB, 1).state).toBe('closed')
  })
})
