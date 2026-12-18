/**
 * New World — nw-mcp-server 桥集成测试(inc-416,G3 生态三件套之 MCP server 暴露)
 * ═══════════════════════════════════════════════════════════════════════
 * 【这一批在测什么】
 * 真 spawn 桥进程(node nw-mcp-server.mjs),接一个假 OpenClaw 网关(本机 http):
 *   · stdio 协议面: initialize / ping / tools/list / tools/call 的 JSON-RPC 形状;
 *   · 默认关闭的执行点: health.mcpExposureEnabled=false → 拒绝且不打 /execute;
 *   · 令牌鉴权: 缺/坏 NW_MCP_TOKEN 拒绝;有令牌则 Bearer 头如实送达网关;
 *   · 白名单纪律: 未知工具不穿透;path 控制字符拒绝;
 *   · 网关不可达 → isError 如实,不 hang。
 * 【为什么不 mock 桥】桥就是交付物本身;mock 掉它等于没测。假网关只实现
 * /health 与 /execute 两个端点,与 OpenClawServer 真实信封同形(success/data)。
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { createServer, type Server } from 'node:http'
import { AddressInfo } from 'node:net'
import { resolve } from 'node:path'

const BRIDGE = resolve(process.cwd(), 'electron/mcp/bin/nw-mcp-server.mjs')
const TOKEN = 'ab'.repeat(32) // 64 位 hex,与网关 token 形状同口径

interface FakeGatewayState {
  exposureEnabled: boolean
  executeCalls: Array<{ authorization: string; body: any }>
}

let gateway: Server
let gatewayPort = 0
const gwState: FakeGatewayState = { exposureEnabled: true, executeCalls: [] }

beforeAll(async () => {
  gateway = createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1')
    if (url.pathname === '/health' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({
        success: true,
        data: { status: 'ok', timestamp: Date.now(), version: '1.0.0', mcpExposureEnabled: gwState.exposureEnabled },
        timestamp: Date.now(),
      }))
      return
    }
    if (url.pathname === '/execute' && req.method === 'POST') {
      let raw = ''
      req.on('data', (c) => { raw += c })
      req.on('end', () => {
        gwState.executeCalls.push({ authorization: String(req.headers.authorization || ''), body: JSON.parse(raw) })
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({
          success: true,
          data: { success: true, operationType: gwState.executeCalls.at(-1)?.body.operation, status: 'success', result: { content: 'fake-file-content' } },
          timestamp: Date.now(),
        }))
      })
      return
    }
    res.writeHead(404)
    res.end('{}')
  })
  await new Promise<void>((r) => gateway.listen(0, '127.0.0.1', r))
  gatewayPort = (gateway.address() as AddressInfo).port
})

afterAll(async () => {
  await new Promise<void>((r) => gateway.close(() => r()))
})

interface RpcResponse {
  jsonrpc: string
  id: number | null
  result?: any
  error?: { code: number; message: string }
}

/** spawn 一个桥进程;env 覆盖由调用方给。返回请求助手与 kill。 */
function spawnBridge(env: Record<string, string>): {
  child: ChildProcessWithoutNullStreams
  request: (msg: Record<string, unknown>, timeoutMs?: number) => Promise<RpcResponse>
} {
  const child = spawn(process.execPath, [BRIDGE], {
    env: { ...process.env, NW_MCP_GATEWAY_URL: `http://127.0.0.1:${gatewayPort}`, ...env },
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  let buffer = ''
  const waiters: Array<{ id: number; resolve: (r: RpcResponse) => void }> = []
  child.stdout.on('data', (chunk: Buffer) => {
    buffer += chunk.toString('utf8')
    let nl: number
    while ((nl = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, nl).trim()
      buffer = buffer.slice(nl + 1)
      if (!line) continue
      let msg: RpcResponse
      try { msg = JSON.parse(line) } catch { continue }
      const w = msg.id != null ? waiters.find((x) => x.id === msg.id) : undefined
      if (w) {
        waiters.splice(waiters.indexOf(w), 1)
        w.resolve(msg)
      }
    }
  })
  child.stderr.resume()

  const request = (msg: Record<string, unknown>, timeoutMs = 10000): Promise<RpcResponse> =>
    new Promise((resolveReq, rejectReq) => {
      const id = typeof msg.id === 'number' ? msg.id : Date.now() % 100000
      const timer = setTimeout(() => rejectReq(new Error(`桥响应超时: ${JSON.stringify(msg).slice(0, 120)}`)), timeoutMs)
      waiters.push({
        id,
        resolve: (r) => { clearTimeout(timer); resolveReq(r) },
      })
      child.stdin.write(`${JSON.stringify({ ...msg, id })}\n`)
    })

  return { child, request }
}

describe('inc-416 nw-mcp-server 桥(stdio MCP)', () => {
  it('initialize: serverInfo/capabilities 形状正确', async () => {
    const { child, request } = spawnBridge({ NW_MCP_TOKEN: TOKEN })
    try {
      const res = await request({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } })
      expect(res.result.serverInfo.name).toBe('newworld-mcp-server')
      expect(res.result.capabilities.tools).toBeTruthy()
      expect(res.result.protocolVersion).toBe('2025-06-18')
    } finally { child.kill() }
  })

  it('tools/list: 只读三工具白名单,无写/执行面', async () => {
    const { child, request } = spawnBridge({ NW_MCP_TOKEN: TOKEN })
    try {
      const res = await request({ jsonrpc: '2.0', id: 2, method: 'tools/list' })
      const names = (res.result.tools as Array<{ name: string }>).map((t) => t.name)
      expect(names).toEqual(['read_file', 'list_directory', 'file_exists'])
    } finally { child.kill() }
  })

  it('tools/call(开关开+有令牌): Bearer 令牌送达网关,结果如实回喂', async () => {
    gwState.executeCalls = []
    const { child, request } = spawnBridge({ NW_MCP_TOKEN: TOKEN })
    try {
      const res = await request({
        jsonrpc: '2.0', id: 3, method: 'tools/call',
        params: { name: 'read_file', arguments: { path: 'docs/release/competitive-gap-audit-2026-12-17.md' } },
      })
      expect(res.result.isError).toBe(false)
      expect(String(res.result.content[0].text)).toContain('fake-file-content')
      expect(gwState.executeCalls.length).toBe(1)
      expect(gwState.executeCalls[0].authorization).toBe(`Bearer ${TOKEN}`)
      expect(gwState.executeCalls[0].body.operation).toBe('read_file')
    } finally { child.kill() }
  })

  it('tools/call(开关关): fail-closed 拒绝且不打 /execute', async () => {
    gwState.exposureEnabled = false
    gwState.executeCalls = []
    const { child, request } = spawnBridge({ NW_MCP_TOKEN: TOKEN })
    try {
      const res = await request({
        jsonrpc: '2.0', id: 4, method: 'tools/call',
        params: { name: 'read_file', arguments: { path: 'README.md' } },
      })
      expect(res.result.isError).toBe(true)
      expect(String(res.result.content[0].text)).toContain('开关未启用')
      expect(gwState.executeCalls.length).toBe(0)
    } finally {
      gwState.exposureEnabled = true
      child.kill()
    }
  })

  it('tools/call(缺令牌): 拒绝,不匿名调用', async () => {
    const { child, request } = spawnBridge({ NW_MCP_TOKEN: '' })
    try {
      const res = await request({
        jsonrpc: '2.0', id: 5, method: 'tools/call',
        params: { name: 'read_file', arguments: { path: 'README.md' } },
      })
      expect(res.result.isError).toBe(true)
      expect(String(res.result.content[0].text)).toContain('NW_MCP_TOKEN')
    } finally { child.kill() }
  })

  it('tools/call(未知工具): 不穿透到网关', async () => {
    gwState.executeCalls = []
    const { child, request } = spawnBridge({ NW_MCP_TOKEN: TOKEN })
    try {
      const res = await request({
        jsonrpc: '2.0', id: 6, method: 'tools/call',
        params: { name: 'run_command', arguments: { command: 'whoami' } },
      })
      expect(res.result.isError).toBe(true)
      expect(String(res.result.content[0].text)).toContain('未知工具')
      expect(gwState.executeCalls.length).toBe(0)
    } finally { child.kill() }
  })

  it('tools/call(path 控制字符): 拒绝', async () => {
    const { child, request } = spawnBridge({ NW_MCP_TOKEN: TOKEN })
    try {
      const res = await request({
        jsonrpc: '2.0', id: 7, method: 'tools/call',
        params: { name: 'read_file', arguments: { path: 'README.md\u0000evil' } },
      })
      expect(res.result.isError).toBe(true)
      expect(String(res.result.content[0].text)).toContain('path 非法')
    } finally { child.kill() }
  })

  it('tools/call(网关不可达): isError 如实,不 hang', async () => {
    const { child, request } = spawnBridge({ NW_MCP_TOKEN: TOKEN, NW_MCP_GATEWAY_URL: 'http://127.0.0.1:1' })
    try {
      const res = await request({
        jsonrpc: '2.0', id: 8, method: 'tools/call',
        params: { name: 'read_file', arguments: { path: 'README.md' } },
      }, 15000)
      expect(res.result.isError).toBe(true)
      expect(String(res.result.content[0].text)).toContain('网关不可达')
    } finally { child.kill() }
  })

  it('ping: 空对象响应(协议保活)', async () => {
    const { child, request } = spawnBridge({ NW_MCP_TOKEN: TOKEN })
    try {
      const res = await request({ jsonrpc: '2.0', id: 9, method: 'ping' })
      expect(res.result).toEqual({})
    } finally { child.kill() }
  })
})
