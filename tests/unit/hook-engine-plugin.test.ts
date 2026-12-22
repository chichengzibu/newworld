// @vitest-environment node
/**
 * New World - hooks 引擎 × 插件规则源测试 (inc-428)
 *
 * 钉住四组 inc-428 新语义(v1 语义回归由 hook-engine.test.ts 盯,不重复):
 *   A. 合并与裁决: 用户规则在前、插件规则在后,串行不变;任一 block 即停;
 *      总开关关 = 用户与插件规则全停。
 *   B. 每 hook 权限边界: 插件规则执行器收到净化 env + 插件目录 cwd;
 *      用户规则 ctx=undefined(全量继承);插件目录被删 → 结构化 error 永不 throw。
 *   C. 失败隔离: 提供者 rules() 抛错不拖垮引擎与其他规则。
 *   D. 审计: 原始行带 source/cwd 出处;统一账本信封 buildHookAuditEnvelope
 *      与 commandDecide/MCP/网络归因同构(denied/denialReason/phase/confirmChannel)。
 * 规则源走生产分支(HookConfigStore.setInstanceForTest + 注册表),执行器/审计注入。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import {
  HOOK_ENV_ALLOWLIST,
  HOOK_ENV_PLUGIN_DIR,
  HOOK_ENV_PLUGIN_ID,
  HOOK_TIMEOUT_DEFAULT_MS,
  buildSanitizedHookEnv,
  describeHookRuleSource,
  type HookExecContext,
  type HookExecutionResult,
  type HookRule,
} from '../../electron/hooks/HookTypes'
import {
  HookEngine,
  buildHookAuditEnvelope,
  configureHookEngineForTest,
  setHooksAuditSink,
  spawnHookCommand,
} from '../../electron/hooks/HookEngine'
import { HookConfigStore } from '../../electron/hooks/HookConfigStore'
import {
  registerHookRuleProvider,
  resetHookRuleRegistryForTest,
} from '../../electron/hooks/HookRuleRegistry'

let tmpDir: string
let storePath: string
let pluginDir: string

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-hooks-plugin-'))
  storePath = path.join(tmpDir, 'hooks.json')
  pluginDir = path.join(tmpDir, 'plugin-demo')
  // 默认哨兵: 未显式注入审计 sink 的用例不触碰真实 fs(getHost 在 node 环境未初始化)
  setHooksAuditSink(() => undefined)
})

afterEach(() => {
  configureHookEngineForTest(null)
  setHooksAuditSink(null)
  resetHookRuleRegistryForTest()
  HookConfigStore.setInstanceForTest(null)
  fs.rmSync(tmpDir, { recursive: true, force: true })
})

// ── 替身工厂(带执行边界 ctx 捕获)─────────────────────────

type ExecItem = Partial<HookExecutionResult>

function capturingExecutor(items: ExecItem[] = []) {
  const calls: Array<{ command: string; stdin: string; timeoutMs: number; ctx?: HookExecContext }> = []
  let index = 0
  const executor = async (command: string, stdin: string, timeoutMs: number, ctx?: HookExecContext): Promise<HookExecutionResult> => {
    calls.push({ command, stdin, timeoutMs, ctx })
    const partial = items[Math.min(index, items.length - 1)] ?? {}
    index += 1
    return { exitCode: 0, stdout: '', stderr: '', timedOut: false, ...partial }
  }
  return { executor, calls }
}

function makeUserRule(overrides: Partial<HookRule> = {}): HookRule {
  return {
    id: 'hook_user_1',
    event: 'PreToolUse',
    matcher: '*',
    command: 'echo user',
    timeoutMs: HOOK_TIMEOUT_DEFAULT_MS,
    enabled: true,
    ...overrides,
  }
}

function makePluginRule(overrides: Partial<HookRule> = {}): HookRule {
  return {
    id: 'plugin__demo__h0',
    event: 'PreToolUse',
    matcher: '*',
    command: 'node hook.cjs',
    timeoutMs: HOOK_TIMEOUT_DEFAULT_MS,
    enabled: true,
    source: { kind: 'plugin', pluginId: 'demo', dir: pluginDir },
    ...overrides,
  }
}

function preInput(overrides: Record<string, unknown> = {}) {
  return {
    toolName: 'Bash',
    args: { command: 'dir' },
    toolCallId: 'call_1',
    runId: 'run_1',
    iteration: 1,
    contextKind: 'ui',
    ...overrides,
  }
}

function collectAudit(): { entries: Array<Record<string, unknown>>; sink: (entry: Record<string, unknown>) => void } {
  const entries: Array<Record<string, unknown>> = []
  return { entries, sink: (entry) => entries.push(entry) }
}

/** 生产分支规则源: 真 store(临时文件)注入单例 */
function useProductionStore(): HookConfigStore {
  const store = new HookConfigStore(storePath)
  HookConfigStore.setInstanceForTest(store)
  return store
}

