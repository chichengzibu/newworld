// @vitest-environment node

import { afterEach, describe, expect, it, vi } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { pathToFileURL } from 'node:url'
import { McpServerRequestHandler } from '../../electron/mcp/McpServerRequestHandler'

const tempDirs: string[] = []

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-mcp-request-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('McpServerRequestHandler', () => {
  it('只暴露显式 roots，并声明 list_changed', async () => {
    const allowed = tempDir()
    const handler = new McpServerRequestHandler({
      serverName: 'roots-server',
      capabilities: { roots: { enabled: true } },
      roots: [allowed],
    })

    expect(handler.getClientCapabilities()).toEqual({
      roots: { listChanged: true },
    })
    await expect(handler.handle({
      jsonrpc: '2.0',
      id: 1,
      method: 'roots/list',
    })).resolves.toEqual({
      jsonrpc: '2.0',
      id: 1,
      result: {
        roots: [{
          uri: pathToFileURL(fs.realpathSync(allowed)).toString(),
          name: path.basename(fs.realpathSync(allowed)),
        }],
      },
    })
  })

  it('动态更新 roots 时校验目录并保留旧值作为通知失败回滚点', async () => {
    const first = tempDir()
    const second = tempDir()
    const handler = new McpServerRequestHandler({
      serverName: 'dynamic-roots',
      capabilities: { roots: { enabled: true } },
      roots: [first],
    })

    const update = handler.updateRoots([second, second])
    expect(update.changed).toBe(true)
    expect(update.previous).toHaveLength(1)
    expect(update.current).toEqual([{
      uri: pathToFileURL(fs.realpathSync(second)).toString(),
      name: path.basename(fs.realpathSync(second)),
    }])

    expect(() => handler.updateRoots([path.join(second, 'missing')]))
      .toThrow('MCP root is not an existing directory')
    await expect(handler.handle({
      jsonrpc: '2.0',
      id: 18,
      method: 'roots/list',
    })).resolves.toMatchObject({
      result: { roots: update.current },
    })

    handler.restoreRoots(update.previous)
    await expect(handler.handle({
      jsonrpc: '2.0',
      id: 19,
      method: 'roots/list',
    })).resolves.toMatchObject({
      result: { roots: update.previous },
    })
  })

  it('未声明的能力直接拒绝，不把 sampling 当成隐式可用', async () => {
    const sample = vi.fn()
    const handler = new McpServerRequestHandler({
      serverName: 'no-sampling',
      capabilities: { roots: { enabled: true } },
      sample,
    })

    await expect(handler.handle({
      jsonrpc: '2.0',
      id: 2,
      method: 'sampling/createMessage',
      params: { messages: [] },
    })).resolves.toMatchObject({
      id: 2,
      error: {
        code: -32601,
        message: expect.stringContaining('sampling is disabled'),
      },
    })
    expect(sample).not.toHaveBeenCalled()
  })

  it('未声明的 roots 请求也拒绝，而不是返回空目录冒充支持', async () => {
    const handler = new McpServerRequestHandler({
      serverName: 'no-roots',
      capabilities: {},
    })

    await expect(handler.handle({
      jsonrpc: '2.0',
      id: 6,
      method: 'roots/list',
    })).resolves.toMatchObject({
      id: 6,
      error: {
        code: -32601,
        message: expect.stringContaining('roots is disabled'),
      },
    })
    expect(() => handler.updateRoots([])).toThrow('roots is disabled')
  })

  it('sampling 使用显式策略、忽略模型提示且不开放工具调用', async () => {
    const sample = vi.fn().mockResolvedValue({
      ok: true,
      provider: 'openai-compatible',
      content: 'bounded response',
      model: 'local-model',
      durationMs: 3,
      finishReason: 'stop',
    })
    const audit = vi.fn()
    const handler = new McpServerRequestHandler({
      serverName: 'sampling-server',
      capabilities: {
        sampling: {
          enabled: true,
          maxTokens: 32,
          maxRequestsPerMinute: 2,
          maxConcurrent: 1,
        },
      },
      sample,
      audit,
    })

    await expect(handler.handle({
      jsonrpc: '2.0',
      id: 3,
      method: 'sampling/createMessage',
      params: {
        systemPrompt: 'Be concise.',
        messages: [{
          role: 'user',
          content: { type: 'text', text: 'Summarize this.' },
        }],
        maxTokens: 999,
        temperature: 9,
        modelPreferences: { hints: [{ name: 'expensive-model' }] },
        tools: [{ name: 'must-not-run' }],
      },
    })).resolves.toMatchObject({
      id: 3,
      result: {
        role: 'assistant',
        content: { type: 'text', text: 'bounded response' },
        model: 'local-model',
      },
    })

    expect(sample).toHaveBeenCalledOnce()
    expect(sample.mock.calls[0][0]).toMatchObject({
      model: '',
      maxTokens: 32,
      temperature: 2,
      messages: [
        { role: 'system', content: 'Be concise.' },
        { role: 'user', content: 'Summarize this.' },
      ],
    })
    expect(sample.mock.calls[0][0].tools).toBeUndefined()
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({
      server: 'sampling-server',
      method: 'sampling/createMessage',
      outcome: 'allowed',
    }))
  })

  it('sampling 对全部消息统一执行图片与内容片段预算', async () => {
    const sample = vi.fn().mockResolvedValue({
      ok: true,
      provider: 'openai-compatible',
      content: 'must not run',
      model: 'local',
      durationMs: 1,
    })
    const handler = new McpServerRequestHandler({
      serverName: 'sampling-budget',
      capabilities: {
        sampling: {
          enabled: true,
          maxTokens: 16,
        },
      },
      sample,
    })
    const image = 'A'.repeat(4_300_000)
    const imageMessages = [1, 2].map(() => ({
      role: 'user',
      content: {
        type: 'image',
        data: image,
        mimeType: 'image/png',
      },
    }))

    await expect(handler.handle({
      jsonrpc: '2.0',
      id: 7,
      method: 'sampling/createMessage',
      params: { messages: imageMessages },
    })).resolves.toMatchObject({
      id: 7,
      error: {
        code: -32602,
        message: expect.stringContaining('images exceed the input budget'),
      },
    })

    await expect(handler.handle({
      jsonrpc: '2.0',
      id: 8,
      method: 'sampling/createMessage',
      params: {
        messages: [{
          role: 'user',
          content: Array.from({ length: 65 }, () => ({ type: 'text', text: 'x' })),
        }],
      },
    })).resolves.toMatchObject({
      id: 8,
      error: {
        code: -32602,
        message: expect.stringContaining('too many sampling content parts'),
      },
    })
    expect(sample).not.toHaveBeenCalled()
  })

  it('sampling 超过每分钟预算后拒绝', async () => {
    const sample = vi.fn().mockResolvedValue({
      ok: true,
      provider: 'openai-compatible',
      content: 'ok',
      model: 'local',
      durationMs: 1,
    })
    const handler = new McpServerRequestHandler({
      serverName: 'rate-limited',
      capabilities: {
        sampling: {
          enabled: true,
          maxRequestsPerMinute: 1,
          maxConcurrent: 1,
          maxTokens: 16,
        },
      },
      sample,
    })
    const request = {
      jsonrpc: '2.0' as const,
      id: 4,
      method: 'sampling/createMessage',
      params: {
        messages: [{ role: 'user', content: { type: 'text', text: 'hello' } }],
      },
    }

    await expect(handler.handle(request)).resolves.toMatchObject({ result: { role: 'assistant' } })
    await expect(handler.handle({ ...request, id: 5 })).resolves.toMatchObject({
      id: 5,
      error: { code: -32000, message: expect.stringContaining('rate limit') },
    })
    expect(sample).toHaveBeenCalledOnce()
  })

  it('elicitation 默认不声明，显式开启后返回受 schema 约束的用户输入', async () => {
    const disabled = new McpServerRequestHandler({
      serverName: 'no-elicitation',
      capabilities: {},
    })
    expect(disabled.getClientCapabilities()).not.toHaveProperty('elicitation')

    const elicit = vi.fn().mockResolvedValue({
      action: 'accept',
      content: { name: 'Ada', count: 2, confirmed: true },
    })
    const audit = vi.fn()
    const handler = new McpServerRequestHandler({
      serverName: 'interactive',
      capabilities: {
        elicitation: {
          enabled: true,
          maxRequestsPerMinute: 2,
          maxConcurrent: 1,
          maxFields: 4,
        },
      },
      elicit,
      audit,
    })

    expect(handler.getClientCapabilities()).toEqual({
      elicitation: {},
    })
    await expect(handler.handle({
      jsonrpc: '2.0',
      id: 9,
      method: 'elicitation/create',
      params: {
        message: 'Confirm deployment details.',
        requestedSchema: {
          type: 'object',
          properties: {
            name: { type: 'string', title: 'Name', maxLength: 20 },
            count: { type: 'integer', minimum: 1, maximum: 3 },
            confirmed: { type: 'boolean' },
          },
          required: ['name', 'confirmed'],
        },
      },
    })).resolves.toEqual({
      jsonrpc: '2.0',
      id: 9,
      result: {
        action: 'accept',
        content: { name: 'Ada', count: 2, confirmed: true },
      },
    })
    expect(elicit).toHaveBeenCalledWith({
      server: 'interactive',
      message: 'Confirm deployment details.',
      requestedSchema: {
        type: 'object',
        properties: {
          name: { type: 'string', title: 'Name', maxLength: 20 },
          count: { type: 'integer', minimum: 1, maximum: 3 },
          confirmed: { type: 'boolean' },
        },
        required: ['name', 'confirmed'],
      },
    })
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({
      server: 'interactive',
      method: 'elicitation/create',
      outcome: 'allowed',
    }))
  })

  it('elicitation 拒绝嵌套 schema 和危险字段名，不显示 UI', async () => {
    const elicit = vi.fn()
    const handler = new McpServerRequestHandler({
      serverName: 'schema-guard',
      capabilities: { elicitation: { enabled: true } },
      elicit,
    })

    await expect(handler.handle({
      jsonrpc: '2.0',
      id: 10,
      method: 'elicitation/create',
      params: {
        message: 'Nested input',
        requestedSchema: {
          type: 'object',
          properties: {
            nested: { type: 'object', properties: {} },
          },
        },
      },
    })).resolves.toMatchObject({
      id: 10,
      error: {
        code: -32602,
        message: expect.stringContaining('unsupported elicitation field type'),
      },
    })

    await expect(handler.handle({
      jsonrpc: '2.0',
      id: 11,
      method: 'elicitation/create',
      params: {
        message: 'Prototype pollution attempt',
        requestedSchema: {
          type: 'object',
          properties: JSON.parse('{"__proto__":{"type":"string"}}'),
        },
      },
    })).resolves.toMatchObject({
      id: 11,
      error: {
        code: -32602,
        message: expect.stringContaining('field name is invalid'),
      },
    })
    expect(elicit).not.toHaveBeenCalled()
  })

  it('elicitation 拒绝非法 required 项和超出范围的默认值', async () => {
    const elicit = vi.fn()
    const handler = new McpServerRequestHandler({
      serverName: 'default-guard',
      capabilities: { elicitation: { enabled: true } },
      elicit,
    })

    await expect(handler.handle({
      jsonrpc: '2.0',
      id: 16,
      method: 'elicitation/create',
      params: {
        message: 'Invalid required list',
        requestedSchema: {
          type: 'object',
          properties: { name: { type: 'string' } },
          required: [1],
        },
      },
    })).resolves.toMatchObject({
      id: 16,
      error: { message: expect.stringContaining('required fields are invalid') },
    })

    await expect(handler.handle({
      jsonrpc: '2.0',
      id: 17,
      method: 'elicitation/create',
      params: {
        message: 'Invalid numeric default',
        requestedSchema: {
          type: 'object',
          properties: {
            count: { type: 'integer', minimum: 2, default: 1 },
          },
        },
      },
    })).resolves.toMatchObject({
      id: 17,
      error: { message: expect.stringContaining('default is invalid') },
    })
    expect(elicit).not.toHaveBeenCalled()
  })

  it('elicitation 拒绝未知字段、错误类型和缺失必填字段', async () => {
    const handler = new McpServerRequestHandler({
      serverName: 'content-guard',
      capabilities: { elicitation: { enabled: true } },
      elicit: vi.fn()
        .mockResolvedValueOnce({
          action: 'accept',
          content: { name: 'Ada', extra: 'must not pass' },
        })
        .mockResolvedValueOnce({
          action: 'accept',
          content: { name: 7 },
        })
        .mockResolvedValueOnce({
          action: 'accept',
          content: {},
        }),
    })
    const params = {
      message: 'Provide a name',
      requestedSchema: {
        type: 'object',
        properties: {
          name: { type: 'string' },
        },
        required: ['name'],
      },
    }

    await expect(handler.handle({
      jsonrpc: '2.0',
      id: 12,
      method: 'elicitation/create',
      params,
    })).resolves.toMatchObject({
      id: 12,
      error: { message: expect.stringContaining('unknown field') },
    })
    await expect(handler.handle({
      jsonrpc: '2.0',
      id: 13,
      method: 'elicitation/create',
      params,
    })).resolves.toMatchObject({
      id: 13,
      error: { message: expect.stringContaining('wrong type') },
    })
    await expect(handler.handle({
      jsonrpc: '2.0',
      id: 14,
      method: 'elicitation/create',
      params,
    })).resolves.toMatchObject({
      id: 14,
      error: { message: expect.stringContaining('missing required field') },
    })
  })

  it('elicitation 超时按取消返回且不泄漏表单内容', async () => {
    vi.useFakeTimers()
    try {
      const handler = new McpServerRequestHandler({
        serverName: 'slow-ui',
        capabilities: {
          elicitation: {
            enabled: true,
            timeoutMs: 5_000,
          },
        },
        elicit: () => new Promise(() => {}),
        audit: vi.fn(),
      })
      const pending = handler.handle({
        jsonrpc: '2.0',
        id: 15,
        method: 'elicitation/create',
        params: {
          message: 'Never answered',
          requestedSchema: {
            type: 'object',
            properties: { secret: { type: 'string' } },
          },
        },
      })
      await vi.advanceTimersByTimeAsync(5_000)
      await expect(pending).resolves.toEqual({
        jsonrpc: '2.0',
        id: 15,
        result: { action: 'cancel' },
      })
    } finally {
      vi.useRealTimers()
    }
  })
})
