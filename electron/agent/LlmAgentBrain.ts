/**
 * New World - LlmAgentBrain v0.1 (M1)
 *
 * 真 tool call loop, 跟 ClaudeCode 对齐:
 *   - LLM 收到 user prompt + 5 tools (Read/Edit/Bash/Glob/Grep) schema
 *   - 模型决定调 tool → 我们解析 tool_calls → 跑工具 → 把 result 写回 messages
 *   - 循环 max 10 轮直到 LLM 给出无 tool_calls 的 final answer
 *   - 流式: LlmClient.streamChat 逐 chunk, 通过 LlmAgentBrainEventBus 推到 IPC
 *
 * 接入 ChatManager: ChatManager.registerAgent(LlmAgentBrain.getInstance())
 *   - 在 dispatchToAgent() 里 ctx.conversationId 传进来, 我们维护 per-conversation multi-turn state
 *   - 但 v0.1 我们用 call 模式: 每次 think() 都是独立一次 multi-turn run, 由 ChatManager 决定何时调
 */
import { LogManager } from '../core/LogManager'
import { LlmClient } from '../llm/LlmClient'
import { BUILTIN_TOOLS, toolsToLlmSchema } from './tools'
import {
  planContext,
  contextBudgetForWindow,
  DEFAULT_BUDGET,
  type ContextBudget,
  type ContextMessage,
} from './ContextEngine'
import { ToolGate, type ToolGateDecision } from './ToolGate'
import { createToolRbacCheck } from './ToolRbac'
import { HookEngine } from '../hooks/HookEngine'
import { WorkspacePolicy } from '../sandbox/WorkspacePolicy'
import { isWebSearchEnabled } from '../llm/webSearchSettings'
import { listMcpTools, syncMcpTools, removeMcpToolsOfServerFromMap } from './McpToolAdapter'
import { syncPluginTools as syncPluginToolsIntoMap, PLUGIN_NAME_SEPARATOR as PLUGIN_TOOL_SEPARATOR } from '../plugin/PluginToolAdapter'
import { LlmRetryRegistry } from './LlmRetryRegistry'
import { SkillLoader } from '../skill/SkillLoader'
import { formatTemporalAnchorBlock } from '../core/TemporalAnchor'
import { CostTracker } from '../insight/CostTracker'
import type { PiPiTool, ToolExecResult, ProducedArtifact, RuntimeToolContext } from './tools'
import type { InlineLlmConfig, LlmMessage, LlmToolCall, LlmStreamChunk } from '../llm/types'
import type { AgentBrain, AgentContext, Decision, ToolCall, ToolResult, SubTask, SubAgent } from '../contracts/types'

const MAX_ITERATIONS = 10
/** #005 spawn R2 钉: v1 一层深度上限 — 超限 throw (非静默降级); 递归 Swarm 进 backlog, 届时移 AgentConfig 批 */
const MAX_SPAWN_DEPTH = 1
const DEFAULT_MODEL = 'qwen3.5:9b' // M1 v0.1 default: 本地 ollama, tool-capable

const SYSTEM_PROMPT = `你是 New World 代码助手, 跟 ClaudeCode 一样能用 8 个工具:
- Read: 读文件 (file_path, encoding?)
- Edit: 精确编辑文件 (file_path, old_string, new_string, replace_all?)
- Bash: 跑命令 (command, args?, cwd?, timeout_ms?)
- Glob: 文件匹配 (pattern, cwd?)
- Grep: 内容搜索 (pattern, cwd?, include?)
- load_skill: 加载某个技能的完整操作说明 (skill_id)
- parallel_subtasks: 多个【彼此独立】的子问题可同时处理时, 一次性派生子代理并行执行 (tasks: 指令数组, 最多5条); 结果汇总后返回
- create_artifact: 用户要"整理成文档/表格/PPT、导出报告、生成可下载文件"时, 用它生成真实成品 (type=document/spreadsheet/presentation, filename, content); document 用 Markdown, spreadsheet 用 CSV, presentation 用空行分页。返回真实路径，用户可点击打开

工作准则:
1. 【M4-W】**先判断要不要用技能**:系统提示里的"可用技能"清单就是路由依据
   (每条含名称、描述、适用场景、以及 load_skill 要用的 skill_id)。
   有技能与用户需求相关 → **第一步**就调 load_skill 取它的完整步骤,再动手;
   拿不准或没有相关技能 → 当没有技能,直接干活。
   **不要**先用 Glob/Read 去"找"技能 —— 技能靠清单判断,不是靠搜目录。
2. 优先用工具拿真实数据, 不要靠记忆编
3. Edit 工具要求 old_string 唯一, 不唯一就报错让你加上下文
4. Bash 走白名单, 不在白名单的命令会拒绝
5. 任务完成直接给最终答复, 不要无谓地继续调工具
6. 答复简洁, 中文, 1-3 句能说清就不啰嗦
7. 路径默认是 sandbox 内 (用户数据隔离), 不要试图读 ~/.ssh 或 C:\\Windows`

/** 单次 think run 的事件回调 (供 IPC / ChatManager 订阅) */
export type LlmAgentEvent =
  | { type: 'run_start'; runId: string; prompt: string; tools: string[] }
  | { type: 'iteration'; runId: string; iter: number; message: string }
  | { type: 'tool_call'; runId: string; iter: number; name: string; toolCallId: string; args: Record<string, unknown> }
  | { type: 'tool_progress'; runId: string; iter: number; name: string; toolCallId: string; progress: number; total?: number; message?: string }
  | { type: 'tool_result'; runId: string; iter: number; name: string; toolCallId: string; ok: boolean; result: string; error?: string; durationMs: number; artifacts?: ProducedArtifact[] }
  | { type: 'content_delta'; runId: string; iter: number; delta: string; accumulated: string }
  | { type: 'thinking_delta'; runId: string; iter: number; delta: string; accumulated: string }
  | { type: 'final_answer'; runId: string; content: string; iterations: number; totalDurationMs: number }
  | { type: 'run_error'; runId: string; error: string; iterations: number; totalDurationMs: number }
  | { type: 'run_aborted'; runId: string; iterations: number }
  // ======== 【P3】多 agent 并行编排事件 ========
  // 关键:runId 一律用【父 runId】,这样 AgentEventRelay 无需 bind 子 runId 就能归属到会话;
  // 子任务自己的 runId 放在 childRunId 字段里,不参与归属判定。
  | { type: 'subtask.started'; runId: string; parentRunId: string; subtaskId: string; childRunId: string; index: number; instruction: string }
  | { type: 'subtask.done'; runId: string; parentRunId: string; subtaskId: string; childRunId: string; index: number; durationMs: number; tokens: number }
  | { type: 'subtask.failed'; runId: string; parentRunId: string; subtaskId: string; childRunId: string; index: number; durationMs: number; error: string }
  | { type: 'subtask.aggregated'; runId: string; parentRunId: string; count: number; okCount: number; failedCount: number; totalDurationMs: number; totalTokens: number }

export type LlmAgentEventHandler = (e: LlmAgentEvent) => void

export type CheckpointToolPhase = 'pending' | 'started' | 'completed' | 'failed'

export interface CheckpointPendingToolCall {
  id: string
  name: string
  arguments: string
  sideEffect: boolean
  phase: CheckpointToolPhase
  result?: string
  error?: string
  durationMs?: number
  entity?: { kind: string; id: string }
  artifacts?: ProducedArtifact[]
}

/**
 * A tool group that has been requested by the model but not yet committed to
 * conversation messages. Keeping it separate from `messages` means a partial
 * group can never be sent to the LLM as an invalid transcript.
 */
export interface CheckpointPendingToolGroup {
  iteration: number
  assistant: LlmMessage
  calls: CheckpointPendingToolCall[]
}

export class CheckpointRecoveryBlockedError extends Error {
  readonly code = 'CHECKPOINT_RECOVERY_BLOCKED'

  constructor(message: string) {
    super(message)
    this.name = 'CheckpointRecoveryBlockedError'
  }
}

