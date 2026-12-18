/**
 * New World - 生命周期 hooks 执行引擎 (inc-413)
 *
 * 【职责】在工具执行前后运行用户配置的命令 hook, 产出裁决与审计。
 * 被 LlmAgentBrain.executePendingToolCall 调用 (Pre 在 ToolGate 放行后、
 * 副作用标记前; Post 在工具返回后), 也供「测试运行」IPC 复用同一执行路径。
 *
 * 【三条不可动摇的纪律】
 *   1. 引擎对调用方永不 throw —— hook 是用户的扩展点, 不是 agent 的命门。
 *      规则读取失败/执行器异常/审计写失败 → 降级为放行或记录, 工具照常。
 *      唯一的「拦得住」来自显式信号: exit 2 或 JSON decision=block。
 *   2. 审计如实 —— 每次实际运行落一行 hooks.audit.jsonl (含被拦截的),
 *      截断标记齐全; 审计写失败不改变裁决, 只记 console.error (与
 *      commandDecide.writeDenyRow 同款纪律)。
 *   3. 顺序执行 —— 匹配规则按存储顺序串行, 第一个 block 即停。
 *      并行会引入不确定的裁决顺序 (两个 hook 一个 block 一个 allow 时
 *      无法解释结果), 串行是可审计性的代价, v1 接受。
 *
 * 【测试 seam】configureHookEngineForTest / setHooksAuditSink —— 与
 * commandDecide 的 setAuditSink/setTrustedDirsForTest 同模式: 生产零注入,
 * 单测替换执行器与规则源, 不碰 fs/electron。
 */
import * as fs from 'node:fs'
import * as path from 'node:path'
import { spawn } from 'node:child_process'
import { getHost } from '../platform/runtime'
import { LogManager } from '../core/LogManager'
import { HookConfigStore } from './HookConfigStore'
import {
  HOOK_AUDIT_OUTPUT_MAX,
  HOOK_OUTPUT_CAP,
  HOOK_STDIN_ARGS_MAX,
  HOOK_STDIN_RESULT_MAX,
  matchHookMatcher,
  parseHookDecision,
  safeJsonForHook,
  selectRulesForEvent,
  truncateForHook,
  type HookCommandExecutor,
  type HookEvent,
  type HookExecutionResult,
  type HookOutcome,
  type HookPostInput,
  type HookPreInput,
  type HookPreResult,
  type HookRule,
} from './HookTypes'

const log = LogManager.getInstance()

// ── 生产执行器: shell 命令 + stdin JSON + 超时杀进程树 ─────────────

/**
 * 以 shell 执行用户命令, stdin 写入 JSON 载荷, 超时后杀进程树。
 * 永不 reject: 启动失败/被杀/超时都以结构化结果返回 (exitCode=null)。
 *
 * 【如实边界】Windows 上超时走 taskkill /T /F 杀进程树 (cmd.exe 派生的
 * 孙进程一并回收); 非 win32 退化为 child.kill('SIGKILL')。daemon 化
 * (命令自己 fork 后脱离进程组) 不在回收范围 —— 记入诚实残余。
 */
export const spawnHookCommand: HookCommandExecutor = (command, stdinPayload, timeoutMs) =>
  new Promise((resolve) => {
    let child: ReturnType<typeof spawn>
    try {
      child = spawn(command, { shell: true, windowsHide: true })
    } catch (error) {
      resolve({ exitCode: null, stdout: '', stderr: '', timedOut: false, error: String(error) })
      return
    }
    let stdout = ''
    let stderr = ''
    let timedOut = false
    let settled = false
    const finish = (exitCode: number | null, error?: string): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve({ exitCode, stdout, stderr, timedOut, ...(error ? { error } : {}) })
    }
    const timer = setTimeout(() => {
      timedOut = true
      try {
        if (process.platform === 'win32' && child.pid) {
          // 杀进程树: cmd.exe /c 派生的孙进程不随 cmd 退出, taskkill /T 一并回收
          const killer = spawn('taskkill.exe', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true })
          killer.on('error', () => {
            try { child.kill('SIGKILL') } catch { /* 已退出 */ }
          })
        } else {
          child.kill('SIGKILL')
        }
      } catch {
        try { child.kill('SIGKILL') } catch { /* 已退出 */ }
      }
    }, timeoutMs)
    child.stdout?.on('data', (chunk: Buffer) => {
      if (stdout.length < HOOK_OUTPUT_CAP) stdout += chunk.toString('utf8').slice(0, HOOK_OUTPUT_CAP - stdout.length)
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderr.length < HOOK_OUTPUT_CAP) stderr += chunk.toString('utf8').slice(0, HOOK_OUTPUT_CAP - stderr.length)
    })
    child.on('error', (error) => finish(null, String(error)))
    child.on('close', (code) => finish(code))
    try {
      child.stdin?.on('error', () => { /* 命令提前退出 → EPIPE, 忽略 */ })
      child.stdin?.write(stdinPayload)
      child.stdin?.end()
    } catch {
      /* stdin 写入失败不改变执行语义, 命令自身决定退出码 */
    }
  })

