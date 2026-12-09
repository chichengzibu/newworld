import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => '/tmp/newworld-ollama-native-test') },
}))
vi.mock('electron-log', () => ({
  default: {
    info: () => {}, warn: () => {}, error: () => {}, debug: () => {},
    transports: { file: { resolvePathFn: () => {}, maxSize: 0, format: '' }, console: { level: 'info' } },
  },
}))

import { OllamaAdapter, resolveOllamaNativeBaseUrl } from '../../../electron/llm/adapters/ollama'
import type { LlmConfig } from '../../../electron/llm/types'

const config: LlmConfig = {
  provider: 'openai-compatible',
  apiKey: '',
  apiBaseUrl: 'https://ollama.example/v1',
  apiFlavor: 'ollama',
  contextWindow: 8192,
  enabled: true,
  updatedAt: 0,
}

function streamResponse(lines: string[]): any {
  const encoder = new TextEncoder()
  return {
    ok: true,
    status: 200,
    body: new ReadableStream({
      start(controller) {
        for (const line of lines) controller.enqueue(encoder.encode(`${line}\n`))
        controller.close()
      },
    }),
  }
}

describe('Ollama native adapter', () => {
  const fetchMock = vi.fn()

  beforeEach(() => {
    fetchMock.mockReset()
    vi.stubGlobal('fetch', fetchMock)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('uses /api/chat and applies bounded context plus thinking disabled', async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        message: { role: 'assistant', content: '2' },
        done_reason: 'stop',
        prompt_eval_count: 16,
        eval_count: 1,
      }),
    })

    const adapter = new OllamaAdapter()
    const result = await adapter.chat(config, {
      model: 'qwen3.5:9b',
      messages: [{ role: 'user', content: '1+1=?' }],
      maxTokens: 32,
    })

    expect(result).toMatchObject({
      ok: true,
      content: '2',
      finishReason: 'stop',
      usage: { promptTokens: 16, completionTokens: 1, totalTokens: 17 },
    })
    expect(fetchMock.mock.calls[0][0]).toBe('https://ollama.example/api/chat')
    const body = JSON.parse(fetchMock.mock.calls[0][1].body)
    expect(body.think).toBe(false)
    expect(body.stream).toBe(false)
    expect(body.options).toMatchObject({
      num_ctx: 8192,
      num_predict: 32,
    })
    expect(body.messages[0]).toEqual({ role: 'user', content: '1+1=?' })
  })

  it('streams content, thinking, tool calls and usage from native NDJSON', async () => {
    fetchMock.mockResolvedValueOnce(streamResponse([
      JSON.stringify({ message: { content: '你' }, done: false }),
      JSON.stringify({ message: { thinking: '先分析' }, done: false }),
      JSON.stringify({
        message: {
          content: '好',
          tool_calls: [{
            function: { name: 'Read', arguments: { file_path: 'a.txt' } },
          }],
        },
        done: false,
      }),
      JSON.stringify({
        message: { content: '' },
        done: true,
        done_reason: 'stop',
        prompt_eval_count: 20,
        eval_count: 3,
      }),
    ]))

    const adapter = new OllamaAdapter()
    const chunks: any[] = []
    for await (const chunk of adapter.streamChat(config, {
      model: 'qwen3.5:9b',
      messages: [{ role: 'user', content: '读文件' }],
    })) {
      chunks.push(chunk)
    }

    expect(chunks.filter((chunk) => chunk.type === 'content')).toHaveLength(2)
    expect(chunks.find((chunk) => chunk.type === 'thinking')?.accumulated.reasoning).toBe('先分析')
    expect(chunks.find((chunk) => chunk.type === 'tool_call')?.toolCall).toEqual({
      id: expect.any(String),
      type: 'function',
      function: { name: 'Read', arguments: '{"file_path":"a.txt"}' },
    })
    expect(chunks.find((chunk) => chunk.type === 'usage')?.usage).toEqual({
      promptTokens: 20,
      completionTokens: 3,
      totalTokens: 23,
    })
    expect(chunks.at(-1)).toMatchObject({
      type: 'done',
      finishReason: 'stop',
      accumulated: { content: '你好', reasoning: '先分析' },
    })
  })

  it('normalizes native base URLs without changing non-v1 prefixes', () => {
    expect(resolveOllamaNativeBaseUrl('http://127.0.0.1:11434/v1')).toBe('http://127.0.0.1:11434')
    expect(resolveOllamaNativeBaseUrl('https://proxy.example/ollama/api/')).toBe('https://proxy.example/ollama')
    expect(resolveOllamaNativeBaseUrl('https://proxy.example/ollama/v1/')).toBe('https://proxy.example/ollama')
  })
})