/**
 * ============ #004 run 层 checkpoint 事件 (append-only 流的事件类型, A1) ============
 * 由 brain(生产方)定义类型; 消费者 = RunCheckpointManager(纯函数, A1-A3)。
 * 依赖方向单向: manager `import type { ... } from './LlmAgentBrain'`;
 * brain 【不】 import 任何 manager 模块 / fs (接缝仅 opts.checkpoint 回调)。
 */
export interface RunSnapshotPayload {
  runId: string
  conversationId: string
  status: 'running' | 'interrupted' | 'finalized' | 'abandoned'
  iteration: number
  /** 含轮内工具结果 (恢复后 LLM 上下文完整, 非 user 单声道) */
  messages: LlmMessage[]
  /** run 内工具执行账 (name/ok/durationMs), 恢复后可续跑记账 */
  toolState: Array<{ name: string; ok: boolean; durationMs: number }>
  /** 已请求但尚未提交到 messages 的工具组；恢复时必须先完成或安全终止。 */
  pendingToolGroup?: CheckpointPendingToolGroup
  /** #005 spawn ⑥: 父 runId (子代理快照溯源; 父 run 快照无此字段) */
  parentRunId?: string
}
export type RunCheckpointEvent =
  | (RunSnapshotPayload & { type: 'run.snapshot' })
  | { type: 'run.status'; runId: string; conversationId: string; status: 'running' | 'interrupted' | 'finalized' | 'abandoned'; reason?: string; parentRunId?: string }

/**
 * #005 spawn (R1 工厂 + R3 单例保留): 新实例构造上下文。
 * R1 钉: 子代理 = 【新 LlmAgentBrain 实例】(独立 messages/runId), 禁 `brain: this` 自引用 (旧 stub 债已删)。
 * R3 钉: getInstance() 单例保留 (main.ts:217 类型面依赖); 子实例一律经 create() 工厂产出。
 */
export interface SpawnContext {
  /** 深度 (父=0); 子 = 父+1; 超过 MAX_SPAWN_DEPTH 的 spawn 调用立即 throw */
  depth: number
  /** 父 runId (子快照溯源 parentRunId; 审计 DEV-023 同点接线批消费) */
  parentRunId: string
  /** 父上下文类型 (Step 0 机制承载: 显式传递, 禁模块态/禁子自派生) */
  contextKind?: 'ui' | 'im_inbound' | 'scheduler' | 'headless'
  /** 父 checkpoint 钩子 (子继承 → 同一 append-only 流 + parentRunId 溯源; 不接线 = 子无钩子, 休眠态) */
  checkpointHook?: (ev: RunCheckpointEvent) => void
}

class LlmAgentBrainEventBus {
  private static instance: LlmAgentBrainEventBus
  private handlers: Set<LlmAgentEventHandler> = new Set()
  private constructor() {}
  static getInstance(): LlmAgentBrainEventBus {
    if (!LlmAgentBrainEventBus.instance) LlmAgentBrainEventBus.instance = new LlmAgentBrainEventBus()
    return LlmAgentBrainEventBus.instance
  }
  subscribe(h: LlmAgentEventHandler): () => void {
    this.handlers.add(h)
    return () => this.handlers.delete(h)
  }
  emit(e: LlmAgentEvent): void {
    for (const h of Array.from(this.handlers)) {
      try { h(e) } catch { /* noop */ }
    }
  }
}

export const LlmAgentBrainEvents = LlmAgentBrainEventBus.getInstance()

/** run 状态机 (供 agent:abort IPC 用) */
interface RunState {
  runId: string
  aborted: boolean
  controller: AbortController
}

export class LlmAgentBrain implements AgentBrain {
  private static instance: LlmAgentBrain
  private log = LogManager.getInstance()
  private llm = LlmClient.getInstance()
  private tools: Map<string, PiPiTool> = new Map()
  /**
   * Provider-scoped retry policies and circuit breakers. Sharing one breaker
   * across providers would let one unavailable endpoint block every other
   * configured model in the process.
   */
  private retryRegistry = new LlmRetryRegistry()
  /** runId → state */
  private runs: Map<string, RunState> = new Map()
  /** #005 spawn: 出生上下文 (仅子实例持有; 父/单例为 undefined)。只读 — run 时显式下传, 不入脑内可变态 */
  private readonly spawnCtx?: SpawnContext

  private constructor(spawnCtx?: SpawnContext) {
    // 注册 5 工具 (父子同源 BUILTIN_TOOLS — 工具面零提权, spawn 案⑤)
    for (const t of BUILTIN_TOOLS) this.tools.set(t.metadata.name, t)
    this.spawnCtx = spawnCtx
    this.log.info(`LlmAgentBrain v0.1 初始化: ${this.tools.size} tools${spawnCtx ? ` (子代理 parent=${spawnCtx.parentRunId}, depth=${spawnCtx.depth})` : ' (单例)'}`)
  }

  /**
   * 【M3-A】把 MCP server 的工具同步进 agent 工具表。
   *
   * 此前 MCP 能力只在 IPC 层,LLM 完全看不到 —— 用户装了 MCP server 也白装。
   * 同步后 MCP 工具与内置工具走同一套 function calling / 权限门 / 可视化。
   *
   * 时机:由调用方(main 启动后 / MCP server 启停后)显式触发,
   * 不在构造器里做 —— 构造器不能 await,且 MCP server 此时可能还没起。
   *
   * 内置工具优先:同名时跳过 MCP 版本,避免第三方 server 意外覆盖核心能力。
   */
  public async syncMcpTools(): Promise<{ added: string[]; skipped: string[] }> {
    const mcpTools = await listMcpTools()
    const res = syncMcpTools(this.tools, mcpTools)
    if (res.added.length > 0) {
      this.log.info(`LlmAgentBrain: 已接入 ${res.added.length} 个 MCP 工具 (当前共 ${this.tools.size} 个)`)
    }
    return res
  }

  /** 移除某个 server 的全部 MCP 工具(server 停用时调用);前缀精确性由 serverNamePolicy 保证(server 名不含 `__`) */
  public removeMcpToolsOfServer(server: string): number {
    const removed = removeMcpToolsOfServerFromMap(this.tools, server)
    if (removed > 0) this.log.info(`LlmAgentBrain: 已移除 server ${server} 的 ${removed} 个 MCP 工具`)
    return removed
  }

  /**
   * 【Plugin SDK】把插件工具同步进 agent 工具表(拉取式;调用方从 PluginManager 取列表)。
   * 与 MCP 同策略:内置优先,同名跳过。幂等。
   */
  public syncPluginTools(pluginTools: PiPiTool[]): { added: string[]; skipped: string[] } {
    const res = syncPluginToolsIntoMap(this.tools, pluginTools)
    if (res.added.length > 0) {
      this.log.info(`LlmAgentBrain: 已接入 ${res.added.length} 个插件工具(当前共 ${this.tools.size} 个)`)
    }
    return res
  }

  /** 【Plugin SDK】移除某插件的全部工具(按命名空间前缀,插件停用时调用) */
  public removePluginTools(pluginId: string): number {
    const prefix = `plugin${PLUGIN_TOOL_SEPARATOR}${pluginId}${PLUGIN_TOOL_SEPARATOR}`
    let removed = 0
    for (const name of Array.from(this.tools.keys())) {
      if (name.startsWith(prefix)) {
        this.tools.delete(name)
        removed++
      }
    }
    if (removed > 0) this.log.info(`LlmAgentBrain: 已移除插件 ${pluginId} 的 ${removed} 个工具`)
    return removed
  }

  public static getInstance(): LlmAgentBrain {
    if (!LlmAgentBrain.instance) LlmAgentBrain.instance = new LlmAgentBrain()
    return LlmAgentBrain.instance
  }

  /**
   * #005 spawn R3 钉: 工厂 — 子代理唯一构造入口 (单例 getInstance 保留, main.ts:217 依赖)。
   * 新实例 = 独立工具注册表 / 独立 runs Map (同 BUILTIN_TOOLS 源, 零提权)。
   */
  public static create(spawnCtx: SpawnContext): LlmAgentBrain {
    return new LlmAgentBrain(spawnCtx)
  }

