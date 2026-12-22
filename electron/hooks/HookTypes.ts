/**
 * New World - 用户级生命周期 Hooks 类型与纯逻辑 (inc-413, 对标 Claude Code hooks)
 *
 * 【为什么要有 hooks】
 * 竞品差距审计 (docs/release/competitive-gap-audit-2026-12-17.md G3) 指出 NW 缺
 * 用户级生命周期拦截点: Claude 以 hooks (PreToolUse/PostToolUse) + MCP + 插件市场
 * 占住生态位, NW 只有插件 SDK v1 (加工具) 没有「在工具执行前后插入用户逻辑」的扩展点。
 * hooks 是 G3 三件套里最小的一件, 本文件是它的纯逻辑地基。
 *
 * 【语义对齐 Claude Code, 如实收窄】
 *   · PreToolUse 在 ToolGate 放行之后、工具执行之前运行; exit 2 或 JSON
 *     {"decision":"block"} → 拦截 (原因回喂模型); 其余非零/超时/异常 → 非阻断错误
 *     (放行 + 审计), 与 Claude Code 的 blocking/non-blocking 二分一致。
 *   · PostToolUse 只观察不拦截 (与 Claude Code 一致): 通知/上报/二次加工的用武之地。
 *   · 不实现: hook 内修改工具入参 (updatedInput)、permissionDecision=ask、
 *     HTTP hooks —— 记入诚实残余, 见 research-lifecycle-hooks-2026-12-18.md。
 *
 * 【inc-428 增量】规则来源从「仅用户配置」扩到「用户 + 插件清单声明」:
 *   · 插件 hooks 经 HookRuleRegistry 并入引擎 (plugin 域 → hooks 域单向依赖,
 *     引擎不反向 import 插件域);
 *   · 每 hook 权限边界: 插件规则以净化 env + 插件目录 cwd 执行
 *     (buildSanitizedHookEnv), 用户规则维持全量继承 (用户自配置, 信任
 *     等价于本人 shell, 目录/文案如实呈现);
 *   · 审计并入统一账本 openclaw.audit.jsonl (kind:'hook'), 不再单设
 *     hooks.audit.jsonl —— 与 main.ts 网络归因「不另建日志体系」同哲学。
 *
 * 【本文件零 electron 依赖】
 * 匹配/校验/判定解析全部是纯函数, node 环境直接单测 (仓库纪律: 纯函数先行,
 * I/O 层注入 —— 与 commandDecide 的决策/执行分离同款)。
 */

/** hook 事件面 (v1 只有工具环两个切点) */
export const HOOK_EVENTS = ['PreToolUse', 'PostToolUse'] as const
export type HookEvent = (typeof HOOK_EVENTS)[number]

/** 单次 hook 运行的判定结果 */
export type HookDecision = 'allow' | 'block' | 'error'

/** 规则来源 (inc-428): 用户配置 vs 插件清单声明 —— 审计出处与执行边界都靠它区分 */
export type HookRuleSource =
  | { kind: 'user' }
  | { kind: 'plugin'; pluginId: string; dir: string }

/** 一条 hook 规则 (持久化形状; inc-428 起也可由插件清单声明, 见 source) */
export interface HookRule {
  /** 存储侧生成的稳定 id (更新/删除/测试的句柄); 插件规则为 plugin__<id>__h<序号> */
  id: string
  event: HookEvent
  /**
   * 工具名匹配器: '*' 全匹配; 逗号分隔多个名字; 每段支持尾随 '*' 前缀通配
   * (如 'web_*' / 'plugin__demo__*')。大小写敏感 —— 工具名本身大小写敏感。
   */
  matcher: string
  /** 用户命令 (主进程经 shell 执行, stdin 收 JSON 载荷) */
  command: string
  /** 单次运行超时 (毫秒), 构造时夹到 [1s, 120s] */
  timeoutMs: number
  enabled: boolean
  /** 来源标记 (可选; 缺省 = 用户规则)。不落盘: 磁盘规则恒为用户侧, 插件规则运行期构造 */
  source?: HookRuleSource
}

