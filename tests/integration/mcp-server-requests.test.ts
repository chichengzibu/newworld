// @vitest-environment node

import { afterEach, describe, expect, it } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import http, { type IncomingMessage, type ServerResponse } from 'node:http'
import { McpManager } from '../../electron/mcp/McpManager'

const tempDirs: string[] = []
const openServers: Array<{ close: () => Promise<void> }> = []

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-mcp-stdio-request-'))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  await McpManager.getInstance().stopAll()
  await Promise.all(openServers.splice(0).map(server => server.close()))
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

async function listen(
  handler: (req: IncomingMessage, res: ServerResponse) => void,
): Promise<string> {
  const server = http.createServer(handler)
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
  const raw = Buffer.concat(chunks).toString('utf8')
  return raw ? JSON.parse(raw) : null
}

function sendJson(
  res: ServerResponse,
  payload: unknown,
  status = 200,
): void {
  res.writeHead(status, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify(payload))
}

describe('MCP server -> client requests', () => {
  it('stdio 声明 roots、回应 roots/list，并拒绝 sampling 和无 UI elicitation', async () => {
    const root = tempDir()
    const script = String.raw`
      const readline = require('node:readline')
      const rl = readline.createInterface({ input: process.stdin })
      const send = (payload) => process.stdout.write(JSON.stringify(payload) + '\n')
      let initializeCapabilities = null
      let rootsResponse = null
      let samplingResponse = null
      let elicitationResponse = null
      let deferredToolCall = null

      function checksComplete() {
        return rootsResponse && samplingResponse && elicitationResponse
      }

      function replyTool(msg) {
        if (!checksComplete()) {
          deferredToolCall = msg
          return
        }
        send({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            content: [{
              type: 'text',
              text: JSON.stringify({
                initializeCapabilities,
                rootsResponse,
                samplingResponse,
                elicitationResponse,
              }),
            }],
          },
        })
      }

      function flushDeferred() {
        if (deferredToolCall && checksComplete()) {
          const msg = deferredToolCall
          deferredToolCall = null
          replyTool(msg)
        }
      }

      rl.on('line', (line) => {
        const msg = JSON.parse(line)
        if (msg.method === 'initialize') {
          initializeCapabilities = msg.params?.capabilities ?? null
          send({
            jsonrpc: '2.0',
            id: msg.id,
            result: {
              protocolVersion: '2025-06-18',
              capabilities: { tools: {} },
              serverInfo: { name: 'server-request-stdio', version: '1.0.0' },
            },
          })
          return
        }
        if (msg.method === 'notifications/initialized') {
          send({
            jsonrpc: '2.0',
            id: 1000,
            method: 'roots/list',
            params: {},
          })
          send({
            jsonrpc: '2.0',
            id: 1001,
            method: 'sampling/createMessage',
            params: {
              messages: [{ role: 'user', content: { type: 'text', text: 'hello' } }],
              maxTokens: 16,
            },
          })
          send({
            jsonrpc: '2.0',
            id: 1002,
            method: 'elicitation/create',
            params: {
              message: 'Provide a display name',
              requestedSchema: {
                type: 'object',
                properties: {
                  name: { type: 'string', title: 'Name' },
                },
                required: ['name'],
              },
            },
          })
          return
        }
        if (msg.id === 1000) {
          rootsResponse = msg
          flushDeferred()
          return
        }
        if (msg.id === 1001) {
          samplingResponse = msg
          flushDeferred()
          return
        }
        if (msg.id === 1002) {
          elicitationResponse = msg
          flushDeferred()
          return
        }
        if (msg.method === 'tools/list') {
          send({
            jsonrpc: '2.0',
            id: msg.id,
            result: {
              tools: [{
                name: 'request_status',
                description: 'Return server-request observations',
                inputSchema: { type: 'object', properties: {} },
              }],
            },
          })
          return
        }
        if (msg.method === 'tools/call') {
          replyTool(msg)
          return
        }
        send({
          jsonrpc: '2.0',
          id: msg.id,
          error: { code: -32601, message: 'method not found' },
        })
      })
    `
    const manager = McpManager.getInstance()
    const status = await manager.startServer({
      name: 'server-request-stdio',
      enabled: true,
      transport: 'stdio',
      command: process.execPath,
      args: ['-e', script],
      allowedPaths: [root],
      clientCapabilities: {
        roots: { enabled: true },
        elicitation: { enabled: true },
      },
      startupTimeoutMs: 15_000,
      callTimeoutMs: 15_000,
    })

    expect(status, status.lastError ?? undefined).toMatchObject({ state: 'ready', toolCount: 1 })
    const result = await manager.invoke({
      server: 'server-request-stdio',
      toolName: 'request_status',
      args: {},
    })
    expect(result.success).toBe(true)
    const text = result.result?.content.find(content => content.type === 'text')
    expect(text && text.type === 'text' ? JSON.parse(text.text) : null).toMatchObject({
      initializeCapabilities: {
        roots: { listChanged: true },
        elicitation: {},
      },
      rootsResponse: {
        jsonrpc: '2.0',
        id: 1000,
        result: {
          roots: [{
            name: path.basename(fs.realpathSync(root)),
          }],
        },
      },
      samplingResponse: {
        jsonrpc: '2.0',
        id: 1001,
        error: {
          code: -32601,
          message: expect.stringContaining('sampling is disabled'),
        },
      },
      elicitationResponse: {
        jsonrpc: '2.0',
        id: 1002,
        result: {
          action: 'cancel',
        },
      },
    })
  })

  it('Streamable HTTP 通过独立 SSE 通道处理 roots/list', async () => {
    const root = tempDir()
    const streams = new Set<ServerResponse>()
    let initializeCapabilities: Record<string, unknown> | null = null
    let rootsResponse: any = null
    let deferredToolsList: any = null

    const baseUrl = await listen(async (req, res) => {
      if (req.method === 'GET') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
        })
        streams.add(res)
        req.on('close', () => streams.delete(res))
        if (!rootsResponse) {
          const payload = JSON.stringify({
            jsonrpc: '2.0',
            id: 2000,
            method: 'roots/list',
            params: {},
          })
          for (const stream of streams) stream.write(`event: message\ndata: ${payload}\n\n`)
        }
        return
      }
      if (req.method !== 'POST') {
        res.writeHead(405)
        res.end()
        return
      }

      const message = await readJson(req)
      if (!message) {
        res.writeHead(400)
        res.end()
        return
      }
      if (message.method === 'notifications/initialized') {
        res.writeHead(202)
        res.end()
        return
      }
      if (message.method === 'initialize') {
        initializeCapabilities = message.params?.capabilities ?? null
        sendJson(res, {
          jsonrpc: '2.0',
          id: message.id,
          result: {
            protocolVersion: '2025-06-18',
            capabilities: { tools: {} },
            serverInfo: { name: 'streamable-request-server', version: '1.0.0' },
          },
        })
        return
      }
      if (!message.method && message.id === 2000) {
        rootsResponse = message
        res.writeHead(202)
        res.end()
        if (deferredToolsList) {
          const pending = deferredToolsList
          deferredToolsList = null
          sendJson(pending.res, toolsListResponse(pending.message))
        }
        return
      }
      if (message.method === 'tools/list') {
        if (rootsResponse) sendJson(res, toolsListResponse(message))
        else deferredToolsList = { message, res }
        return
      }
      if (message.method === 'tools/call') {
        sendJson(res, {
          jsonrpc: '2.0',
          id: message.id,
          result: {
            content: [{
              type: 'text',
              text: JSON.stringify({ initializeCapabilities, rootsResponse }),
            }],
          },
        })
        return
      }
      sendJson(res, {
        jsonrpc: '2.0',
        id: message.id,
        error: { code: -32601, message: 'method not found' },
      })
    })

    const manager = McpManager.getInstance()
    const status = await manager.startServer({
      name: 'streamable-request-server',
      enabled: true,
      transport: 'http',
      url: baseUrl,
      allowedPaths: [root],
      clientCapabilities: {
        roots: { enabled: true },
      },
      startupTimeoutMs: 10_000,
      callTimeoutMs: 10_000,
    })

    expect(status, status.lastError ?? undefined).toMatchObject({ state: 'ready', toolCount: 1 })
    const result = await manager.invoke({
      server: 'streamable-request-server',
      toolName: 'request_status',
      args: {},
    })
    expect(result.success).toBe(true)
    const text = result.result?.content.find(content => content.type === 'text')
    expect(text && text.type === 'text' ? JSON.parse(text.text) : null).toMatchObject({
      initializeCapabilities: {
        roots: { listChanged: true },
      },
      rootsResponse: {
        result: {
          roots: [{
            name: path.basename(fs.realpathSync(root)),
          }],
        },
      },
    })
  })

  it('stdio 更新 roots 后发送 list_changed，并由 roots/list 读回新值', async () => {
    const firstRoot = tempDir()
    const secondRoot = tempDir()
    const script = String.raw`
      const readline = require('node:readline')
      const rl = readline.createInterface({ input: process.stdin })
      const send = (payload) => process.stdout.write(JSON.stringify(payload) + '\n')
      let initializeCapabilities = null
      let listChangedNotifications = 0
      let roots = null
      let deferredToolCall = null

      function replyTool(msg) {
        if (roots === null) {
          deferredToolCall = msg
          return
        }
        send({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            content: [{
              type: 'text',
              text: JSON.stringify({ initializeCapabilities, listChangedNotifications, roots }),
            }],
          },
        })
      }

      rl.on('line', (line) => {
        const msg = JSON.parse(line)
        if (msg.method === 'initialize') {
          initializeCapabilities = msg.params?.capabilities ?? null
          send({
            jsonrpc: '2.0',
            id: msg.id,
            result: {
              protocolVersion: '2025-06-18',
              capabilities: { tools: {} },
              serverInfo: { name: 'dynamic-roots-stdio', version: '1.0.0' },
            },
          })
          return
        }
        if (msg.method === 'notifications/initialized') return
        if (msg.method === 'notifications/roots/list_changed') {
          listChangedNotifications++
          send({ jsonrpc: '2.0', id: 6000, method: 'roots/list', params: {} })
          return
        }
        if (msg.id === 6000) {
          roots = msg.result?.roots ?? null
          if (deferredToolCall) {
            const pending = deferredToolCall
            deferredToolCall = null
            replyTool(pending)
          }
          return
        }
        if (msg.method === 'tools/list') {
          send({
            jsonrpc: '2.0',
            id: msg.id,
            result: {
              tools: [{
                name: 'roots_status',
                description: 'Return current roots observations',
                inputSchema: { type: 'object', properties: {} },
              }],
            },
          })
          return
        }
        if (msg.method === 'tools/call') {
          replyTool(msg)
          return
        }
        send({
          jsonrpc: '2.0',
          id: msg.id,
          error: { code: -32601, message: 'method not found' },
        })
      })
    `
    const manager = McpManager.getInstance()
    const status = await manager.startServer({
      name: 'dynamic-roots-stdio',
      enabled: true,
      transport: 'stdio',
      command: process.execPath,
      args: ['-e', script],
      allowedPaths: [firstRoot],
      clientCapabilities: {
        roots: { enabled: true },
      },
      startupTimeoutMs: 15_000,
      callTimeoutMs: 15_000,
    })

    expect(status, status.lastError ?? undefined).toMatchObject({ state: 'ready', toolCount: 1 })
    await expect(manager.updateServerRoots('dynamic-roots-stdio', [secondRoot]))
      .resolves.toMatchObject({ changed: true })
    const result = await manager.invoke({
      server: 'dynamic-roots-stdio',
      toolName: 'roots_status',
      args: {},
    })
    expect(result.success).toBe(true)
    const text = result.result?.content.find(content => content.type === 'text')
    expect(text && text.type === 'text' ? JSON.parse(text.text) : null).toMatchObject({
      initializeCapabilities: {
        roots: { listChanged: true },
      },
      listChangedNotifications: 1,
      roots: [{
        name: path.basename(fs.realpathSync(secondRoot)),
      }],
    })
  })

  it('legacy SSE 通过 messages POST 回写 roots/list 响应', async () => {
    const root = tempDir()
    const streams = new Set<ServerResponse>()
    let rootsResponse: any = null
    let deferredToolsList: any = null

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
      if (req.method !== 'POST' || req.url !== '/messages') {
        res.writeHead(404)
        res.end()
        return
      }

      const message = await readJson(req)
      if (message.method === 'notifications/initialized') {
        res.writeHead(202)
        res.end()
        const payload = JSON.stringify({
          jsonrpc: '2.0',
          id: 3000,
          method: 'roots/list',
          params: {},
        })
        for (const stream of streams) stream.write(`event: message\ndata: ${payload}\n\n`)
        return
      }
      if (message.method === 'initialize') {
        res.writeHead(202)
        res.end()
        const payload = JSON.stringify({
          jsonrpc: '2.0',
          id: message.id,
          result: {
            protocolVersion: '2025-06-18',
            capabilities: { tools: {} },
            serverInfo: { name: 'legacy-request-server', version: '1.0.0' },
          },
        })
        for (const stream of streams) stream.write(`event: message\ndata: ${payload}\n\n`)
        return
      }
      if (!message.method && message.id === 3000) {
        rootsResponse = message
        res.writeHead(202)
        res.end()
        if (deferredToolsList) {
          const pending = deferredToolsList
          deferredToolsList = null
          const payload = JSON.stringify(toolsListResponse(pending))
          for (const stream of streams) stream.write(`event: message\ndata: ${payload}\n\n`)
        }
        return
      }
      if (message.method === 'tools/list') {
        res.writeHead(202)
        res.end()
        if (rootsResponse) {
          const payload = JSON.stringify(toolsListResponse(message))
          for (const stream of streams) stream.write(`event: message\ndata: ${payload}\n\n`)
        } else {
          deferredToolsList = message
        }
        return
      }
      if (message.method === 'tools/call') {
        res.writeHead(202)
        res.end()
        const payload = JSON.stringify({
          jsonrpc: '2.0',
          id: message.id,
          result: {
            content: [{
              type: 'text',
              text: JSON.stringify({ rootsResponse }),
            }],
          },
        })
        for (const stream of streams) stream.write(`event: message\ndata: ${payload}\n\n`)
        return
      }
      res.writeHead(202)
      res.end()
    })

    const manager = McpManager.getInstance()
    const status = await manager.startServer({
      name: 'legacy-request-server',
      enabled: true,
      transport: 'sse',
      url: `${baseUrl}/sse`,
      allowedPaths: [root],
      clientCapabilities: {
        roots: { enabled: true },
      },
      startupTimeoutMs: 10_000,
      callTimeoutMs: 10_000,
    })

    expect(status).toMatchObject({ state: 'ready', toolCount: 1 })
    const result = await manager.invoke({
      server: 'legacy-request-server',
      toolName: 'request_status',
      args: {},
    })
    expect(result.success).toBe(true)
    const text = result.result?.content.find(content => content.type === 'text')
    expect(text && text.type === 'text' ? JSON.parse(text.text) : null).toMatchObject({
      rootsResponse: {
        result: {
          roots: [{
            name: path.basename(fs.realpathSync(root)),
          }],
        },
      },
    })
  })
})

function toolsListResponse(request: any): unknown {
  return {
    jsonrpc: '2.0',
    id: request.id,
    result: {
      tools: [{
        name: 'request_status',
        description: 'Return server-request observations',
        inputSchema: { type: 'object', properties: {} },
      }],
    },
  }
}