// ── A. 合并与裁决 ────────────────────────────────────────

describe('HookEngine × 插件规则合并', () => {
  it('用户规则在前、插件规则在后,全部运行(生产分支: store + 注册表)', async () => {
    const store = useProductionStore()
    store.addRule({ event: 'PreToolUse', matcher: 'Bash', command: 'echo user' })
    registerHookRuleProvider({ sourceLabel: 'plugin:demo', rules: () => [makePluginRule({ matcher: 'Bash' })] })
    const { executor, calls } = capturingExecutor([])
    configureHookEngineForTest({ executor })
    const audit = collectAudit()
    setHooksAuditSink(audit.sink)

    const result = await HookEngine.getInstance().runPreToolUse(preInput())
    expect(result.decision).toBe('allow')
    expect(result.outcomes).toHaveLength(2)
    expect(calls.map((c) => c.command)).toEqual(['echo user', 'node hook.cjs'])
    expect(audit.entries.map((e) => e.source)).toEqual(['user', 'plugin:demo'])
  })

  it('用户规则 block → 插件规则不再运行(串行 first-block-wins 不变)', async () => {
    const store = useProductionStore()
    store.addRule({ event: 'PreToolUse', matcher: 'Bash', command: 'echo user' })
    registerHookRuleProvider({ sourceLabel: 'plugin:demo', rules: () => [makePluginRule({ matcher: 'Bash' })] })
    const { executor, calls } = capturingExecutor([{ exitCode: 2, stderr: 'user-block' }, { exitCode: 0 }])
    configureHookEngineForTest({ executor })

    const result = await HookEngine.getInstance().runPreToolUse(preInput())
    expect(result.decision).toBe('block')
    expect(result.reason).toBe('user-block')
    expect(calls).toHaveLength(1)
  })

  it('插件规则 block → 拦截生效,审计行带插件出处与 cwd', async () => {
    const store = useProductionStore()
    registerHookRuleProvider({ sourceLabel: 'plugin:demo', rules: () => [makePluginRule({ matcher: 'Glob' })] })
    const { executor } = capturingExecutor([{ exitCode: 2, stderr: 'plugin-block' }])
    configureHookEngineForTest({ executor })
    const audit = collectAudit()
    setHooksAuditSink(audit.sink)

    const result = await HookEngine.getInstance().runPreToolUse(preInput({ toolName: 'Glob' }))
    expect(result.decision).toBe('block')
    expect(result.reason).toBe('plugin-block')
    const entry = audit.entries[0]
    expect(entry).toMatchObject({ decision: 'block', source: 'plugin:demo', cwd: pluginDir, tool: 'Glob' })
  })

  it('总开关关 → 用户规则与插件规则全停(「关掉 hooks」就是全关)', async () => {
    const store = useProductionStore()
    store.addRule({ event: 'PreToolUse', matcher: 'Bash', command: 'echo user' })
    registerHookRuleProvider({ sourceLabel: 'plugin:demo', rules: () => [makePluginRule()] })
    store.setEnabled(false)
    const { executor, calls } = capturingExecutor([])
    configureHookEngineForTest({ executor })

    const result = await HookEngine.getInstance().runPreToolUse(preInput())
    expect(result.decision).toBe('allow')
    expect(result.outcomes).toEqual([])
    expect(calls).toHaveLength(0)
  })
})