/** 新增/更新规则的输入形状 (id 由存储生成, 不接受外部指定) */
export interface HookRuleInput {
  event?: unknown
  matcher?: unknown
  command?: unknown
  timeoutMs?: unknown
  enabled?: unknown
}

/** 存储快照 (list/setEnabled/add/update/remove 的统一响应载荷) */
export interface HookSnapshot {
  /** 总开关: false 时引擎跳过全部规则 (规则本体保留, 打开即恢复) */
  enabled: boolean
  rules: HookRule[]
}

/** hook 进程执行上下文 (inc-428 每 hook 权限边界): 插件规则带净化 env 与收敛 cwd;
 *  用户规则为 undefined = 全量继承 (用户自配置, 信任等价于本人 shell) */
export interface HookExecContext {
  cwd?: string
  env?: Record<string, string>
}

/** 命令执行器的返回形状 (生产=spawn, 测试=注入替身) */
export interface HookExecutionResult {
  /** 退出码; 启动失败/被超时杀死时为 null */
  exitCode: number | null
  stdout: string
  stderr: string
  timedOut: boolean
  /** 启动失败等执行器级错误 (区别于命令自身非零退出) */
  error?: string
}

/** 命令执行器注入点 (inc-428: 第 4 参为可选执行边界上下文) */
export type HookCommandExecutor = (
  command: string,
  stdinPayload: string,
  timeoutMs: number,
  ctx?: HookExecContext,
) => Promise<HookExecutionResult>

/** 一次 hook 运行的审计/回报条目 */
export interface HookOutcome {
  ruleId: string
  event: HookEvent
  toolName: string
  decision: HookDecision
  reason?: string
  exitCode: number | null
  durationMs: number
  timedOut: boolean
  stdoutTruncated: boolean
  stderrTruncated: boolean
  /** 仅「试运行」携带: 供设置面板核对输出 (审计行另存截断版) */
  stdout?: string
  stderr?: string
}

/** PreToolUse 汇总裁决 (brain 只消费 decision/reason/outcomes) */
export interface HookPreResult {
  decision: 'allow' | 'block'
  /** 第一个 block 的规则原因 (allow 时无) */
  reason?: string
  /** 实际运行过的 hook 条目 (无匹配规则时为空) */
  outcomes: HookOutcome[]
}

/** hook stdin 载荷 (Pre) —— 字段命名对齐 Claude Code hook input 的 snake_case 习惯 */
export interface HookPreInput {
  toolName: string
  args: Record<string, unknown>
  toolCallId: string
  runId: string
  iteration: number
  contextKind: string
}

/** hook stdin 载荷 (Post) —— 在 Pre 之上带执行结果 */
export interface HookPostInput extends HookPreInput {
  ok: boolean
  durationMs: number
  result: string
  error?: string
}

// ── 常量口径 ─────────────────────────────────────────────
export const HOOK_MATCHER_MAX = 200
export const HOOK_COMMAND_MAX = 2000
export const HOOK_TIMEOUT_DEFAULT_MS = 10_000
export const HOOK_TIMEOUT_MIN_MS = 1_000
export const HOOK_TIMEOUT_MAX_MS = 120_000
/** stdin 里 tool_input 的 JSON 截断上限 (防超大参数撑爆 hook 进程) */
export const HOOK_STDIN_ARGS_MAX = 16 * 1024
/** Post 载荷里工具结果的截断上限 */
export const HOOK_STDIN_RESULT_MAX = 8 * 1024
/** 审计条目里 stdout/stderr 的截断上限 */
export const HOOK_AUDIT_OUTPUT_MAX = 2 * 1024
/** hook 进程 stdout/stderr 采集上限 (超出截断并标记) */
export const HOOK_OUTPUT_CAP = 8 * 1024

