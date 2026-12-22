import { test, expect, shouldRunElectronE2E, addProviderAndReload, createConversationViaUi } from './helpers/electron-app'
import { spawnMockLlm } from './helpers/mock-llm-spawn'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { HOOK_ENV_ALLOWLIST } from '../../electron/hooks/HookTypes'

/**
 * inc-428: 插件清单 hooks 端到端(G3① Plugin hooks v2)
 *
 * 真实链路:测试进程写 userData/plugins/<id>/(manifest 声明 contributes.hooks +
 * 钩子脚本)→ plugin.refresh/enable IPC → 沙箱激活 → 注册进 HookEngine →
 * mock LLM 发 __TOOL_CALL__ 触发真实 Glob 工具调用 → PreToolUse 插件钩子
 * 在 ToolGate 放行后运行 → 审计落统一账本 openclaw.audit.jsonl(kind:'hook')。
 *
 * 四条链(计划行口径:拒绝路径/超时路径/审计落盘 + 每 hook 权限边界):
 *   PH1 拒绝:钩子 exit 2 → 工具被拦(denied/deny/原因),会话存活到第二轮正文;
 *   PH2 超时:钩子挂起 >1s → 非阻断 error(timedOut),工具照常执行;
 *   PH3 边界+审计落盘:钩子进程 env 只剩白名单+NW_PLUGIN_*,cwd 收敛到插件目录;
 *       统一账本有 kind:'hook' 行,旧 hooks.audit.jsonl 不再产生;
 *   PH4 停用注销:disable 后钩子不再运行(审计行数不增)。
 *
 * 纪律(沿 learning-loop/settings-hooks 模式):
 *   · 数据注入走 IPC + fs(表单填写 flaky),UI 断言走真实渲染;
 *   · mock LLM 顶替真模型,工具调用链路与 CI 同款;
 *   · 每条用例独立 fresh userData,互不依赖;mock 进程 finally 必杀。
 */

const MOCK_PORT = 9978
const PLUGIN_ID = 'e2e-hook-plugin'
const HOOK_RULE_ID = `plugin__${PLUGIN_ID}__h0`

const BLOCK_ENTRY = [
  "console.error('E2E_PLUGIN_HOOK_BLOCKED')",
  'process.exit(2)',
].join('\n')

const SLOW_ENTRY = [
  'setTimeout(() => {}, 30000)',
].join('\n')

const PROBE_ENTRY = [
  "const fs = require('node:fs')",
  "const path = require('node:path')",
  "fs.writeFileSync(path.join(__dirname, 'env-dump.json'), JSON.stringify({ cwd: process.cwd(), env: process.env }, null, 2))",
].join('\n')

function pluginDirOf(userDataDir: string): string {
  return path.join(userDataDir, 'plugins', PLUGIN_ID)
}

function auditFileOf(userDataDir: string): string {
  return path.join(userDataDir, 'audit', 'openclaw.audit.jsonl')
}

function writeHookPlugin(userDataDir: string, hooks: unknown[], files: Record<string, string> = {}): void {
  const dir = pluginDirOf(userDataDir)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(
    path.join(dir, 'plugin.json'),
    JSON.stringify(
      {
        id: PLUGIN_ID,
        name: 'E2E Hooks Plugin',
        version: '1.0.0',
        description: 'inc-428 e2e plugin hooks fixture',
        main: 'index.cjs',
        contributes: { hooks },
      },
      null,
      2,
    ),
    'utf-8',
  )
  fs.writeFileSync(path.join(dir, 'index.cjs'), 'module.exports = { activate() {} }\n', 'utf-8')
  for (const [name, content] of Object.entries(files)) {
    fs.writeFileSync(path.join(dir, name), content, 'utf-8')
  }
}

function readAuditRows(file: string): Array<Record<string, unknown>> {
  if (!fs.existsSync(file)) return []
  return fs
    .readFileSync(file, 'utf-8')
    .split('\n')
    .filter((line) => line.trim().length > 0)
    .map((line) => {
      try {
        return JSON.parse(line) as Record<string, unknown>
      } catch {
        return null
      }
    })
    .filter((row): row is Record<string, unknown> => row !== null)
}

function hookRowsOf(userDataDir: string): Array<Record<string, unknown>> {
  return readAuditRows(auditFileOf(userDataDir)).filter((row) => row.kind === 'hook')
}