// ── 审计 sink (依赖注入, 测试可替换; 默认落 userData/audit/hooks.audit.jsonl) ──

export type HooksAuditSink = (entry: Record<string, unknown>) => void

function defaultAuditSink(entry: Record<string, unknown>): void {
  const file = path.join(getHost().getPath('userData'), 'audit', 'hooks.audit.jsonl')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.appendFileSync(file, JSON.stringify({ ts: new Date().toISOString(), ...entry }) + '\n', 'utf8')
}

let _auditSink: HooksAuditSink = defaultAuditSink

/** 测试用: 注入自定义审计 sink (null = 恢复默认) */
export function setHooksAuditSink(sink: HooksAuditSink | null): void {
  _auditSink = sink ?? defaultAuditSink
}

/** fire-and-forget 审计; 写失败只记 console.error, 不改裁决 (writeDenyRow 同款) */
function writeAuditRow(entry: Record<string, unknown>): void {
  try {
    _auditSink(entry)
  } catch (error) {
    console.error(`[hooks] audit-row write failed (rule=${String(entry?.ruleId ?? '?')}): ${error instanceof Error ? error.message : String(error)}`)
  }
}

// ── 引擎 ─────────────────────────────────────────────

interface EngineOverrides {
  rules?: HookRule[]
  executor?: HookCommandExecutor
}
let _overrides: EngineOverrides | null = null

/** 测试用: 注入规则与执行器 (null = 复位到生产路径) */
export function configureHookEngineForTest(overrides: EngineOverrides | null): void {
  _overrides = overrides
}

export class HookEngine {
  private static instance: HookEngine | undefined

  static getInstance(): HookEngine {
    if (!HookEngine.instance) HookEngine.instance = new HookEngine()
    return HookEngine.instance
  }

  /**
   * 当前生效规则 (副本, 防外部篡改)。
   * 测试覆盖优先; 生产读 HookConfigStore 单例, 读取失败按无 hook 处理。
   * 【inc-413 教训】本方法曾返回「函数」而非数组, 调用方漏一层 () 导致
   * .filter 抛错被兜底吞掉、hooks 静默失效 —— 直接返回数组, 不留二次解包。
   */
  private currentRules(): HookRule[] {
    if (_overrides?.rules) return _overrides.rules.map((rule) => ({ ...rule }))
    try {
      return HookConfigStore.getInstance().effectiveRules()
    } catch (error) {
      log.warn(`HookEngine: 规则读取失败, 按无 hook 处理 — ${String(error)}`)
      return []
    }
  }

  private executor(): HookCommandExecutor {
    return _overrides?.executor ?? spawnHookCommand
  }

  /**
   * PreToolUse 汇总裁决。decision=block 时调用方必须拒绝工具执行;
   * 其余情况 (含全部 hook 异常) 一律 allow —— 见文件头纪律 1。
   */
  async runPreToolUse(input: HookPreInput): Promise<HookPreResult> {
    try {
      const rules = this.currentRules().filter((rule) => matchHookMatcher(rule.matcher, input.toolName))
      const eventRules = selectRulesForEvent(rules, 'PreToolUse')
      if (eventRules.length === 0) return { decision: 'allow', outcomes: [] }
      const outcomes: HookOutcome[] = []
      for (const rule of eventRules) {
        const outcome = await this.runOne(rule, 'PreToolUse', input)
        outcomes.push(outcome)
        if (outcome.decision === 'block') {
          return { decision: 'block', reason: outcome.reason, outcomes }
        }
      }
      return { decision: 'allow', outcomes }
    } catch (error) {
      // 引擎兜底: 任何未预期异常都不得阻断工具 (纪律 1)
      log.warn(`HookEngine.runPreToolUse: 内部异常, 按放行处理 — ${String(error)}`)
      return { decision: 'allow', outcomes: [] }
    }
  }

  /** PostToolUse 观察: 只运行与审计, 永不改变工具结果 (与 Claude Code 一致)。 */
  async runPostToolUse(input: HookPostInput): Promise<HookOutcome[]> {
    try {
      const rules = this.currentRules().filter((rule) => matchHookMatcher(rule.matcher, input.toolName))
      const eventRules = selectRulesForEvent(rules, 'PostToolUse')
      if (eventRules.length === 0) return []
      const outcomes: HookOutcome[] = []
      for (const rule of eventRules) {
        outcomes.push(await this.runOne(rule, 'PostToolUse', input))
      }
      return outcomes
    } catch (error) {
      log.warn(`HookEngine.runPostToolUse: 内部异常, 忽略 — ${String(error)}`)
      return []
    }
  }