/**
 * 插件 hook 进程 env 白名单 (inc-428)。第三方命令不该拿到宿主全量 env
 * (可能含 API key/token 等密钥); 白名单收敛到「跑系统命令所需最小集」,
 * 名单外一律不透传 (含 HTTP(S)_PROXY 等代理变量与开发开关)。
 * 匹配大小写不敏感 (Windows 环境变量名大小写不敏感)。
 *
 * 【如实边界 · 实测】经 shell(cmd.exe) 执行时, shell 层会在传入 env 之外
 * 自行派生标准会话变量 (HOMEDRIVE/HOMEPATH/PROMPT 与登录会话身份
 * USERNAME/USERDOMAIN/LOGONSERVER 等, 最小复现见 tests/e2e/plugin-hooks.spec.ts
 * PH3 注释)。它们来自 cmd/登录会话而非宿主 env 透传, 不含密钥 ——
 * 「净化」的准确含义是宿主 env 白名单过滤, 不是子进程 env 只剩白名单。
 */
export const HOOK_ENV_ALLOWLIST = [
  'PATH', 'PATHEXT', 'COMSPEC',
  'SYSTEMROOT', 'SYSTEMDRIVE', 'WINDIR',
  'OS', 'PROCESSOR_ARCHITECTURE', 'NUMBER_OF_PROCESSORS',
  'TEMP', 'TMP',
  'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA',
  'PROGRAMFILES', 'PROGRAMFILES(X86)', 'PROGRAMW6432',
] as const

/** 插件身份注入变量 (hook 脚本据此定位自身目录/来源, 对应 Claude Code 的 CLAUDE_PLUGIN_ROOT 思路) */
export const HOOK_ENV_PLUGIN_ID = 'NW_PLUGIN_ID'
export const HOOK_ENV_PLUGIN_DIR = 'NW_PLUGIN_DIR'

/**
 * 构造插件 hook 的净化 env (纯函数): 白名单内的宿主变量 + 插件身份两枚。
 * baseEnv 由调用方传入 (生产 = process.env), 便于 node 环境单测。
 */
export function buildSanitizedHookEnv(
  pluginId: string,
  pluginDir: string,
  baseEnv: Record<string, string | undefined>,
): Record<string, string> {
  const allow = new Set(HOOK_ENV_ALLOWLIST.map((k) => k.toUpperCase()))
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(baseEnv ?? {})) {
    if (value === undefined) continue
    if (allow.has(key.toUpperCase())) out[key] = value
  }
  out[HOOK_ENV_PLUGIN_ID] = pluginId
  out[HOOK_ENV_PLUGIN_DIR] = pluginDir
  return out
}

/** 审计/展示的出处标签: 'user' 或 'plugin:<id>' (inc-428) */
export function describeHookRuleSource(rule: Pick<HookRule, 'source'>): string {
  return rule.source?.kind === 'plugin' ? `plugin:${rule.source.pluginId}` : 'user'
}

// ── 纯逻辑 ─────────────────────────────────────────────

/**
 * matcher 判定 (纯函数)。
 * 规则: 逗号分段, 任一段命中即命中; 段内 '*' 收尾做前缀通配; 空段忽略;
 * matcher 整体为 '*' (或全空白) 时全匹配。
 */
export function matchHookMatcher(matcher: string, toolName: string): boolean {
  const raw = (matcher ?? '').trim()
  if (!raw || raw === '*') return true
  return raw
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
    .some((part) => {
      if (part === '*') return true
      if (part.endsWith('*')) return toolName.startsWith(part.slice(0, -1))
      return part === toolName
    })
}

/** 按事件筛选启用中的规则 (总开关由调用方先行判断) */
export function selectRulesForEvent(
  rules: readonly HookRule[],
  event: HookEvent,
): HookRule[] {
  return rules.filter((rule) => rule.event === event && rule.enabled !== false)
}

/**
 * 规则输入校验 + 归一 (纯函数)。
 * fail-closed: 任何字段不合法即整体拒绝并给出中文原因, 不做部分接受。
 * timeoutMs 缺省/非法数字 → 默认 10s; 数字 → 夹到 [1s, 120s]。
 */