async function waitForAuditRow(
  userDataDir: string,
  predicate: (row: Record<string, unknown>) => boolean,
  timeoutMs = 30_000,
): Promise<Record<string, unknown>> {
  const deadline = Date.now() + timeoutMs
  let last: Array<Record<string, unknown>> = []
  while (Date.now() < deadline) {
    last = hookRowsOf(userDataDir)
    const hit = last.find(predicate)
    if (hit) return hit
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  throw new Error(
    `等待 hook 审计行超时(${timeoutMs}ms);现有 hook 行: ${JSON.stringify(last).slice(0, 800)}`,
  )
}

async function enableHookPlugin(window: any): Promise<void> {
  const state = await window.evaluate(async (id: string) => {
    const api = (window as any).electronAPI
    const refreshed = await api.plugin.refresh()
    if (!refreshed?.success) throw new Error(refreshed?.error ?? 'refresh failed')
    const enabled = await api.plugin.enable(id)
    if (!enabled?.success) throw new Error(enabled?.error ?? 'enable failed')
    return enabled.data.plugin.state as string
  }, PLUGIN_ID)
  expect(state, '插件未激活').toBe('active')
}

async function setupChat(window: any): Promise<string> {
  await window.click('nav.sidenav a.nav-icon[href$="#/chat"]').catch(() => {})
  await window.waitForTimeout(800)
  await createConversationViaUi(window)
  const convId = await window.evaluate(async () => {
    const api = (window as any).electronAPI
    const l = await api.chat.conversations()
    return (l?.data || [])[0]?.id ?? null
  })
  expect(convId, '拿不到会话').toBeTruthy()
  return convId
}

async function sendToolCallMessage(window: any, convId: string, providerId: string): Promise<void> {
  await window.evaluate(
    async ({ id, pid }: { id: string; pid: string }) => {
      const api = (window as any).electronAPI
      await api.chat.sendMessage(id, '找出仓库里的所有 markdown 文件 __TOOL_CALL__', pid, 'mock-model')
    },
    { id: convId, pid: providerId },
  )
}

async function awaitMockBubble(window: any, minCount = 1, timeoutMs = 45_000): Promise<void> {
  await window.waitForFunction(
    (min: number) => {
      const bubbles = document.querySelectorAll('.message.assistant')
      let count = 0
      for (const b of Array.from(bubbles)) {
        if ((b.textContent ?? '').includes('MOCK_LLM_OK')) count += 1
      }
      return count >= min
    },
    minCount,
    { timeout: timeoutMs },
  )
}

test.describe('inc-428 插件 hooks 端到端', () => {
  test.skip(!shouldRunElectronE2E, 'requires E2E_ELECTRON=1')

  test('PH1: 拒绝路径 — 钩子 exit 2 → 工具被拦,审计 deny 行带插件出处', async ({ window, freshUserData }) => {
    const mock = await spawnMockLlm(MOCK_PORT)
    try {
      writeHookPlugin(
        freshUserData,
        [{ event: 'PreToolUse', matcher: 'Glob', command: 'node block.cjs', timeoutMs: 5000 }],
        { 'block.cjs': BLOCK_ENTRY },
      )
      const providerId = await addProviderAndReload(window, {
        name: 'Mock LLM (插件 hooks e2e)',
        baseUrl: `http://127.0.0.1:${MOCK_PORT}/v1`,
        models: [{ id: 'mock-model', name: 'mock-model', capabilities: ['chat'] }],
      })
      expect(providerId, '注入 provider 失败').toBeTruthy()
      await enableHookPlugin(window)
      const convId = await setupChat(window)
      await sendToolCallMessage(window, convId, providerId)
      // 被拦后会话仍存活:第二轮正文(MOCK_LLM_OK)照常出现
      await awaitMockBubble(window)

      const row = await waitForAuditRow(freshUserData, (r) => r.hookRuleId === HOOK_RULE_ID)
      expect(row.decision).toBe('block')
      expect(row.denied).toBe(true)
      expect(row.phase).toBe('deny')
      expect(String(row.denialReason)).toContain('E2E_PLUGIN_HOOK_BLOCKED')
      expect(row.hookSource).toBe(`plugin:${PLUGIN_ID}`)
      expect(row.baseCmd).toBe('hook:PreToolUse')
      expect(row.tool).toBe('Glob')
      expect(row.exit).toBe(2)
      expect(row.cwd).toBe(pluginDirOf(freshUserData))
      await window.screenshot({ path: 'test-results/e2e-plugin-hooks-block.png' })
    } finally {
      mock.kill()
    }
  }, { timeout: 120_000 })

  test('PH2: 超时路径 — 钩子挂起 → 非阻断 error(timedOut),工具照常执行', async ({ window, freshUserData }) => {
    const mock = await spawnMockLlm(MOCK_PORT)
    try {
      writeHookPlugin(
        freshUserData,
        [{ event: 'PreToolUse', matcher: 'Glob', command: 'node slow.cjs', timeoutMs: 1000 }],
        { 'slow.cjs': SLOW_ENTRY },
      )
      const providerId = await addProviderAndReload(window, {
        name: 'Mock LLM (插件 hooks e2e)',
        baseUrl: `http://127.0.0.1:${MOCK_PORT}/v1`,
        models: [{ id: 'mock-model', name: 'mock-model', capabilities: ['chat'] }],
      })
      expect(providerId, '注入 provider 失败').toBeTruthy()
      await enableHookPlugin(window)
      const convId = await setupChat(window)
      await sendToolCallMessage(window, convId, providerId)
      // 超时是非阻断错误:工具照常执行,会话走到第二轮正文
      await awaitMockBubble(window)

      const row = await waitForAuditRow(freshUserData, (r) => r.hookRuleId === HOOK_RULE_ID)
      expect(row.decision).toBe('error')
      expect(row.timedOut).toBe(true)
      expect(row.denied).toBe(false)
      expect(row.phase).toBe('record')
      expect(row.hookSource).toBe(`plugin:${PLUGIN_ID}`)
      expect(String(row.reason)).toContain('超时')
    } finally {
      mock.kill()
    }
  }, { timeout: 120_000 })

  test('PH3: 每 hook 权限边界 + 审计落盘 — 净化 env/收敛 cwd/统一账本', async ({ window, freshUserData }) => {
    const mock = await spawnMockLlm(MOCK_PORT)
    try {
      writeHookPlugin(
        freshUserData,
        [{ event: 'PreToolUse', matcher: 'Glob', command: 'node probe.cjs', timeoutMs: 5000 }],
        { 'probe.cjs': PROBE_ENTRY },
      )
      const providerId = await addProviderAndReload(window, {
        name: 'Mock LLM (插件 hooks e2e)',
        baseUrl: `http://127.0.0.1:${MOCK_PORT}/v1`,
        models: [{ id: 'mock-model', name: 'mock-model', capabilities: ['chat'] }],
      })
      expect(providerId, '注入 provider 失败').toBeTruthy()
      await enableHookPlugin(window)
      const convId = await setupChat(window)
      await sendToolCallMessage(window, convId, providerId)
      await awaitMockBubble(window)

      // ① 边界证据:钩子进程自报的 cwd 与 env
      const dumpPath = path.join(pluginDirOf(freshUserData), 'env-dump.json')
      const deadline = Date.now() + 15_000
      while (!fs.existsSync(dumpPath) && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 250))
      }
      expect(fs.existsSync(dumpPath), '钩子探针没有写出 env-dump.json').toBe(true)
      const dump = JSON.parse(fs.readFileSync(dumpPath, 'utf-8')) as { cwd: string; env: Record<string, string> }
      expect(dump.cwd, 'cwd 应收敛到插件目录').toBe(pluginDirOf(freshUserData))
      expect(dump.env.NW_PLUGIN_ID).toBe(PLUGIN_ID)
      expect(dump.env.NW_PLUGIN_DIR).toBe(pluginDirOf(freshUserData))
      // env 键保留宿主原 casing(Windows 通常是 Path 而非 PATH)——大小写不敏感断言
      const pathKey = Object.keys(dump.env).find((k) => k.toUpperCase() === 'PATH')
      expect(pathKey, 'PATH 应在白名单内透传(node 命令依赖)').toBeTruthy()
      expect(dump.env[pathKey!], 'PATH 值不应为空').toBeTruthy()
      // 实测口径(.tmp-build-logs/env-probe-exp.cjs 最小复现): 经 shell(cmd.exe) 执行时,
      // shell 层会在传入 env 之外自行派生标准会话变量 —— HOMEDRIVE/HOMEPATH/PROMPT
      // 与登录会话身份三件套。它们来自 cmd/登录会话而非宿主 env 透传,
      // 密钥/代理等宿主变量仍然零透传。边界断言 = 白名单 + NW_* + 该实测派生集。
      const CMD_DERIVED = ['HOMEDRIVE', 'HOMEPATH', 'LOGONSERVER', 'PROMPT', 'USERNAME', 'USERDOMAIN']
      const allowed = new Set<string>([
        ...HOOK_ENV_ALLOWLIST.map((k) => k.toUpperCase()),
        'NW_PLUGIN_ID',
        'NW_PLUGIN_DIR',
        ...CMD_DERIVED,
      ])
      const leaked = Object.keys(dump.env).filter((k) => !allowed.has(k.toUpperCase()))
      expect(leaked, `白名单外 env 透传: ${leaked.join(',')}`).toEqual([])

      // ② 审计落盘:统一账本有 kind:'hook' 行;旧账本不再产生
      const row = await waitForAuditRow(freshUserData, (r) => r.hookRuleId === HOOK_RULE_ID)
      expect(row.kind).toBe('hook')
      expect(row.decision).toBe('allow')
      expect(row.phase).toBe('record')
      expect(fs.existsSync(auditFileOf(freshUserData)), '统一审计账本应存在').toBe(true)
      expect(
        fs.existsSync(path.join(freshUserData, 'audit', 'hooks.audit.jsonl')),
        '旧 hooks.audit.jsonl 不应再产生(inc-428 并入统一账本)',
      ).toBe(false)
    } finally {
      mock.kill()
    }
  }, { timeout: 120_000 })

  test('PH4: 停用注销 — disable 后钩子不再运行(审计行数不增)', async ({ window, freshUserData }) => {
    const mock = await spawnMockLlm(MOCK_PORT)
    try {
      writeHookPlugin(
        freshUserData,
        [{ event: 'PreToolUse', matcher: 'Glob', command: 'node block.cjs', timeoutMs: 5000 }],
        { 'block.cjs': BLOCK_ENTRY },
      )
      const providerId = await addProviderAndReload(window, {
        name: 'Mock LLM (插件 hooks e2e)',
        baseUrl: `http://127.0.0.1:${MOCK_PORT}/v1`,
        models: [{ id: 'mock-model', name: 'mock-model', capabilities: ['chat'] }],
      })
      expect(providerId, '注入 provider 失败').toBeTruthy()
      await enableHookPlugin(window)
      const convId = await setupChat(window)

      // 第一轮:钩子生效,审计有 deny 行
      await sendToolCallMessage(window, convId, providerId)
      await awaitMockBubble(window, 1)
      const row = await waitForAuditRow(freshUserData, (r) => r.hookRuleId === HOOK_RULE_ID)
      expect(row.decision).toBe('block')
      const countBefore = hookRowsOf(freshUserData).filter((r) => r.hookRuleId === HOOK_RULE_ID).length

      // 停用插件
      const state = await window.evaluate(async (id: string) => {
        const api = (window as any).electronAPI
        const r = await api.plugin.disable(id)
        if (!r?.success) throw new Error(r?.error ?? 'disable failed')
        return r.data.plugin.state as string
      }, PLUGIN_ID)
      expect(state).toBe('deactivated')

      // 第二轮:同一钩子 matcher 再触发 → 钩子已注销,不再产生审计行,工具照常放行
      // 必须换新会话:mock 的 wantsToolCall 看全历史有无 role:'tool'(mock-llm-server.mjs),
      // 同会话二发会被判为「工具结果回调」而不再发 tool_calls,断言就空转了。
      const convId2 = await setupChat(window)
      await sendToolCallMessage(window, convId2, providerId)
      // 新会话正文到达即二轮完成(切会话后旧气泡可能已卸载,故只等 ≥1)
      await awaitMockBubble(window, 1)
      await window.waitForTimeout(1000)
      const countAfter = hookRowsOf(freshUserData).filter((r) => r.hookRuleId === HOOK_RULE_ID).length
      expect(countAfter, '停用后不应再产生该钩子的审计行').toBe(countBefore)
    } finally {
      mock.kill()
    }
  }, { timeout: 120_000 })
})
