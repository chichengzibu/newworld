// @vitest-environment node
/**
 * New World - 用户级生命周期 hooks 引擎与纯逻辑测试 (inc-413)
 *
 * 【安全边界,密集覆盖】hook 是「用户命令在工具环里拦截/观察 agent」的扩展点,
 * 裁决语义错一格就是安全洞:
 *   · 拦截只认显式信号 (exit 2 / JSON decision=block) —— 其余一律放行并审计;
 *   · 引擎对调用方永不 throw —— hook 坏了不能拖死 agent;
 *   · 每次实际运行必落审计 —— 拦没拦、为什么拦,可追溯。
 * 执行器与审计 sink 全部注入,零 fs/零 electron/零真实进程。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  HOOK_STDIN_ARGS_MAX,
  HOOK_STDIN_RESULT_MAX,
  HOOK_TIMEOUT_DEFAULT_MS,
  HOOK_TIMEOUT_MAX_MS,
  HOOK_TIMEOUT_MIN_MS,
  matchHookMatcher,
  normalizeHookRuleInput,
  parseHookDecision,
  safeJsonForHook,
  selectRulesForEvent,
  truncateForHook,
  type HookExecutionResult,
  type HookRule,
} from '../../electron/hooks/HookTypes'
import {
  HookEngine,
  configureHookEngineForTest,
  setHooksAuditSink,
} from '../../electron/hooks/HookEngine'

// ── 替身工厂 ─────────────────────────────────────────────

type ExecItem = Partial<HookExecutionResult> | ((stdin: string) => Partial<HookExecutionResult>)

function fakeExecutor(items: ExecItem[]): {
  executor: (command: string, stdin: string, timeoutMs: number) => Promise<HookExecutionResult>
  calls: Array<{ command: string; stdin: string; timeoutMs: number }>
} {
  const calls: Array<{ command: string; stdin: string; timeoutMs: number }> = []
  let index = 0
  const executor = async (command: string, stdin: string, timeoutMs: number): Promise<HookExecutionResult> => {
    calls.push({ command, stdin, timeoutMs })
    const item = items[Math.min(index, items.length - 1)] ?? {}
    index += 1
    const partial = typeof item === 'function' ? item(stdin) : item
    return { exitCode: 0, stdout: '', stderr: '', timedOut: false, ...partial }
  }
  return { executor, calls }
}

function makeRule(overrides: Partial<HookRule> = {}): HookRule {
  return {
    id: 'hook_test_1',
    event: 'PreToolUse',
    matcher: '*',
    command: 'echo hi',
    timeoutMs: HOOK_TIMEOUT_DEFAULT_MS,
    enabled: true,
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

beforeEach(() => {
  // 默认哨兵: 未显式注入审计 sink 的用例不触碰真实 fs(getHost 在 node 环境未初始化)
  setHooksAuditSink(() => undefined)
})

afterEach(() => {
  configureHookEngineForTest(null)
  setHooksAuditSink(null)
})

// ── 纯逻辑: matcher ─────────────────────────────────────

describe('matchHookMatcher(工具名匹配器)', () => {
  it('精确命中', () => {
    expect(matchHookMatcher('Bash', 'Bash')).toBe(true)
    expect(matchHookMatcher('Bash', 'Read')).toBe(false)
  })
  it('逗号列表任一段命中', () => {
    expect(matchHookMatcher('Read,Glob', 'Read')).toBe(true)
    expect(matchHookMatcher('Read,Glob', 'Glob')).toBe(true)
    expect(matchHookMatcher('Read,Glob', 'Bash')).toBe(false)
  })
  it('段尾 * 前缀通配', () => {
    expect(matchHookMatcher('web_*', 'web_fetch')).toBe(true)
    expect(matchHookMatcher('web_*', 'web')).toBe(false)
    expect(matchHookMatcher('plugin__demo__*', 'plugin__demo__x')).toBe(true)
  })
  it('整体 * 与段内 * 全匹配', () => {
    expect(matchHookMatcher('*', 'anything')).toBe(true)
    expect(matchHookMatcher('  *  ', 'anything')).toBe(true)
    expect(matchHookMatcher('Read,*', 'Bash')).toBe(true)
  })
  it('大小写敏感(工具名本身大小写敏感)', () => {
    expect(matchHookMatcher('bash', 'Bash')).toBe(false)
  })
  it('空段忽略,空 matcher 全匹配', () => {
    expect(matchHookMatcher('Read, ,Glob', 'Glob')).toBe(true)
    expect(matchHookMatcher('', 'Bash')).toBe(true)
  })
})

// ── 纯逻辑: 裁决解析 ────────────────────────────────────

describe('parseHookDecision(Claude Code exit-code 语义)', () => {
  it('exit 2 → block,原因取 stderr', () => {
    const r = parseHookDecision(2, '', '禁止执行 rm')
    expect(r.decision).toBe('block')
    expect(r.reason).toBe('禁止执行 rm')
  })
  it('exit 2 且 stderr 空 → 原因取 stdout', () => {
    const r = parseHookDecision(2, 'from stdout', '')
    expect(r.decision).toBe('block')
    expect(r.reason).toBe('from stdout')
  })
  it('exit 2 且无输出 → 兜底原因', () => {
    const r = parseHookDecision(2, '', '')
    expect(r.decision).toBe('block')
    expect(r.reason).toContain('exit 2')
  })
  it('exit 0 + JSON decision=block → block 带原因', () => {
    const r = parseHookDecision(0, JSON.stringify({ decision: 'block', reason: '合规拦截' }), '')
    expect(r.decision).toBe('block')
    expect(r.reason).toBe('合规拦截')
  })
  it('exit 0 + JSON block 无 reason → 兜底原因', () => {
    const r = parseHookDecision(0, JSON.stringify({ decision: 'block' }), '')
    expect(r.decision).toBe('block')
    expect(r.reason).toContain('decision=block')
  })
  it('exit 0 + JSON allow → allow', () => {
    const r = parseHookDecision(0, JSON.stringify({ decision: 'allow' }), '')
    expect(r.decision).toBe('allow')
  })
  it('exit 0 + 非法 JSON → allow(JSON 写错不误伤)', () => {
    const r = parseHookDecision(0, '{decision: block', '')
    expect(r.decision).toBe('allow')
  })
  it('exit 0 + 普通文本/空输出 → allow', () => {
    expect(parseHookDecision(0, 'hello', '').decision).toBe('allow')
    expect(parseHookDecision(0, '', '').decision).toBe('allow')
  })
  it('非 0/2 退出码由引擎路由为 error(解析器只回 allow)', () => {
    expect(parseHookDecision(1, '', 'x').decision).toBe('allow')
  })
})

// ── 纯逻辑: 输入校验 ────────────────────────────────────

describe('normalizeHookRuleInput(fail-closed 校验)', () => {
  it('合法最小输入 → 默认超时/启用', () => {
    const r = normalizeHookRuleInput({ event: 'PreToolUse', matcher: 'Bash', command: 'echo hi' })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.rule.timeoutMs).toBe(HOOK_TIMEOUT_DEFAULT_MS)
    expect(r.rule.enabled).toBe(true)
    expect(r.rule.event).toBe('PreToolUse')
  })
  it('event 非法 → 拒绝', () => {
    expect(normalizeHookRuleInput({ event: 'Nope', matcher: '*', command: 'x' }).ok).toBe(false)
    expect(normalizeHookRuleInput({ matcher: '*', command: 'x' }).ok).toBe(false)
  })
  it('matcher 空/纯空白/超长/含控制字符 → 拒绝', () => {
    expect(normalizeHookRuleInput({ event: 'PreToolUse', matcher: '', command: 'x' }).ok).toBe(false)
    expect(normalizeHookRuleInput({ event: 'PreToolUse', matcher: '   ', command: 'x' }).ok).toBe(false)
    expect(normalizeHookRuleInput({ event: 'PreToolUse', matcher: 'a'.repeat(201), command: 'x' }).ok).toBe(false)
    expect(normalizeHookRuleInput({ event: 'PreToolUse', matcher: 'a\nb', command: 'x' }).ok).toBe(false)
  })
  it('command 空/超长/含控制字符 → 拒绝', () => {
    expect(normalizeHookRuleInput({ event: 'PreToolUse', matcher: '*', command: '' }).ok).toBe(false)
    expect(normalizeHookRuleInput({ event: 'PreToolUse', matcher: '*', command: 'x'.repeat(2001) }).ok).toBe(false)
    expect(normalizeHookRuleInput({ event: 'PreToolUse', matcher: '*', command: 'x\ry' }).ok).toBe(false)
  })
  it('timeoutMs 夹到 [1s, 120s],非法数字拒绝,缺省默认', () => {
    const low = normalizeHookRuleInput({ event: 'PreToolUse', matcher: '*', command: 'x', timeoutMs: 10 })
    expect(low.ok && low.rule.timeoutMs).toBe(HOOK_TIMEOUT_MIN_MS)
    const high = normalizeHookRuleInput({ event: 'PreToolUse', matcher: '*', command: 'x', timeoutMs: 999_999 })
    expect(high.ok && high.rule.timeoutMs).toBe(HOOK_TIMEOUT_MAX_MS)
    expect(normalizeHookRuleInput({ event: 'PreToolUse', matcher: '*', command: 'x', timeoutMs: 0 }).ok).toBe(false)
    expect(normalizeHookRuleInput({ event: 'PreToolUse', matcher: '*', command: 'x', timeoutMs: 'abc' }).ok).toBe(false)
    const dflt = normalizeHookRuleInput({ event: 'PreToolUse', matcher: '*', command: 'x', timeoutMs: undefined })
    expect(dflt.ok && dflt.rule.timeoutMs).toBe(HOOK_TIMEOUT_DEFAULT_MS)
  })
  it('enabled 缺省 true,显式 false 保留', () => {
    const dflt = normalizeHookRuleInput({ event: 'PreToolUse', matcher: '*', command: 'x' })
    expect(dflt.ok && dflt.rule.enabled).toBe(true)
    const off = normalizeHookRuleInput({ event: 'PreToolUse', matcher: '*', command: 'x', enabled: false })
    expect(off.ok && off.rule.enabled).toBe(false)
  })
})

describe('selectRulesForEvent / truncateForHook / safeJsonForHook', () => {
  it('按事件与启用态筛选', () => {
    const rules = [
      makeRule({ id: 'a', event: 'PreToolUse' }),
      makeRule({ id: 'b', event: 'PostToolUse' }),
      makeRule({ id: 'c', event: 'PreToolUse', enabled: false }),
    ]
    expect(selectRulesForEvent(rules, 'PreToolUse').map((r) => r.id)).toEqual(['a'])
    expect(selectRulesForEvent(rules, 'PostToolUse').map((r) => r.id)).toEqual(['b'])
  })
  it('truncateForHook 截断并标记', () => {
    expect(truncateForHook('abc', 10)).toEqual({ text: 'abc', truncated: false })
    const r = truncateForHook('abcdef', 3)
    expect(r.text).toBe('abc')
    expect(r.truncated).toBe(true)
  })
  it('safeJsonForHook 循环引用兜底', () => {
    const circular: Record<string, unknown> = {}
    circular.self = circular
    expect(safeJsonForHook(circular, 100).text).toBe('[unserializable]')
    expect(safeJsonForHook({ a: 1 }, 100).text).toBe('{"a":1}')
  })
})

// ── 引擎: PreToolUse 裁决 ───────────────────────────────

describe('HookEngine.runPreToolUse', () => {
  it('无规则 → allow 且不执行任何命令', async () => {
    const { executor, calls } = fakeExecutor([])
    configureHookEngineForTest({ rules: [], executor })
    const audit = collectAudit()
    setHooksAuditSink(audit.sink)
    const result = await HookEngine.getInstance().runPreToolUse(preInput())
    expect(result.decision).toBe('allow')
    expect(result.outcomes).toHaveLength(0)
    expect(calls).toHaveLength(0)
    expect(audit.entries).toHaveLength(0)
  })
  it('matcher 不命中 → 不执行', async () => {
    const { executor, calls } = fakeExecutor([])
    configureHookEngineForTest({ rules: [makeRule({ matcher: 'Read' })], executor })
    const result = await HookEngine.getInstance().runPreToolUse(preInput({ toolName: 'Bash' }))
    expect(result.decision).toBe('allow')
    expect(calls).toHaveLength(0)
  })
  it('exit 0 → allow + 审计一行', async () => {
    const { executor } = fakeExecutor([{ exitCode: 0, stdout: 'ok' }])
    configureHookEngineForTest({ rules: [makeRule()], executor })
    const audit = collectAudit()
    setHooksAuditSink(audit.sink)
    const result = await HookEngine.getInstance().runPreToolUse(preInput())
    expect(result.decision).toBe('allow')
    expect(result.outcomes[0]?.decision).toBe('allow')
    expect(audit.entries).toHaveLength(1)
    expect(audit.entries[0]).toMatchObject({ event: 'PreToolUse', tool: 'Bash', decision: 'allow' })
  })
  it('exit 2 → block,原因回喂,审计记 block', async () => {
    const { executor } = fakeExecutor([{ exitCode: 2, stderr: '这条命令被策略禁止' }])
    configureHookEngineForTest({ rules: [makeRule()], executor })
    const audit = collectAudit()
    setHooksAuditSink(audit.sink)
    const result = await HookEngine.getInstance().runPreToolUse(preInput())
    expect(result.decision).toBe('block')
    expect(result.reason).toBe('这条命令被策略禁止')
    expect(audit.entries[0]).toMatchObject({ decision: 'block', reason: '这条命令被策略禁止' })
  })
  it('JSON decision=block → block', async () => {
    const { executor } = fakeExecutor([{ exitCode: 0, stdout: JSON.stringify({ decision: 'block', reason: '合规' }) }])
    configureHookEngineForTest({ rules: [makeRule()], executor })
    const result = await HookEngine.getInstance().runPreToolUse(preInput())
    expect(result.decision).toBe('block')
    expect(result.reason).toBe('合规')
  })
  it('非 0/2 退出码 → 非阻断错误:整体仍 allow,审计 decision=error', async () => {
    const { executor } = fakeExecutor([{ exitCode: 1, stderr: 'boom' }])
    configureHookEngineForTest({ rules: [makeRule()], executor })
    const audit = collectAudit()
    setHooksAuditSink(audit.sink)
    const result = await HookEngine.getInstance().runPreToolUse(preInput())
    expect(result.decision).toBe('allow')
    expect(result.outcomes[0]?.decision).toBe('error')
    expect(result.outcomes[0]?.reason).toContain('非零退出')
    expect(audit.entries[0]).toMatchObject({ decision: 'error' })
  })
  it('超时 → 非阻断错误 + 超时原因', async () => {
    const { executor } = fakeExecutor([{ exitCode: null, timedOut: true }])
    configureHookEngineForTest({ rules: [makeRule({ timeoutMs: 1000 })], executor })
    const result = await HookEngine.getInstance().runPreToolUse(preInput())
    expect(result.decision).toBe('allow')
    expect(result.outcomes[0]?.decision).toBe('error')
    expect(result.outcomes[0]?.reason).toContain('超时')
  })
  it('执行器 throw → 引擎兜底 allow(永不拖死 agent)', async () => {
    configureHookEngineForTest({
      rules: [makeRule()],
      executor: async () => {
        throw new Error('executor exploded')
      },
    })
    const audit = collectAudit()
    setHooksAuditSink(audit.sink)
    const result = await HookEngine.getInstance().runPreToolUse(preInput())
    expect(result.decision).toBe('allow')
    expect(result.outcomes[0]?.decision).toBe('error')
    expect(audit.entries).toHaveLength(1)
  })
  it('多条规则:第一个 block 即停,后续不执行', async () => {
    const { executor, calls } = fakeExecutor([
      { exitCode: 0 },
      { exitCode: 2, stderr: 'stop' },
    ])
    configureHookEngineForTest({
      rules: [makeRule({ id: 'r1', matcher: '*' }), makeRule({ id: 'r2', matcher: '*' })],
      executor,
    })
    const result = await HookEngine.getInstance().runPreToolUse(preInput())
    expect(result.decision).toBe('block')
    expect(calls).toHaveLength(2)
    expect(result.outcomes.map((o) => o.ruleId)).toEqual(['r1', 'r2'])
  })
  it('停用的规则不执行', async () => {
    const { executor, calls } = fakeExecutor([])
    configureHookEngineForTest({ rules: [makeRule({ enabled: false })], executor })
    const result = await HookEngine.getInstance().runPreToolUse(preInput())
    expect(result.decision).toBe('allow')
    expect(calls).toHaveLength(0)
  })
  it('stdin 载荷含完整上下文字段', async () => {
    const { executor, calls } = fakeExecutor([(stdin) => {
      const payload = JSON.parse(stdin) as Record<string, unknown>
      expect(payload.hookEventName).toBe('PreToolUse')
      expect(payload.tool_name).toBe('Bash')
      expect(payload.tool_use_id).toBe('call_1')
      expect(payload.run_id).toBe('run_1')
      expect(payload.context_kind).toBe('ui')
      expect(typeof payload.tool_input).toBe('string')
      return { exitCode: 0 }
    }])
    configureHookEngineForTest({ rules: [makeRule()], executor })
    await HookEngine.getInstance().runPreToolUse(preInput())
    expect(calls).toHaveLength(1)
  })
  it('超大 tool_input → stdin 截断并标记', async () => {
    const { executor, calls } = fakeExecutor([(stdin) => {
      const payload = JSON.parse(stdin) as Record<string, unknown>
      expect(payload.tool_input_truncated).toBe(true)
      expect((payload.tool_input as string).length).toBeLessThanOrEqual(HOOK_STDIN_ARGS_MAX)
      return { exitCode: 0 }
    }])
    configureHookEngineForTest({ rules: [makeRule()], executor })
    await HookEngine.getInstance().runPreToolUse(preInput({ args: { blob: 'x'.repeat(HOOK_STDIN_ARGS_MAX + 100) } }))
    expect(calls).toHaveLength(1)
  })
})

// ── 引擎: PostToolUse 观察 ──────────────────────────────

describe('HookEngine.runPostToolUse', () => {
  it('运行匹配规则并回 outcomes;exit 2 也不产生阻断路径', async () => {
    const { executor } = fakeExecutor([{ exitCode: 2, stderr: 'post 只观察' }])
    configureHookEngineForTest({ rules: [makeRule({ event: 'PostToolUse' })], executor })
    const outcomes = await HookEngine.getInstance().runPostToolUse({
      ...preInput(),
      ok: true,
      durationMs: 42,
      result: 'done',
    })
    expect(outcomes).toHaveLength(1)
    expect(outcomes[0]?.decision).toBe('block') // 观察型:裁决只进审计,不影响工具
  })
  it('Post 载荷含 ok/duration_ms/tool_result', async () => {
    const { executor, calls } = fakeExecutor([(stdin) => {
      const payload = JSON.parse(stdin) as Record<string, unknown>
      expect(payload.hookEventName).toBe('PostToolUse')
      expect(payload.ok).toBe(true)
      expect(payload.duration_ms).toBe(42)
      expect(payload.tool_result).toBe('done')
      return { exitCode: 0 }
    }])
    configureHookEngineForTest({ rules: [makeRule({ event: 'PostToolUse' })], executor })
    await HookEngine.getInstance().runPostToolUse({
      ...preInput(),
      ok: true,
      durationMs: 42,
      result: 'done',
    })
    expect(calls).toHaveLength(1)
  })
  it('超大结果 → tool_result 截断并标记', async () => {
    const { executor } = fakeExecutor([(stdin) => {
      const payload = JSON.parse(stdin) as Record<string, unknown>
      expect(payload.tool_result_truncated).toBe(true)
      expect((payload.tool_result as string).length).toBeLessThanOrEqual(HOOK_STDIN_RESULT_MAX)
      return { exitCode: 0 }
    }])
    configureHookEngineForTest({ rules: [makeRule({ event: 'PostToolUse' })], executor })
    await HookEngine.getInstance().runPostToolUse({
      ...preInput(),
      ok: true,
      durationMs: 1,
      result: 'y'.repeat(HOOK_STDIN_RESULT_MAX + 50),
    })
  })
  it('Pre 规则不会被 Post 事件误触发(事件隔离)', async () => {
    const { executor, calls } = fakeExecutor([])
    configureHookEngineForTest({ rules: [makeRule({ event: 'PreToolUse' })], executor })
    const outcomes = await HookEngine.getInstance().runPostToolUse({
      ...preInput(),
      ok: true,
      durationMs: 1,
      result: '',
    })
    expect(outcomes).toHaveLength(0)
    expect(calls).toHaveLength(0)
  })
})

// ── 引擎: 试运行 ────────────────────────────────────────

describe('HookEngine.runTest(设置面板试运行)', () => {
  it('合成载荷带 test_run 标记,outcome 携带输出内容', async () => {
    const { executor, calls } = fakeExecutor([(stdin) => {
      const payload = JSON.parse(stdin) as Record<string, unknown>
      expect(payload.test_run).toBe(true)
      expect(payload.tool_name).toBe('Read')
      return { exitCode: 0, stdout: 'hello-output' }
    }])
    configureHookEngineForTest({ rules: [makeRule()], executor })
    const audit = collectAudit()
    setHooksAuditSink(audit.sink)
    const outcome = await HookEngine.getInstance().runTest(makeRule())
    expect(outcome.decision).toBe('allow')
    expect(outcome.stdout).toBe('hello-output')
    expect(calls).toHaveLength(1)
    expect(audit.entries[0]).toMatchObject({ testRun: true })
  })
  it('Post 规则试运行走 Post 事件口径', async () => {
    const { executor, calls } = fakeExecutor([(stdin) => {
      const payload = JSON.parse(stdin) as Record<string, unknown>
      expect(payload.hookEventName).toBe('PostToolUse')
      return { exitCode: 0 }
    }])
    configureHookEngineForTest({ rules: [makeRule({ event: 'PostToolUse' })], executor })
    const outcome = await HookEngine.getInstance().runTest(makeRule({ event: 'PostToolUse' }))
    expect(outcome.event).toBe('PostToolUse')
    expect(calls).toHaveLength(1)
  })
})