  /** 列已注册 tool 的 metadata (供 agent:list-tools IPC 用) */
  listTools(): Array<{ name: string; description: string; parameters: Record<string, unknown>; requiresPermission: boolean }> {
    return Array.from(this.tools.values()).map(t => ({
      name: t.metadata.name,
      description: t.metadata.description,
      parameters: t.metadata.parametersJson,
      requiresPermission: t.metadata.requiresPermission,
    }))
  }

  /** 中止 run */
  abortRun(runId: string): boolean {
    const s = this.runs.get(runId)
    if (!s) return false
    s.aborted = true
    s.controller.abort()
    return true
  }

  /** list active runs (供 IPC 调试) */
  listActiveRuns(): string[] {
    return Array.from(this.runs.keys())
  }

  /**
   * 跑一次 multi-turn tool call loop.
   * @param prompt 用户输入
   * @param opts.runId 可选, 默认自动生成
   * @param opts.model 覆盖默认模型
   * @param opts.provider 覆盖 provider (默认 ollama → openai-compatible)
   * @param opts.tools tool 名白名单, 默认全部 5 个
   * @param opts.maxIterations 覆盖默认 10
   * @param opts.systemPrompt 覆盖默认 system prompt
   * @returns final answer + 总迭代数 + 总耗时
   */
  async run(prompt: string, opts: {
    runId?: string
    model?: string
    provider?: 'openai' | 'openai-compatible' | 'anthropic' | 'zhipu'
    /** 【M4-L】按会话带下来的 provider 配置(用户自建 provider 走 ModelManager,
     *  LlmConfigStore 里没有 → 以前 agent 路径必然报 "no LLM provider configured") */
    config?: InlineLlmConfig
    tools?: string[]
    maxIterations?: number
    systemPrompt?: string
    apiBaseUrl?: string
    /** 多轮历史段 (可选) — 由会话层拉取真源后传入, 拼入 [system, ...history, 当前prompt]。
     *  brain 【不自存】历史 (保持无状态): history 归会话层, #004 checkpoint 才有明确快照对象 (DEV-020) */
    history?: Array<{ role: string; content: string }>
    /**
     * 崩溃恢复快照。传入时直接以该 messages 为工具循环起点，不再重新拼接
     * history/current prompt；快照末尾通常是 tool result，下一轮可直接续跑。
     */
    restoreMessages?: LlmMessage[]
    /** 恢复快照已完成的总迭代数，用于保持 checkpoint 的 iteration 连续。 */
    restoreIteration?: number
    /** 恢复时尚未提交到 messages 的工具组；由会话层从 checkpoint 原样透传。 */
    restorePendingToolGroup?: CheckpointPendingToolGroup
    /** #004: 会话 id — checkpoint 快照的归属键 (run 层, 对话层不入快照) */
    conversationId?: string
    /** #005 spawn (预算刹车): token 预算上限 — 由 usage chunk 聚合; 超限时停 tool 循环取最后 assistant
     *  为 final_answer + run_error 事件 (降级到 final, 不中断会话/不 throw)。缺省 = 不限 (本单不强加全局预算, spawn R1 裁决) */
    maxTokens?: number
    /** #005 spawn ⑥: 父 runId — 子 run 快照溯源 (RunCheckpointEvent.parentRunId 字段落事件流) */
    parentRunId?: string
    /** #005 Step 0 (DEV-014 切除): contextKind 显式贯穿 — 由入口 (ChatManager 派生值) 经 think→run 传入,
     *  逐跳携带到 tool.execute(ctx); brain 不自存 (无状态红线)。缺省 = headless (BashTool 侧 fail-safe)。 */
    contextKind?: 'ui' | 'im_inbound' | 'scheduler' | 'headless'
    /** #004: checkpoint 上推钩子 (纯函数 manager 的 append 入口; brain 零 fs 零 manager import)。
     *  接缝 4 处: 每工具结果落 messages 后 / abort 退出前 / 异常 throw 前 / final_answer。
     *  不传 = 不产生 checkpoint (休眠态, 与 history 参数同一模式); 钩子异常不得影响 run 主流程。 */
    checkpoint?: (ev: RunCheckpointEvent) => void
    /** #006.5 R-1 (休眠 brain 链, W5 接线后生效): 相关记忆上下文注入位 — 显式参数 (#003-fix 同模式,
     *  会话层派生经 opts 透传, brain 不自存 — 无状态红线; 字符串 = HermesAdapter.recall() 已渲染结果,
     *  本类零 HermesAdapter import / 零 embedText 调用 — 不新增外部依赖, 不引入模块态)。
     *  不传 = 不注入 (休眠态, 与 history 参数同一模式)。 */
    memoryContext?: string
    /** 用户画像注入位(与 memoryContext 同模式): 会话层从运行账本归纳渲染的统计画像小节
     *  (见 hermes/UserProfile); brain 无状态不自存; 不传 = 不注入。 */
    userProfileContext?: string
    /**
     * 【M2-A】上下文预算 —— 覆盖默认的 DEFAULT_BUDGET(128k)。
     * 不同模型上下文窗口不同,小模型(如 8B 本地)必须给更小的预算,
     * 否则降级阈值形同虚设。缺省 = DEFAULT_BUDGET。
     */
    contextBudget?: ContextBudget
    /**
     * 【M2-B】工具权限确认桥 —— 由会话层(TUI/渲染层)注入。
     * 传入后,权限门在 contextKind==='ui' 时可弹窗向用户确认写操作。
     * 不传 = 无确认能力 → 权限门对 confirm 级工具一律拒绝(fail-safe)。
     * 绝不因为"没人确认"就默认放行 —— 那等于没装这道门。
     */
    requestToolConfirmation?: (toolName: string, prompt: string) => Promise<boolean>
    /**
     * 【M2-B】调用方声明写操作已预先授权 —— 用于无人值守但上层已授权的场景
     * (如用户为某个定时任务单独授权过)。
     *
     * 这是显式注入而非全局开关:生产调用方不传就是拒绝。
     * 曾考虑过 globalThis 形式的测试后门,因"任何人加一行赋值即可绕过
     * fail-safe"而废弃 —— 安全边界不能建立在约定上。
     */
    preApprovedToolConfirm?: boolean
    /**
     * 【M4-E】本次运行禁用的技能 id(配对对照的「不带技能」变体用)。
     * 由工具层(load_skill)自己拒绝 —— 模型自己调是禁不住的。
     */
    suppressedSkills?: string[]
  } = {}): Promise<{ runId: string; content: string; iterations: number; totalDurationMs: number; totalTokens: number; promptTokens: number; completionTokens: number; reasoningTokens: number; model: string; toolCalls: Array<{ name: string; ok: boolean; durationMs: number; entity?: { kind: string; id: string } }>; appliedSkills: string[] }> {
    const runId = opts.runId ?? `run-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    const controller = new AbortController()
    const state: RunState = { runId, aborted: false, controller }
    this.runs.set(runId, state)

    const startMs = Date.now()
    const maxIter = opts.maxIterations ?? MAX_ITERATIONS
    const contextBudget = opts.contextBudget
      ?? (opts.config?.contextWindow
        ? contextBudgetForWindow(opts.config.contextWindow)
        : DEFAULT_BUDGET)
    // #006.5 R-1 (休眠 brain 链, W5 接线后生效): memoryContext 显式参数注入位 —
    //   与 history/checkpoint 同模式 (brain 无状态, 参数透传不自存);
    //   拼接为系统提示词的固定追加段 (非覆盖, 不改变 SYSTEM_PROMPT 本体)
    const basePrompt = opts.systemPrompt ?? SYSTEM_PROMPT
    // 【M4-A】L1 渐进披露:技能摘要常驻注入 system prompt。
    // 依据 Anthropic Agent Skills 规范 —— description 本身就是路由规则,
    // 模型看到摘要后自己决定是否调 load_skill 取正文(L2)。
    // 旧实现是在代码里做匹配(技能>5 个时串行 N 次 LLM 调用),既慢又不准。
    let systemPrompt = basePrompt
    try {
      const skillSummaries = SkillLoader.getInstance().getSkillSummaries()
      if (skillSummaries) {
        systemPrompt += `\n\n可用技能(相关时用 load_skill 加载完整说明):\n${skillSummaries}`
      }
    } catch (e) {
      this.log.warn('LlmAgentBrain: 技能摘要注入失败(不阻断)')
    }
    if (opts.memoryContext && opts.memoryContext.trim()) {
      systemPrompt += `\n\n相关记忆:\n${opts.memoryContext.trim()}`
    }
    if (opts.userProfileContext && opts.userProfileContext.trim()) {
      // 用户画像小节自带标题行(见 UserProfile.renderUserProfileSection), 这里不再加前缀
      systemPrompt += `\n\n${opts.userProfileContext.trim()}`
    }
    // 【inc-229】时间锚点 —— openclaw Temporal Context 等价语义: 没有当前时间基准,
    // 模型无法换算相对时间表述, memory_search 时间窗/referenceDate 等时间能力实质断链。
    // 系统提示词每 run 重建(无跨轮缓存前缀可保护), 直接注入与 openclaw 每轮注入等价。
    systemPrompt += `\n\n${formatTemporalAnchorBlock()}`
    let selectedToolNames = opts.tools ?? Array.from(this.tools.keys())
    // 【v4.8】联网搜索开关：关闭时不把 web_search 放进本次 run 的白名单，
    // 模型根本看不到这个工具（而非看到后被调用再拒绝）。开启才授权模型联网。
    //
    // 【v4.11】web_fetch 与 web_search 共用同一个开关 —— 两者都是「模型主动访问
    // 外部网络」，分出两个开关只会让用户困惑（开了搜索却抓不了网页）。语义上
    // 「允许联网」就是一个整体授权，与 ChatGPT/Claude 的联网开关一致。
    if (!isWebSearchEnabled()) {
      selectedToolNames = selectedToolNames.filter((n) => n !== 'web_search' && n !== 'web_fetch')
    }
    const selectedTools = selectedToolNames
      .map(n => this.tools.get(n))
      .filter((t): t is PiPiTool => !!t)
    /**
     * 【M4-D】工具调用日志条目 —— 加 entity 字段承载"这次动了什么实体"。
     * 由工具自己声明(ToolExecResult.appliedEntity),编排层只记录,零特殊-case。
     */
    const toolCallsLog: Array<{ name: string; ok: boolean; durationMs: number; entity?: { kind: string; id: string } }> = []
    /** 【M4-D】本次 run 实际应用过的技能 id(去重) —— 技能级效用信号的前提 */
    const appliedSkills: string[] = []

    LlmAgentBrainEvents.emit({ type: 'run_start', runId, prompt, tools: selectedToolNames })

    // DEV-020 修冷启动: 拼多轮历史段 [system, ...history, 当前prompt]
    //   history 由会话层提供 (brain 无状态, 不自存); 保持无状态 → #004 checkpoint 快照对象明确
    const historySeg: LlmMessage[] = (opts.history && opts.history.length > 0)
      ? (opts.history as Array<{ role: string; content: string }>).map((m) => ({
          role: (m.role as LlmMessage['role']),
          content: m.content,
        }))
      : []
    const messages: LlmMessage[] = opts.restoreMessages?.length
      ? JSON.parse(JSON.stringify(opts.restoreMessages)) as LlmMessage[]
      : [
          { role: 'system', content: systemPrompt },
          ...historySeg,
          { role: 'user', content: prompt },
        ]
    /**
     * checkpoint 只提交完整的安全边界：初始上下文、一整组 tool 结果、
     * 最终回答。若进程在一组 tool 中途退出，恢复点仍是上一组完整状态，
     * 不会产生“assistant 声明 3 个 tool_call，但只有 1 个 tool_result”的
     * 非法上下文。
     */
    let committedMessages: LlmMessage[] = JSON.parse(JSON.stringify(messages)) as LlmMessage[]
    let committedToolCallsLog: typeof toolCallsLog = []
    let pendingToolGroup: CheckpointPendingToolGroup | undefined = opts.restorePendingToolGroup
      ? JSON.parse(JSON.stringify(opts.restorePendingToolGroup)) as CheckpointPendingToolGroup
      : undefined
    const commitCheckpointState = (): void => {
      committedMessages = JSON.parse(JSON.stringify(messages)) as LlmMessage[]
      committedToolCallsLog = [...toolCallsLog]
    }
    const llmSchema = toolsToLlmSchema(selectedTools)

    let finalContent = ''
    const restoredIteration = Math.max(0, opts.restoreIteration ?? 0)
    let iterations = restoredIteration
    const convId = opts.conversationId ?? 'unknown'
    // #005 spawn (预算隔离): usage 聚合 + 刹车判定 (run 局部变量, 无状态红线)
    let totalTokens = 0
    /** 【M3-E】分项 token 计数 —— 成本记账要能区分输入/输出 */
    let promptTokens = 0
    let completionTokens = 0
    /** 【P2】思考 token —— provider 未回传时恒为 0, UI 据此不展示 */
    let reasoningTokens = 0
    let budgetBraked = false
    const budgetCheck = (): boolean => {
      if (opts.maxTokens !== undefined && totalTokens >= opts.maxTokens && !budgetBraked) {
        budgetBraked = true
        this.log.warn(`LlmAgentBrain: run ${runId} token 预算刹车 (total=${totalTokens} >= max=${opts.maxTokens}) — 停 tool 循环取最后 assistant 为 final`)
        LlmAgentBrainEvents.emit({ type: 'run_error', runId, error: `token budget exceeded (${totalTokens} >= ${opts.maxTokens})`, iterations, totalDurationMs: Date.now() - startMs })
        return true
      }
      return false
    }
    // #004: checkpoint 安全推 — 钩子异常吞掉并记 log, 绝不影响 run 主流程 (红线)
    const checkpointHook = opts.checkpoint ?? this.spawnCtx?.checkpointHook
    const pushCkpt = (ev: RunCheckpointEvent): void => {
      // #005 spawn ⑥: 子实例 opts 未显式传钩子时继承 spawnCtx.checkpointHook (同一 append-only 流, parentRunId 溯源)
      try { checkpointHook?.(ev) } catch (e) { this.log.warn(`LlmAgentBrain: checkpoint 钩子异常(run 不受影响): ${e instanceof Error ? e.message : e}`) }
    }
    const persistCkptBeforeSideEffect = (ev: RunCheckpointEvent): void => {
      if (!checkpointHook) return
      checkpointHook(ev)
    }
    const parentRunId = opts.parentRunId ?? this.spawnCtx?.parentRunId
    const takeCkpt = (status: 'running' | 'interrupted' | 'finalized'): RunCheckpointEvent => ({
      type: 'run.snapshot',
      runId,
      conversationId: convId,
      status,
      iteration: iterations,
      messages: JSON.parse(JSON.stringify(committedMessages)) as LlmMessage[],
      toolState: [...committedToolCallsLog],
      ...(pendingToolGroup
        ? { pendingToolGroup: JSON.parse(JSON.stringify(pendingToolGroup)) as CheckpointPendingToolGroup }
        : {}),
      ...(parentRunId ? { parentRunId } : {}),
    })
    const takeStatus = (
      status: 'running' | 'interrupted' | 'finalized',
      reason?: string,
    ): RunCheckpointEvent => ({
      type: 'run.status',
      runId,
      conversationId: convId,
      status,
      ...(reason ? { reason } : {}),
      ...(parentRunId ? { parentRunId } : {}),
    })

    const makeToolContext = (toolCall: CheckpointPendingToolCall, iter: number): RuntimeToolContext => ({
      contextKind: opts.contextKind ?? this.spawnCtx?.contextKind ?? 'headless',
      signal: state.controller.signal,
      ...(opts.suppressedSkills?.length ? { suppressedSkills: opts.suppressedSkills } : {}),
      onProgress: (event) => {
        LlmAgentBrainEvents.emit({
          type: 'tool_progress',
          runId,
          iter,
          name: toolCall.name,
          toolCallId: toolCall.id,
          progress: event.progress,
          ...(event.total === undefined ? {} : { total: event.total }),
          ...(event.message ? { message: event.message } : {}),
        })
      },
      delegate: async (instructions: string[]) => {
        const inheritedContextKind = this.spawnCtx?.contextKind
        if (this.spawnCtx) {
          return { ok: false, result: '', error: '子代理不可再派生并行任务（深度上限 1）' }
        }
        const { orchestrateSubtasks } = await import('./SubtaskOrchestrator')
        return orchestrateSubtasks({
          parent: this,
          parentRunId: runId,
          instructions,
          contextKind: opts.contextKind ?? inheritedContextKind,
          model: opts.model,
          provider: opts.provider,
          config: opts.config,
          signal: state.controller.signal,
          checkpoint: opts.checkpoint,
          conversationId: opts.conversationId,
          onChildUsage: (u) => {
            if (u.promptTokens <= 0 && u.completionTokens <= 0) return
            try {
              CostTracker.getInstance().recordUsage({
                model: u.model || opts.model || 'agent-loop',
                inputTokens: u.promptTokens,
                outputTokens: u.completionTokens,
                conversationId: u.conversationId,
              })
            } catch { /* 记账失败不影响编排结果 */ }
          },
          ...(opts.suppressedSkills?.length ? { suppressedSkills: opts.suppressedSkills } : {}),
          emit: (e) => LlmAgentBrainEvents.emit(e),
        })
      },
    })

    const finishToolCall = (
      call: CheckpointPendingToolCall,
      ok: boolean,
      result: string,
      error: string | undefined,
      durationMs: number,
      entity?: { kind: string; id: string },
      artifacts?: ProducedArtifact[],
    ): void => {
      call.phase = ok ? 'completed' : 'failed'
      call.result = ok ? result : undefined
      call.error = error
      call.durationMs = durationMs
      if (entity) call.entity = entity
      if (artifacts?.length) call.artifacts = artifacts
    }

    const executePendingToolCall = async (call: CheckpointPendingToolCall, iter: number): Promise<void> => {
      if (call.phase === 'completed' || call.phase === 'failed') return
      if (call.phase === 'started') {
        if (call.sideEffect) {
          throw new CheckpointRecoveryBlockedError(
            `自动恢复已阻止：工具 ${call.name} 在中断前已经进入执行阶段，但未留下完成记录。` +
            '为避免重复产生文件、命令、网络或外部副作用，请人工核对该步骤结果后再继续。',
          )
        }
        call.phase = 'pending'
      }

      const tool = this.tools.get(call.name)
      const tStart = Date.now()
      if (!tool) {
        const error = `unknown tool: ${call.name}`
        finishToolCall(call, false, '', error, 0)
        LlmAgentBrainEvents.emit({ type: 'tool_result', runId, iter, name: call.name, toolCallId: call.id, ok: false, result: '', error, durationMs: 0 })
        pushCkpt(takeCkpt('running'))
        return
      }

      let args: Record<string, unknown> = {}
      try {
        args = JSON.parse(call.arguments || '{}')
      } catch (e) {
        const error = `arguments JSON parse error: ${(e as Error).message}`
        finishToolCall(call, false, '', error, 0)
        LlmAgentBrainEvents.emit({ type: 'tool_result', runId, iter, name: call.name, toolCallId: call.id, ok: false, result: '', error, durationMs: 0 })
        pushCkpt(takeCkpt('running'))
        return
      }

      LlmAgentBrainEvents.emit({ type: 'tool_call', runId, iter, name: call.name, toolCallId: call.id, args })
      const toolCtx = makeToolContext(call, iter)
      let gate: ToolGateDecision
      try {
        gate = await ToolGate.check(tool, args, toolCtx, {
          rbacCheck: createToolRbacCheck(),
          workspaceCheck: (p: string) => {
            const v = WorkspacePolicy.getInstance().checkPath(p)
            return { inside: v.inside, matchedRoot: v.matchedRoot }
          },
          requestConfirmation: opts.requestToolConfirmation,
          ...(opts.preApprovedToolConfirm ? { preApproved: true } : {}),
        })
      } catch (e) {
        this.log.warn(`LlmAgentBrain: ToolGate 异常(${(e as Error).message}),按拒绝处理`)
        gate = { allowed: false, permission: 'deny', reason: '权限判定异常' }
      }
      if (!gate.allowed) {
        const error = `权限拒绝:${gate.reason}`
        const durationMs = Date.now() - tStart
        finishToolCall(call, false, '', error, durationMs)
        LlmAgentBrainEvents.emit({ type: 'tool_result', runId, iter, name: call.name, toolCallId: call.id, ok: false, result: '', error, durationMs })
        pushCkpt(takeCkpt('running'))
        return
      }

      if (gate.approvalGrant) {
        toolCtx.approvalGrant = gate.approvalGrant
      }
      // 【inc-413】用户级生命周期 hook (PreToolUse): ToolGate 放行后、副作用
      // 标记前运行。显式 block (exit 2 / JSON decision=block) 等同权限拒绝,
      // 原因回喂模型; 引擎对内部异常一律放行 (fail-open, 见 HookEngine 纪律 1)。
      // 放在 phase='started' 之前 → 被拦截的调用没有副作用标记, 恢复语义完好。
      const preHook = await HookEngine.getInstance().runPreToolUse({
        toolName: call.name,
        args,
        toolCallId: call.id,
        runId,
        iteration: iter,
        contextKind: toolCtx.contextKind ?? 'headless',
      })
      if (preHook.decision === 'block') {
        const error = `Hook 拦截: ${preHook.reason ?? '未提供原因'}`
        const durationMs = Date.now() - tStart
        finishToolCall(call, false, '', error, durationMs)
        LlmAgentBrainEvents.emit({ type: 'tool_result', runId, iter, name: call.name, toolCallId: call.id, ok: false, result: '', error, durationMs })
        pushCkpt(takeCkpt('running'))
        return
      }
      call.phase = 'started'
      if (call.sideEffect) {
        // A side effect must not run unless the durable "started" marker exists.
        persistCkptBeforeSideEffect(takeCkpt('running'))
      } else {
        pushCkpt(takeCkpt('running'))
      }

      let exec: ToolExecResult
      try {
        exec = await tool.execute(args, toolCtx)
      } catch (e) {
        exec = { ok: false, result: '', error: `tool execution threw: ${(e as Error).message}` }
      }
      const durationMs = Date.now() - tStart
      finishToolCall(call, exec.ok, exec.result, exec.error, durationMs, exec.appliedEntity, exec.artifacts)
      LlmAgentBrainEvents.emit({
        type: 'tool_result', runId, iter, name: call.name, toolCallId: call.id,
        ok: exec.ok, result: exec.result, error: exec.error, durationMs,
        ...(exec.artifacts?.length ? { artifacts: exec.artifacts } : {}),
      })
      // 【inc-413】用户级生命周期 hook (PostToolUse): 结果已定型并已通知 UI,
      // 观察型运行 (通知/上报/二次加工), 永不改变工具结果 —— 失败也只审计。
      await HookEngine.getInstance().runPostToolUse({
        toolName: call.name,
        args,
        toolCallId: call.id,
        runId,
        iteration: iter,
        contextKind: toolCtx.contextKind ?? 'headless',
        ok: exec.ok,
        durationMs,
        result: exec.result ?? '',
        ...(exec.error ? { error: exec.error } : {}),
      })
      pushCkpt(takeCkpt('running'))
    }

    const finishPendingToolGroup = async (): Promise<boolean> => {
      const group = pendingToolGroup
      if (!group) return true
      const restoredArtifactCalls = group.calls.filter(
        (call) => (call.phase === 'completed' || call.phase === 'failed') && call.artifacts?.length,
      )
      for (const call of group.calls) {
        if (state.aborted) return false
        await executePendingToolCall(call, group.iteration)
      }
      if (group.calls.some((call) => call.phase !== 'completed' && call.phase !== 'failed')) {
        return false
      }

      messages.push(group.assistant)
      for (const call of group.calls) {
        const content = call.phase === 'completed'
          ? (call.result ?? '')
          : `Error: ${call.error ?? 'unknown'}`
        messages.push({ role: 'tool', content, toolCallId: call.id })
        const log: (typeof toolCallsLog)[number] = {
          name: call.name,
          ok: call.phase === 'completed',
          durationMs: call.durationMs ?? 0,
          ...(call.entity ? { entity: call.entity } : {}),
        }
        toolCallsLog.push(log)
        if (call.entity?.kind === 'skill' && !appliedSkills.includes(call.entity.id)) {
          appliedSkills.push(call.entity.id)
        }
      }
      for (const call of restoredArtifactCalls) {
        LlmAgentBrainEvents.emit({
          type: 'tool_result',
          runId,
          iter: group.iteration,
          name: call.name,
          toolCallId: call.id,
          ok: call.phase === 'completed',
          result: call.result ?? '',
          error: call.error,
          durationMs: call.durationMs ?? 0,
          artifacts: call.artifacts,
        })
      }
      pendingToolGroup = undefined
      commitCheckpointState()
      pushCkpt(takeCkpt('running'))
      return true
    }

    try {
      if (pendingToolGroup) {
        iterations = Math.max(iterations, pendingToolGroup.iteration)
        const completed = await finishPendingToolGroup()
        if (!completed) {
          throw new Error('待恢复工具组未能安全完成，已保留 checkpoint 供人工核对')
        }
      }
      for (let iter = 1; iter <= maxIter; iter++) {
        if (state.aborted) {
          pushCkpt(takeCkpt('interrupted'))
          pushCkpt(takeStatus('interrupted', 'aborted'))
          LlmAgentBrainEvents.emit({ type: 'run_aborted', runId, iterations: iter - 1 })
          this.runs.delete(runId)
          return { runId, content: finalContent, iterations: iter - 1, totalDurationMs: Date.now() - startMs, totalTokens, promptTokens, completionTokens, reasoningTokens, model: opts.model ?? DEFAULT_MODEL, toolCalls: toolCallsLog, appliedSkills: [...appliedSkills] }
        }
        // #005 spawn (预算刹车): 每轮 LLM 调用前判定 — 超限即停 tool 循环,
        // 下方 maxIter 收尾块取【最后 assistant】为 final (降级到 final, 不 throw 不中断会话)
        if (budgetCheck()) break
        iterations = restoredIteration + iter
        LlmAgentBrainEvents.emit({ type: 'iteration', runId, iter, message: `第 ${iter}/${maxIter} 轮` })

        /**
         * 【M2-A】上下文降级 —— 调 LLM 之前执行,而不是溢出之后补救。
         * messages 在 run 内单调增长,10 轮 × Read 单文件 200KB 必然撑爆,
         * 而部分 provider 遇到超限直接报错、整个 run 崩掉(且无可恢复路径)。
         * 三级降级由 ContextEngine 决策:裁剪 → 摘要 → 中止。
         */
        const ctxPlan = planContext(
          messages as unknown as ContextMessage[],
          contextBudget,
        );
        if (ctxPlan.action === 'abort') {
          this.log.warn(`LlmAgentBrain: run ${runId} 上下文超限无法降级 — ${ctxPlan.reason}`);
          LlmAgentBrainEvents.emit({
            type: 'run_error', runId, iterations,
            totalDurationMs: Date.now() - startMs,
            error: `上下文超出模型容量(${ctxPlan.reason})。请缩短单次输入,或分多步执行。`,
          });
          finalContent = finalContent
            || '这次的内容太长,超出模型能一次读完的量了。建议拆成几步,或者只把关键部分发给我。';
          commitCheckpointState()
          pushCkpt(takeCkpt('finalized'));
          this.runs.delete(runId);
          return { runId, content: finalContent, iterations, totalDurationMs: Date.now() - startMs, totalTokens, promptTokens, completionTokens, reasoningTokens, model: opts.model ?? DEFAULT_MODEL, toolCalls: toolCallsLog, appliedSkills: [...appliedSkills] };
        }
        if (ctxPlan.action !== 'none') {
          this.log.info(`LlmAgentBrain: run ${runId} 上下文降级 — ${ctxPlan.reason}`);
          // 用裁剪后的副本喂 LLM,但【不回写 messages】:
          // messages 保持完整,checkpoint 快照与恢复逻辑仍能拿到全量上下文。
          // 每轮独立降级,不会累积丢失。
        }

        // 调 LLM (流式), 聚合 tool_calls + final content
        /**
         * 【M3-B】重试 + 退避 + 熔断。
         * 修复前: 单次 LLM 调用失败(429/5xx/网络抖动)整个多轮 run 直接崩,
         *   用户看到"执行失败",此前的工作全废。
         * 现在: 可重试错误走 full-jitter 退避重试(调研:3 次可捕获 97.3%
         *   瞬时故障);熔断器在持续失败时开闸,避免更快烧完配额。
         * 不可重试错误(400/401/403/404/422)直接失败,不浪费退避时间。
         */
        const retryRoute = {
          provider: opts.config?.provider ?? opts.provider ?? 'default',
          apiBaseUrl: opts.config?.apiBaseUrl,
        }
        const retryPolicy = this.retryRegistry.get(retryRoute, opts.config?.maxAttempts)
        const result = await retryPolicy.execute(
          () => this.callLlmOnce(
            ctxPlan.messages as unknown as LlmMessage[],
            llmSchema, iter, runId, controller.signal, {
              provider: opts.provider,
              model: opts.model ?? DEFAULT_MODEL,
              // 【M4-L】把会话的 provider 配置一并带下去
              ...(opts.config ? { config: opts.config } : {}),
            },
          ),
          `llm-call iter=${iter}`,
        )
        // #005 spawn 预算: 聚合本轮 usage → run 级 totalTokens (budgetCheck 下轮前判定)
        if (typeof result.totalTokens === 'number') totalTokens += result.totalTokens
        // 【M3-E】分项累加 —— 适配器本来就回传 promptTokens/completionTokens,
        // 此前只取 total → 成本记账只能记总额,无法区分"输入贵"还是"输出贵"。
        if (typeof result.promptTokens === 'number') promptTokens += result.promptTokens
        if (typeof result.completionTokens === 'number') completionTokens += result.completionTokens
        if (typeof result.reasoningTokens === 'number') reasoningTokens += result.reasoningTokens

        const assistantMsg: LlmMessage = { role: 'assistant', content: result.content }
        if (result.toolCalls.length > 0) assistantMsg.toolCalls = result.toolCalls
        if (result.reasoning) assistantMsg.reasoningContent = result.reasoning

        if (result.toolCalls.length === 0) {
          // 没有 tool call → final answer
          messages.push(assistantMsg)
          finalContent = result.content
          commitCheckpointState()
          break
        }

        pendingToolGroup = {
          iteration: iterations,
          assistant: JSON.parse(JSON.stringify(assistantMsg)) as LlmMessage,
          calls: result.toolCalls.map((tc) => ({
            id: tc.id,
            name: tc.function.name,
            arguments: tc.function.arguments,
            sideEffect: this.tools.get(tc.function.name)?.metadata.sideEffect !== false,
            phase: 'pending',
          })),
        }
        // Persist the complete group before the first tool can run. Individual
        // call states then advance pending -> started -> completed/failed.
        pushCkpt(takeCkpt('running'))
        await finishPendingToolGroup()
      }

      if (!finalContent && (budgetBraked || iterations >= restoredIteration + maxIter)) {
        // 预算超限 或 超过 max 轮 — 取最后一轮 assistant content (降级到 final, 不中断会话)
        const lastAssistant = messages.filter(m => m.role === 'assistant').pop()
        finalContent = lastAssistant?.content ?? ''
        // budgetBraked 时 run_error 已在 budgetCheck() 内 emit, 此处只补 max 轮场景
        if (!budgetBraked) {
          LlmAgentBrainEvents.emit({ type: 'run_error', runId, error: `超过 max iterations (${maxIter}), 强制结束`, iterations, totalDurationMs: Date.now() - startMs })
        }
      }

      const totalDurationMs = Date.now() - startMs
      LlmAgentBrainEvents.emit({ type: 'final_answer', runId, content: finalContent, iterations, totalDurationMs })
      commitCheckpointState()
      pushCkpt(takeCkpt('finalized')) // #004 接缝④: 终态标记 (run 完整, 恢复时无需续跑)
      this.runs.delete(runId)
      return { runId, content: finalContent, iterations, totalDurationMs, totalTokens, promptTokens, completionTokens, reasoningTokens, model: opts.model ?? DEFAULT_MODEL, toolCalls: toolCallsLog, appliedSkills: [...appliedSkills] }
    } catch (e) {
      const totalDurationMs = Date.now() - startMs
      const errMsg = e instanceof Error ? e.message : String(e)
      LlmAgentBrainEvents.emit({ type: 'run_error', runId, error: errMsg, iterations, totalDurationMs })
      pushCkpt(takeCkpt('interrupted'))
      pushCkpt(takeStatus('interrupted', `exception: ${errMsg}`))
      this.runs.delete(runId)
      throw e
    }
  }

  /** 调一次 LLM, 聚合 stream chunks → { content, reasoning, toolCalls, error } */
  private async callLlmOnce(
    messages: LlmMessage[],
    llmSchema: ReturnType<typeof toolsToLlmSchema>,
    iter: number,
    runId: string,
    signal: AbortSignal,
    opts: { provider?: 'openai' | 'openai-compatible' | 'anthropic' | 'zhipu'; model: string; config?: InlineLlmConfig }
  ): Promise<{ content: string; reasoning: string; toolCalls: LlmToolCall[]; error?: string; totalTokens?: number; promptTokens?: number; completionTokens?: number; reasoningTokens?: number }> {
    const req = {
      model: opts.model,
      messages,
      tools: llmSchema,
      toolChoice: 'auto' as const,
      provider: opts.provider,
      // 【M4-L】显式配置优先于 provider 查表
      ...(opts.config ? { config: opts.config } : {}),
    }
    let content = ''
    let reasoning = ''
    let receivedOutput = false
    let totalTokens = 0 // #005 spawn 预算刹车: usage chunk 聚合 (LlmClient:99-100 既有流面)
    /** 【M3-E】分项 token(输入/输出) —— 成本记账要能区分 */
    let promptTokens = 0
    let completionTokens = 0
    let reasoningTokens = 0
    const toolAcc: Map<number, LlmToolCall> = new Map()
    try {
      for await (const chunk of this.llm.streamChat(req, signal)) {
        const ch = chunk as LlmStreamChunk
        if (ch.type === 'content' && ch.delta) {
          receivedOutput = true
          content = ch.accumulated?.content ?? content + ch.delta
          LlmAgentBrainEvents.emit({ type: 'content_delta', runId, iter, delta: ch.delta, accumulated: content })
        } else if (ch.type === 'thinking' && ch.delta) {
          receivedOutput = true
          reasoning = ch.accumulated?.reasoning ?? reasoning + ch.delta
          LlmAgentBrainEvents.emit({ type: 'thinking_delta', runId, iter, delta: ch.delta, accumulated: reasoning })
        } else if (ch.type === 'tool_call' && ch.toolCall) {
          receivedOutput = true
          toolAcc.set(toolAcc.size, ch.toolCall)
        } else if (ch.type === 'usage' && ch.usage) {
          receivedOutput = true
          totalTokens = Math.max(totalTokens, ch.usage.totalTokens ?? 0)
          // 【M3-E】分项也留 —— 适配器本来就回传 promptTokens/completionTokens,
          // 此前只取 total → 成本记账只能记总额,分不出"输入贵"还是"输出贵"。
          promptTokens = Math.max(promptTokens, ch.usage.promptTokens ?? 0)
          completionTokens = Math.max(completionTokens, ch.usage.completionTokens ?? 0)
          // 【P2】思考 token 只在 provider 真回传时有值, 不参与 total 估算
          reasoningTokens = Math.max(reasoningTokens, ch.usage.reasoningTokens ?? 0)
        } else if (ch.type === 'error') {
          throw new Error(ch.error ?? 'unknown stream error')
        }
      }
    } catch (e) {
      if ((e as Error).name === 'AbortError') {
        // 用户中止
      } else {
        if (receivedOutput) {
          const original = e instanceof Error ? e.message : String(e)
          const partial = new Error(
            `LLM stream interrupted after partial output: ${original}. ` +
            'Automatic replay was skipped to avoid duplicate content or billing.',
          )
          partial.name = 'LlmPartialStreamError'
          Object.defineProperty(partial, 'retryable', {
            value: false,
            enumerable: true,
          })
          throw partial
        }
        throw e
      }
    }
    // 防御: 空响应 + 没 tool call → 至少把 content 设为空字符串, LLM 下一轮会想办法
    if (!content && toolAcc.size === 0) {
      this.log.warn(`LlmAgentBrain: iter ${iter} 完全空响应, 继续 next iter 兜底`)
    }
    return {
      content,
      reasoning,
      toolCalls: Array.from(toolAcc.values()),
      totalTokens,
      promptTokens,
      completionTokens,
      reasoningTokens,
    }
  }

  // ======== AgentBrain interface 兼容 (旧 ChatManager.registerAgent 走 dispatchToAgent) ========

  async think(ctx: AgentContext): Promise<Decision> {
    const content = typeof ctx.content === 'string' ? ctx.content : ''
    if (!content) {
      return { action: 'reply', payload: { text: '', model: '', durationMs: 0 } }
    }
    try {
      // DEV-020: think 内把会话层提供的 history 注入 run (brain 仍无状态, 只透传不自存)
      const history = (ctx as { history?: Array<{ role: string; content: string }> }).history
      const restoreMessages = (ctx as { restoreMessages?: LlmMessage[] }).restoreMessages
      const restoreIteration = (ctx as { restoreIteration?: number }).restoreIteration
      const restorePendingToolGroup = (ctx as { restorePendingToolGroup?: CheckpointPendingToolGroup }).restorePendingToolGroup
      // #004: 会话层可透传 checkpoint 钩子 (W5 接线时由 ChatManager 提供; ctx 索引签名已允许)
      const ckpt = (ctx as { checkpoint?: (ev: RunCheckpointEvent) => void }).checkpoint
      const runOpts: Parameters<typeof this.run>[1] = {}
      if (history) runOpts.history = history
      if (restoreMessages?.length) runOpts.restoreMessages = restoreMessages
      if (typeof restoreIteration === 'number') runOpts.restoreIteration = restoreIteration
      if (restorePendingToolGroup) runOpts.restorePendingToolGroup = restorePendingToolGroup
      // 【M4-L】会话层把「用户选中的 provider」透传下来:
      // 用户自建的 provider 只在 ModelManager 里,agent 路径走 LlmClient
      // (只认 LlmConfigStore)→ 以前这里永远拿不到 provider。
      const ctxProvider = (ctx as { provider?: 'openai' | 'openai-compatible' | 'anthropic' | 'zhipu' }).provider
      const ctxModel = (ctx as { model?: string }).model
      const ctxConfig = (ctx as { config?: InlineLlmConfig }).config
      if (ctxProvider) runOpts.provider = ctxProvider
      if (ctxModel) runOpts.model = ctxModel
      if (ctxConfig) runOpts.config = ctxConfig
      if (ckpt) runOpts.checkpoint = ckpt
      if (ctx.conversationId) runOpts.conversationId = String(ctx.conversationId)
      // 【W5 接线 · M1-C】会话层预分配的 runId:必须在 run() 生成默认 runId 之前透传,
      // 否则事件中继无法把 tool_call 关联回会话(brain 无状态,不持有 conversationId)。
      const callerRunId = (ctx as { runId?: string }).runId
      if (typeof callerRunId === 'string' && callerRunId.length > 0) runOpts.runId = callerRunId
      // #005 Step 0 (DEV-014 切除): contextKind 入口派生值透传 think→run→tool.execute(ctx)
      //   —— brain 不自存 (无状态红线); 会话层 (ChatManager) 是唯一派生源
      if (ctx.contextKind) runOpts.contextKind = ctx.contextKind as 'ui' | 'im_inbound' | 'scheduler' | 'headless'
      // #006.5 R-1: 会话层派生的相关记忆上下文 (已渲染字符串) 透传 think→run→systemPrompt 追加段。
      //   brain 不自存 / 零 HermesAdapter import (无状态红线 + 零新增依赖); 派生源归会话层 (与 contextKind 同模式)
      if (typeof ctx.memoryContext === 'string' && ctx.memoryContext.trim()) runOpts.memoryContext = ctx.memoryContext
      // 用户画像: 会话层从运行账本派生(已渲染字符串, 自带标题), 与 memoryContext 同通道透传; brain 无状态。
      if (typeof ctx.userProfileContext === 'string' && ctx.userProfileContext.trim()) runOpts.userProfileContext = ctx.userProfileContext
      // 【M2-B】权限确认桥透传:缺省 = 权限门对写操作一律拒绝(fail-safe)
      const confirmBridge = (ctx as { requestToolConfirmation?: (tool: string, prompt: string) => Promise<boolean> }).requestToolConfirmation
      if (typeof confirmBridge === 'function') runOpts.requestToolConfirmation = confirmBridge
      // 【M4-E】配对对照:本次运行禁用哪些技能(透传到 run 的 toolCtx)
      const suppressed = (ctx as { suppressedSkills?: string[] }).suppressedSkills;
      if (Array.isArray(suppressed) && suppressed.length > 0) {
        runOpts.suppressedSkills = suppressed;
      }
      // 【M2-B】预授权标记透传(与确认桥同模式,显式注入)
      if ((ctx as { preApprovedToolConfirm?: boolean }).preApprovedToolConfirm === true) {
        runOpts.preApprovedToolConfirm = true
      }
      const r = await this.run(content, runOpts)
      // 【M4-D】appliedSkills 随载荷上抛 —— 上层据此记录
      // 「技能 S 被应用 + 这次运行成功没」的技能级效用信号。
      // 【M3-E】载荷带**真实模型名**与**分项 token** ——
      // 此前 model 恒为 'agent-v0.1'(脑的版本标签),调用方无法知道是哪个模型花的 token。
      return { action: 'reply', payload: {
        text: r.content,
        model: 'agent-v0.1',
        /** 【M3-E】真实使用的 LLM 模型名(成本按它归集) */
        llmModel: r.model,
        durationMs: r.totalDurationMs,
        iterations: r.iterations,
        totalTokens: r.totalTokens,
        promptTokens: r.promptTokens,
        completionTokens: r.completionTokens,
        reasoningTokens: r.reasoningTokens,
        runId: r.runId,
        toolCalls: r.toolCalls,
        appliedSkills: r.appliedSkills,
      } }
    } catch (e) {
      if (e instanceof CheckpointRecoveryBlockedError) {
        return {
          action: 'reply',
          payload: {
            text:
              '这次任务没有继续执行，因为上一步工具可能已经产生副作用，但没来得及留下完成记录。\n\n' +
              `原因：${e.message}\n\n` +
              '请先核对文件、命令或外部系统里的实际结果，再发起新的任务。',
            failed: true,
            errorCode: e.code,
            model: 'checkpoint-guard',
            durationMs: 0,
          },
        }
      }
      /**
       * 【v4.8 诚实性前移】此前这里回 `[LlmAgentBrain error] ...` ——
       * 用户看不懂这是什么，也不知道该做什么。而 stub 兜底（AgentBrainImpl）
       * 已经删除，这条路径就是"没配模型 / 模型调用失败"时用户看到的唯一回复。
       * 参照 M4-H 的结论：回复必须明说没有真正处理，并给出下一步。
       */
      this.log.warn('LlmAgentBrain.think: 运行失败，回诚实提示', e)
      return {
        action: 'reply',
        payload: {
          text:
            '⚠️ 未接入可用的模型，**没有真正处理你的请求**。\n\n' +
            `原因：${(e as Error).message}\n\n` +
            '请检查「设置 → 模型管理」里的服务地址、模型名和凭据；本机回环地址上的 OpenAI-compatible 服务可留空 API Key。',
          stub: true,
          model: 'agent-v0.1-stub',
          durationMs: 0,
        },
      }
    }
  }

  async call(tool: ToolCall): Promise<ToolResult> {
    const t = this.tools.get(tool.name)
    if (!t) return { ok: false, error: `unknown tool: ${tool.name}` }
    try {
      const r = await t.execute(tool.args)
      return { ok: r.ok, data: r.result, error: r.error }
    } catch (e) {
      return { ok: false, error: String((e as Error).message) }
    }
  }

  async spawn(subtask: SubTask, parentCtx?: { contextKind?: SpawnContext['contextKind']; parentRunId: string; checkpoint?: (ev: RunCheckpointEvent) => void }): Promise<SubAgent> {
    // #005 spawn R2 钉: 深度上限 MAX_SPAWN_DEPTH=1 — 子实例(带 spawnCtx)再 spawn 即超限, 立即 throw (非静默降级, 非静默降级到脑内递归)。
    // 用「是否已带出生上下文」判定, 不依赖 depth 计数字段 — 单例(undefined)=父允许, 子实例(有)=已达上限。
    // 【M3-F】深度要在 throw 判断**之前**取出:
    // throw 之后 TS 把 this.spawnCtx 窄化成 undefined,再读 `?.depth` 就成了 never。
    const parentDepth = this.spawnCtx?.depth ?? 0;
    if (this.spawnCtx !== undefined) {
      throw new Error(`LlmAgentBrain.spawn: 深度超限 (MAX_SPAWN_DEPTH=${MAX_SPAWN_DEPTH}) — 子代理禁止再 spawn [${subtask.instruction.slice(0, 30)}]`)
    }
    // #005 spawn R1 钉: 显式 parentCtx 必传 — 禁模块态/禁子自派生 (Step 0 机制贯穿的 spawn 面)。
    if (!parentCtx || typeof parentCtx.parentRunId !== 'string' || parentCtx.parentRunId.length === 0) {
      throw new Error('LlmAgentBrain.spawn: 缺 parentCtx — 需显式传 { parentRunId, contextKind?, checkpoint? } (禁模块态)')
    }
    // #005 spawn ① 独立性: 新实例 (独立 tools Map / runs Map, 同 BUILTIN_TOOLS 源零提权), 禁 brain:this 自引用 (旧 stub 债已删)。
    const child = LlmAgentBrain.create({
      depth: parentDepth + 1, // 父=0 → 子=1 (= MAX_SPAWN_DEPTH)
      parentRunId: parentCtx.parentRunId,
      contextKind: parentCtx.contextKind,
      checkpointHook: parentCtx.checkpoint,
    })
    const id = `llm-sub-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    this.log.info(`LlmAgentBrain.spawn: 子实例 ${id} (parent=${parentCtx.parentRunId}, kind=${parentCtx.contextKind ?? 'headless'}) [${subtask.instruction.slice(0, 30)}]`)
    return { id, brain: child }
  }

  async checkpoint(): Promise<string> {
    // #004: run 层 checkpoint 由会话层经 opts.checkpoint 上推到 RunCheckpointManager (append-only 纯函数)。
    // 旧 stub (v0.1, 返回时间戳串、零调用者 — P1/P5 实证) 已删除; 契约接口保留 (AgentBrain, DEV-024)。
    throw new Error('LlmAgentBrain.checkpoint: 已废弃 — 使用会话层 opts.checkpoint 钩子 (#004)')
  }

  async restore(_id: string): Promise<void> {
    // #004: 恢复入口 = RunCheckpointManager.collectForRestore(dir, runId) → 重放 messages (纯读)。
    // 旧 stub (v0.1 no-op, 零调用者) 已删除; 契约接口保留 (AgentBrain, DEV-024)。
    throw new Error('LlmAgentBrain.restore: 已废弃 — 使用 RunCheckpointManager (#004)')
  }
}