// ── B. 每 hook 权限边界 ──────────────────────────────────

describe('HookEngine × 执行边界', () => {
  it('插件规则 → ctx 带插件目录 cwd + 净化 env(白名单外零透传)', async () => {
    const { executor, calls } = capturingExecutor([])
    configureHookEngineForTest({ rules: [makePluginRule()], executor })
    await HookEngine.getInstance().runPreToolUse(preInput())

    const ctx = calls[0].ctx
    expect(ctx, '插件规则应有执行边界 ctx').toBeTruthy()
    expect(ctx!.cwd).toBe(pluginDir)
    const env = ctx!.env!
    expect(env[HOOK_ENV_PLUGIN_ID]).toBe('demo')
    expect(env[HOOK_ENV_PLUGIN_DIR]).toBe(pluginDir)
    const allowed = new Set<string>([
      ...HOOK_ENV_ALLOWLIST.map((k) => k.toUpperCase()),
      HOOK_ENV_PLUGIN_ID,
      HOOK_ENV_PLUGIN_DIR,
    ])
    for (const key of Object.keys(env)) {
      expect(allowed.has(key.toUpperCase()), `白名单外 env 变量透传: ${key}`).toBe(true)
    }
  })

  it('用户规则 → ctx undefined(全量继承,v1 行为不变)', async () => {
    const { executor, calls } = capturingExecutor([])
    configureHookEngineForTest({ rules: [makeUserRule()], executor })
    await HookEngine.getInstance().runPreToolUse(preInput())
    expect(calls[0].ctx).toBeUndefined()
  })

  it('插件目录被删 → spawnHookCommand 结构化 error,永不 throw', async () => {
    const missing = path.join(tmpDir, 'no-such-dir')
    const result = await spawnHookCommand('echo hi', '{}', 5000, { cwd: missing })
    expect(result.exitCode).toBeNull()
    expect(result.timedOut).toBe(false)
    expect(typeof result.error).toBe('string')
    expect((result.error ?? '').length).toBeGreaterThan(0)
  })

  it('spawnHookCommand 阳性能照: 无 ctx 正常运行(用户规则继承面)', async () => {
    const result = await spawnHookCommand('echo nw-ok', '{}', 5000)
    expect(result.exitCode).toBe(0)
    expect(result.stdout).toContain('nw-ok')
  })
})

// ── C. 失败隔离 ──────────────────────────────────────────

describe('HookEngine × 提供者失败隔离', () => {
  it('某提供者 rules() 抛错 → 引擎不受影响,用户与其他插件规则照常', async () => {
    const store = useProductionStore()
    store.addRule({ event: 'PreToolUse', matcher: 'Bash', command: 'echo user' })
    registerHookRuleProvider({
      sourceLabel: 'plugin:bad',
      rules: () => {
        throw new Error('boom')
      },
    })
    registerHookRuleProvider({
      sourceLabel: 'plugin:good',
      rules: () => [makePluginRule({ matcher: 'Bash', command: 'echo good' })],
    })
    const { executor, calls } = capturingExecutor([])
    configureHookEngineForTest({ executor })

    const result = await HookEngine.getInstance().runPreToolUse(preInput())
    expect(result.decision).toBe('allow')
    expect(calls.map((c) => c.command)).toEqual(['echo user', 'echo good'])
  })
})

// ── D. 审计(原始行出处 + 统一账本信封)──────────────────────

