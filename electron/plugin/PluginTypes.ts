/**
 * New World - 插件 SDK 共享类型
 *
 * 【定位】本文件是 Plugin SDK 的类型基座。插件是用户主动安装在
 * userData/plugins 下的第三方代码目录,不是内置能力。这里的类型与 Agent
 * 工具链(PiPiTool / ToolExecResult)同构 —— 插件工具最终适配成 PiPiTool,
 * 走同一套 ToolGate / 权限门 / 可视化。
 *
 * 【信任模型 —— 先读这段】启用后的插件代码缺省在专属 Node 子进程(沙箱)
 * 里执行,主进程只通过 JSON-lines 协议接收工具声明与结果。v1 沙箱提供:
 * 进程边界、消息尺寸上限、激活/调用超时、并发上限、Windows Job Object
 * 内存/进程限额与崩溃隔离。它【不】提供:AppContainer 级文件/网络 ACL、
 * 按 permissions token 的细粒度拦截、插件市场审查。风险靠以下控制:
 *   ① 用户显式安装 / 启用(不会自动加载);
 *   ② 清单 fail-closed 校验(任何字段不合法整包拒绝);
 *   ③ 清单 contributes.tools 声明 + 运行时 registerTool 交叉校验,
 *      未声明的工具一律拒绝;
 *   ④ 工具默认 requiresPermission=true / sideEffect=true,仍走 ToolGate;
 *   ⑤ 每个插件激活互相隔离,一个坏插件不影响其他插件与宿主;
 *   ⑥ 沙箱子进程崩溃 → 插件置 error 并移除工具,不回退主进程内执行。
 *   ⑦ 插件声明的 hooks (contributes.hooks, inc-428) 经清单 fail-closed 校验后
 *      由 PluginManager 注册进 HookEngine 合并生效;执行带边界:cwd 收敛到
 *      插件目录 + 净化 env 白名单 (HookTypes.buildSanitizedHookEnv)+ NW_PLUGIN_*
 *      身份注入,审计落统一账本 openclaw.audit.jsonl (kind:'hook') 含出处;
 *      插件规则是只读声明,触不到用户规则库 (hooks.json)。同样【不】提供
 *      网络/文件 ACL —— 信任模型与 ①-⑥ 一致,不得对外夸大。
 * 不得对外宣传「强隔离」「企业级安全沙箱」。
 */

/** 清单 contributes.tools 条目 —— 插件声明贡献的工具 */
export interface PluginToolContribution {
  /** 工具名(插件内唯一;运行期会加命名空间 plugin__<id>__<name>) */
  name: string
  description: string
  /** JSON Schema(支持 properties / required / additionalProperties 子集) */
  parameters?: Record<string, unknown>
  /** 是否需要权限门,默认 true(fail-closed) */
  requiresPermission?: boolean
  /** 是否有副作用,默认 true(未知按有副作用处理) */
  sideEffect?: boolean
}

/** 清单 contributes.hooks 条目 —— 插件声明的生命周期钩子 (inc-428, 对标 Claude Code 插件 hooks) */
export interface PluginHookContribution {
  /** 钩子事件:PreToolUse 可拦截 (exit 2 / decision=block),PostToolUse 只观察 */
  event: 'PreToolUse' | 'PostToolUse'
  /** 工具名匹配器(与用户 hooks 同口径:'*' 全匹配、逗号分隔、尾随 * 前缀通配) */
  matcher: string
  /** 命令(主进程经 shell 执行,stdin 收 JSON 载荷;执行边界 = 插件目录 cwd + 净化 env) */
  command: string
  /** 单次运行超时(毫秒);清单校验时已归一到 [1s, 120s],缺省 10s */
  timeoutMs?: number
}

/** plugin.json 清单(规范化后的结构) */
export interface PluginManifest {
  /** 全局唯一 slug:小写字母/数字开头,可含 . 与 - */
  id: string
  name: string
  /** semver:x.y.z(可带预发布/构建后缀) */
  version: string
  description: string
  author?: string
  license?: string
  /** 入口文件(相对插件目录),如 'index.js' 或 'dist/index.cjs' */
  main: string
  /** 声明的能力 token(展示与审计用;v1 不做细粒度拦截) */
  permissions?: string[]
  contributes?: {
    tools?: PluginToolContribution[]
    /** 插件声明的生命周期钩子 (inc-428);经校验后由 PluginManager 注册进 HookEngine 合并生效 */
    hooks?: PluginHookContribution[]
  }
}

/** 插件运行状态 */
export type PluginState =
  | 'disabled'
  | 'active'
  | 'error'
  | 'deactivated'

/** 单个插件记录(宿主 / 管理器持久化与展示同构) */
export interface PluginRecord {
  manifest: PluginManifest
  /** 插件目录绝对路径 */
  dir: string
  enabled: boolean
  state: PluginState
  /** 该插件已注册(且通过清单交叉校验)的工具名,已加命名空间 */
  tools: string[]
  error?: string
  activatedAt?: number
}

/** 插件侧工具执行结果(宽松;适配器会归一成 ToolExecResult) */
export interface PluginToolResult {
  ok: boolean
  /** LLM 读取的结果文本 */
  result?: string
  error?: string
}

/** 插件工具 handler 可见的执行上下文 */
export interface PluginToolContext {
  pluginId: string
  /** 本次 run 的中止信号(调用方提供时) */
  signal?: AbortSignal
  /** UI-safe 进度回调 */
  onProgress?: (event: { progress: number; total?: number; message?: string }) => void
}

/** 插件工具 handler */
export type PluginToolHandler = (
  args: Record<string, unknown>,
  ctx: PluginToolContext,
) => PluginToolResult | Promise<PluginToolResult>

/** 注册工具时的可选项(覆盖清单声明) */
export interface PluginRegisterToolOptions {
  description?: string
  parameters?: Record<string, unknown>
  requiresPermission?: boolean
  sideEffect?: boolean
}

/** 宿主注入给 PluginDefinition.activate 的上下文 */
export interface PluginContext {
  pluginId: string
  pluginDir: string
  /** 只读配置(v1 为空对象,预留) */
  config: Record<string, unknown>
  registerTool(
    name: string,
    handler: PluginToolHandler,
    options?: PluginRegisterToolOptions,
  ): void
  log: {
    info(message: string): void
    warn(message: string): void
    error(message: string): void
  }
}

/** 插件定义(入口模块导出形态) */
export interface PluginDefinition {
  /** 插件唯一 id(可选;若提供必须与清单一致,否则宿主拒绝) */
  id?: string
  activate(ctx: PluginContext): void | Promise<void>
  deactivate?(): void | Promise<void>
}