export function normalizeHookRuleInput(
  input: HookRuleInput,
): { ok: true; rule: Omit<HookRule, 'id'> } | { ok: false; error: string } {
  const event = input?.event
  if (event !== 'PreToolUse' && event !== 'PostToolUse') {
    return { ok: false, error: "event 必须是 'PreToolUse' 或 'PostToolUse'" }
  }
  const matcher = typeof input?.matcher === 'string' ? input.matcher.trim() : ''
  if (!matcher) return { ok: false, error: 'matcher 不能为空' }
  if (matcher.length > HOOK_MATCHER_MAX) {
    return { ok: false, error: `matcher 过长 (上限 ${HOOK_MATCHER_MAX} 字符)` }
  }
  // 匹配器语法预校验: 逗号分段后不允许出现空段/纯 '*' 混排以外的奇怪形状
  // (空段与 '*' 段本身合法 —— matchHookMatcher 会忽略/全匹配 —— 这里只拦控制字符)
  if (/[\r\n\0]/.test(matcher)) return { ok: false, error: 'matcher 不允许包含换行或控制字符' }
  const command = typeof input?.command === 'string' ? input.command.trim() : ''
  if (!command) return { ok: false, error: 'command 不能为空' }
  if (command.length > HOOK_COMMAND_MAX) {
    return { ok: false, error: `command 过长 (上限 ${HOOK_COMMAND_MAX} 字符)` }
  }
  if (/[\r\n\0]/.test(command)) return { ok: false, error: 'command 不允许包含换行或控制字符' }
  let timeoutMs = HOOK_TIMEOUT_DEFAULT_MS
  if (input?.timeoutMs !== undefined && input?.timeoutMs !== null) {
    const raw = Number(input.timeoutMs)
    if (!Number.isFinite(raw) || raw <= 0) {
      return { ok: false, error: 'timeoutMs 必须是正数 (毫秒)' }
    }
    timeoutMs = Math.min(HOOK_TIMEOUT_MAX_MS, Math.max(HOOK_TIMEOUT_MIN_MS, Math.round(raw)))
  }
  const enabled = input?.enabled === undefined || input?.enabled === null ? true : Boolean(input.enabled)
  return { ok: true, rule: { event, matcher, command, timeoutMs, enabled } }
}

/**
 * 判定解析 (纯函数, Claude Code exit-code 语义):
 *   · exit 2 → block (原因取 stderr, 空则 stdout, 再空给兜底文案)
 *   · exit 0 且 stdout 是 {"decision":"block"|"allow"} JSON → 按 JSON
 *   · 其余 → allow (exit 0 的普通 stdout 只作审计, 不改变裁决)
 * 解析失败一律回落 allow —— hook 的 JSON 写错不应该误伤工具执行。
 */
export function parseHookDecision(
  exitCode: number | null,
  stdout: string,
  stderr: string,
): { decision: 'block' | 'allow'; reason?: string } {
  if (exitCode === 2) {
    const reason = (stderr || '').trim() || (stdout || '').trim() || 'hook 返回阻断 (exit 2), 未提供原因'
    return { decision: 'block', reason }
  }
  const text = (stdout || '').trim()
  if (text.startsWith('{')) {
    try {
      const parsed = JSON.parse(text) as { decision?: unknown; reason?: unknown }
      if (parsed && parsed.decision === 'block') {
        const reason =
          (typeof parsed.reason === 'string' && parsed.reason.trim()) ||
          'hook 返回阻断 (decision=block), 未提供原因'
        return { decision: 'block', reason }
      }
    } catch {
      // 非合法 JSON → 按 allow 处理 (见函数头注释)
    }
  }
  return { decision: 'allow' }
}

/** 截断文本并报告是否截断 (审计/stdin 载荷共用) */
export function truncateForHook(text: string, max: number): { text: string; truncated: boolean } {
  const value = text ?? ''
  if (value.length <= max) return { text: value, truncated: false }
  return { text: value.slice(0, max), truncated: true }
}

/** 安全 JSON 序列化 (循环引用/超大对象兜底 —— args 来自 LLM, 不可信) */
export function safeJsonForHook(value: unknown, max: number): { text: string; truncated: boolean } {
  let text: string
  try {
    text = JSON.stringify(value) ?? 'null'
  } catch {
    text = '[unserializable]'
  }
  return truncateForHook(text, max)
}
