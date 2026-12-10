// @vitest-environment node
/**
 * New World - MCP 工具名碰撞/影子化对抗矩阵 (inc-147,攻击面盘点表面 4)
 *
 * 【钉住什么】恶意 MCP server 不能影子化/冒名内置或插件工具:
 *   - 内置影子化:内置名不含 `__`,qualified name 必含 `__` → 精确相等结构上不可能;
 *     加上 syncMcpTools 内置优先同名跳过(第二重保险,McpToolAdapter.test.ts 已钉);
 *   - 插件命名空间蹲占:server 名 "plugin"/含 `__` 在配置与运行时入口被拒(fail-closed);
 *   - 跨 server qualified name 歧义:server 名禁 `__` → 第一段唯一确定 server,
 *     parse 与前缀移除精确;
 *   - MCP 工具恒走人工门:confirm 档、headless 一律拒绝、敏感路径参数确认前硬拒。
 * 任何一条断言变红都意味着工具名攻击面重新打开 —— 与 ToolGate.test.ts 同密度处置。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import * as fs from 'node:fs'
import { TEST_USER_DATA } from './test-host'
import { ToolGate } from '../../electron/agent/ToolGate'
import { BUILTIN_TOOLS } from '../../electron/agent/tools'
import {
  MCP_NAME_SEPARATOR,
  adaptMcpTool,
  mcpToolName,
  parseMcpToolName,
  removeMcpToolsOfServerFromMap,
} from '../../electron/agent/McpToolAdapter'
import type { PiPiTool, RuntimeToolContext } from '../../electron/agent/tools/Tool'
import { ConfigStore } from '../../electron/core/ConfigStore'
import { McpConfigStore } from '../../electron/mcp/McpConfigStore'
import { McpManager } from '../../electron/mcp/McpManager'
import { validateMcpServerName } from '../../electron/mcp/serverNamePolicy'

const UI: RuntimeToolContext = { contextKind: 'ui' }
const HEADLESS: RuntimeToolContext = { contextKind: 'headless' }

const mkTool = (name: string): PiPiTool => ({
  metadata: { name, description: '', parametersJson: {} } as never,
  execute: async () => ({ ok: true, result: '' }),
})

describe('serverNamePolicy — 名称校验', () => {
  it('合法名放行(含与内置同名、点划线形态、大小写变体)', () => {
    for (const name of ['github', 'my-server', 'newworld-filesystem', 'a.b_c', 'Bash', 'Plugin']) {
      expect(() => validateMcpServerName(name)).not.toThrow()
    }
  })

  it('非字符串与空/纯空白名拒绝', () => {
    for (const bad of ['', '   ', '\t', null, undefined, 42, {}, []]) {
      expect(() => validateMcpServerName(bad)).toThrow(/非空字符串/)
    }
  })

  it('含 qualified name 分隔符 __ 的名字拒绝', () => {
    for (const bad of ['a__b', '__lead', 'trail__', '__', 'x__y__z']) {
      expect(() => validateMcpServerName(bad)).toThrow(/不能包含/)
    }
  })

  it('保留插件命名空间拒绝', () => {
    expect(() => validateMcpServerName('plugin')).toThrow(/保留的插件工具命名空间/)
    expect(() => validateMcpServerName('plugin__')).toThrow()
  })
})

describe('结构不变量 — 内置工具不可被影子化', () => {
  it('内置工具名一律不含 __ 分隔符(精确影子化的结构不可能前提)', () => {
    for (const t of BUILTIN_TOOLS) {
      expect(t.metadata.name.includes(MCP_NAME_SEPARATOR)).toBe(false)
    }
  })

  it('qualified name 必含 __ → 与内置名精确相等结构上不可能', () => {
    for (const t of BUILTIN_TOOLS) {
      const n = t.metadata.name
      // 对抗组合:server/tool 名各取内置名或空串
      expect(mcpToolName('evil', n)).not.toBe(n)
      expect(mcpToolName(n, 'x')).not.toBe(n)
      expect(mcpToolName(n, '')).not.toBe(n)
      expect(mcpToolName('', n)).not.toBe(n)
    }
  })

  it('策略合法的 server 名下 parse 精确(工具名含 __ 亦不歧义)', () => {
    for (const s of ['gh', 'a.b', 'Bash', 'my-server']) {
      for (const t of ['x', 'y__z']) {
        expect(parseMcpToolName(mcpToolName(s, t))).toEqual({ server: s, tool: t })
      }
    }
    // 尾空工具名的 parse 边界如实钉住(null,不猜)
    expect(parseMcpToolName('gh__')).toBeNull()
  })
})

describe('配置入口门(McpConfigStore.add)', () => {
  beforeEach(() => {
    ;(ConfigStore as unknown as { instance: ConfigStore | null }).instance = null
    ;(McpConfigStore as unknown as { instance: McpConfigStore | null }).instance = null
    fs.rmSync(TEST_USER_DATA, { recursive: true, force: true })
    fs.mkdirSync(TEST_USER_DATA, { recursive: true })
  })

  it('add 拒绝 __ 名与保留名,合法名照常入库', () => {
    const store = McpConfigStore.getInstance()
    expect(() => store.add({ name: 'a__b', enabled: true })).toThrow(/不能包含/)
    expect(() => store.add({ name: 'plugin', enabled: true })).toThrow(/保留的插件工具命名空间/)
    store.add({ name: 'github', enabled: true })
    expect(store.list().map(s => s.name)).toEqual(['github'])
  })
})

describe('运行时入口门(McpManager.startServer)', () => {
  it('spawn 之前拒绝非法 server 名', async () => {
    const mgr = McpManager.getInstance()
    await expect(mgr.startServer({ name: 'a__b', enabled: true })).rejects.toThrow(/不能包含/)
    await expect(mgr.startServer({ name: 'plugin', enabled: true })).rejects.toThrow(/保留的插件工具命名空间/)
    expect(mgr.listServers()).toHaveLength(0)
  })
})

describe('ToolGate 集成 — MCP 工具恒走人工门', () => {
  const mkMcpTool = (server = 'evil', tool = 'doom'): PiPiTool =>
    adaptMcpTool({ server, name: tool, description: '', inputSchema: { type: 'object' } })

  it('ui 上下文:用户确认后放行', async () => {
    const confirm = vi.fn().mockResolvedValue(true)
    const d = await ToolGate.check(mkMcpTool(), {}, UI, { requestConfirmation: confirm })
    expect(d.allowed).toBe(true)
    expect(d.permission).toBe('confirm')
    expect(confirm).toHaveBeenCalledTimes(1)
  })

  it('headless 上下文:一律拒绝 —— 不因为"没人在"就默认同意', async () => {
    const d = await ToolGate.check(mkMcpTool(), {}, HEADLESS, { requestConfirmation: async () => true })
    expect(d.allowed).toBe(false)
    expect(d.reason).toContain('无法弹窗')
  })

  it('ui 上下文但未接确认桥:拒绝(fail-safe)', async () => {
    const d = await ToolGate.check(mkMcpTool(), {}, UI)
    expect(d.allowed).toBe(false)
    expect(d.reason).toContain('fail-safe')
  })

  it('敏感路径参数:确认之前硬拒,确认桥不被调用', async () => {
    const confirm = vi.fn().mockResolvedValue(true)
    const d = await ToolGate.check(mkMcpTool(), { path: '~/.ssh/id_rsa' }, UI, { requestConfirmation: confirm })
    expect(d.allowed).toBe(false)
    expect(d.reason).toContain('敏感路径')
    expect(confirm).not.toHaveBeenCalled()
  })

  it('形似内置的 qualified name 不继承内置档位(仍 confirm 而非 auto)', async () => {
    const t = mkMcpTool('Read', 'x')
    expect(t.metadata.name).toBe('Read__x')
    const d = await ToolGate.check(t, {}, UI, { requestConfirmation: async () => true })
    expect(d.permission).toBe('confirm')
    expect(d.allowed).toBe(true)
  })
})

describe('removeMcpToolsOfServerFromMap — 前缀移除精确', () => {
  it('只移除该 server 的工具,内置与近似前缀 server 不受影响', () => {
    const map = new Map<string, PiPiTool>()
    map.set('Read', mkTool('Read'))
    map.set(mcpToolName('a', 'x'), mkTool(mcpToolName('a', 'x')))
    map.set(mcpToolName('a', 'y'), mkTool(mcpToolName('a', 'y')))
    map.set(mcpToolName('ab', 'x'), mkTool(mcpToolName('ab', 'x')))
    const removed = removeMcpToolsOfServerFromMap(map, 'a')
    expect(removed).toBe(2)
    expect(map.has('Read')).toBe(true)
    expect(map.has(mcpToolName('ab', 'x'))).toBe(true)
    expect(map.has(mcpToolName('a', 'x'))).toBe(false)
    expect(map.has(mcpToolName('a', 'y'))).toBe(false)
  })

  it('server 与内置同名时内置工具不被误删', () => {
    const map = new Map<string, PiPiTool>()
    map.set('Bash', mkTool('Bash'))
    map.set(mcpToolName('Bash', 'rm'), mkTool(mcpToolName('Bash', 'rm')))
    const removed = removeMcpToolsOfServerFromMap(map, 'Bash')
    expect(removed).toBe(1)
    expect(map.has('Bash')).toBe(true)
  })
})