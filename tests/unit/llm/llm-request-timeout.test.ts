import { createServer } from 'node:http'
import { afterEach, describe, expect, it } from 'vitest'
import { LlmClient } from '../../../electron/llm/LlmClient'

describe('LLM request timeout', () => {
  const servers: ReturnType<typeof createServer>[] = []

  afterEach(async () => {
    await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => {
      server.closeAllConnections()
      server.close(() => resolve())
    })))
  })

  it('streaming chat ends with a bounded timeout when the provider never responds', async () => {
    const server = createServer(() => {
      // Intentionally never write headers or a body.
    })
    servers.push(server)
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('test server did not expose a port')

    const chunks = []
    for await (const chunk of LlmClient.getInstance().streamChat({
      model: 'test-model',
      messages: [{ role: 'user', content: 'hello' }],
      config: {
        provider: 'openai-compatible',
        apiKey: 'test-key',
        apiBaseUrl: `http://127.0.0.1:${address.port}/v1`,
        timeoutMs: 1_000,
      },
    })) {
      chunks.push(chunk)
    }

    const errors = chunks.filter((chunk) => chunk.type === 'error')
    expect(errors).toHaveLength(1)
    expect(errors[0].error).toContain('timed out after 1000ms')
  }, 10_000)
})