  /**
   * 「测试运行」入口 (设置面板的试运行按钮): 用合成载荷跑一条规则,
   * 返回完整结果供用户核对。不写工具链审计之外的任何状态。
   */
  async runTest(rule: HookRule): Promise<HookOutcome> {
    const synthetic: HookPostInput = {
      toolName: 'Read',
      args: { path: 'sample.txt', _synthetic: true },
      toolCallId: 'hook-test',
      runId: 'hook-test',
      iteration: 0,
      contextKind: 'ui',
      ok: true,
      durationMs: 0,
      result: '',
    }
    return this.runOne(rule, rule.event === 'PostToolUse' ? 'PostToolUse' : 'PreToolUse', synthetic, { testRun: true })
  }

  private async runOne(
    rule: HookRule,
    event: HookEvent,
    input: HookPreInput,
    options?: { testRun?: boolean },
  ): Promise<HookOutcome> {
    const startedAt = Date.now()
    const stdin = this.buildStdin(event, input, options?.testRun === true)
    let result: HookExecutionResult
    try {
      result = await this.executor()(rule.command, stdin, rule.timeoutMs)
    } catch (error) {
      // 执行器自身 throw (替身实现缺陷等) → 非阻断错误
      result = { exitCode: null, stdout: '', stderr: '', timedOut: false, error: String(error) }
    }
    const durationMs = Date.now() - startedAt
    const timedOut = result.timedOut === true
    // 裁决: 超时/启动失败/非 {0,2} 退出码 → error (非阻断); 其余走 exit-code 语义
    let decision: HookOutcome['decision']
    let reason: string | undefined
    if (result.error || timedOut || (result.exitCode !== 0 && result.exitCode !== 2)) {
      decision = 'error'
      reason = result.error
        ? `hook 执行失败: ${result.error}`
        : timedOut
          ? `hook 超时 (>${rule.timeoutMs}ms), 已终止`
          : `hook 非零退出 (exit ${String(result.exitCode)}), 按非阻断错误处理`
    } else {
      const parsed = parseHookDecision(result.exitCode, result.stdout, result.stderr)
      decision = parsed.decision
      reason = parsed.reason
    }
    const stdoutAudit = truncateForHook(result.stdout ?? '', HOOK_AUDIT_OUTPUT_MAX)
    const stderrAudit = truncateForHook(result.stderr ?? '', HOOK_AUDIT_OUTPUT_MAX)
    const outcome: HookOutcome = {
      ruleId: rule.id,
      event,
      toolName: input.toolName,
      decision,
      ...(reason ? { reason } : {}),
      exitCode: result.exitCode,
      durationMs,
      timedOut,
      stdoutTruncated: stdoutAudit.truncated,
      stderrTruncated: stderrAudit.truncated,
      // 试运行才携带输出内容 (供面板核对); 常规运行只留截断标记, 审计行另存内容
      ...(options?.testRun
        ? { stdout: stdoutAudit.text, stderr: stderrAudit.text }
        : {}),
    }
    writeAuditRow({
      event,
      ruleId: rule.id,
      matcher: rule.matcher,
      tool: input.toolName,
      decision,
      ...(reason ? { reason } : {}),
      exitCode: result.exitCode,
      durationMs,
      timedOut,
      contextKind: input.contextKind,
      runId: input.runId,
      toolCallId: input.toolCallId,
      iteration: input.iteration,
      stdout: stdoutAudit.text,
      stderr: stderrAudit.text,
      stdoutTruncated: stdoutAudit.truncated,
      stderrTruncated: stderrAudit.truncated,
      ...(options?.testRun ? { testRun: true } : {}),
    })
    if (decision === 'error') {
      log.warn(`HookEngine: ${event} hook ${rule.id} 非阻断错误 — ${reason ?? '(无原因)'}`)
    }
    return outcome
  }

  /** stdin JSON 载荷 (字段口径见 HookTypes 头注释; 超大参数/结果截断并标记) */
  private buildStdin(event: HookEvent, input: HookPreInput, testRun: boolean): string {
    const argsJson = safeJsonForHook(input.args, HOOK_STDIN_ARGS_MAX)
    const payload: Record<string, unknown> = {
      hookEventName: event,
      tool_name: input.toolName,
      tool_input: argsJson.text,
      ...(argsJson.truncated ? { tool_input_truncated: true } : {}),
      tool_use_id: input.toolCallId,
      run_id: input.runId,
      iteration: input.iteration,
      context_kind: input.contextKind,
      timestamp: new Date().toISOString(),
      ...(testRun ? { test_run: true } : {}),
    }
    if (event === 'PostToolUse') {
      const post = input as HookPostInput
      const resultJson = truncateForHook(post.result ?? '', HOOK_STDIN_RESULT_MAX)
      payload.ok = post.ok
      payload.duration_ms = post.durationMs
      payload.tool_result = resultJson.text
      if (resultJson.truncated) payload.tool_result_truncated = true
      if (post.error) payload.tool_error = post.error
    }
    try {
      return JSON.stringify(payload)
    } catch {
      return JSON.stringify({ hookEventName: event, tool_name: input.toolName, _serialize_error: true })
    }
  }
}
