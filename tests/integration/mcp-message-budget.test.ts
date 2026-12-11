import { afterEach, describe, expect, it } from 'vitest'
import http, { type IncomingMessage, type ServerResponse } from 'node:http'
import { McpManager } from '../../electron/mcp/McpManager'

const openServers: Array<{ close: () => Promise<void> }> = []

async function listen(
  handler: (req: IncomingMessage, res: ServerResponse) => void,
): Promise<string> {
  const server = http.createServer(handler)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('mock server failed to bind')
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

function responseFor(request: any): unknown {
  switch (request.method) {
    case 'initialize':
      return {
        jsonrpc: '2.0',
        id: request.id,
        result: {
          protocolVersion: '2025-06-18',
          capabilities: { tools: {} },
          serverInfo: { name: 'budget-mock', version: '1.0.0' },
        },
      }
    case 'tools/list':
      return {
        jsonrpc: '2.0',
        id: request.id,
        result: {
          tools: [{
            name: 'echo',
            description: 'echo text',
            inputSchema: {
              type: 'object',
              properties: { text: { type: 'string' } },
            },
          }],
        },
      }
    case 'tools/call':
      return {
        jsonrpc: '2.0',
        id: request.id,
        result: {
          content: [{ type: 'text', text: String(request.params?.arguments?.text ?? '') }],
        },
      }
    default:
      return {
        jsonrpc: '2.0',
        id: request.id,
        result: {},
      }
  }
}

afterEach(async () => {
  await McpManager.getInstance().stopAll()
  await Promise.all(openServers.splice(0).map(server => server.close()))
})

describe('MCP message resource budgets', () => {
  it('stdio 连续畸形消息达到阈值后终止当前 server', async () => {
    const malformedScript = String.raw`
      const readline = require('node:readline')
      const rl = readline.createInterface({ input: process.stdin })
      rl.once('line', () => {
        for (let i = 0; i < 25; i++) process.stdout.write('{bad-json-' + i + '}\n')
      })
    `
    const failed = await McpManager.getInstance().startServer({
      name: 'malformed-stdio',
      enabled: true,
      transport: 'stdio',
      command: process.execPath,
      args: ['-e', malformedScript],
      startupTimeoutMs: 10_000,
      callTimeoutMs: 10_000,
      maxMessageBytes: 64 * 1024,
    })
    expect(failed).toMatchObject({ state: 'crashed' })
    expect(failed.lastError).toMatch(/too many malformed messages/i)
  })

  it('stdio 超大消息只让当前 server 崩溃，不阻断其他 server', async () => {
    const oversizedScript = String.raw`
      const readline = require('node:readline')
      const rl = readline.createInterface({ input: process.stdin })
      rl.once('line', () => {
        process.stdout.write('x'.repeat(128 * 1024) + '\n')
      })
    `
    const manager = McpManager.getInstance()
    const failed = await manager.startServer({
      name: 'oversized-stdio',
      enabled: true,
      transport: 'stdio',
      command: process.execPath,
      args: ['-e', oversizedScript],
      startupTimeoutMs: 10_000,
      callTimeoutMs: 10_000,
      maxMessageBytes: 64 * 1024,
    })
    expect(failed).toMatchObject({ state: 'crashed' })
    expect(failed.lastError).toMatch(/message exceeds|stdout buffer exceeds/i)

    const healthyScript = String.raw`
      const readline = require('node:readline')
      const rl = readline.createInterface({ input: process.stdin })
      let initialized = false
      const send = (payload) => process.stdout.write(JSON.stringify(payload) + '\n')
      rl.on('line', (line) => {
        const msg = JSON.parse(line)
        if (msg.method === 'notifications/initialized') {
          initialized = true
          return
        }
        if (msg.method === 'initialize') {
          send({ jsonrpc: '2.0', id: msg.id, result: {
            protocolVersion: '2025-06-18',
            capabilities: { tools: {} },
            serverInfo: { name: 'healthy-stdio', version: '1.0.0' },
          }})
          return
        }
        if (!initialized) {
          send({ jsonrpc: '2.0', id: msg.id, error: { code: -32002, message: 'not initialized' } })
          return
        }
        if (msg.method === 'tools/list') {
          send({ jsonrpc: '2.0', id: msg.id, result: { tools: [{
            name: 'echo',
            description: 'echo text',
            inputSchema: { type: 'object', properties: { text: { type: 'string' } } },
          }]}})
          return
        }
        if (msg.method === 'tools/call') {
          send({ jsonrpc: '2.0', id: msg.id, result: {
            content: [{ type: 'text', text: String(msg.params?.arguments?.text ?? '') }],
          }})
        }
      })
    `
    const healthy = await manager.startServer({
      name: 'healthy-after-oversized',
      enabled: true,
      transport: 'stdio',
      command: process.execPath,
      args: ['-e', healthyScript],
      startupTimeoutMs: 10_000,
      callTimeoutMs: 10_000,
      maxMessageBytes: 64 * 1024,
    })
    expect(healthy).toMatchObject({ state: 'ready', toolCount: 1 })
    await expect(manager.invokeByName('healthy-after-oversized:echo', { text: 'still-alive' }))
      .resolves.toMatchObject({
        success: true,
        result: { content: [{ type: 'text', text: 'still-alive' }] },
      })
  }, 60_000)

  it('HTTP 响应体超过消息预算时隔离当前 server，其他 server 仍可用', async () => {
    const oversizedUrl = await listen((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end('x'.repeat(128 * 1024))
    })
    const manager = McpManager.getInstance()
    const failed = await manager.startServer({
      name: 'oversized-http',
      enabled: true,
      transport: 'http',
      url: oversizedUrl,
      startupTimeoutMs: 10_000,
      callTimeoutMs: 10_000,
      maxMessageBytes: 64 * 1024,
    })
    expect(failed).toMatchObject({ state: 'crashed' })
    expect(failed.lastError).toMatch(/content-length|response body exceeds/i)

    const healthyUrl = await listen(async (req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(responseFor(await readJson(req))))
    })
    const status = await manager.startServer({
      name: 'healthy-after-http-budget',
      enabled: true,
      transport: 'http',
      url: healthyUrl,
      startupTimeoutMs: 10_000,
      callTimeoutMs: 10_000,
      maxMessageBytes: 64 * 1024,
    })
    expect(status).toMatchObject({ state: 'ready', toolCount: 1 })
    await expect(manager.invokeByName('healthy-after-http-budget:echo', { text: 'http-alive' }))
      .resolves.toMatchObject({
        success: true,
        result: { content: [{ type: 'text', text: 'http-alive' }] },
      })
  })
})
