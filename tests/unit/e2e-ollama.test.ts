import { describe, expect, it, vi } from 'vitest'
import { prewarmE2eOllama } from '../../scripts/lib/e2e-ollama.mjs'

function jsonResponse(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

describe('E2E Ollama preflight', () => {
  it('checks the configured model and warms it with a long keep-alive', async () => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(jsonResponse({
        models: [{ name: 'qwen3.5:9b' }, { name: 'other:latest' }],
      }))
      .mockResolvedValueOnce(jsonResponse({ response: '2', done: true }))

    const result = await prewarmE2eOllama({
      fetchImpl,
      baseUrl: 'http://127.0.0.1:11434/',
      model: 'qwen3.5:9b',
    })

    expect(result).toMatchObject({
      model: 'qwen3.5:9b',
      keepAlive: '1h',
    })
    expect(fetchImpl).toHaveBeenCalledTimes(2)
    expect(fetchImpl.mock.calls[0][0]).toBe('http://127.0.0.1:11434/api/tags')
    expect(fetchImpl.mock.calls[1][0]).toBe('http://127.0.0.1:11434/api/generate')
    expect(JSON.parse(fetchImpl.mock.calls[1][1].body)).toMatchObject({
      model: 'qwen3.5:9b',
      keep_alive: '1h',
      stream: false,
    })
  })

  it('fails before Playwright starts when the required model is missing', async () => {
    const fetchImpl = vi.fn().mockResolvedValueOnce(jsonResponse({
      models: [{ name: 'other:latest' }],
    }))

    await expect(prewarmE2eOllama({
      fetchImpl,
      baseUrl: 'http://127.0.0.1:11434',
      model: 'qwen3.5:9b',
    })).rejects.toThrow('Ollama model qwen3.5:9b is unavailable')
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('surfaces prewarm HTTP failures with bounded response detail', async () => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ models: [{ name: 'qwen3.5:9b' }] }))
      .mockResolvedValueOnce(new Response('model load failed', { status: 500 }))

    await expect(prewarmE2eOllama({
      fetchImpl,
      baseUrl: 'http://127.0.0.1:11434',
      model: 'qwen3.5:9b',
    })).rejects.toThrow('Ollama prewarm failed: HTTP 500 model load failed')
  })
})