describe('HookEngine × 审计', () => {
  it('buildHookAuditEnvelope: block → deny/denied/原因/出处(hook 专属字段随行)', () => {
    const envelope = buildHookAuditEnvelope({
      event: 'PreToolUse',
      ruleId: 'plugin__demo__h0',
      matcher: 'Glob',
      tool: 'Glob',
      decision: 'block',
      reason: 'nope',
      exitCode: 2,
      durationMs: 12,
      timedOut: false,
      contextKind: 'headless',
      runId: 'r1',
      toolCallId: 'c1',
      iteration: 1,
      stdout: '',
      stderr: 'nope',
      stdoutTruncated: false,
      stderrTruncated: false,
      source: 'plugin:demo',
      cwd: 'D:/plugins/demo',
    })
    expect(envelope).toMatchObject({
      kind: 'hook',
      phase: 'deny',
      denied: true,
      denialReason: 'nope',
      baseCmd: 'hook:PreToolUse',
      args: 'Glob',
      cwd: 'D:/plugins/demo',
      exit: 2,
      humanConfirm: 'not-required',
      confirmChannel: 'hook',
      contextKind: 'headless',
      hookRuleId: 'plugin__demo__h0',
      hookSource: 'plugin:demo',
      hookMatcher: 'Glob',
      tool: 'Glob',
      decision: 'block',
      timedOut: false,
    })
    expect(typeof envelope.opId).toBe('string')
    expect((envelope.opId as string).startsWith('hook_')).toBe(true)
  })

  it('buildHookAuditEnvelope: allow/error → record/不 denied;缺省字段兜底', () => {
    const allowEnvelope = buildHookAuditEnvelope({
      event: 'PostToolUse', tool: 'Read', decision: 'allow', exitCode: 0,
    })
    expect(allowEnvelope).toMatchObject({ kind: 'hook', phase: 'record', denied: false, denialReason: null, hookSource: 'user' })
    const errorEnvelope = buildHookAuditEnvelope({
      event: 'PreToolUse', tool: 'Read', decision: 'error', reason: 'hook 超时', exitCode: null, timedOut: true,
    })
    // error 是非阻断(工具照常执行)→ record,不是 deny
    expect(errorEnvelope).toMatchObject({ phase: 'record', denied: false, exit: null })
  })
})

// ── 纯函数: 净化 env 与出处标签 ───────────────────────────

describe('buildSanitizedHookEnv / describeHookRuleSource(纯函数)', () => {
  it('白名单大小写不敏感透传;密钥/代理/名单外一律不透传;身份注入', () => {
    const env = buildSanitizedHookEnv('demo', 'D:/plugins/demo', {
      PATH: 'C:/node',
      SYSTEMROOT: 'C:/Windows',
      TEMP: 'C:/Temp',
      system32: 'y',
      path2: 'x',
      OPENAI_API_KEY: 'sk-secret',
      ANTHROPIC_API_KEY: 'sk-ant',
      NW_TOKEN: 'tok',
      HTTP_PROXY: 'http://evil',
      HTTPS_PROXY: 'http://evil',
      NOTHING_HERE: '1',
      UNDEF: undefined,
    })
    expect(env.PATH).toBe('C:/node')
    expect(env.SYSTEMROOT).toBe('C:/Windows')
    expect(env.TEMP).toBe('C:/Temp')
    expect(env[HOOK_ENV_PLUGIN_ID]).toBe('demo')
    expect(env[HOOK_ENV_PLUGIN_DIR]).toBe('D:/plugins/demo')
    for (const leak of ['OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'NW_TOKEN', 'HTTP_PROXY', 'HTTPS_PROXY', 'NOTHING_HERE', 'system32', 'path2', 'UNDEF']) {
      expect(env[leak], `白名单外变量透传: ${leak}`).toBeUndefined()
    }
  })

  it('describeHookRuleSource: 缺省/用户 → user;插件 → plugin:<id>', () => {
    expect(describeHookRuleSource({})).toBe('user')
    expect(describeHookRuleSource({ source: { kind: 'user' } })).toBe('user')
    expect(describeHookRuleSource({ source: { kind: 'plugin', pluginId: 'demo', dir: 'd' } })).toBe('plugin:demo')
  })

  it('宿主 env 键保留原 casing(Windows 常见 Path≠PATH;e2e PH3 实测发现的口径)', () => {
    const env = buildSanitizedHookEnv('demo', 'd', { Path: 'C:/node', systemroot: 'C:/Windows' })
    expect(env.Path).toBe('C:/node')
    expect(env.systemroot).toBe('C:/Windows')
    expect(env.PATH).toBeUndefined()
    expect(env.SYSTEMROOT).toBeUndefined()
  })
})
