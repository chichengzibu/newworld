// @vitest-environment node
/**
 * MCP tools/list_changed 通知接线与 agent 工具表新鲜度对抗 (inc-155)
 * ============ 目标 ============
 * 钉住总账 #16 收口:McpManager 收到 notifications/tools/list_changed 后刷新工具目录
 * 缓存并经 EventBus 发 mcp:tools:changed,mcpToolsChangeBridge 订阅该事件把变化 server
 * 的工具重同步进 LlmAgentBrain 工具表(移除过期 + 接入新工具)。
 * 既有覆盖缺口:mcp-lifecycle 钉 progress/资源更新通知,mcp-tool-name-policy 钉名称策略,
 * McpToolAdapter 钉适配与同步纯函数;本矩阵钉 list_changed → 缓存刷新 → 事件 → agent
 * 工具表重同步这条此前完全未接线(被 handleServerNotification 忽略)的链路。
 *
 * A 基本刷新 —— server 宣布 list_changed 后客户端重拉 tools/list,工具目录缓存从旧工具集
 *   换成新工具集,且发出 mcp:tools:changed 事件(真实 stdio mock server);
 * B fail-soft —— 刷新的 tools/list 失败(JSON-RPC error)时保留旧缓存(可选模式解析为
 *   null,不更新),不因瞬时错误清空 agent 可用工具;侧信道(StdioTransport.request 原型
 *   spy)证明刷新确已发生,排除"没刷新所以缓存没变"的平凡通过;
 * C 洪泛串行化 —— 连续 3 个 list_changed 触发刷新时,per-server 串行化把并发收敛为
 *   串行(原型 spy 观测 tools/list 最大并发 === 1)且最终状态收敛到最新工具集;
 * D agent 工具表重同步 —— mcpToolsChangeBridge 订阅 mcp:tools:changed 后移除该 server
 *   过期工具并接入新工具(listTools 断言:新工具在、旧工具不在——最小权限)。
 *
 * 观测说明:mock server 跑在 Windows AppContainer 内(文件系统受限),故并发/调用计数
 * 不走文件侧信道,改在测试进程内 spy StdioTransport.prototype.request 观测客户端发起的
 * tools/list(mock 经 stdout 发通知/延迟响应,不受 AppContainer 文件限制影响)。
 *
 * 变异自检锚点: 移除 list_changed 分支(A/B/C 红)、移除串行化守卫(C 红)、
 * 移除 if(tools) 空值守卫改 tools ?? [](B 红——失败刷新清空缓存)、
 * 移除桥的 removeMcpToolsOfServer(D 红——旧工具残留)。
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { McpManager } from '../../electron/mcp/McpManager'
import { LlmAgentBrain } from '../../electron/agent/LlmAgentBrain'
import { EventBus } from '../../electron/runtime/bridge/EventBus'
import { registerMcpToolsChangeBridge } from '../../electron/mcp/mcpToolsChangeBridge'
import { StdioTransport } from '../../electron/mcp/transport/stdio'

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'tlc-'))

const MOCK_TEMPLATE = `
const readline = require('node:readline')
const MODE = '__MODE__'
const rl = readline.createInterface({ input: process.stdin })
const send = (p) => process.stdout.write(JSON.stringify(p) + '\\n')
let listN = 0
const toolsResult = (names) => ({ tools: names.map((n) => ({ name: n, description: 'tool ' + n, inputSchema: { type: 'object', properties: {} } })) })
rl.on('line', (line) => {
  const msg = JSON.parse(line)
  if (msg.method === 'initialize') {
    send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2025-06-18', capabilities: { tools: { listChanged: true } }, serverInfo: { name: 'tlc-mock', version: '1.0.0' } } })
    return
  }
  if (msg.method === 'notifications/initialized') return
  if (msg.method === 'resources/list') { send({ jsonrpc: '2.0', id: msg.id, result: { resources: [] } }); return }
  if (msg.method === 'resources/templates/list') { send({ jsonrpc: '2.0', id: msg.id, result: { resourceTemplates: [] } }); return }
  if (msg.method === 'prompts/list') { send({ jsonrpc: '2.0', id: msg.id, result: { prompts: [] } }); return }
  if (msg.method === 'tools/list') {
    listN++
    if (MODE === 'flood') {
      if (listN === 1) {
        send({ jsonrpc: '2.0', id: msg.id, result: toolsResult(['alpha']) })
        // 延迟发通知:让启动那次 tools/list 的响应处理(含 spy 计数微任务)完全落定,
        // 避免「启动调用与首个刷新在计数上重叠」的测量伪影(真实系统启动调用此刻已完成)
        setTimeout(() => {
          send({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' })
          send({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' })
          send({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' })
        }, 100)
      } else {
        setTimeout(() => { send({ jsonrpc: '2.0', id: msg.id, result: toolsResult(['beta']) }) }, 120)
      }
      return
    }
    if (listN === 1) {
      send({ jsonrpc: '2.0', id: msg.id, result: toolsResult(['alpha']) })
      send({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' })
    } else if (MODE === 'failsoft') {
      send({ jsonrpc: '2.0', id: msg.id, error: { code: -32603, message: 'refresh failed' } })
    } else {
      send({ jsonrpc: '2.0', id: msg.id, result: toolsResult(['beta']) })
    }
    return
  }
  send({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'not found' } })
})
`

function mockScript(mode: string): string {
  return MOCK_TEMPLATE.replaceAll('__MODE__', mode)
}

async function startMock(mode: string, name: string) {
  return McpManager.getInstance().startServer({
    name,
    enabled: true,
    transport: 'stdio',
    command: process.execPath,
    args: ['-e', mockScript(mode)],
    startupTimeoutMs: 10000,
    callTimeoutMs: 10000,
  })
}

async function waitFor(pred: () => boolean, timeoutMs = 6000, intervalMs = 25): Promise<void> {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    if (pred()) return
    await new Promise((resolve) => setTimeout(resolve, intervalMs))
  }
  throw new Error('waitFor timed out')
}

function toolNames(server: string): string[] {
  return (McpManager.getInstance().listServerTools()[server] ?? []).map((t) => t.name)
}

/** 在测试进程内观测客户端发起的 tools/list:调用计数 + 最大并发(AppContainer 友好的侧信道)。 */
function trackToolListRequests() {
  let count = 0
  let inFlight = 0
  let maxInFlight = 0
  const orig = StdioTransport.prototype.request
  const spy = vi.spyOn(StdioTransport.prototype, 'request').mockImplementation(
    async function (this: unknown, method: string, ...rest: unknown[]) {
      const isToolList = method === 'tools/list'
      if (isToolList) {
        count++
        inFlight++
        if (inFlight > maxInFlight) maxInFlight = inFlight
      }
      try {
        return await (orig as (...a: unknown[]) => Promise<unknown>).apply(this, [method, ...rest])
      } finally {
        if (isToolList) inFlight--
      }
    },
  )
  return { spy, stats: () => ({ count, maxInFlight }) }
}

