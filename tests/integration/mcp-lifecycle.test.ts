// @vitest-environment node

import { afterEach, describe, expect, it } from 'vitest'
import http, { type IncomingMessage, type ServerResponse } from 'node:http'
import { McpManager } from '../../electron/mcp/McpManager'
import type { McpProgressEvent, McpResourceUpdatedEvent } from '../../electron/mcp/types'
import { waitForEvent } from '../helpers/eventual'

const openServers: Array<{ close: () => Promise<void> }> = []

async function listen(
  handler: (req: IncomingMessage, res: ServerResponse) => void | Promise<void>,
): Promise<string> {
  const server = http.createServer((req, res) => {
    void Promise.resolve(handler(req, res)).catch((error) => {
      if (!res.headersSent) res.writeHead(500)
      if (!res.writableEnded) res.end(String(error))
    })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('mock MCP server failed to bind')
  openServers.push({
    close: () => new Promise<void>((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve())
      server.closeAllConnections()
    }),
  })
  return `http://127.0.0.1:${address.port}`
}

async function readJson(req: IncomingMessage): Promise<any> {
  const chunks: Buffer[] = []
  for await (const chunk of req) chunks.push(Buffer.from(chunk))
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

afterEach(async () => {
  await McpManager.getInstance().stopAll()
  await Promise.all(openServers.splice(0).map(server => server.close()))
})

describe('MCP notification lifecycle', () => {
  it('stdio 将 progress 和资源更新交给当前调用，不污染其他 server', async () => {
    const script = String.raw`
      const readline = require('node:readline')
      const rl = readline.createInterface({ input: process.stdin })
      const send = (payload) => process.stdout.write(JSON.stringify(payload) + '\n')
      rl.on('line', (line) => {
        const msg = JSON.parse(line)
        if (msg.method === 'initialize') {
          send({
            jsonrpc: '2.0',
            id: msg.id,
            result: {
              protocolVersion: '2025-06-18',
              capabilities: { tools: {}, resources: { subscribe: true } },
              serverInfo: { name: 'lifecycle-stdio', version: '1.0.0' },
            },
          })
          return
        }
        if (msg.method === 'notifications/initialized') return
        if (msg.method === 'tools/list') {
          send({
            jsonrpc: '2.0',
            id: msg.id,
            result: {
              tools: [{
                name: 'work',
                description: 'report progress',
                inputSchema: { type: 'object', properties: {} },
              }],
            },
          })
          return
        }
        if (msg.method === 'tools/call') {
          const token = msg.params?._meta?.progressToken
          send({
            jsonrpc: '2.0',
            method: 'notifications/progress',
            params: { progressToken: token, progress: 1, total: 2, message: 'working' },
          })
          send({
            jsonrpc: '2.0',
            method: 'notifications/progress',
            params: { progressToken: token, progress: 2, total: 2, message: 'done' },
          })
          send({
            jsonrpc: '2.0',
            id: msg.id,
            result: { content: [{ type: 'text', text: 'ok' }] },
          })
          return
        }
        if (msg.method === 'resources/subscribe') {
          send({ jsonrpc: '2.0', id: msg.id, result: {} })
          setTimeout(() => {
            send({
              jsonrpc: '2.0',
              method: 'notifications/resources/updated',
              params: { uri: msg.params.uri },
            })
          }, 10)
          return
        }
        if (msg.method === 'resources/unsubscribe') {
          send({ jsonrpc: '2.0', id: msg.id, result: {} })
          return
        }
        send({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'not found' } })
      })
    `
    const manager = McpManager.getInstance()
    const status = await manager.startServer({
      name: 'lifecycle-stdio',
      enabled: true,
      transport: 'stdio',
      command: process.execPath,
      args: ['-e', script],
      startupTimeoutMs: 10_000,
      callTimeoutMs: 10_000,
    })
    expect(status, status.lastError ?? undefined).toMatchObject({ state: 'ready', toolCount: 1 })

    const progress: McpProgressEvent[] = []
    await expect(manager.invoke({
      server: 'lifecycle-stdio',
      toolName: 'work',
      args: {},
      onProgress: event => progress.push(event),
    })).resolves.toMatchObject({ success: true })
    expect(progress).toEqual([
      expect.objectContaining({ progress: 1, total: 2, message: 'working', toolName: 'work' }),
      expect.objectContaining({ progress: 2, total: 2, message: 'done', toolName: 'work' }),
    ])

    const updates: McpResourceUpdatedEvent[] = []
    await expect(manager.subscribeResource(
      'lifecycle-stdio',
      'file:///workspace/report.md',
      event => updates.push(event),
    )).resolves.toMatchObject({ success: true })
    await waitForEvent(
      () => updates.length >= 1,
      '资源更新通知未在预算内到达(server: lifecycle-stdio)',
    )
    expect(updates).toEqual([
      expect.objectContaining({
        server: 'lifecycle-stdio',
        uri: 'file:///workspace/report.md',
      }),
    ])
    expect(manager.listResourceSubscriptions('lifecycle-stdio')).toEqual([
      'file:///workspace/report.md',
    ])
  })

  it('Streamable HTTP 从 SSE 响应中接收 progress，且不影响工具结果', async () => {
    const baseUrl = await listen(async (req, res) => {
      if (req.method === 'GET') {
        res.writeHead(405)
        res.end()
        return
      }
      const message = await readJson(req)
      if (message.method === 'initialize') {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({
          jsonrpc: '2.0',
          id: message.id,
          result: {
            protocolVersion: '2025-06-18',
            capabilities: { tools: {} },
            serverInfo: { name: 'lifecycle-http', version: '1.0.0' },
          },
        }))
        return
      }
      if (message.method === 'notifications/initialized') {
        res.writeHead(202)
        res.end()
        return
      }
      if (message.method === 'tools/list') {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({
          jsonrpc: '2.0',
          id: message.id,
          result: {
            tools: [{
              name: 'work',
              description: 'report progress',
              inputSchema: { type: 'object', properties: {} },
            }],
          },
        }))
        return
      }
      if (message.method === 'resources/list') {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { resources: [] } }))
        return
      }
      if (message.method === 'resources/templates/list') {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { resourceTemplates: [] } }))
        return
      }
      if (message.method === 'prompts/list') {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { prompts: [] } }))
        return
      }
      if (message.method === 'tools/call') {
        const token = message.params?._meta?.progressToken
        res.writeHead(200, { 'Content-Type': 'text/event-stream' })
        res.write(`event: message\ndata: ${JSON.stringify({
          jsonrpc: '2.0',
          method: 'notifications/progress',
          params: { progressToken: token, progress: 1, total: 1, message: 'http-working' },
        })}\n\n`)
        res.end(`event: message\ndata: ${JSON.stringify({
          jsonrpc: '2.0',
          id: message.id,
          result: { content: [{ type: 'text', text: 'http-ok' }] },
        })}\n\n`)
        return
      }
      res.writeHead(404)
      res.end()
    })

    const manager = McpManager.getInstance()
    const status = await manager.startServer({
      name: 'lifecycle-http',
      enabled: true,
      transport: 'http',
      url: baseUrl,
      startupTimeoutMs: 10_000,
      callTimeoutMs: 10_000,
    })
    expect(status, status.lastError ?? undefined).toMatchObject({ state: 'ready', toolCount: 1 })

    const progress: McpProgressEvent[] = []
    const invoked = await manager.invoke({
      server: 'lifecycle-http',
      toolName: 'work',
      args: {},
      onProgress: event => progress.push(event),
    })
    expect(invoked).toMatchObject({
      success: true,
      result: { content: [{ type: 'text', text: 'http-ok' }] },
    })
    expect(progress).toEqual([
      expect.objectContaining({
        server: 'lifecycle-http',
        toolName: 'work',
        progress: 1,
        total: 1,
        message: 'http-working',
      }),
    ])
  })

  it('Streamable HTTP 资源订阅通过独立 SSE 通道送达更新', async () => {
    const streams = new Set<ServerResponse>()
    const baseUrl = await listen(async (req, res) => {
      if (req.method === 'GET') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
        })
        streams.add(res)
        req.on('close', () => streams.delete(res))
        return
      }
      const message = await readJson(req)
      if (message.method === 'initialize') {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({
          jsonrpc: '2.0',
          id: message.id,
          result: {
            protocolVersion: '2025-06-18',
            capabilities: { tools: {}, resources: { subscribe: true } },
            serverInfo: { name: 'lifecycle-resource-http', version: '1.0.0' },
          },
        }))
        return
      }
      if (message.method === 'notifications/initialized') {
        res.writeHead(202)
        res.end()
        return
      }
      if (message.method === 'tools/list') {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { tools: [] } }))
        return
      }
      if (message.method === 'resources/list') {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({
          jsonrpc: '2.0',
          id: message.id,
          result: { resources: [{ uri: 'file:///workspace/report.md', name: 'report' }] },
        }))
        return
      }
      if (message.method === 'resources/templates/list') {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { resourceTemplates: [] } }))
        return
      }
      if (message.method === 'prompts/list') {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { prompts: [] } }))
        return
      }
      if (message.method === 'resources/subscribe') {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: {} }))
        setTimeout(() => {
          const payload = JSON.stringify({
            jsonrpc: '2.0',
            method: 'notifications/resources/updated',
            params: { uri: message.params.uri },
          })
          for (const stream of streams) {
            stream.write(`event: message\ndata: ${payload}\n\n`)
          }
        }, 25)
        return
      }
      if (message.method === 'resources/unsubscribe') {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: {} }))
        return
      }
      res.writeHead(404)
      res.end()
    })

    const manager = McpManager.getInstance()
    const status = await manager.startServer({
      name: 'lifecycle-resource-http',
      enabled: true,
      transport: 'http',
      url: baseUrl,
      startupTimeoutMs: 10_000,
      callTimeoutMs: 10_000,
    })
    expect(status, status.lastError ?? undefined).toMatchObject({ state: 'ready' })

    const updates: McpResourceUpdatedEvent[] = []
    await expect(manager.subscribeResource(
      'lifecycle-resource-http',
      'file:///workspace/report.md',
      event => updates.push(event),
    )).resolves.toMatchObject({ success: true })
    await waitForEvent(
      () => updates.length >= 1,
      '资源更新通知未在预算内到达(server: lifecycle-resource-http)',
    )
    expect(updates).toEqual([
      expect.objectContaining({
        server: 'lifecycle-resource-http',
        uri: 'file:///workspace/report.md',
      }),
    ])
  })

  it('legacy SSE 通过持久事件流送达 progress 和资源更新', async () => {
    const streams = new Set<ServerResponse>()
    const send = (payload: unknown): void => {
      for (const stream of streams) {
        stream.write(`event: message\ndata: ${JSON.stringify(payload)}\n\n`)
      }
    }
    const baseUrl = await listen(async (req, res) => {
      if (req.method === 'GET' && req.url === '/sse') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
        })
        res.write('event: endpoint\ndata: /messages\n\n')
        streams.add(res)
        req.on('close', () => streams.delete(res))
        return
      }
      if (req.method === 'POST' && req.url === '/messages') {
        const message = await readJson(req)
        if (message.method === 'notifications/initialized') {
          res.writeHead(202)
          res.end()
          return
        }
        res.writeHead(202)
        res.end()
        if (message.method === 'initialize') {
          send({
            jsonrpc: '2.0',
            id: message.id,
            result: {
              protocolVersion: '2025-06-18',
              capabilities: { tools: {}, resources: { subscribe: true } },
              serverInfo: { name: 'lifecycle-legacy-sse', version: '1.0.0' },
            },
          })
          return
        }
        if (message.method === 'tools/list') {
          send({
            jsonrpc: '2.0',
            id: message.id,
            result: {
              tools: [{
                name: 'work',
                description: 'report progress',
                inputSchema: { type: 'object', properties: {} },
              }],
            },
          })
          return
        }
        if (message.method === 'resources/list') {
          send({ jsonrpc: '2.0', id: message.id, result: { resources: [] } })
          return
        }
        if (message.method === 'resources/templates/list') {
          send({ jsonrpc: '2.0', id: message.id, result: { resourceTemplates: [] } })
          return
        }
        if (message.method === 'prompts/list') {
          send({ jsonrpc: '2.0', id: message.id, result: { prompts: [] } })
          return
        }
        if (message.method === 'tools/call') {
          const token = message.params?._meta?.progressToken
          send({
            jsonrpc: '2.0',
            method: 'notifications/progress',
            params: { progressToken: token, progress: 1, total: 1, message: 'legacy-working' },
          })
          send({
            jsonrpc: '2.0',
            id: message.id,
            result: { content: [{ type: 'text', text: 'legacy-ok' }] },
          })
          return
        }
        if (message.method === 'resources/subscribe') {
          send({ jsonrpc: '2.0', id: message.id, result: {} })
          setTimeout(() => {
            send({
              jsonrpc: '2.0',
              method: 'notifications/resources/updated',
              params: { uri: message.params.uri },
            })
          }, 25)
          return
        }
        if (message.method === 'resources/unsubscribe') {
          send({ jsonrpc: '2.0', id: message.id, result: {} })
          return
        }
        send({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'not found' } })
        return
      }
      res.writeHead(404)
      res.end()
    })

    const manager = McpManager.getInstance()
    const status = await manager.startServer({
      name: 'lifecycle-legacy-sse',
      enabled: true,
      transport: 'sse',
      url: `${baseUrl}/sse`,
      startupTimeoutMs: 10_000,
      callTimeoutMs: 10_000,
    })
    expect(status, status.lastError ?? undefined).toMatchObject({ state: 'ready', toolCount: 1 })

    const progress: McpProgressEvent[] = []
    await expect(manager.invoke({
      server: 'lifecycle-legacy-sse',
      toolName: 'work',
      args: {},
      onProgress: event => progress.push(event),
    })).resolves.toMatchObject({
      success: true,
      result: { content: [{ type: 'text', text: 'legacy-ok' }] },
    })
    expect(progress).toEqual([
      expect.objectContaining({
        server: 'lifecycle-legacy-sse',
        toolName: 'work',
        progress: 1,
        total: 1,
        message: 'legacy-working',
      }),
    ])

    const updates: McpResourceUpdatedEvent[] = []
    await expect(manager.subscribeResource(
      'lifecycle-legacy-sse',
      'file:///workspace/legacy.md',
      event => updates.push(event),
    )).resolves.toMatchObject({ success: true })
    await waitForEvent(
      () => updates.length >= 1,
      '资源更新通知未在预算内到达(server: lifecycle-legacy-sse)',
    )
    expect(updates).toEqual([
      expect.objectContaining({
        server: 'lifecycle-legacy-sse',
        uri: 'file:///workspace/legacy.md',
      }),
    ])
  })

  it('McpToolAdapter 通过真实 stdio server/tool 执行并转发安全 progress', async () => {
    const script = String.raw`
      const readline = require('node:readline')
      const rl = readline.createInterface({ input: process.stdin })
      const send = (payload) => process.stdout.write(JSON.stringify(payload) + '\n')
      rl.on('line', (line) => {
        const msg = JSON.parse(line)
        if (msg.method === 'initialize') {
          send({
            jsonrpc: '2.0',
            id: msg.id,
            result: {
              protocolVersion: '2025-06-18',
              capabilities: { tools: {} },
              serverInfo: { name: 'adapter-stdio', version: '1.0.0' },
            },
          })
          return
        }
        if (msg.method === 'notifications/initialized') return
        if (msg.method === 'tools/list') {
          send({
            jsonrpc: '2.0',
            id: msg.id,
            result: {
              tools: [{
                name: 'echo',
                description: 'echo with progress',
                inputSchema: {
                  type: 'object',
                  properties: { text: { type: 'string' } },
                  required: ['text'],
                },
              }],
            },
          })
          return
        }
        if (msg.method === 'tools/call') {
          const token = msg.params?._meta?.progressToken
          send({
            jsonrpc: '2.0',
            method: 'notifications/progress',
            params: { progressToken: token, progress: 1, total: 2, message: 'working' },
          })
          send({
            jsonrpc: '2.0',
            method: 'notifications/progress',
            params: { progressToken: token, progress: 2, total: 2 },
          })
          send({
            jsonrpc: '2.0',
            id: msg.id,
            result: { content: [{ type: 'text', text: 'adapter-ok' }] },
          })
          return
        }
        send({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'not found' } })
      })
    `
    const manager = McpManager.getInstance()
    const status = await manager.startServer({
      name: 'adapter-stdio',
      enabled: true,
      transport: 'stdio',
      command: process.execPath,
      args: ['-e', script],
      startupTimeoutMs: 10_000,
      callTimeoutMs: 10_000,
    })
    expect(status, status.lastError ?? undefined).toMatchObject({ state: 'ready', toolCount: 1 })

    const { adaptMcpTool } = await import('../../electron/agent/McpToolAdapter')
    const tools = await manager.listAllTools()
    const tool = tools.find(candidate => candidate.server === 'adapter-stdio' && candidate.name === 'echo')
    expect(tool).toBeDefined()
    const adapted = adaptMcpTool(tool!)
    const progress: Array<{ progress: number; total?: number; message?: string }> = []

    await expect(adapted.execute(
      { text: 'hello' },
      { contextKind: 'headless', onProgress: event => progress.push(event) },
    )).resolves.toEqual(expect.objectContaining({
      ok: true,
      result: expect.stringContaining('adapter-ok'),
    }))
    expect(progress).toEqual([
      { progress: 1, total: 2, message: 'working' },
      { progress: 2, total: 2 },
    ])
  })
})