afterEach(async () => {
  await McpManager.getInstance().stopAll()
})

describe('MCP tools/list_changed 工具目录刷新(McpManager)', () => {
  it('A 基本刷新:list_changed 后缓存换为新工具集并发出 mcp:tools:changed', async () => {
    const name = 'tlc-basic'
    const events: Array<{ server?: string }> = []
    const unsub = EventBus.getInstance().subscribe('mcp:tools:changed', (p) => {
      events.push((p ?? {}) as { server?: string })
    })
    try {
      const status = await startMock('basic', name)
      expect(status, status.lastError ?? undefined).toMatchObject({ state: 'ready', toolCount: 1 })
      await waitFor(() => toolNames(name).includes('beta'))
      expect(toolNames(name)).toEqual(['beta'])
      await waitFor(() => events.some((e) => e?.server === name), 3000)
      expect(events.some((e) => e?.server === name)).toBe(true)
    } finally {
      unsub()
    }
  })

  it('B fail-soft:刷新 tools/list 失败时保留旧缓存(侧信道证明刷新已发生)', async () => {
    const name = 'tlc-failsoft'
    const tracker = trackToolListRequests()
    try {
      const status = await startMock('failsoft', name)
      expect(status, status.lastError ?? undefined).toMatchObject({ state: 'ready', toolCount: 1 })
      // 等待刷新确实发生(客户端发起第 2 次 tools/list),随后缓存必须仍是 alpha(未被清空/改写)
      await waitFor(() => tracker.stats().count >= 2)
      expect(toolNames(name)).toEqual(['alpha'])
      // JSON-RPC error 不拖垮连接:server 仍 ready
      expect(McpManager.getInstance().listServers().find((s) => s.name === name)?.state).toBe('ready')
    } finally {
      tracker.spy.mockRestore()
    }
  })

  it('C 洪泛串行化:连续 3 个 list_changed 下 tools/list 最大并发 === 1 且收敛到最新工具集', async () => {
    const name = 'tlc-flood'
    const tracker = trackToolListRequests()
    try {
      const status = await startMock('flood', name)
      expect(status, status.lastError ?? undefined).toMatchObject({ state: 'ready', toolCount: 1 })
      await waitFor(() => toolNames(name).includes('beta'))
      // 等整条刷新序列(含串行化尾部重跑)落定后再读最大并发
      await new Promise((resolve) => setTimeout(resolve, 600))
      expect(tracker.stats().maxInFlight).toBe(1)
      expect(toolNames(name)).toEqual(['beta'])
    } finally {
      tracker.spy.mockRestore()
    }
  })
})

describe('mcpToolsChangeBridge:agent 工具表重同步', () => {
  it('D 移除过期 + 接入新工具(listTools:新在旧不在)', async () => {
    const manager = McpManager.getInstance()
    const brain = LlmAgentBrain.getInstance()
    const server = 'tlc-bridge'
    const alpha = { name: 'alpha', description: 'a', inputSchema: { type: 'object', properties: {} }, server }
    const beta = { name: 'beta', description: 'b', inputSchema: { type: 'object', properties: {} }, server }
    const spy = vi.spyOn(manager, 'listAllTools').mockResolvedValue([alpha as never])
    try {
      await brain.syncMcpTools()
      expect(brain.listTools().map((t) => t.name)).toContain(`${server}__alpha`)
      spy.mockResolvedValue([beta as never])
      registerMcpToolsChangeBridge()
      await EventBus.getInstance().publish('mcp:tools:changed', { server, toolCount: 1, timestamp: Date.now() }, 'test')
      const names = brain.listTools().map((t) => t.name)
      expect(names).toContain(`${server}__beta`)
      expect(names).not.toContain(`${server}__alpha`)
    } finally {
      spy.mockRestore()
      brain.removeMcpToolsOfServer(server)
    }
  })
})
