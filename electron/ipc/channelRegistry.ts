/**
 * New World - IPC channel registry(v1:insight 域先行,inc-121 起增量覆盖 learning 域)
 *
 * 【要补的短板】P1-10:channel 字符串散落在 handler、preload 的
 * IpcChannels 常量与 electron-api.d.ts 三处,加一个通道要手改四处,
 * 全靠两个守卫事后兜底。registry 把「通道名 + 请求/响应契约」收拢到
 * 单一真源:handler 直接引用常量,守卫做三方一致性核对;其余域按此
 * 模式增量迁移,不一次性硬搬。
 *
 * 【v1 边界(如实)】
 *   · 覆盖 insight(14)、learning(10,inc-121)、llm-config/routing/crash(3/3/4,inc-122)、
 *     gateway(8,inc-123)、nova(6,inc-124)、hermes(8)/openclaw(5,inc-125)、officeTemplate(5)/
 *     execution(2)/channel-config(4)/git(4)(后四者 inc-126),
 *     plugin(6)/schedule(6)/channel-webhook(6)/model(6)(后四者 inc-127),
 *     models(10)/window(10)/file(9)/permissions(11)(后四者 inc-128),
 *     app(4)/config(3)/dialog(3)/backup(7)/demo(6)(inc-129),
 *     channel(7)/im-permission(5)(inc-130),
 *     sandbox(4)(inc-131),
 *     task(7)/task-log(8)(inc-132),
 *     connector(20)(inc-133),
 *     error(2)/autoUpdater(4)/conversation(1)/agent(1)/llm(1)/webcontainer(1)(inc-134),
 *     skills(31)(inc-135),
 *     mcp(20)(inc-136),
 *     chat(18)(inc-137),
 *     browser(6)(inc-138),
 *     shortcut(2)(inc-157);其余域按此模式继续增量迁移。
 *   · 请求/响应 schema 是 **TS 编译期契约**(接口 + 穷尽断言),运行时
 *     校验仍留在各 handler 内(如 setConfig 的 fail-closed 校验);不在
 *     registry 层做运行时拦截,避免双份校验口径分叉。
 *   · 响应类型直接复用 electron/insight/ 的领域类型(单一真源),不镜像
 *     渲染层 d.ts —— electron 层不 import 渲染层类型。
 *
 * 【信任模型】纯元数据 + 常量,无 I/O、无状态、无副作用;迁移期 handler
 *   仍可写字符串字面量,守卫保证两种写法指向同一组通道。
 */
import type { AgentRunMetricsReport } from '../insight/AgentRunMetrics'
import type { FailureAttributionResult } from '../insight/FailureAttribution'
import type { MetricsExportFile } from '../insight/MetricsExport'
import type { RunAnomaliesResult, RunTrendsResult } from '../insight/RunTrends'
import type { RunBreakdownResult } from '../insight/RunBreakdown'
import type { BudgetForecastResult } from '../insight/BudgetForecast'
import type { RoutingEvidenceResult } from '../insight/RoutingEvidence'
import type { TrendAlertsView, TrendAlertThresholds } from '../insight/TrendAlerts'
import type { UserProfileStats } from '../hermes/UserProfile'
import type { SkillAcceptance } from '../learning/AcceptanceLog'
import type { SkillProposal } from '../learning/SelfLearner'
import type { RouteRule, ChannelKind } from '../channel/ChannelTypes'
import type { BotThreadOwnershipEntry } from '../channel/BotThreadOwnershipStore'
import type { DeliveryCertainty } from '../channel/DeliveryCertainty'
import type { DispatchTerminal } from '../channel/DispatchAccounting'
import type { CrashReportData } from '../insight/CrashReport'
import type { GatewayStatus } from '../openclaw/OpenClawGateway'
import type { AudioCliDiagnostic } from '../llm/AudioCliDetection'
import type { AudioCliDiagnosticHistoryEntry } from '../llm/AudioCliDiagnosticHistory'
import type { OpenClawAuditLogEntry } from '../types/openclaw'
import type { SearchQuery, SearchResult } from '../core/search/types'
import type {
  OpenClawOperationRequest, OpenClawOperationResult,
} from '../types/openclaw'
import type { MemoryItem } from '../hermes/HermesMemory'
import type { MemoryEditSummary, MemoryRollbackResult } from '../hermes/MemoryEditService'
import type { EmbeddingConfig, EmbeddingModel, EmbeddingProbeResult, OllamaEmbeddingModels } from '../hermes/EmbeddingService'
import type { OfficeTemplateCatalogView, OfficeTemplateCatalogEntry } from '../agent/artifacts/userTemplates'
import type { OfficeRenderTheme } from '../agent/artifacts/officeTemplates'
import type { ExecutionMode } from '../task/TaskExecutionMode'
import type { IMConfig } from '../channel/IMConfigStore'
import type { ChannelHealth } from '../contracts/types'
import type { EventHistoryView } from '../runtime/bridge/EventBusHistory'
import type { StoredMessage } from '../channel/IMMessageStore'
import type { getInboundStatus, getTelegramPollerStatus } from '../channel/bootstrap'
import type { SandboxTier } from '../sandbox/ApprovalGate'
import type { DEFAULT_LIMITS } from '../sandbox/ProcessLimiter'
import type { TaskExecutor } from '../task/TaskExecutor'
import type { TaskLog, TaskLogEntry, TaskLogQuery } from '../task/TaskLog'
import type { CalendarConfig } from '../connector/CalendarConfigStore'
import type { EmailConfig } from '../connector/EmailConfigStore'
import type { WebDavConfig } from '../connector/WebDavConfigStore'
import type { GitHubConfig } from '../connector/GitHubConfigStore'
import type { ImapMessageSummary } from '../connector/imap/ImapClient'
import type { EmailMessageView } from '../connector/imap/ImapMessage'
import type { ErrorLedger, ErrorRecord } from '../core/ErrorLedger'
import type { Conversation, ChatMessage, ChatSettings } from '../chat/ChatTypes'
import type { GitCredentialInput, GitCredentialView } from '../git/GitCredentialStore'
import type { PersistenceHealth } from '../core/persistedJson'
import type { PluginRecord } from '../plugin/PluginTypes'
import type { HookOutcome, HookRuleInput, HookSnapshot } from '../hooks/HookTypes'
import type { ScheduleTask, TaskExecutionHistory } from '../task/ScheduleTask'
import type { ScheduleNotificationIntent } from '../task/ScheduleNotifier'
import type { IMWebhookIngressView, IMWebhookServerSettings, RotatedIMWebhookKey } from '../channel/IMWebhookConfigStore'
import type { IMWebhookServerStatus } from '../channel/IMWebhookServer'
import type { ModelRating, ModelStats } from '../models/ModelRatingManager'
import type { UsageTopRow } from '../models/ModelUsageTracker'
import type { ProviderConfig, ModelInfo, ModelTestResult } from '../models/ModelProvider'
import type { FileInfo, ParseResult } from '../utils/FileParser'
import type { UploadResult, SupportedUploadPlatform } from '../channel/FileTransferManager'
import type {
  PermissionSet,
  PermissionRule,
  PermissionCheckRequest,
  PermissionCheckResult,
  PermissionTemplate,
} from '../permissions/PermissionTypes'
import type { StartupRecoveryRuntimeInfo } from '../core/StartupRecovery'
import type { UpdateRecoveryRuntimeInfo } from '../core/UpdateRecoveryManager'
import type { BackupCreateOptions, BackupCreated, BackupInfo, BackupRestoreResult } from '../core/BackupManager'
import type { D5Input, D5Result } from '../skill/builtin/D5RecordingToSkill'
import type { D3Input, D3Result } from '../skill/builtin/D3RemoteCommand'
import type { D2PrimeInput, D2PrimeResult } from '../skill/builtin/D2PrimeScaffold'
import type { A5Input } from '../skill/builtin/A5ComputerUse'
import type { ComputerUseResult } from '../computeruse/ComputerUseHandler'
import type { FileFilter, OpenDialogOptions, OpenDialogReturnValue } from 'electron'
import type { SkillState, SkillLoader } from '../skill/SkillLoader'
import type { SkillHub, SkillHubEntry, SkillHubQuery, SkillHubIndex } from '../skill/SkillHub'
import type { ClawHubRegistryItem, ClawHubRegistryErrorCode } from '../skill/ClawHubRegistry'
import type { TrialResult } from '../learning/SkillTrial'
import type { TaskExpectation } from '../learning/TaskGrader'
import type { SkillVerdictInfo, SkillUtility } from '../learning/SkillEffectivenessTracker'
import type { ChatManager } from '../chat/ChatManager'
import type { McpConfigStore } from '../mcp/McpConfigStore'
import type {
  McpServerConfig, McpServerStatus, McpTool, McpInvokeResult,
  McpResource, McpResourceTemplate, McpPrompt, McpPromptResult,
  McpResourceReadResult, McpOperationResult,
} from '../mcp/types'
import type { ConversationSearchHit, ConversationSearchOptions } from '../chat/ConversationSearch'
import type { RecoverableRun, CheckpointSummary } from '../agent/RunCheckpointManager'
import type { BrowserActionResult, BrowserPanelRect } from '../browser/BrowserSession'
import type { BrowserSessionRouter } from '../browser/BrowserSessionRouter'

/** insight 域通道清单:键是语义名(代码内引用),值是 wire 上的 channel 字符串 */
export const insightChannels = {
  setPricing: 'insight:setPricing',
  getPricing: 'insight:getPricing',
  costToday: 'insight:cost:today',
  agentRuns: 'insight:agent-runs',
  agentRunsTrends: 'insight:agent-runs:trends',
  agentRunsAnomalies: 'insight:agent-runs:anomalies',
  agentRunsBreakdown: 'insight:agent-runs:breakdown',
  budgetForecast: 'insight:agent-runs:budget-forecast',
  routingEvidence: 'insight:agent-runs:routing-evidence',
  export: 'insight:export',
  attribution: 'insight:agent-runs:attribution',
  userProfile: 'insight:agent-runs:user-profile',
  alertsView: 'insight:alerts:view',
  alertsConfig: 'insight:alerts:config',
} as const

export type InsightChannelKey = keyof typeof insightChannels

/**
 * 请求/响应 schema(编译期契约)。
 * 口径:request/response 描述的是 IpcResponse 包裹层里的 payload,
 * 不含 {success, data|error} 信封;无请求体的通道用 never。
 */
export interface InsightChannelSchemas {
  setPricing: {
    request: { model: string; inputPer1kUsd: number; outputPer1kUsd: number }
    response: { model: string; inputPer1kUsd: number; outputPer1kUsd: number }
  }
  getPricing: {
    request: never
    response: unknown[]
  }
  costToday: {
    request: never
    response: {
      totalCostUsd: number
      totalTokens: number
      totalInputTokens: number
      totalOutputTokens: number
      byModel: Record<string, number>
      recent: unknown[]
      stub: boolean
    }
  }
  agentRuns: {
    request: { limit?: number }
    response: AgentRunMetricsReport
  }
  agentRunsTrends: {
    request: { days?: number }
    response: RunTrendsResult
  }
  agentRunsAnomalies: {
    request: { filter?: string; limit?: number }
    response: RunAnomaliesResult
  }
  agentRunsBreakdown: {
    request: { dimension?: string; days?: number; top?: number }
    response: RunBreakdownResult
  }
  budgetForecast: {
    request: { days?: number }
    response: BudgetForecastResult
  }
  routingEvidence: {
    request: { days?: number }
    response: RoutingEvidenceResult
  }
  export: {
    request: { format?: 'json' | 'csv'; days?: number }
    response: MetricsExportFile
  }
  attribution: {
    request: never
    response: FailureAttributionResult
  }
  userProfile: {
    request: never
    response: { stats: UserProfileStats; minRuns: number }
  }
  alertsView: {
    request: never
    response: TrendAlertsView
  }
  alertsConfig: {
    request: { ruleId?: string; enabled?: boolean; notificationsEnabled?: boolean; thresholds?: TrendAlertThresholds }
    response: TrendAlertsView
  }
}

/**
 * 编译期穷尽断言:schema 键集必须与通道键集完全一致(双向)。
 * 新增通道键而漏写 schema(或多写不存在的 schema)都过不了 tsc。
 */
type SchemaKeysMatchChannelKeys = [keyof InsightChannelSchemas] extends [InsightChannelKey]
  ? ([InsightChannelKey] extends [keyof InsightChannelSchemas] ? true : false)
  : false
const schemaKeysMatchChannelKeys: SchemaKeysMatchChannelKeys = true
void schemaKeysMatchChannelKeys


// =====================================================================
// learning 域(inc-121:第二个迁移域,沿用 insight 域模式)
// =====================================================================

/** learning 域通道清单:键是语义名(代码内引用),值是 wire 上的 channel 字符串 */
export const learningChannels = {
  recordAcceptance: 'learning:recordAcceptance',
  getAcceptance: 'learning:getAcceptance',
  getStats: 'learning:get-stats',
  reset: 'learning:reset',
  saveSkillProposal: 'learning:save-skill-proposal',
  getPendingProposal: 'learning:get-pending-proposal',
  clearPendingProposal: 'learning:clear-pending-proposal',
  reviseSkill: 'learning:revise-skill',
  skillHistory: 'learning:skill-history',
  rollbackSkill: 'learning:rollback-skill',
} as const

export type LearningChannelKey = keyof typeof learningChannels

/**
 * 请求/响应 schema(编译期契约),口径同 insight 域:描述 IpcResponse
 * 包裹层里的 payload,不含 {success, data|error} 信封。
 *   · 无请求体的通道用 never;无数据 payload 的通道用 void
 *     (如 reset 成功时只回 {success:true},没有 data)。
 *   · getAcceptance / skillHistory 的请求体是裸标量 skillId,
 *     与 handler 实参一致,不强行包对象。
 *   · 响应类型复用领域单一真源(SkillAcceptance / SkillProposal),
 *     不镜像渲染层 d.ts。
 */
export interface LearningChannelSchemas {
  recordAcceptance: {
    request: { conversationId: string; messageId: string; verdict: 'accepted' | 'rejected' | 'unknown'; reason?: string }
    response: void
  }
  getAcceptance: {
    request: string | undefined
    response: SkillAcceptance | SkillAcceptance[]
  }
  getStats: {
    request: never
    response: Record<string, number>
  }
  reset: {
    request: never
    response: void
  }
  saveSkillProposal: {
    request: SkillProposal
    response: { success: boolean; needsRestart: boolean }
  }
  getPendingProposal: {
    request: never
    response: SkillProposal | null
  }
  clearPendingProposal: {
    request: never
    response: void
  }
  reviseSkill: {
    request: { skillId: string; additions: string[]; note: string; source?: 'observation' | 'correction' }
    response: { revision?: number; historyId?: string } | undefined
  }
  skillHistory: {
    request: string
    response: Array<{ id: string; revision: number; at: number }>
  }
  rollbackSkill: {
    request: { skillId: string; historyId: string }
    response: { revision?: number } | undefined
  }
}

/** 编译期穷尽断言,口径同 insight 域:键集双向一致,tsc 兜底。 */
type LearningSchemaKeysMatchChannelKeys = [keyof LearningChannelSchemas] extends [LearningChannelKey]
  ? ([LearningChannelKey] extends [keyof LearningChannelSchemas] ? true : false)
  : false
const learningSchemaKeysMatchChannelKeys: LearningSchemaKeysMatchChannelKeys = true
void learningSchemaKeysMatchChannelKeys


// =====================================================================
// 小域批量迁移(inc-122:llm-config / routing / crash,沿用同一模式)
// =====================================================================

/** routing 域通道清单:IM 消息路由规则 CRUD */
export const routingChannels = {
  list: 'routing:list',
  add: 'routing:add',
  remove: 'routing:remove',
} as const

export type RoutingChannelKey = keyof typeof routingChannels

/**
 * 请求/响应 schema,口径同上。
 * remove 的请求体是裸标量规则 id,与 handler 实参一致。
 */
export interface RoutingChannelSchemas {
  list: {
    request: never
    response: RouteRule[]
  }
  add: {
    request: RouteRule
    response: void
  }
  remove: {
    request: string
    response: { removed: boolean }
  }
}

type RoutingSchemaKeysMatchChannelKeys = [keyof RoutingChannelSchemas] extends [RoutingChannelKey]
  ? ([RoutingChannelKey] extends [keyof RoutingChannelSchemas] ? true : false)
  : false
const routingSchemaKeysMatchChannelKeys: RoutingSchemaKeysMatchChannelKeys = true
void routingSchemaKeysMatchChannelKeys

/** crash 域通道清单:本地崩溃报告出口(inc-167 口径修正:clear 为全删报告文件,UI 删除前必须显式确认) */
export const crashChannels = {
  list: 'crash:list',
  get: 'crash:get',
  clear: 'crash:clear',
  count: 'crash:count',
} as const

export type CrashChannelKey = keyof typeof crashChannels

/**
 * 请求/响应 schema,口径同上。
 * list 的 data 是 handler 投影后的 {id, data} 视图(不含 path),
 * 如实描述投影形态而非 collector.list() 的完整返回。
 */
export interface CrashChannelSchemas {
  list: {
    request: never
    response: Array<{ id: string; data: CrashReportData }>
  }
  get: {
    request: string
    response: CrashReportData | null
  }
  clear: {
    request: never
    response: { cleared: number }
  }
  count: {
    request: never
    response: { count: number }
  }
}

type CrashSchemaKeysMatchChannelKeys = [keyof CrashChannelSchemas] extends [CrashChannelKey]
  ? ([CrashChannelKey] extends [keyof CrashChannelSchemas] ? true : false)
  : false
const crashSchemaKeysMatchChannelKeys: CrashSchemaKeysMatchChannelKeys = true
void crashSchemaKeysMatchChannelKeys


// =====================================================================
// gateway 域(inc-123:沿用既有模式迁移)
// =====================================================================

/** gateway 域通道清单:键是语义名(代码内引用),值是 wire 上的 channel 字符串 */
export const gatewayChannels = {
  start: 'gateway:start',
  stop: 'gateway:stop',
  restart: 'gateway:restart',
  status: 'gateway:status',
  authToken: 'gateway:auth-token',
  logs: 'gateway:logs',
  configGet: 'gateway:config:get',
  configSet: 'gateway:config:set',
} as const

export type GatewayChannelKey = keyof typeof gatewayChannels

/**
 * 请求/响应 schema,口径同既有域。
 * start 的请求体按 OpenClawGateway.start 的真实实参建模({port?, isRetry?});
 * handler 上的 any 注记是 IPC 层放宽,schema 记录的是领域层真契约。
 * config:get / config:set 如实建模为 Record<string, unknown>:
 * ConfigStore.get 返回 any、config:set 对任意字段做浅合并,领域无单一
 * 真源类型,不虚构形状,把放宽如实记录在案。
 * auth-token 的 token 只经 IPC 给渲染层,不进日志(见 gateway.ts 头注释)。
 */
export interface GatewayChannelSchemas {
  start: {
    request: { port?: number; isRetry?: boolean } | undefined
    response: GatewayStatus
  }
  stop: {
    request: never
    response: void
  }
  restart: {
    request: never
    response: GatewayStatus
  }
  status: {
    request: never
    response: GatewayStatus
  }
  authToken: {
    request: never
    response: { token: string }
  }
  logs: {
    request: never
    response: OpenClawAuditLogEntry[]
  }
  configGet: {
    request: never
    response: Record<string, unknown>
  }
  configSet: {
    request: Record<string, unknown>
    response: void
  }
}

type GatewaySchemaKeysMatchChannelKeys = [keyof GatewayChannelSchemas] extends [GatewayChannelKey]
  ? ([GatewayChannelKey] extends [keyof GatewayChannelSchemas] ? true : false)
  : false
const gatewaySchemaKeysMatchChannelKeys: GatewaySchemaKeysMatchChannelKeys = true
void gatewaySchemaKeysMatchChannelKeys


// =====================================================================
// nova 域(inc-124:启动握手 / 联网搜索 / 语音设置)
// =====================================================================

/** nova 域通道清单:键是语义名(代码内引用),值是 wire 上的 channel 字符串 */
export const novaChannels = {
  rendererReady: 'nova:renderer-ready',
  search: 'nova:search',
  searchGetSettings: 'nova:search:get-settings',
  searchSetSettings: 'nova:search:set-settings',
  voiceGetSettings: 'nova:voice:get-settings',
  voiceSetSettings: 'nova:voice:set-settings',
  audioCliDiagnose: 'nova:audio:cli:diagnose',
  audioCliStartup: 'nova:audio:cli:startup',
  audioCliHistory: 'nova:audio:cli:history',
  audioCliHistoryExport: 'nova:audio:cli:history:export',
  audioCliHistoryImport: 'nova:audio:cli:history:import',
} as const

export type NovaChannelKey = keyof typeof novaChannels

/**
 * 语音设置形状(字段级白名单,防 renderer 注入异常值)。
 * 单一真源:nova.ts 的 handler 与本 schema 共同消费;
 * 默认值兜底(enabled/autoRead=false,rate/pitch/volume=1.0)见 nova.ts
 * 首次访问时的 seed 逻辑。
 */
export interface NovaVoiceSettings {
  enabled: boolean
  autoRead: boolean
  rate: number
  pitch: number
  volume: number
}

/** 语音设置补丁(部分更新,handler 按字段级白名单合并) */
export type NovaVoiceSettingsPatch = Partial<NovaVoiceSettings>

/**
 * 请求/响应 schema,口径同既有域。
 * nova:boot-event 是 main→splash 的事件推送通道(ipcRenderer.on 订阅),
 * 不走 ipcMain.handle,不在本表范围(守卫按显式排除清单放行,见
 * ipc-channel-registry.test.ts 的 eventChannels)。
 */
export interface NovaChannelSchemas {
  rendererReady: {
    request: never
    response: void
  }
  search: {
    // wire 请求体 = SearchQuery 去掉 signal:AbortSignal 由 handler 内部
    // 构造(AbortController + 超时),不经 IPC 传输
    request: Omit<SearchQuery, 'signal'>
    response: SearchResult[]
  }
  searchGetSettings: {
    request: never
    response: { enabled: boolean }
  }
  searchSetSettings: {
    request: { enabled?: boolean }
    response: { enabled: boolean }
  }
  voiceGetSettings: {
    // ConfigStore.get 返回 any,但 handler 首次访问保证默认值 seed,
    // 且 set-settings 只按五字段白名单合并,领域形状即 NovaVoiceSettings
    request: never
    response: NovaVoiceSettings
  }
  voiceSetSettings: {
    request: NovaVoiceSettingsPatch
    response: NovaVoiceSettings
  }
  audioCliDiagnose: {
    request: never
    response: AudioCliDiagnostic
  }
  audioCliStartup: {
    request: never
    response: AudioCliDiagnostic
  }
  audioCliHistory: {
    request: never
    response: AudioCliDiagnosticHistoryEntry[]
  },
  audioCliHistoryExport: {
    request: { path: string }
    response: { path: string; entryCount: number }
  },
  audioCliHistoryImport: {
    request: { path: string }
    response: { imported: number; skipped: number }
  }
}

type NovaSchemaKeysMatchChannelKeys = [keyof NovaChannelSchemas] extends [NovaChannelKey]
  ? ([NovaChannelKey] extends [keyof NovaChannelSchemas] ? true : false)
  : false
const novaSchemaKeysMatchChannelKeys: NovaSchemaKeysMatchChannelKeys = true
void novaSchemaKeysMatchChannelKeys


// =====================================================================
// openclaw 域(inc-125:执行引擎,与 gateway 域的进程生命周期分属)
// =====================================================================

/** openclaw 域通道清单:键是语义名(代码内引用),值是 wire 上的 channel 字符串
 *  (inc-162 零消费者审计:移除 batch-execute/check-permission/get-audit-logs/health-check
 *  四个渲染端桥;execute 保留为 P0 安全 e2e 确定性入口,详见 preload/api/agentRuntime.ts 注释) */
export const openclawChannels = {
  execute: 'openclaw:execute',
} as const

export type OpenClawChannelKey = keyof typeof openclawChannels

/**
 * 请求/响应 schema,口径同既有域。请求/响应类型全部复用
 * electron/types/openclaw 的领域单一真源(execute 的 source='ui' 由
 * 入口硬编码派生、绝不从 request.params 读,见 openclaw.ts 注释,
 * 该口径不进 wire 契约)。
 */
export interface OpenClawChannelSchemas {
  execute: {
    request: OpenClawOperationRequest
    response: OpenClawOperationResult
  }
}

type OpenClawSchemaKeysMatchChannelKeys = [keyof OpenClawChannelSchemas] extends [OpenClawChannelKey]
  ? ([OpenClawChannelKey] extends [keyof OpenClawChannelSchemas] ? true : false)
  : false
const openclawSchemaKeysMatchChannelKeys: OpenClawSchemaKeysMatchChannelKeys = true
void openclawSchemaKeysMatchChannelKeys

// =====================================================================
// hermes 域(inc-125:记忆读写 / 快照审计回滚 / 嵌入后端配置)
// =====================================================================

/** hermes 域通道清单:键是语义名(代码内引用),值是 wire 上的 channel 字符串 */
export const hermesChannels = {
  getMemories: 'hermes:getMemories',
  saveCoreMemory: 'hermes:saveCoreMemory',
  listEdits: 'hermes:listEdits',
  rollbackEdit: 'hermes:rollbackEdit',
  embeddingGet: 'hermes:embedding:get',
  embeddingSet: 'hermes:embedding:set',
  embeddingDetect: 'hermes:embedding:detect',
  embeddingTest: 'hermes:embedding:test',
} as const

export type HermesChannelKey = keyof typeof hermesChannels

/**
 * 请求/响应 schema,口径同既有域。
 * 安全口径随 schema 固化:嵌入配置与 API Key 存独立 EmbeddingConfigStore
 * (safeStorage 加密),IPC 只回 getRedactedConfig() 的非敏感字段 +
 * apiKeyConfigured 标志,完整 EmbeddingConfig 永不出进程。
 * saveCoreMemory / listEdits / rollbackEdit / embeddingDetect 的请求体
 * 是裸标量(content / limit / editId / baseUrl),与 handler 实参一致;
 * rollbackEdit 的 handler 注记为 unknown 并在内部做 String+trim 校验,
 * schema 如实记录 unknown 而非谎称 string。
 */
export interface HermesChannelSchemas {
  getMemories: {
    request: never
    response: { coreMemory: string; experienceMemory: string; memories: MemoryItem[] }
  }
  saveCoreMemory: {
    request: string
    response: void
  }
  listEdits: {
    request: number | undefined
    response: MemoryEditSummary[]
  }
  rollbackEdit: {
    request: unknown
    response: MemoryRollbackResult
  }
  embeddingGet: {
    request: never
    response: {
      config: EmbeddingConfig & { apiKeyConfigured: boolean }
      model: EmbeddingModel
      // 伪向量 = 语义是假的,界面必须如实告知(realVectors 的口径见 hermes.ts)
      realVectors: boolean
    }
  }
  embeddingSet: {
    request: EmbeddingConfig
    response: { config: EmbeddingConfig & { apiKeyConfigured: boolean } }
  }
  embeddingDetect: {
    request: string | undefined
    response: OllamaEmbeddingModels
  }
  embeddingTest: {
    request: { provider?: 'ollama' | 'openai' | 'zhipu'; baseUrl?: string; apiKey?: string; modelName?: string } | undefined
    response: EmbeddingProbeResult
  }
}

type HermesSchemaKeysMatchChannelKeys = [keyof HermesChannelSchemas] extends [HermesChannelKey]
  ? ([HermesChannelKey] extends [keyof HermesChannelSchemas] ? true : false)
  : false
const hermesSchemaKeysMatchChannelKeys: HermesSchemaKeysMatchChannelKeys = true
void hermesSchemaKeysMatchChannelKeys


// =====================================================================
// 小域批量迁移第二批(inc-126:officeTemplate / execution / channel-config / git)
// =====================================================================

/** officeTemplate 域通道清单:用户 Office 模板目录(内置只读 + 用户可增删) */
export const officeTemplateChannels = {
  list: 'officeTemplate:list',
  refresh: 'officeTemplate:refresh',
  preview: 'officeTemplate:preview',
  remove: 'officeTemplate:remove',
  importMaster: 'officeTemplate:import-master',
} as const

export type OfficeTemplateChannelKey = keyof typeof officeTemplateChannels

/**
 * 请求/响应 schema,口径同既有域。响应复用领域单一真源
 * (OfficeTemplateCatalogView / OfficeTemplateCatalogEntry / OfficeRenderTheme)。
 * preview 的内置分支返回 OfficeTheme(id 为字面量联合)、用户分支返回
 * OfficeRenderTheme(id: string),结构上前者兼容后者,故取 OfficeRenderTheme。
 * remove 的 id 必须匹配文件名模式(无路径穿越面)、内置模板拒绝删除,
 * 校验在目录服务里 fail-closed 完成(见 officeTemplate.ts 头注释)。
 * import-master 只接受本地路径(渲染层先经 dialog:openFile 选文件)。
 */
export interface OfficeTemplateChannelSchemas {
  list: {
    request: never
    response: OfficeTemplateCatalogView
  }
  refresh: {
    request: never
    response: OfficeTemplateCatalogView
  }
  preview: {
    request: string
    response: OfficeRenderTheme
  }
  remove: {
    request: string
    response: OfficeTemplateCatalogView
  }
  importMaster: {
    // handler 注记 unknown 并内部 String+兜底,如实记录
    request: unknown
    response: { entry: OfficeTemplateCatalogEntry; view: OfficeTemplateCatalogView }
  }
}

type OfficeTemplateSchemaKeysMatchChannelKeys = [keyof OfficeTemplateChannelSchemas] extends [OfficeTemplateChannelKey]
  ? ([OfficeTemplateChannelKey] extends [keyof OfficeTemplateChannelSchemas] ? true : false)
  : false
const officeTemplateSchemaKeysMatchChannelKeys: OfficeTemplateSchemaKeysMatchChannelKeys = true
void officeTemplateSchemaKeysMatchChannelKeys

/** execution 域通道清单:执行模式两档(safe/craft),落 ConfigStore 重启保持 */
export const executionChannels = {
  modeGet: 'execution:mode:get',
  modeSet: 'execution:mode:set',
} as const

export type ExecutionChannelKey = keyof typeof executionChannels

/**
 * 请求/响应 schema,口径同既有域。
 * mode:get 响应为 ExecutionMode 枚举单一真源(历史 'plan' 归一到 'craft',
 * 非法值回落 'craft',与 ChatManager.getExecutionMode 单一真源)。
 * mode:set 的请求体是裸标量字符串:handler 接受 string、只放行两档与
 * 历史 'plan'、其它非法值拒绝写入 —— schema 如实记录 string 而非枚举。
 */
export interface ExecutionChannelSchemas {
  modeGet: {
    request: never
    response: ExecutionMode
  }
  modeSet: {
    request: string
    response: void
  }
}

type ExecutionSchemaKeysMatchChannelKeys = [keyof ExecutionChannelSchemas] extends [ExecutionChannelKey]
  ? ([ExecutionChannelKey] extends [keyof ExecutionChannelSchemas] ? true : false)
  : false
const executionSchemaKeysMatchChannelKeys: ExecutionSchemaKeysMatchChannelKeys = true
void executionSchemaKeysMatchChannelKeys

/** channel-config 域通道清单:IM 平台凭据与参数配置面(运行面在 channel:* 域) */
export const channelConfigChannels = {
  get: 'channel-config:get',
  save: 'channel-config:save',
  delete: 'channel-config:delete',
  test: 'channel-config:test',
} as const

export type ChannelConfigChannelKey = keyof typeof channelConfigChannels

/**
 * 请求/响应 schema,口径同既有域。
 * get 的响应是 IMConfig[](配置面回读视图,含平台凭据字段 —— 设置界面
 * 依赖它显示/编辑既有凭据;test 不回显凭据原文的口径见 channel-config.ts)。
 * save/test 的 config 按 IMConfigStore.set 的领域真契约建模为
 * Partial<IMConfig>(handler 的 any 注记是 IPC 层放宽);platform 在 wire 上
 * 是任意字符串(handler 注记 string 并内部 cast),非法平台由
 * createChannelByKind/存储层失败关闭。
 * test 的 data payload 是 {message}(顶层 message/error 是 UI 兼容字段,
 * 不在 payload 口径内)。
 */
export interface ChannelConfigChannelSchemas {
  get: {
    request: never
    response: IMConfig[]
  }
  save: {
    request: { platform: string; config: Partial<IMConfig> }
    response: void
  }
  delete: {
    request: { platform: string }
    response: { removed: boolean }
  }
  test: {
    request: { platform: string; config: Partial<IMConfig> }
    response: { message: string }
  }
}

type ChannelConfigSchemaKeysMatchChannelKeys = [keyof ChannelConfigChannelSchemas] extends [ChannelConfigChannelKey]
  ? ([ChannelConfigChannelKey] extends [keyof ChannelConfigChannelSchemas] ? true : false)
  : false
const channelConfigSchemaKeysMatchChannelKeys: ChannelConfigSchemaKeysMatchChannelKeys = true
void channelConfigSchemaKeysMatchChannelKeys

/** git 域通道清单:私有 HTTPS Git 凭据(加密存储,读取只回脱敏视图) */
export const gitChannels = {
  list: 'git:credentials:list',
  status: 'git:credentials:status',
  save: 'git:credentials:save',
  remove: 'git:credentials:remove',
} as const

export type GitChannelKey = keyof typeof gitChannels

/**
 * 请求/响应 schema,口径同既有域。
 * 安全口径随 schema 固化:凭据原文只在用户创建/轮换时跨渲染层边界,
 * 读取只回 GitCredentialView 脱敏视图;加密存储是主进程 Git remote
 * 执行器消费的唯一真源(见 git.ts 头注释)。
 * remove 成功时 data 为 {removed: true},不存在时走 success:false 分支。
 */
export interface GitChannelSchemas {
  list: {
    request: never
    response: GitCredentialView[]
  }
  status: {
    request: never
    response: {
      encryptionAvailable: boolean
      count: number
      maxCredentials: number
      persistence: PersistenceHealth | null
    }
  }
  save: {
    request: GitCredentialInput
    response: GitCredentialView
  }
  remove: {
    request: string
    response: { removed: boolean }
  }
}

type GitSchemaKeysMatchChannelKeys = [keyof GitChannelSchemas] extends [GitChannelKey]
  ? ([GitChannelKey] extends [keyof GitChannelSchemas] ? true : false)
  : false
const gitSchemaKeysMatchChannelKeys: GitSchemaKeysMatchChannelKeys = true
void gitSchemaKeysMatchChannelKeys

/** plugin 域通道清单:插件 SDK 管理(列表/详情/启用/停用/重扫/zip 安装) */
export const pluginChannels = {
  list: 'plugin:list',
  get: 'plugin:get',
  enable: 'plugin:enable',
  disable: 'plugin:disable',
  refresh: 'plugin:refresh',
  install: 'plugin:install',
} as const

export type PluginChannelKey = keyof typeof pluginChannels

/**
 * LlmAgentBrain.syncPluginTools 的返回形状({added, skipped},领域层为内联类型,
 * 无可上收的具名单一真源,此处如实描述);handler 本地包装把同步异常转为
 * null —— 工具同步失败非致命,插件启停状态仍正常落盘。
 */
export interface PluginToolSyncView {
  added: string[]
  skipped: string[]
}

/**
 * 请求/响应 schema,口径同既有域。
 * data 载荷为 handler 实际组装:enable/refresh 带 sync(null = 同步失败,非致命),
 * disable 带 removed(按命名空间前缀从 agent 工具表移除的工具条数);
 * get 不存在 / install 失败走 success:false 分支,无 data 跨界;
 * install 响应只取 PluginInstallOutcome ok 分支的 pluginId/dir,
 * plugins 为 refresh 收编后的全量列表(安装 ≠ 启用,启用仍由用户显式动作)。
 */
export interface PluginChannelSchemas {
  list: {
    request: never
    response: PluginRecord[]
  }
  get: {
    request: string
    response: PluginRecord
  }
  enable: {
    request: string
    response: { plugin: PluginRecord; sync: PluginToolSyncView | null }
  }
  disable: {
    request: string
    response: { plugin: PluginRecord; removed: number }
  }
  refresh: {
    request: never
    response: { plugins: PluginRecord[]; sync: PluginToolSyncView | null }
  }
  install: {
    request: string
    response: { pluginId: string; dir: string; plugins: PluginRecord[] }
  }
}

type PluginSchemaKeysMatchChannelKeys = [keyof PluginChannelSchemas] extends [PluginChannelKey]
  ? ([PluginChannelKey] extends [keyof PluginChannelSchemas] ? true : false)
  : false
const pluginSchemaKeysMatchChannelKeys: PluginSchemaKeysMatchChannelKeys = true
void pluginSchemaKeysMatchChannelKeys

/** hooks 域通道清单:用户级生命周期 hooks(inc-413,G3 生态三件套之 hooks 最小先行) */
export const hookChannels = {
  list: 'hooks:list',
  setEnabled: 'hooks:setEnabled',
  add: 'hooks:add',
  update: 'hooks:update',
  remove: 'hooks:remove',
  test: 'hooks:test',
} as const

export type HookChannelKey = keyof typeof hookChannels

/**
 * hooks:add / update 请求载荷即领域输入形状(校验在 HookConfigStore.fail-closed,
 * 非法输入走 success:false 分支,无 data 跨界); list/setEnabled/add/update/remove
 * 统一回 HookSnapshot; test 回单条运行结果(合成载荷,不落工具链)。
 */
export interface HookChannelSchemas {
  list: {
    request: never
    response: HookSnapshot
  }
  setEnabled: {
    request: { enabled: boolean }
    response: HookSnapshot
  }
  add: {
    request: HookRuleInput
    response: HookSnapshot
  }
  update: {
    request: { id: string; patch: HookRuleInput }
    response: HookSnapshot
  }
  remove: {
    request: { id: string }
    response: HookSnapshot
  }
  test: {
    request: { id: string }
    response: { outcome: HookOutcome }
  }
}

type HookSchemaKeysMatchChannelKeys = [keyof HookChannelSchemas] extends [HookChannelKey]
  ? ([HookChannelKey] extends [keyof HookChannelSchemas] ? true : false)
  : false
const hookSchemaKeysMatchChannelKeys: HookSchemaKeysMatchChannelKeys = true
void hookSchemaKeysMatchChannelKeys

/** MCP 暴露域通道清单:inc-416,G3 生态三件套之 MCP server 暴露开关(默认关闭) */
export const mcpExposureChannels = {
  status: 'mcpExposure:status',
  setEnabled: 'mcpExposure:setEnabled',
} as const

export type McpExposureChannelKey = keyof typeof mcpExposureChannels

/**
 * status 回开关快照 + 桥脚本路径 + 网关端口(面板拼接入片段用);
 * setEnabled 请求 {enabled:boolean}(fail-closed:非 boolean 回 success:false);
 * 开关唯一真源 = ConfigStore 'mcpExposure',桥经网关 /health 读同一值。
 */
export interface McpExposureSnapshot {
  enabled: boolean
  updatedAt: number | null
}
export interface McpExposureChannelSchemas {
  status: { request: never; response: McpExposureSnapshot & { scriptPath: string | null; gatewayPort: number } }
  setEnabled: { request: { enabled: boolean }; response: McpExposureSnapshot }
}

type McpExposureSchemaKeysMatchChannelKeys = [keyof McpExposureChannelSchemas] extends [McpExposureChannelKey]
  ? ([McpExposureChannelKey] extends [keyof McpExposureChannelSchemas] ? true : false)
  : false
const mcpExposureSchemaKeysMatchChannelKeys: McpExposureSchemaKeysMatchChannelKeys = true
void mcpExposureSchemaKeysMatchChannelKeys

/** schedule 域通道清单:定时任务 CRUD + 历史(应用内 Cron,inc-91 时区支持) */
export const scheduleChannels = {
  list: 'schedule:list',
  add: 'schedule:add',
  update: 'schedule:update',
  remove: 'schedule:remove',
  setEnabled: 'schedule:setEnabled',
  history: 'schedule:history',
  // 【inc-429】通知意图环形缓冲读取(e2e 探针 + 渲染端角标/横幅/浮面同源)
  notificationsList: 'schedule:notifications:list',
} as const

export type ScheduleChannelKey = keyof typeof scheduleChannels

/**
 * schedule:add / update 请求载荷(前端契约;handler 的 any 注记是 IPC 层放宽)。
 * 按 handler 实际读取的字段如实建模: cron/retryCount 是前端命名,handler 内
 * 归一为 ScheduleTaskManager 后端形状(scheduleValue/maxRetries);scheduleValue
 * 与 cron 二选一,cron 优先;timezone 非字符串/空串归一为系统本地;
 * 定时规则有效性与 once 时间晚于当前由 createTask/updateTask fail-closed 校验。
 */
export interface ScheduleTaskPayload {
  name: string
  description?: string
  instruction: string
  scheduleType: ScheduleTask['scheduleType']
  cron?: string
  scheduleValue?: string
  timezone?: string
  enabled?: boolean
  retryCount?: number
  /** 【inc-429】有效期(缺省 = never 永久);渲染端创建/编辑对话框提交。 */
  expires?: ScheduleTask['expires']
}

export interface ScheduleUpdatePayload extends ScheduleTaskPayload {
  id: string
}

/**
 * schedule:history 响应视图:handler 对 TaskExecutionHistory 的投影
 * (executedAt 本地化字符串、duration 带 ms 后缀字符串、缺失值以 '-' 占位),
 * 不是领域完整记录。
 */
export interface ScheduleHistoryView {
  executedAt: string
  status: TaskExecutionHistory['status']
  duration: string
  errorMessage: string
}

/**
 * 请求/响应 schema,口径同既有域。
 * add 响应为 createTask 校验通过后创建的 ScheduleTask;update 的 data 为
 * updateTask 返回值(任务不存在时为 null,此时 success:false);
 * remove/setEnabled 成功响应无 data 字段,按口径建模为 void;
 * history 请求为裸可选 taskId(省略即全量历史)。
 * 【inc-429】notificationsList 无请求参数,响应为最近发射意图的副本(新→旧,上限 50)。
 */
export interface ScheduleChannelSchemas {
  list: {
    request: never
    response: ScheduleTask[]
  }
  add: {
    request: ScheduleTaskPayload
    response: ScheduleTask
  }
  update: {
    request: ScheduleUpdatePayload
    response: ScheduleTask | null
  }
  remove: {
    request: string
    response: void
  }
  setEnabled: {
    request: { id: string; enabled: boolean }
    response: void
  }
  history: {
    request: string | undefined
    response: ScheduleHistoryView[]
  }
  notificationsList: {
    request: never
    response: ScheduleNotificationIntent[]
  }
}

type ScheduleSchemaKeysMatchChannelKeys = [keyof ScheduleChannelSchemas] extends [ScheduleChannelKey]
  ? ([ScheduleChannelKey] extends [keyof ScheduleChannelSchemas] ? true : false)
  : false
const scheduleSchemaKeysMatchChannelKeys: ScheduleSchemaKeysMatchChannelKeys = true
void scheduleSchemaKeysMatchChannelKeys

/** channel-webhook 域通道清单:IM 公网回调中继入口配置(密钥 secret 不出主进程) */
export const channelWebhookChannels = {
  get: 'channel-webhook:get',
  saveSettings: 'channel-webhook:save-settings',
  setChannel: 'channel-webhook:set-channel',
  rotateKey: 'channel-webhook:rotate-key',
  revokeKey: 'channel-webhook:revoke-key',
  status: 'channel-webhook:status',
} as const

export type ChannelWebhookChannelKey = keyof typeof channelWebhookChannels

/** get/status 共用的 {config,status} 组装(两通道返回同形) */
export interface ChannelWebhookStateView {
  config: IMWebhookIngressView
  status: IMWebhookServerStatus
}

/**
 * 请求/响应 schema,口径同既有域。
 * 安全口径随 schema 固化:get/status/save-settings 只回 IMWebhookIngressView
 * 脱敏视图(签名密钥只有 IMWebhookSigningKeyView 脱敏形状,secret 永不出主进程);
 * 唯一例外是 rotate-key —— 新生成的 secret 需一次性展示给用户去配置厂商回调,
 * 属产品显式动作,注释钉在 handler。channelKind 请求字段是 wire 上的字符串,
 * 领域层 channelKind()/ALLOWED_CHANNEL_KINDS 校验失败关闭(非法值抛错,
 * 不静默忽略);save-settings 请求复用 IMWebhookServerSettings 领域单一真源
 * (与 handler 内联注记逐字段一致)。
 */
export interface ChannelWebhookChannelSchemas {
  get: {
    request: never
    response: ChannelWebhookStateView
  }
  saveSettings: {
    request: IMWebhookServerSettings
    response: IMWebhookIngressView
  }
  setChannel: {
    request: { channelKind: string; enabled: boolean }
    response: void
  }
  rotateKey: {
    request: { channelKind: string; overlapMs?: number }
    response: RotatedIMWebhookKey
  }
  revokeKey: {
    request: { channelKind: string; keyId: string }
    response: { revoked: boolean }
  }
  status: {
    request: never
    response: ChannelWebhookStateView
  }
}

type ChannelWebhookSchemaKeysMatchChannelKeys = [keyof ChannelWebhookChannelSchemas] extends [ChannelWebhookChannelKey]
  ? ([ChannelWebhookChannelKey] extends [keyof ChannelWebhookChannelSchemas] ? true : false)
  : false
const channelWebhookSchemaKeysMatchChannelKeys: ChannelWebhookSchemaKeysMatchChannelKeys = true
void channelWebhookSchemaKeysMatchChannelKeys

/**
 * model 域通道清单:模型评分与用量统计(只读统计 + 打分)。
 * 与 models 域(模型配置管理,inc-128 已迁移)的 wire 名只差一个 s 字符,职责完全不同,
 * 千万别合并(见 ipc/model-usage.ts 文件头注释)。
 */
export const modelChannels = {
  rate: 'model:rate',
  listRatings: 'model:list-ratings',
  getStats: 'model:get-stats',
  usageRecord: 'model:usage-record',
  usageTop: 'model:usage-top',
  usageTotal: 'model:usage-total',
} as const

export type ModelChannelKey = keyof typeof modelChannels

/**
 * 请求/响应 schema,口径同既有域。
 * rate 请求按 ModelRatingManager.rate 实参建模(handler 的 any 注记是 IPC 层
 * 放宽,mgr.rate 校验 score 1-5 与 modelId/provider 必填,失败抛错);
 * usage-record 成功响应无 data 字段,按口径建模为 void;usage-total 响应与
 * ModelUsageTracker.getTotal() 返回一致(领域层无具名类型,内联如实描述)。
 */
export interface ModelChannelSchemas {
  rate: {
    request: {
      modelId: string
      provider: string
      userId: string
      userName: string
      score: number
      review: string
    }
    response: ModelRating
  }
  listRatings: {
    request: { modelId?: string }
    response: ModelRating[]
  }
  getStats: {
    request: never
    response: ModelStats[]
  }
  usageRecord: {
    request: { modelId: string; provider: string; tokens: number; cost: number }
    response: void
  }
  usageTop: {
    request: { n?: number; sortBy?: 'tokens' | 'cost' | 'calls' }
    response: UsageTopRow[]
  }
  usageTotal: {
    request: never
    response: { totalTokens: number; totalCost: number; totalCalls: number; modelCount: number }
  }
}

type ModelSchemaKeysMatchChannelKeys = [keyof ModelChannelSchemas] extends [ModelChannelKey]
  ? ([ModelChannelKey] extends [keyof ModelChannelSchemas] ? true : false)
  : false
const modelSchemaKeysMatchChannelKeys: ModelSchemaKeysMatchChannelKeys = true
void modelSchemaKeysMatchChannelKeys

/**
 * models 域通道清单:模型与 Provider 配置管理(增删改查、连通性测试、Ollama 同步)。
 * 与 model 域(评分与用量,inc-127 已迁移)的 wire 名只差一个 s 字符,职责完全不同,
 * 千万别合并(见 ipc/models.ts 文件头注释)。
 */
export const modelsChannels = {
  list: 'models:list',
  get: 'models:get',
  add: 'models:add',
  update: 'models:update',
  delete: 'models:delete',
  toggle: 'models:toggle',
  test: 'models:test',
  syncOllama: 'models:syncOllama',
  fetch: 'models:fetch',
  getTemplates: 'models:getTemplates',
} as const

export type ModelsChannelKey = keyof typeof modelsChannels

/**
 * models:add 请求:与 ModelManager.addProvider 实参形状一致(领域层为内联类型,
 * 无可上收的具名单一真源,此处如实描述);handler 的 any 注记是 IPC 层放宽,
 * 缺省字段由 addProvider 补默认(baseUrl/apiKey 空串、timeout 60000、maxRetries 3)。
 */
export interface ModelProviderAddRequest {
  name: string
  type: ProviderConfig['type']
  enabled: boolean
  baseUrl?: string
  apiKey?: string
  organization?: string
  deploymentName?: string
  apiVersion?: string
  models?: ModelInfo[]
  defaultModel?: string
  timeout?: number
  maxRetries?: number
}

/**
 * 请求/响应 schema,口径同既有域。
 * 多实参通道(update/toggle/test)的请求按位置参数元组建模,与 invoke 的多个实参一致。
 * get 的 data 为 getProvider 原样返回(可能 undefined);update 的 data 为
 * updateProvider 原样返回(任务不存在为 null 时 handler 不加 success:false 分支,
 * 如实记录)。fetch 是本域唯一把领域结果直接返回的通道(handler 不包 data),
 * 响应即 fetchModels 的完整信封 {success, models, error?}。
 */
export interface ModelsChannelSchemas {
  list: {
    request: never
    response: ProviderConfig[]
  }
  get: {
    request: string
    response: ProviderConfig | undefined
  }
  add: {
    request: ModelProviderAddRequest
    response: ProviderConfig
  }
  update: {
    request: [id: string, updates: Partial<ProviderConfig>]
    response: ProviderConfig | null
  }
  delete: {
    request: string
    response: boolean
  }
  toggle: {
    request: [id: string, enabled: boolean]
    response: boolean
  }
  test: {
    request: [providerId: string, modelId?: string]
    response: ModelTestResult
  }
  syncOllama: {
    request: string
    response: ModelInfo[]
  }
  fetch: {
    request: string
    response: { success: boolean; models: ModelInfo[]; error?: string }
  }
  getTemplates: {
    request: never
    response: Array<{ name: string; type: string; defaultConfig: Partial<ProviderConfig> }>
  }
}

type ModelsSchemaKeysMatchChannelKeys = [keyof ModelsChannelSchemas] extends [ModelsChannelKey]
  ? ([ModelsChannelKey] extends [keyof ModelsChannelSchemas] ? true : false)
  : false
const modelsSchemaKeysMatchChannelKeys: ModelsSchemaKeysMatchChannelKeys = true
void modelsSchemaKeysMatchChannelKeys

/** window 域通道清单:主窗口 / 迷你窗 / 托盘窗口管理。 */
export const windowChannels = {
  minimize: 'window:minimize',
  maximize: 'window:maximize',
  close: 'window:close',
  isMaximized: 'window:isMaximized',
  setAlwaysOnTop: 'window:setAlwaysOnTop',
  isAlwaysOnTop: 'window:isAlwaysOnTop',
  setEdgeHide: 'window:setEdgeHide',
  isEdgeHide: 'window:isEdgeHide',
  showMini: 'window:showMini',
  hideToTray: 'window:hideToTray',
} as const

export type WindowChannelKey = keyof typeof windowChannels

/**
 * 请求/响应 schema,口径同既有域。
 * 动作类通道成功响应无 data 字段,按口径建模为 void;查询类(is*)响应为裸布尔。
 * 两处如实注记:window:maximize 的 wire 名为 maximize,实际行为调用
 * WindowManager.toggleMaximize(切换);三个查询类通道的失败路径降级返回裸 false
 * (窗口状态读取失败不阻塞 UI;inc-166 handler 与 schema 对齐,旧版 { success, data } 信封口径作废)。
 * 事件通道 window:onMaximizeChange 按 :on* 约定自动排除,不在本清单。
 */
export interface WindowChannelSchemas {
  minimize: {
    request: never
    response: void
  }
  maximize: {
    request: never
    response: void
  }
  close: {
    request: never
    response: void
  }
  isMaximized: {
    request: never
    response: boolean
  }
  setAlwaysOnTop: {
    request: boolean
    response: void
  }
  isAlwaysOnTop: {
    request: never
    response: boolean
  }
  setEdgeHide: {
    request: boolean
    response: void
  }
  isEdgeHide: {
    request: never
    response: boolean
  }
  showMini: {
    request: never
    response: void
  }
  hideToTray: {
    request: never
    response: void
  }
}

type WindowSchemaKeysMatchChannelKeys = [keyof WindowChannelSchemas] extends [WindowChannelKey]
  ? ([WindowChannelKey] extends [keyof WindowChannelSchemas] ? true : false)
  : false
const windowSchemaKeysMatchChannelKeys: WindowSchemaKeysMatchChannelKeys = true
void windowSchemaKeysMatchChannelKeys

/** file 域通道清单:文件解析、产物打开与 IM 文件上传。 */
export const fileChannels = {
  parse: 'file:parse',
  parseBatch: 'file:parseBatch',
  readClipboardImage: 'file:readClipboardImage',
  getInfo: 'file:getInfo',
  getAllowedExtensions: 'file:getAllowedExtensions',
  open: 'file:open',
  showInFolder: 'file:showInFolder',
  uploadToIm: 'file:upload-to-im',
  listSupportedPlatforms: 'file:list-supported-platforms',
  extractOffice: 'file:extract-office',
} as const

export type FileChannelKey = keyof typeof fileChannels

/**
 * file:parse 响应信封:handler 把 ParseResult.file 摊平进 data 字段、guidance
 * 在顶层透出,非领域原形也非标准 data-only 包装,如实按完整 wire 信封描述。
 */
export interface FileParseResponse {
  success: boolean
  data?: FileInfo
  error?: string
  guidance?: string
}

/**
 * 请求/响应 schema,口径同既有域(响应 = data 载荷;例外是 parse 的完整信封)。
 * open / showInFolder 走 resolveArtifact:realpath 解析 + 产物目录白名单
 * (userData/workspace、userData/sandbox、downloads)+ 文件类型校验,白名单外
 * 失败关闭,data 为解析后的真实路径;upload-to-im 的 platform 是 wire 字符串,
 * handler cast 透传、领域层 PLATFORM_LIMITS 检查失败关闭(UploadArgs 的
 * apiBaseUrl/onProgress 不经 IPC 边界,handler 不读取)。
 *
 * extract-office(inc-165):office 附件内容提取—.xlsx/.docx 经 base64 wire 送主进程
 * (项目二进制 over IPC 既有约定,同 readClipboardImage),主进程零 fs 访问、零路径面,
 * 只解析送来的字节;officeContent 多层预算(压缩尺寸/条目数/声明解压大小/提取文本)失败关闭。
 */
export interface FileChannelSchemas {
  parse: {
    request: string
    response: FileParseResponse
  }
  parseBatch: {
    request: string[]
    response: ParseResult[]
  }
  readClipboardImage: {
    request: never
    response: { base64?: string }
  }
  getInfo: {
    request: string
    response: FileInfo | undefined
  }
  getAllowedExtensions: {
    request: never
    response: string[]
  }
  open: {
    request: string
    response: { path: string }
  }
  showInFolder: {
    request: string
    response: { path: string }
  }
  uploadToIm: {
    request: {
      platform: string
      filePath: string
      channelId: string
      targetUserId: string
      accessToken?: string
    }
    response: UploadResult
  }
  listSupportedPlatforms: {
    request: never
    response: SupportedUploadPlatform[]
  }
  extractOffice: {
    request: { ext: string; base64: string }
    response: { text: string } | undefined
  }
}

type FileSchemaKeysMatchChannelKeys = [keyof FileChannelSchemas] extends [FileChannelKey]
  ? ([FileChannelKey] extends [keyof FileChannelSchemas] ? true : false)
  : false
const fileSchemaKeysMatchChannelKeys: FileSchemaKeysMatchChannelKeys = true
void fileSchemaKeysMatchChannelKeys

/**
 * permissions 域通道清单:权限集 CRUD(模板、规则、激活态)。
 * 与 permission 域(单数,IM 通道用户授权 grant/revoke,在 channel.ts、inc-130 已迁移)
 * 是两套完全不同的东西(见 ipc/permissions.ts 文件头注释)。
 */
export const permissionsChannels = {
  list: 'permissions:list',
  get: 'permissions:get',
  active: 'permissions:active',
  setActive: 'permissions:setActive',
  create: 'permissions:create',
  update: 'permissions:update',
  updateRule: 'permissions:updateRule',
  delete: 'permissions:delete',
  duplicate: 'permissions:duplicate',
  check: 'permissions:check',
  reset: 'permissions:reset',
} as const

export type PermissionsChannelKey = keyof typeof permissionsChannels

/**
 * permissions:create 请求:与 PermissionManager.createPermissionSet 实参形状一致
 * (领域层为内联类型);handler 的 any 注记是 IPC 层放宽。
 */
export interface PermissionSetCreateRequest {
  name: string
  template: PermissionTemplate
  description: string
  rules?: PermissionRule[]
}

/**
 * 请求/响应 schema,口径同既有域。
 * 多实参通道(update/updateRule/duplicate)的请求按位置参数元组建模;update 的
 * updates 类型为 updatePermissionSet 实参(Partial<Omit<PermissionSet,'id'|'createdAt'>>),
 * handler 的 any 注记是 IPC 层放宽。get/active 的 data 为领域原样返回(可能
 * undefined)。check 的请求为 PermissionCheckRequest(handler 只传一个实参,
 * checkPermission 的可选第二实参 permissionSetId 不经边界)。reset 是危险操作:
 * 强制重置为 unrestricted(UI 显式动作),失败时 success:false 失败关闭,
 * handler 保持原行为不加新校验。
 */
export interface PermissionsChannelSchemas {
  list: {
    request: never
    response: PermissionSet[]
  }
  get: {
    request: string
    response: PermissionSet | undefined
  }
  active: {
    request: never
    response: PermissionSet | undefined
  }
  setActive: {
    request: string
    response: boolean
  }
  create: {
    request: PermissionSetCreateRequest
    response: PermissionSet
  }
  update: {
    request: [id: string, updates: Partial<Omit<PermissionSet, 'id' | 'createdAt'>>]
    response: PermissionSet | null
  }
  updateRule: {
    request: [setId: string, ruleId: string, updates: Partial<PermissionRule>]
    response: PermissionRule | null
  }
  delete: {
    request: string
    response: boolean
  }
  duplicate: {
    request: [id: string, newName: string]
    response: PermissionSet | null
  }
  check: {
    request: PermissionCheckRequest
    response: PermissionCheckResult
  }
  reset: {
    request: never
    response: void
  }
}

type PermissionsSchemaKeysMatchChannelKeys = [keyof PermissionsChannelSchemas] extends [PermissionsChannelKey]
  ? ([PermissionsChannelKey] extends [keyof PermissionsChannelSchemas] ? true : false)
  : false
const permissionsSchemaKeysMatchChannelKeys: PermissionsSchemaKeysMatchChannelKeys = true
void permissionsSchemaKeysMatchChannelKeys

/** app 域通道清单:应用版本、运行时信息、启动/更新恢复动作与开机自启(inc-169) */
export const appChannels = {
  version: 'app:version',
  runtimeInfo: 'app:runtime-info',
  recoveryRestartNormal: 'app:recovery:restart-normal',
  recoveryRollbackUpdate: 'app:recovery:rollback-update',
  recoveryRequestSafeMode: 'app:recovery:request-safe-mode',
  recoveryCancelSafeMode: 'app:recovery:cancel-safe-mode',
  // inc-169: 设置页「开机自启」开关接线(OS 登录项为真源;此前为纯装饰开关,零消费者)
  isAutoLaunch: 'app:isAutoLaunch',
  setAutoLaunch: 'app:setAutoLaunch',
} as const

export type AppChannelKey = keyof typeof appChannels

/**
 * app:runtime-info 的 data:handler 现场拼装的复合视图 ——
 * StartupRecoveryLedger.getRuntimeInfo() 展开(无活动实例时为同形默认值),
 * 加 UpdateRecoveryManager.getRuntimeInfo() 与六个持久化配置库的健康状态。
 */
export type AppRuntimeInfoView = StartupRecoveryRuntimeInfo & {
  updateRecovery: UpdateRecoveryRuntimeInfo
  persistence: {
    config: PersistenceHealth
    permissions: PersistenceHealth
    chat: PersistenceHealth
    llm: PersistenceHealth
    im: PersistenceHealth
    mcp: PersistenceHealth
  }
}

/**
 * 请求/响应 schema,口径同既有域(响应 = data 载荷)。
 * version 的 data 是 app.getVersion();handler 异常时降级返回 '1.0.0'
 * 且仍 success:true(如实记录:渲染层无法区分降级值)。
 * recoveryRestartNormal 有 relaunch/exit 副作用,响应无载荷;
 * recoveryRequestSafeMode 有 relaunch/exit 副作用(一次性请求落盘后重启),响应无载荷;
 * recoveryCancelSafeMode 无 relaunch/exit 副作用,响应 data 为诚实返回(canceled);
 * recoveryRollbackUpdate 成功时 data 只透出 targetVersion(launchRollback
 * 还返回 executablePath,handler 不透出),失败时 enterSafeMode 兜底
 * + success:false(无 data)。
 */
export interface AppChannelSchemas {
  version: {
    request: never
    response: string
  }
  runtimeInfo: {
    request: never
    response: AppRuntimeInfoView
  }
  recoveryRestartNormal: {
    request: never
    response: void
  }
  recoveryRollbackUpdate: {
    request: never
    response: { targetVersion: string }
  }
  // inc-352: 用户主动安全模式请求 —— 一次性请求落盘, 下次启动 beginBoot 消费; relaunch/exit 副作用, 响应无载荷
  recoveryRequestSafeMode: {
    request: never
    response: void
  },
  // inc-372: 安全模式请求取消面 —— 取消待处理的一次性请求; 无 relaunch 副作用,
  // 响应 data 为诚实返回(canceled: 是否有待取消请求)
  recoveryCancelSafeMode: {
    request: never
    response: { canceled: boolean }
  }
  // inc-169: 开机自启——isAutoLaunch 信封 data 为 OS 真实状态布尔;
  // setAutoLaunch 动作信封 { success, error? }(无 data 载荷,同 window 域 set* 口径)
  isAutoLaunch: {
    request: never
    response: boolean
  }
  setAutoLaunch: {
    request: boolean
    response: void
  }
}

type AppSchemaKeysMatchChannelKeys = [keyof AppChannelSchemas] extends [AppChannelKey]
  ? ([AppChannelKey] extends [keyof AppChannelSchemas] ? true : false)
  : false
const appSchemaKeysMatchChannelKeys: AppSchemaKeysMatchChannelKeys = true
void appSchemaKeysMatchChannelKeys

/** config 域通道清单:通用键值读写(不等于设置页各专用域,见 ipc/app-config.ts 头注释) */
export const configChannels = {
  get: 'config:get',
  set: 'config:set',
  getAll: 'config:getAll',
  // inc-374: 对话框记忆清除面 —— 对话框路径记忆双键的专用清除入口(revoke 先例; 非通用 delete 面)
  clearDialogMemory: 'config:clearDialogMemory',
} as const

export type ConfigChannelKey = keyof typeof configChannels

/**
 * 请求/响应 schema。config:get / config:set 如实建模为 unknown:
 * ConfigStore.get 返回 any、config:set 对任意值直写,领域无单一真源
 * 类型,不虚构形状(口径同 gateway 域 config:* 先例,inc-123);
 * config:getAll 返回 ConfigStore.getAll() 的全量键值表。
 */
export interface ConfigChannelSchemas {
  get: {
    request: string
    response: unknown
  }
  set: {
    request: [key: string, value: unknown]
    response: void
  }
  getAll: {
    request: never
    response: Record<string, unknown>
  }
  // inc-374: 对话框记忆清除面 —— 专用清除入口; 响应 data 诚实返回双键是否有记忆被清除
  clearDialogMemory: {
    request: never
    response: { cleared: { exportPath: boolean; importPath: boolean } }
  }
}

type ConfigSchemaKeysMatchChannelKeys = [keyof ConfigChannelSchemas] extends [ConfigChannelKey]
  ? ([ConfigChannelKey] extends [keyof ConfigChannelSchemas] ? true : false)
  : false
const configSchemaKeysMatchChannelKeys: ConfigSchemaKeysMatchChannelKeys = true
void configSchemaKeysMatchChannelKeys

/** dialog 域通道清单:系统文件/目录选择对话框 */
export const dialogChannels = {
  openFile: 'dialog:openFile',
  saveFile: 'dialog:saveFile',
  selectDirectory: 'dialog:selectDirectory',
} as const

export type DialogChannelKey = keyof typeof dialogChannels

/**
 * 请求/响应 schema。openFile / saveFile 是本仓库少见的**不走信封**通道:
 * handler 直接返回 Electron showOpenDialog/showSaveDialog 的结果形状
 * (openFile 异常时兜底 { canceled: true, filePaths: [] },saveFile 异常时
 * { canceled: true, filePath: undefined }),如实建模;handler 的 any 注记
 * 是 IPC 层放宽,openFile 的 options 原样透传给 showOpenDialog。
 * selectDirectory 走标准信封,data 是判别联合(取消 → path: null)。
 */
export interface DialogChannelSchemas {
  openFile: {
    request: OpenDialogOptions
    response: OpenDialogReturnValue
  }
  saveFile: {
    request: { title?: string; defaultPath?: string; filters?: FileFilter[] }
    response: { canceled: boolean; filePath: string | undefined }
  }
  selectDirectory: {
    request: { title?: string; defaultPath?: string } | undefined
    response: { canceled: true; path: null } | { canceled: false; path: string }
  }
}

type DialogSchemaKeysMatchChannelKeys = [keyof DialogChannelSchemas] extends [DialogChannelKey]
  ? ([DialogChannelKey] extends [keyof DialogChannelSchemas] ? true : false)
  : false
const dialogSchemaKeysMatchChannelKeys: DialogSchemaKeysMatchChannelKeys = true
void dialogSchemaKeysMatchChannelKeys

/** backup 域通道清单:配置/技能本地备份(建/列/恢复/导出/复制/打开目录) */
export const backupChannels = {
  create: 'backup:create',
  list: 'backup:list',
  restore: 'backup:restore',
  exportToFile: 'backup:exportToFile',
  exportSkills: 'backup:exportSkills',
  copy: 'backup:copy',
  openFolder: 'backup:openFolder',
} as const

export type BackupChannelKey = keyof typeof backupChannels

/**
 * 请求/响应 schema,口径同既有域(响应 = data 载荷)。多实参通道
 * (exportToFile/copy)按位置参数元组建模。restore 成功后会向所有窗口
 * webContents.send('backup:restored', result) 广播(该事件通道不在
 * preload IpcChannels 常量表里,守卫不可见,如实记录);copy 有安全
 * 口径:源文件 realpath 后必须位于 userData/backups 目录内,否则
 * 失败关闭(只能导出本地备份目录内的文件)。
 */
export interface BackupChannelSchemas {
  create: {
    request: BackupCreateOptions | undefined
    response: BackupCreated
  }
  list: {
    request: never
    response: BackupInfo[]
  }
  restore: {
    request: string
    response: BackupRestoreResult
  }
  exportToFile: {
    request: [filePath: string, options?: BackupCreateOptions]
    response: BackupCreated
  }
  exportSkills: {
    request: string
    response: { filePath: string; size: number; skillCount: number }
  }
  copy: {
    request: [sourcePath: string, targetPath: string]
    response: { filePath: string; size: number }
  }
  openFolder: {
    request: never
    response: void
  }
}

type BackupSchemaKeysMatchChannelKeys = [keyof BackupChannelSchemas] extends [BackupChannelKey]
  ? ([BackupChannelKey] extends [keyof BackupChannelSchemas] ? true : false)
  : false
const backupSchemaKeysMatchChannelKeys: BackupSchemaKeysMatchChannelKeys = true
void backupSchemaKeysMatchChannelKeys

/**
 * demo 域通道清单:内置演示场景的 run 通道。本域是**多前缀**域:
 * wire 名横跨 d5:/d5-demo:/d1-demo:/d2-prime-demo:/d3-demo:/a5-demo:
 * 六种前缀(d5:run 是正式的录屏转技能入口,d5-demo:run 是演示壳),
 * 守卫登记需带 prefixes 字段。
 */
export const demoChannels = {
  d5Run: 'd5:run',
  d1DemoRun: 'd1-demo:run',
  d2PrimeDemoRun: 'd2-prime-demo:run',
  d3DemoRun: 'd3-demo:run',
  d5DemoRun: 'd5-demo:run',
  a5DemoRun: 'a5-demo:run',
} as const

export type DemoChannelKey = keyof typeof demoChannels

/**
 * 请求/响应 schema,口径同既有域。d5/d5-demo/d2-prime/d3/a5 的请求与
 * 响应直接复用领域层类型(D5Input/D5Result 等,单一真源);d1-demo 的
 * 入参是 IPC 层形状(截图缺省时 handler 内部补 imageDataUrl 再调
 * d1SkillDefinition.handler),响应按 handler 的 cast 注记如实建模为
 * 宽松的 { ok?: boolean; error?: string }。所有通道经 operationResponse
 * 返回:失败时 success:false 但 data 仍携带结果对象(与非 demo 域的
 * 失败无 data 不同,如实记录)。
 */
export interface DemoChannelSchemas {
  d5Run: {
    request: D5Input
    response: D5Result
  }
  d1DemoRun: {
    request: { question: string; imageBase64?: string }
    response: { ok?: boolean; error?: string }
  }
  d2PrimeDemoRun: {
    request: D2PrimeInput
    response: D2PrimeResult
  }
  d3DemoRun: {
    request: D3Input
    response: D3Result
  }
  d5DemoRun: {
    request: D5Input
    response: D5Result
  }
  a5DemoRun: {
    request: A5Input
    response: { ok: boolean; result?: ComputerUseResult; error?: string }
  }
}

type DemoSchemaKeysMatchChannelKeys = [keyof DemoChannelSchemas] extends [DemoChannelKey]
  ? ([DemoChannelKey] extends [keyof DemoChannelSchemas] ? true : false)
  : false
const demoSchemaKeysMatchChannelKeys: DemoSchemaKeysMatchChannelKeys = true
void demoSchemaKeysMatchChannelKeys

/** channel 域通道清单:IM 通道能力面(列表/健康/发送/消息/入站状态) */
export const channelChannels = {
  list: 'channel:list',
  health: 'channel:health',
  pollerStatus: 'channel:poller-status',
  messageStats: 'channel:message-stats',
  messageHistory: 'channel:message-history',
  send: 'channel:send',
  inboundStatus: 'channel:inbound-status',
  sendFailureLedger: 'channel:send-failure-ledger',
  sendFailureResend: 'channel:send-failure-resend',
  sendGuardState: 'channel:send-guard-state',
  threadOwnershipList: 'channel:thread-ownership-list',
  messageReact: 'channel:message-react',
  allowedReactions: 'channel:allowed-reactions',
  messageReactions: 'channel:message-reactions',
  reactionRemoveOwn: 'channel:reaction-remove-own',
  messageAction: 'channel:message-action',
  pinnedMessages: 'channel:pinned-messages',
  reactionEvents: 'channel:reaction-events',
  pinEvents: 'channel:pin-events',
  readInboundMedia: 'channel:read-inbound-media',
  attachDeliveryLedger: 'channel:attach-delivery-ledger',
  attachDeliveryResubmit: 'channel:attach-delivery-resubmit',
  attachRetryStatus: 'channel:attach-retry-status',
  eventHistory: 'channel:event-history',
} as const

export type ChannelChannelKey = keyof typeof channelChannels

/**
 * channel:list 的 data:ChannelMetadata 与真实健康检查的现场投影
 * (handler 拼装,name 取 displayName,healthError 仅在健康检查出错时出现)。
 */
export type ChannelListItemView = {
  id: string
  name: string
  kind: ChannelKind
  enabled: boolean
  healthy: boolean
  healthError?: string
  /** 【inc-294】消息反应原语能力(openclaw message action react 等价消费面依据) —— 通道实现 reaction 原语才 true;
   *  UI 反应面板按此诚实显隐, 不引导用户点击必然拒绝的操作 */
  canReact: boolean
}

/** channel:health 的 data:ChannelHealth + 回显 channelId */
export type ChannelHealthView = ChannelHealth & { channelId: string }

/** channel:message-stats 的 data:与 IMMessageStore.getStats() 返回形状一致(handler 不传参,即今日统计) */
export type ChannelMessageStatsView = {
  total: number
  byChannel: Record<string, { in: number; out: number; total: number }>
  sinceMs: number
}

/**
 * channel:poller-status / channel:inbound-status 的 data:领域层函数返回类型
 * 是匿名内联类型,用 ReturnType 钉住单一真源(inbound-status 的值含各免公网
 * 通道的回调子状态与消息计数)。
 */
export type TelegramPollerStatusView = ReturnType<typeof getTelegramPollerStatus>
export type ChannelInboundStatusView = ReturnType<typeof getInboundStatus>

/**
 * inc-239: 发送失败台账条目视图(dead letter) —— 与 ChannelSendGuard.SendFailureRecord 同构;
 * payload 存在才可重投(openclaw 死信保留载荷纪律等价)。
 */
export type SendFailureRecordView = {
  id: string
  channelId: string
  ts: number
  error: string
  partial: boolean
  sentChunks?: number
  totalChunks?: number
  cooldownArmed: boolean
  rejectedByCooldown: boolean
  cooldownRemainingMs: number
  attempts: number
  /** inc-241: 投递确定性(传输层判定; 旧版快照记录可缺位) */
  certainty?: DeliveryCertainty
  /** inc-270: 调度终端核算(openclaw OutboundAuditTerminal 等价; 缺位 = 旧版快照记录无核算) */
  dispatch?: DispatchTerminal
  payload?: { to: string; from?: string; text: string }
}

/** 【inc-327】附件投递台账条目视图 —— 与 AttachDeliveryLedger 条目同构;
 * requestedCount = 回复携带附件指令数(超出单消息封顶部分未尝试投递, 诚实可见)。 */
export type AttachDeliveryLedgerEntryView = {
  id: string
  atMs: number
  channelKind: string
  channelId: string
  targetUserId: string
  requestedCount: number
  outcomes: Array<{ path: string; ok: boolean; error?: string; messageId?: string }>
  /** 【inc-328】重投血缘: 本次尝试指向的原始台账条目 id(缺位 = 原始投递) */
  sourceId?: string
}

/** 【inc-328】附件重投结果视图 —— 与 AttachDelivery.AttachResubmitResult 同构(openclaw dead-letter resubmit kind 状态机等价) */
export type AttachResubmitView = {
  kind: 'resubmitted' | 'upload-partial' | 'upload-failed' | 'not-found' | 'nothing-to-resubmit' | 'no-upload-surface'
  id: string
  outcomes?: Array<{ path: string; ok: boolean; error?: string; messageId?: string }>
  error?: string
}

/** 【inc-332】附件自动重试调度状态视图 —— 与 AttachAutoRetry.AttachAutoRetryStatusView 同构(观测面) */
export type AttachRetryStatusView = {
  id: string
  attempt: number
  running: boolean
  nextRetryAt?: number
}

/** 【inc-294】消息反应操作请求(openclaw message action react 等价消费面) —— 平台消息 id + 会话参照锚定,
 *  add = 附加 emoji, remove = 移除本 bot 反应(Telegram 原语为整体清除, Discord 为逐 emoji, 语义差异 inc-244 已声明) */
export type MessageReactRequest = {
  channelId: string
  chatRef: string
  messageRef: string
  emoji: string
  action?: 'add' | 'remove'
}

/** 【inc-294】消息反应操作结果 */
export type MessageReactView = {
  ok: boolean
  error?: string
}

/** 【inc-295】会话允许反应预取请求(openclaw resolveTelegramAllowedReactions 消费面) */
export type AllowedReactionsRequest = {
  channelId: string
  chatRef: string
}

/** 【inc-295】会话允许反应预取结果 —— supported=false = 通道无预取原语(诚实缺位);
 *  allowed 缺位 = 平台未回报(未知, 不编造); allowed 数组 = 归一后允许 emoji 全集(可为空数组 = 平台明确空集) */
export type AllowedReactionsView = {
  ok: boolean
  supported: boolean
  allowed?: string[]
  error?: string
}

/** 【inc-299】消息反应读取请求(审计留痕面, openclaw fetchReactionsDiscord/listReactionsFeishu 读取原语消费面) */
export type MessageReactionsRequest = {
  channelId: string
  chatRef: string
  messageRef: string
  /** 【inc-300】opt-in 操作者明细(Discord 用户列表 N+1 封顶消费); 缺省/false = 仅存量盘点 */
  includeOperators?: boolean
}

/** 【inc-299】消息反应读取摘要视图 —— 与契约 ChannelReactionSummary 同构(registry 纯视图层, 结构拷贝不引契约运行时) */
export type MessageReactionSummaryView = {
  emoji: string
  count: number
  /** inc-300: name = 操作者显示名(平台可回报者, 缺位不编造) */
  operators?: Array<{ id: string; kind: 'app' | 'user' | 'unknown'; name?: string }>
}

/** 【inc-301】移除本 bot 全部反应请求(openclaw removeOwnReactionsDiscord 消费面) */
export type ReactionRemoveOwnRequest = {
  channelId: string
  chatRef: string
  messageRef: string
}

/** 【inc-301】移除结果视图 —— supported=false = 通道无组合原语(诚实缺位);
 *  removed = 已移除标识符数组(平台原生形态; 空数组 = 本 bot 无反应, 诚实空集) */
export type ReactionRemoveOwnView = {
  ok: boolean
  supported: boolean
  removed?: string[]
  error?: string
}

/** 【inc-302】消息动作请求(openclaw editChannelMessage/deleteChannelMessage/pinChannelMessage 消费面, PROVIDER_WRITE 治理) */
export type MessageActionRequest = {
  channelId: string
  chatRef: string
  messageRef: string
  action: 'edit' | 'delete' | 'pin' | 'unpin'
  /** edit 专用: 新文本内容(非空校验在 handler; 内容不 trim 透传) */
  text?: string
}

/** 【inc-306】置顶存量盘点请求(openclaw listPinsDiscord/listPinsFeishu/listSlackPins 消费面) */
export type PinnedMessagesRequest = {
  channelId: string
  chatRef: string
}

/** 【inc-306】置顶条目视图 —— 与契约 ChannelPinnedMessage 同构(registry 纯视图层) */
export type PinnedMessageView = {
  messageRef: string
  pinnedBy?: string
  pinnedAtMs?: number
}

/** 【inc-306】置顶存量盘点结果 —— supported=false = 通道无枚举原语(诚实缺位, Telegram 平台事实);
 *  pinned = 置顶条目数组(空数组 = 平台明确回报无置顶, 诚实空集) */
export type PinnedMessagesView = {
  ok: boolean
  supported: boolean
  pinned?: PinnedMessageView[]
  error?: string
}

/** 【inc-307】入站反应事件留痕读取请求 */
export type ReactionEventsRequest = {
  channelId: string
  /** 最近 N 条(正整数; 缺省全量 ≤ 台账上限 200) */
  limit?: number
}

/** 【inc-307】入站反应事件视图 —— 与契约 ChannelInboundReactionEvent 同构(registry 纯视图层) */
export type ReactionEventView = {
  chatRef: string
  messageRef: string
  operatorId?: string
  added: string[]
  removed: string[]
  atMs?: number
}

/** 【inc-307】入站反应事件留痕结果 —— supported=false = 通道无反应事件流(诚实缺位, 现仅 Telegram 有);
 *  events = 留痕条目数组(空数组 = 尚未收到反应事件, 诚实空集; 持久化快照(persistedJson 原子写, 跨重启保留, 有界 200)) */
export type ReactionEventsView = {
  ok: boolean
  supported: boolean
  events?: ReactionEventView[]
  error?: string
}

/** 【inc-316】入站置顶事件留痕读取请求 */
export type PinEventsRequest = {
  channelId: string
  /** 最近 N 条(正整数; 缺省全量 ≤ 台账上限 200) */
  limit?: number
}

/** 【inc-316】入站置顶事件视图 —— 与契约 ChannelInboundPinEvent 同构(registry 纯视图层) */
export type PinEventView = {
  chatRef: string
  messageRef: string
  operatorId?: string
  action: 'pinned' | 'unpinned'
  itemType?: string
  atMs?: number
}

/** 【inc-316】入站置顶事件留痕结果 —— supported=false = 通道无置顶事件流(诚实缺位, 现仅 Slack 有);
 *  events = 留痕条目数组(空数组 = 尚未收到置顶事件, 诚实空集; 持久化快照(persistedJson 原子写, 跨重启保留, 有界 200)) */
export type PinEventsView = {
  ok: boolean
  supported: boolean
  events?: PinEventView[]
  error?: string
}

/** 【inc-302】消息动作结果视图 —— supported=false = 通道无对应原语(诚实缺位) */
export type MessageActionView = {
  ok: boolean
  supported: boolean
  error?: string
}

/** 【inc-299】消息反应读取结果 —— supported=false = 通道无读取原语(诚实缺位);
 *  reactions = 平台原生形态摘要数组(空数组 = 平台明确回报无反应, 诚实空集) */
export type MessageReactionsView = {
  ok: boolean
  supported: boolean
  reactions?: MessageReactionSummaryView[]
  error?: string
}

/** inc-239: 死信重投结果(openclaw resubmit kind 语义 + failed 尝试态); inc-282: reconciled = 跨尝试对账证明原消息已投递; inc-283: duplicated = 重复投递透传 */
export type SendFailureResendView = {
  ok: boolean
  kind: 'reconciled' | 'resubmitted' | 'failed' | 'not-found' | 'unrecoverable'
  error?: string
  /** inc-283: 对账证明已投递且存在同身份重复投递(多次尝试各自发帖, 投递事实成立) */
  duplicated?: boolean
}

/**
 * inc-240: 每通道冷却状态视图 —— handler 合并 ChannelSendGuard.snapshotAll 与登记表(displayName);
 * 仅有失败历史(consecutiveFailures > 0)或存在未送达回执追踪(inc-267)的通道行被 UI 展示, 健康通道不列(退化不隐藏, 噪音不制造)。
 */
export type SendGuardStateView = {
  channelId: string
  displayName: string
  inCooldown: boolean
  /** 冷却绝对截止(epoch ms); 缺位 = 不在冷却 */
  cooldownUntil?: number
  /** 快照时刻冷却剩余 ms(0 = 不在冷却); UI 倒计时按 cooldownUntil 本地 tick, 不轮询风暴 */
  remainingMs: number
  consecutiveFailures: number
  /** inc-267: 未送达失败回执追踪(openclaw lastFailureNotificationDelivery* 等价); 缺位 = 该通道无未送达回执 */
  noticeTraces?: Array<{ scopeKey: string; atMs: number; error: string }>
}

/**
 * inc-287: bot 线程所有权展示面视图(openclaw thread participation 可见性纪律等价) ——
 * total 为全量条数, entries 为 ownedAt 降序的最近 BOT_THREAD_OWNERSHIP_LIST_LIMIT 条(展示面有界)。
 */
export type ThreadOwnershipListView = {
  total: number
  entries: BotThreadOwnershipEntry[]
}

/**
 * 请求/响应 schema,口径同既有域(响应 = data 载荷)。list 的健康检查并行 +
 * 8s 截止(不可达端点不拖死 UI);send 的请求 replyToId = 消息查看器快速回复携带的
 * 入站平台消息 id, handler 经 replyToMode 治理消费(off 剥离, inc-284),
 * data 回真实已发送的 channelId/to + [inc-285] 平台回执 messageId
 * (通道回报的主平台消息 id; 无法回报的通道缺位不编造);message-history 的 handler 只向 query 传 channelId/limit
 * (direction/sinceMs 不经边界)。
 */
export interface ChannelChannelSchemas {
  list: {
    request: never
    response: ChannelListItemView[]
  }
  health: {
    request: string
    response: ChannelHealthView
  }
  pollerStatus: {
    request: never
    response: TelegramPollerStatusView
  }
  messageStats: {
    request: never
    response: ChannelMessageStatsView
  }
  messageHistory: {
    request: { channelId?: string; limit?: number } | undefined
    response: StoredMessage[]
  }
  readInboundMedia: {
    request: { path: string }
    response: { dataUrl: string; mime: string; size: number }
  }
  send: {
    request: { channelId: string; to: string; text?: string; replyToId?: string }
    response: { channelId: string; to: string; messageId?: string }
  }
  inboundStatus: {
    request: never
    response: ChannelInboundStatusView
  }
  sendFailureLedger: {
    request: never
    response: SendFailureRecordView[]
  }
  /** 【inc-327】附件投递台账(只读可见面; openclaw dead-letter 可见性纪律等价) */
  attachDeliveryLedger: {
    request: never
    response: AttachDeliveryLedgerEntryView[]
  }
  /** 【inc-328】附件重投面 —— 失败附件重新投递(kind 状态机诚实拒绝) */
  attachDeliveryResubmit: {
    request: { id: string }
    response: AttachResubmitView
  }
  /** 【inc-332】附件自动重试观测面 —— 调度快照(id/attempt/下次重试/在途) */
  attachRetryStatus: {
    request: never
    response: AttachRetryStatusView[]
  }
  /** 【inc-338】EventBus 历史面 —— 近期事件观测(openclaw event-bus 无历史面, 观测扩展; 载荷超限诚实截断) */
  eventHistory: {
    request: { topic?: string; limit?: number } | undefined
    response: EventHistoryView[]
  }
  sendFailureResend: {
    request: { id: string }
    response: SendFailureResendView
  }
  sendGuardState: {
    request: never
    response: SendGuardStateView[]
  }
  threadOwnershipList: {
    request: never
    response: ThreadOwnershipListView
  }
  messageReact: {
    request: MessageReactRequest
    response: MessageReactView
  }
  allowedReactions: {
    request: AllowedReactionsRequest
    response: AllowedReactionsView
  }
  messageReactions: {
    request: MessageReactionsRequest
    response: MessageReactionsView
  }
  reactionRemoveOwn: {
    request: ReactionRemoveOwnRequest
    response: ReactionRemoveOwnView
  }
  messageAction: {
    request: MessageActionRequest
    response: MessageActionView
  }
  pinnedMessages: {
    request: PinnedMessagesRequest
    response: PinnedMessagesView
  }
  reactionEvents: {
    request: ReactionEventsRequest
    response: ReactionEventsView
  }
  pinEvents: {
    request: PinEventsRequest
    response: PinEventsView
  }
}

type ChannelSchemaKeysMatchChannelKeys = [keyof ChannelChannelSchemas] extends [ChannelChannelKey]
  ? ([ChannelChannelKey] extends [keyof ChannelChannelSchemas] ? true : false)
  : false
const channelSchemaKeysMatchChannelKeys: ChannelSchemaKeysMatchChannelKeys = true
void channelSchemaKeysMatchChannelKeys

/**
 * im-permission 域通道清单:IM 用户授权(permission: 单数)。与 permissions
 * 域(复数,permissions.ts,agent 权限集 CRUD)是完全不同的两套东西——
 * 这里管「某个 IM 用户能不能用 bot」。
 */
export const imPermissionChannels = {
  list: 'permission:list',
  grant: 'permission:grant',
  revoke: 'permission:revoke',
  export: 'permission:export',
  import: 'permission:import',
} as const

export type ImPermissionChannelKey = keyof typeof imPermissionChannels

/**
 * 请求/响应 schema,口径同既有域。grant/revoke 的 channelKind 是 wire 字符串,
 * 领域层真签名是 (channelKind: ChannelKind, userId),handler 的 as any 转换
 * 是 IPC 层放宽;两通道对缺参失败关闭。list 的 data 是 UI 行投影(id 为
 * channel:userId 拼接、scope 即 channelKind)。export 的 data 是 JSON 字符串
 * (handler 有防御性 '{}' 兜底,领域层 exportToJson 真实存在);import 的响应
 * 与 importFromJson 真签名一致(handler 的 as any 是 IPC 层放宽)。
 */
export interface ImPermissionChannelSchemas {
  list: {
    request: never
    response: Array<{ id: string; subject: string; scope: string }>
  }
  grant: {
    request: { channelKind: string; userId: string }
    response: void
  }
  revoke: {
    request: { channelKind: string; userId: string }
    response: { revoked: boolean }
  }
  export: {
    request: never
    response: string
  }
  import: {
    request: { json: string; mode?: 'merge' | 'replace' }
    response: { imported: number; skipped: number }
  }
}

type ImPermissionSchemaKeysMatchChannelKeys = [keyof ImPermissionChannelSchemas] extends [ImPermissionChannelKey]
  ? ([ImPermissionChannelKey] extends [keyof ImPermissionChannelSchemas] ? true : false)
  : false
const imPermissionSchemaKeysMatchChannelKeys: ImPermissionSchemaKeysMatchChannelKeys = true
void imPermissionSchemaKeysMatchChannelKeys

/** sandbox 域通道清单:沙箱双闸门用户面(档位/自动审查)+ 网络请求归因 */
export const sandboxChannels = {
  getApprovalConfig: 'sandbox:get-approval-config',
  setApprovalConfig: 'sandbox:set-approval-config',
  getNetworkAttribution: 'sandbox:get-network-attribution',
  setNetworkAttribution: 'sandbox:set-network-attribution',
} as const

export type SandboxChannelKey = keyof typeof sandboxChannels

/** ProcessLimiter 的限制形状:DEFAULT_LIMITS 是导出常量,typeof 钉住单一真源 */
export type SandboxProcessLimits = typeof DEFAULT_LIMITS

/** sandbox:get-approval-config 的 data:双闸门用户面全量视图(档位/自动审查/限制/工作区目录/默认项目目录) */
export type SandboxApprovalConfigView = {
  tier: SandboxTier
  autoReview: boolean
  limits: SandboxProcessLimits
  workspaceDirs: string[]
  defaultProjectDir: string
}

/**
 * 请求/响应 schema,口径同既有域(响应 = data 载荷)。
 * set-approval-config 的 data 与 get 不对称:不含 limits(handler 写后不回读,
 * 如实记录);patch 各字段失败开放——tier 在三档白名单内才写、autoReview
 * 是 boolean 才写、limits 是 object 才写、workspaceDirs 是 array 才写,
 * 非法字段静默跳过不报错(handler 的 tier as any 转换是 IPC 层放宽,领域层
 * 真签名是 (tier: SandboxTier))。set-network-attribution 只改配置、重启后
 * 生效;get-network-attribution 的 data 携固定 note 描述能力边界(只审计
 * 不阻止、可被绕过),UI 必须展示。
 */
export interface SandboxChannelSchemas {
  getApprovalConfig: {
    request: never
    response: SandboxApprovalConfigView
  }
  setApprovalConfig: {
    request: { tier?: string; autoReview?: boolean; limits?: Partial<SandboxProcessLimits>; workspaceDirs?: string[] }
    response: {
      tier: SandboxTier
      autoReview: boolean
      workspaceDirs: string[]
      defaultProjectDir: string
    }
  }
  getNetworkAttribution: {
    request: never
    response: { enabled: boolean; running: boolean; port: number; note: string }
  }
  setNetworkAttribution: {
    request: boolean
    response: { saved: true; effectiveAfter: 'restart' }
  }
}

type SandboxSchemaKeysMatchChannelKeys = [keyof SandboxChannelSchemas] extends [SandboxChannelKey]
  ? ([SandboxChannelKey] extends [keyof SandboxChannelSchemas] ? true : false)
  : false
const sandboxSchemaKeysMatchChannelKeys: SandboxSchemaKeysMatchChannelKeys = true
void sandboxSchemaKeysMatchChannelKeys

/** task 域通道清单:任务执行(TaskExecutor 通路)3 个;task:log:* 子域由 task-log.ts 承载。
 * inc-159 收口决策队列 #3:移除 executeTool/confirmPreview 两个损坏死通道(详见下方 schema 注释)。
 * inc-162 零消费者审计:移除 execute(已被 TaskPipelineCoordinator 'ui' 源 + ScheduleTask
 * 'scheduler' 源活路径取代,渲染端再调会双执行)与 trace(no-op,仅日志)。 */
export const taskChannels = {
  cancel: 'task:cancel',
  toolsGet: 'task:toolsGet',
  gatewayCheck: 'task:gatewayCheck',
} as const

export type TaskChannelKey = keyof typeof taskChannels

/** task-log 域通道清单:任务日志(TaskLog 通路)8 个;wire 前缀 task:log: 与 task: 交叠,两域分别登记分别核对 */
export const taskLogChannels = {
  get: 'task:log:get',
  query: 'task:log:query',
  delete: 'task:log:delete',
  deleteBatch: 'task:log:deleteBatch',
  export: 'task:log:export',
  stats: 'task:log:stats',
  retry: 'task:log:retry',
  cancel: 'task:log:cancel',
} as const

export type TaskLogChannelKey = keyof typeof taskLogChannels

/**
 * 领域层匿名内联返回类型:类方法经索引访问 + ReturnType(异步再 Awaited)
 * 钉住单一真源(GoalRunner 的 LlmAgentBrain['run'] 先例)。
 * TaskExecuteResultView 是 task:log:retry 的 data;
 * TaskToolList 是 task:toolsGet 的 data;TaskLogStatsView 是 task:log:stats 的 data。
 */
export type TaskExecuteResultView = Awaited<ReturnType<TaskExecutor['executeTask']>>
export type TaskToolList = ReturnType<TaskExecutor['getAvailableTools']>
export type TaskLogStatsView = ReturnType<TaskLog['getStatistics']>

/**
 * 请求/响应 schema,口径同既有域(响应 = data 载荷)。
 * inc-159 收口决策队列 #3:曾有 executeTool/confirmPreview 两个损坏死通道——分别经
 * as any 委托 TaskExecutor.executeToolCall 与 ChatManager.handleUserConfirmation,
 * 两方法在对应领域类上均不存在(全库仅此两处调用点),运行期必抛 TypeError 被 catch
 * 为 success:false,且渲染端零调用点;真实确认通路为工具级确认
 * (chat:onToolConfirm / chat.confirmToolRequest)与 M1-D 计划确认,本簇属重复建设——
 * 连同主进程从未发射的 task:on-preview 死事件与渲染端死预览对话框簇同批移除。
 * inc-162 零消费者审计:曾有 execute/trace 两通道——execute 已被主侧活路径取代
 * (TaskPipelineCoordinator 'ui' 源 + ScheduleTask 'scheduler' 源),trace 为 no-op,同批移除。
 */
export interface TaskChannelSchemas {
  cancel: {
    request: string
    response: boolean
  }
  toolsGet: {
    request: never
    response: TaskToolList
  }
  gatewayCheck: {
    request: never
    response: boolean
  }
}

type TaskSchemaKeysMatchChannelKeys = [keyof TaskChannelSchemas] extends [TaskChannelKey]
  ? ([TaskChannelKey] extends [keyof TaskChannelSchemas] ? true : false)
  : false
const taskSchemaKeysMatchChannelKeys: TaskSchemaKeysMatchChannelKeys = true
void taskSchemaKeysMatchChannelKeys

/**
 * 请求/响应 schema,口径同既有域(响应 = data 载荷)。
 * retry 从日志条目重建 Task(id 为 retry_<taskId>_<timestamp>、steps 由日志
 * steps 映射、messageId 为空串)以 source 'ui' 执行;条目不存在返回
 * success:false '任务不存在'(无 data)。export 的 includeSteps 在 handler 硬编码
 * true、cancel 的 reason 在 handler 硬编码 '用户取消',均不经边界;cancel 响应
 * 无 data(void)。
 */
export interface TaskLogChannelSchemas {
  get: {
    request: string
    response: TaskLogEntry | null
  }
  query: {
    request: TaskLogQuery
    response: TaskLogEntry[]
  }
  delete: {
    request: string
    response: boolean
  }
  deleteBatch: {
    request: string[]
    response: number
  }
  export: {
    request: [taskId: string, format: 'json' | 'txt']
    response: string
  }
  stats: {
    request: never
    response: TaskLogStatsView
  }
  retry: {
    request: string
    response: TaskExecuteResultView
  }
  cancel: {
    request: string
    response: void
  }
}

type TaskLogSchemaKeysMatchChannelKeys = [keyof TaskLogChannelSchemas] extends [TaskLogChannelKey]
  ? ([TaskLogChannelKey] extends [keyof TaskLogChannelSchemas] ? true : false)
  : false
const taskLogSchemaKeysMatchChannelKeys: TaskLogSchemaKeysMatchChannelKeys = true
void taskLogSchemaKeysMatchChannelKeys

/** connector 域通道清单:连接器配置面(calendar/email/webdav/github 的读取/保存/连通测试/撤销授权,
 *  connector-config.ts 承载 16 通道)+ 邮件查看面(list/search/read/download,connector-mail.ts
 *  承载 4 通道),共 20 通道;两文件同承载 connector: 前缀,守卫以 srcs 逐文件核对 */
export const connectorChannels = {
  calendarGet: 'connector:calendar:get',
  calendarSet: 'connector:calendar:set',
  calendarTest: 'connector:calendar:test',
  emailGet: 'connector:email:get',
  emailSet: 'connector:email:set',
  emailTest: 'connector:email:test',
  emailList: 'connector:email:list',
  emailSearch: 'connector:email:search',
  emailRead: 'connector:email:read',
  emailDownload: 'connector:email:download',
  webdavGet: 'connector:webdav:get',
  webdavSet: 'connector:webdav:set',
  webdavTest: 'connector:webdav:test',
  githubGet: 'connector:github:get',
  githubSet: 'connector:github:set',
  githubTest: 'connector:github:test',
  calendarRevoke: 'connector:calendar:revoke',
  emailRevoke: 'connector:email:revoke',
  webdavRevoke: 'connector:webdav:revoke',
  githubRevoke: 'connector:github:revoke',
} as const

export type ConnectorChannelKey = keyof typeof connectorChannels

/** connector:calendar:get/set/revoke 的 data:与 handler 的 toViewSource 投影一致 ——
 *  订阅源口令永不出主进程,只回 hasPassword 标志 */
export type ConnectorCalendarView = {
  enabled?: boolean
  cacheTtlMs?: number
  sources: Array<{ id?: string; url: string; label?: string; username?: string; hasPassword: boolean }>
}

/** connector:email:get/set/revoke 的 data:与 handler 的 toEmailView 投影一致 ——
 *  口令永不出主进程,configured 由 isEmailConfigured 判定 */
export type ConnectorEmailView = {
  enabled?: boolean
  host?: string
  port?: number
  username?: string
  mailbox?: string
  label?: string
  smtpHost?: string
  smtpPort?: number
  hasPassword: boolean
  configured: boolean
}

/** connector:webdav:get/set/revoke 的 data:与 handler 的 toWebDavView 投影一致 */
export type ConnectorWebDavView = {
  enabled?: boolean
  serverUrl?: string
  username?: string
  label?: string
  hasPassword: boolean
  configured: boolean
}

/** connector:github:get/set/revoke 的 data:与 handler 的 toGitHubView 投影一致 ——
 *  token 永不出主进程,只回 hasToken 标志 */
export type ConnectorGitHubView = {
  enabled?: boolean
  label?: string
  defaultOwner?: string
  defaultRepo?: string
  hasToken: boolean
  configured: boolean
}

/** connector:email:list / email:search 的 data:与 EmailConnector 的 list_inbox/
 *  search_messages 结果形状一致(mailbox 回显 + 头块摘要,search 与 list 同形状) */
export type ConnectorMailListResult = {
  mailbox: string
  messages: ImapMessageSummary[]
}

/** connector:email:read 的 data:与 read_message 结果形状一致(uid 回显 + EmailMessageView) */
export type ConnectorMailReadResult = { uid: string } & EmailMessageView

/**
 * 请求/响应 schema,口径同既有域(响应 = data 载荷)。
 * 凭据纪律:get/set/revoke 的响应一律是脱敏视图(password/token 永不出主进程,
 * 只回 hasPassword/hasToken 标志);set 的留空保留合并语义 —— 口令留空按 url
 * (日历)或 host/serverUrl 匹配保留已存凭据,无任何账号字段的纯开关保存完整保留
 * 已存账号防误清;revoke 是用户主动清除凭据的唯一入口(与 set 的留空保留语义
 * 相反),clear() 落盘失败如实回渲染端;test 只发一次最小拉取验证连通(日历
 * parseIcs 计数、邮件 IMAP SELECT 后取 exists、云盘 listFolder 根目录计数、
 * GitHub listRepos(10) 计数),口令缺省按 url/serverUrl 取已存凭据。
 * set 请求复用领域单一真源(handler 本地 CalendarSetArgs/EmailSetArgs/
 * WebDavSetArgs/GitHubSetArgs 与对应 Config 接口逐字段一致)。
 * 邮件查看面:list/search 的 data 为 mailbox+messages;search 条件经类型过滤
 * (from/subject/since 仅 string 透传、unseen 仅 true 透传)且 limit 钳制 1..50
 * 缺省 20;read 缺 uid 失败关闭;html 字段是原始 HTML 正文,展示层渲染前必须
 * 经 EMAIL_SANITIZE_CONFIG 消毒(消毒责任在消费边界,主进程不渲染不改写);
 * 未配置账号时全 verb 显式失败「邮件未接入」,不伪造空列表。
 * download 是查看面唯一写侧通道:先失败关闭取字节(未配置/UID 不存在/索引越界
 * 在弹窗前失败关闭)、再保存对话框由用户显式选路径(取消即结束)、'wx' 落盘
 * 永不覆盖(EEXIST 如实回错);附件字节仅主进程内流转,IPC 只回元数据。
 */
export interface ConnectorChannelSchemas {
  calendarGet: {
    request: never
    response: ConnectorCalendarView
  }
  calendarSet: {
    request: CalendarConfig
    response: ConnectorCalendarView
  }
  calendarTest: {
    request: { url: string; username?: string; password?: string }
    response: { eventCount: number }
  }
  emailGet: {
    request: never
    response: ConnectorEmailView
  }
  emailSet: {
    request: EmailConfig
    response: ConnectorEmailView
  }
  emailTest: {
    request: { host?: string; port?: number; username?: string; password?: string; mailbox?: string }
    response: { messageCount: number }
  }
  emailList: {
    request: { limit?: unknown } | undefined
    response: ConnectorMailListResult
  }
  emailSearch: {
    request: { from?: unknown; subject?: unknown; since?: unknown; unseen?: unknown; limit?: unknown } | undefined
    response: ConnectorMailListResult
  }
  emailRead: {
    request: { uid?: unknown } | undefined
    response: ConnectorMailReadResult
  }
  emailDownload: {
    request: { uid?: unknown; index?: unknown } | undefined
    response: { canceled: true; filePath: null } | { canceled: false; filePath: string; filename?: string; size: number }
  }
  webdavGet: {
    request: never
    response: ConnectorWebDavView
  }
  webdavSet: {
    request: WebDavConfig
    response: ConnectorWebDavView
  }
  webdavTest: {
    request: { serverUrl?: string; username?: string; password?: string }
    response: { entryCount: number }
  }
  githubGet: {
    request: never
    response: ConnectorGitHubView
  }
  githubSet: {
    request: GitHubConfig
    response: ConnectorGitHubView
  }
  githubTest: {
    request: { token?: string }
    response: { repoCount: number }
  }
  calendarRevoke: {
    request: never
    response: ConnectorCalendarView
  }
  emailRevoke: {
    request: never
    response: ConnectorEmailView
  }
  webdavRevoke: {
    request: never
    response: ConnectorWebDavView
  }
  githubRevoke: {
    request: never
    response: ConnectorGitHubView
  }
}

type ConnectorSchemaKeysMatchChannelKeys = [keyof ConnectorChannelSchemas] extends [ConnectorChannelKey]
  ? ([ConnectorChannelKey] extends [keyof ConnectorChannelSchemas] ? true : false)
  : false
const connectorSchemaKeysMatchChannelKeys: ConnectorSchemaKeysMatchChannelKeys = true
void connectorSchemaKeysMatchChannelKeys

/** error 域通道清单:本地错误台账(ErrorLedger.ts 承载,electron/core);
 *  渲染端三处错误钩子经 preload errors.report() 上报,500 条 FIFO、同 message 5s 去重 */
export const errorChannels = {
  report: 'error:report',
  summary: 'error:summary',
} as const

export type ErrorChannelKey = keyof typeof errorChannels

/**
 * 请求/响应 schema,口径同既有域(响应 = data 载荷)。
 * report 的请求是 Partial<ErrorRecord>(handler 对 kind/message/source/stack 逐字段
 * String 归一并截断:kind 40、message 300、source 40、stack 2000 字符),响应无 data;
 * 台账自身失败不升级(捕获后回 success:false)。summary 的响应是 getSummary() 返回
 * 形状(total/counts/recent 最近 20 条),经 ReturnType 钉住单一真源。
 * 两个 handler 注册前都先 removeHandler(main.ts 早期重复注册安全)。
 */
export interface ErrorChannelSchemas {
  report: {
    request: Partial<ErrorRecord>
    response: void
  }
  summary: {
    request: never
    response: ReturnType<ErrorLedger['getSummary']>
  }
}

type ErrorSchemaKeysMatchChannelKeys = [keyof ErrorChannelSchemas] extends [ErrorChannelKey]
  ? ([ErrorChannelKey] extends [keyof ErrorChannelSchemas] ? true : false)
  : false
const errorSchemaKeysMatchChannelKeys: ErrorSchemaKeysMatchChannelKeys = true
void errorSchemaKeysMatchChannelKeys

/** autoUpdater 域通道清单:自动更新(AutoUpdater.ts 承载,electron/core);
 *  3 个 :on* 事件通道(onUpdateAvailable/onUpdateDownloaded/onError)按约定不入 registry */
export const autoUpdaterChannels = {
  check: 'autoUpdater:check',
  download: 'autoUpdater:download',
  install: 'autoUpdater:install',
  getVersion: 'autoUpdater:getVersion',
} as const

export type AutoUpdaterChannelKey = keyof typeof autoUpdaterChannels

/** autoUpdater:check 的 data:正常回 { version }(无更新时 null),
 *  版本因回滚被抑制时回 { version: null, suppressedVersion } */
export type AutoUpdaterCheckResult = { version: string | null; suppressedVersion?: string }

/**
 * 请求/响应 schema,口径同既有域(响应 = data 载荷)。
 * check 的 data 两态如实建模(见 AutoUpdaterCheckResult);download/install 无 data
 * (void):download 对被抑制版本失败关闭并等待下载完成,install 走安全安装
 * (打包构建下版本缺失/unknown 或恢复管理器未初始化均失败关闭,quitAndInstall
 * 静默安装 + 快照恢复守护首次启动)。getVersion 回 app.getVersion() 字符串。
 * 四个 handler 注册前都先 removeHandler(NOVA #004-C 双调崩溃修复,覆盖语义)。
 */
export interface AutoUpdaterChannelSchemas {
  check: {
    request: never
    response: AutoUpdaterCheckResult
  }
  download: {
    request: never
    response: void
  }
  install: {
    request: never
    response: void
  }
  getVersion: {
    request: never
    response: string
  }
}

type AutoUpdaterSchemaKeysMatchChannelKeys = [keyof AutoUpdaterChannelSchemas] extends [AutoUpdaterChannelKey]
  ? ([AutoUpdaterChannelKey] extends [keyof AutoUpdaterChannelSchemas] ? true : false)
  : false
const autoUpdaterSchemaKeysMatchChannelKeys: AutoUpdaterSchemaKeysMatchChannelKeys = true
void autoUpdaterSchemaKeysMatchChannelKeys

/** conversation 域通道清单:IpcServer.ts 遗留残留;
 *  渲染端当前无调用点(仅 preload api/tasks.ts 的 conversation.export 声明,inc-134 审计) */
export const conversationChannels = {
  export: 'conversation:export',
} as const

export type ConversationChannelKey = keyof typeof conversationChannels

/** conversation:export 的信封非标准:除 { success, data, error } 外还携 guidance
 *  (导出受阻时的用户指引文案,来自 ExportResult.guidance);data 是 ExportResult 的
 *  投影(filePath/actualFormat/degraded —— 降级时 filePath 是真实的 .html 路径不谎报);
 *  catch 分支无 data 键。请求的 conversation 载荷 handler 注记 any,领域层真签名是
 *  Conversation(跨边界的是渲染端会话对象的 JSON 副本)。 */
export interface ConversationExportWire {
  success: boolean
  data?: { filePath?: string; actualFormat?: 'markdown' | 'docx' | 'pdf' | 'html'; degraded?: boolean }
  error?: string
  guidance?: string
}

export interface ConversationChannelSchemas {
  export: {
    request: [conversation: Conversation, format: 'markdown' | 'pdf' | 'word', outputPath?: string]
    response: ConversationExportWire
  }
}

type ConversationSchemaKeysMatchChannelKeys = [keyof ConversationChannelSchemas] extends [ConversationChannelKey]
  ? ([ConversationChannelKey] extends [keyof ConversationChannelSchemas] ? true : false)
  : false
const conversationSchemaKeysMatchChannelKeys: ConversationSchemaKeysMatchChannelKeys = true
void conversationSchemaKeysMatchChannelKeys

/**
 * skills 域通道清单:技能管理(electron/ipc/skills.ts 承载,拆分中最大的单域,
 * inc-135 迁移;原文件头标注 29 个 channel 系陈旧计数,实际 31 个请求通道)。
 * skills:new-proposal 是 main→渲染端的技能提案事件推送(SelfLearner/ChatManager
 * 直接 webContents.send),不走 ipcMain.handle,不属本清单;守卫以 eventChannels
 * 显式排除(nova:boot-event 先例)。
 */
export const skillsChannels = {
  list: 'skills:list',
  runUtilityTrial: 'skills:runUtilityTrial',
  hubSearch: 'skills:hub:search',
  hubRecommend: 'skills:hub:recommend',
  hubRefresh: 'skills:hub:refresh',
  hubSourcesList: 'skills:hub:sources:list',
  hubSourcesAdd: 'skills:hub:sources:add',
  hubSourcesRemove: 'skills:hub:sources:remove',
  hubPreview: 'skills:hub:preview',
  hubInstall: 'skills:hub:install',
  trialGuidance: 'skills:trialGuidance',
  judgeTrust: 'skills:judgeTrust',
  getEffectiveness: 'skills:getEffectiveness',
  getUtility: 'skills:getUtility',
  addCustomDir: 'skills:addCustomDir',
  removeCustomDir: 'skills:removeCustomDir',
  getCustomDirs: 'skills:getCustomDirs',
  getDirectoryPreview: 'skills:getDirectoryPreview',
  getStorageInfo: 'skills:getStorageInfo',
  remove: 'skills:remove',
  toggle: 'skills:toggle',
  setSecurityApproval: 'skills:setSecurityApproval',
  reload: 'skills:reload',
  importFile: 'skills:importFile',
  importUrl: 'skills:importUrl',
  importZip: 'skills:importZip',
  importFolder: 'skills:importFolder',
  mergeCandidates: 'skills:merge-candidates',
  performMerge: 'skills:perform-merge',
  clawhubRegistryList: 'skills:clawhub:registry:list',
  clawhubRegistryInstall: 'skills:clawhub:registry:install',
} as const

export type SkillsChannelKey = keyof typeof skillsChannels

/** list 的 data:SkillState 叠加 M4-D 真实使用统计 —— 用 Omit 覆盖而非交叉类型:
 *  SkillState 自带的 usageCount/successRate 是恒为占位的陈旧字段
 *  (recordSkillUsage 全仓零调用方),真实数据取自 SkillEffectivenessTracker,
 *  successRate 无数据时为 null(UI 显示 "—"),交叉类型会把它吞回 number */
export type SkillsListEntry = Omit<SkillState, 'usageCount' | 'successRate'> & {
  usageCount: number
  successRate: number | null
}

/** hub:recommend 的 data:items + 索引状态 —— 界面要如实显示"缓存/离线",
 *  别让用户以为是实时结果 */
export interface SkillsHubRecommendView {
  items: SkillHubEntry[]
  index: { fetchedAt: number; count: number; sources: SkillHubIndex['sources'] } | null
}

/** 四个 import* 通道的信封非标准:除 success/data 外还携带 skillId(导入成功的
 *  技能 id);data 是最新技能列表(导入失败也会重查返回,不谎报) */
export interface SkillsImportWire {
  success: boolean
  error?: string
  skillId?: string
  data: SkillState[]
}

/** merge-candidates 的候选对(相似度降序;两两比较,模型优先、关键词降级) */
export interface SkillsMergeCandidate {
  skillId1: string
  skillName1: string
  skillId2: string
  skillName2: string
  similarity: number
}

/**
 * 请求/响应 schema,口径同既有域(响应 = data 载荷)。
 * runUtilityTrial 的 tasks 期望字段:wire 声明(preload api 与 handler payload)
 * 为 any,领域真签名是 TrialTask.expectation(TaskExpectation),handler 以
 * as any 委托 ChatManager —— 按领域真类型建模;enableJudge 仅显式 true 生效
 * (M4-V 裁判对照默认关),repeats 缺省 1、主进程封顶 5。
 * hub 系列:search/recommend 走本地索引缓存(断网可用,过期后台静默刷新,
 * 本次先用缓存返回);sources:add/remove 的 data 是最新 builtin+custom 源列表;
 * preview/install 按索引条目定位,找不到即失败关闭;install 成功即重扫并返回
 * 最新技能列表(skillId 透传领域结果,类型为可选)。
 * 自定义目录系列是标准信封;remove 的 data 是领域原始结果对象(ok/error/
 * removedFrom)而非业务载荷;toggle 响应无 data(仅 { success },preload 声明
 * IpcResponse<boolean> 与实际 wire 不符,以 handler 为准);setSecurityApproval
 * 的 data 与 success 同值(r.ok 双份回显,approved 强制 === true);
 * reload 的 data 是最新技能列表(preload 声明 IpcResponse<void> 同样以 handler
 * 为准);import* 见 SkillsImportWire。
 * merge-candidates 不足 2 个技能直接回空数组;perform-merge 合并到第一个技能
 * (触发关键词/操作步骤并集去重)。clawhub 系列信封非标准:list 失败分支携带
 * code(ClawHubRegistryErrorCode)且成功分支回显实际使用的 registry 基址,
 * install 成功分支额外携带 skillId(inc-85 已撤销条目 fail-closed)。
 * trialGuidance 的 minTasks 硬编码 6(McNemar 精确检验硬下限),byEffect 经
 * requiredPairsForPower 按效应量 0.5/0.3/0.2 动态算。
 * judgeTrust/getDirectoryPreview/getStorageInfo 的匿名内联返回经
 * ReturnType<类方法索引访问> 钉住单一真源。
 */
export interface SkillsChannelSchemas {
  list: {
    request: never
    response: SkillsListEntry[]
  }
  runUtilityTrial: {
    request: {
      skillId: string
      tasks: Array<{ id: string; instruction: string; expectation?: TaskExpectation }>
      enableJudge?: boolean
      repeats?: number
    }
    response: TrialResult
  }
  hubSearch: {
    request: SkillHubQuery
    response: SkillHubEntry[]
  }
  hubRecommend: {
    request: { limit?: number }
    response: SkillsHubRecommendView
  }
  hubRefresh: {
    request: never
    response: { fetchedAt: number; count: number; sources: SkillHubIndex['sources'] }
  }
  hubSourcesList: {
    request: never
    response: ReturnType<SkillHub['listSources']>
  }
  hubSourcesAdd: {
    request: { name?: string; repo?: string; branch?: string; indexUrl?: string; kind?: string }
    response: ReturnType<SkillHub['listSources']>
  }
  hubSourcesRemove: {
    request: { id: string }
    response: ReturnType<SkillHub['listSources']>
  }
  hubPreview: {
    request: { id: string }
    response: { files: string[]; executables: string[] }
  }
  hubInstall: {
    request: { id: string }
    response: { skillId?: string; skills: SkillState[] }
  }
  trialGuidance: {
    request: never
    response: { minTasks: number; byEffect: Array<{ delta: number; pairs: number }> }
  }
  judgeTrust: {
    request: never
    response: ReturnType<ChatManager['getJudgeTrust']>
  }
  getEffectiveness: {
    request: never
    response: SkillVerdictInfo[]
  }
  getUtility: {
    request: never
    response: SkillUtility[]
  }
  addCustomDir: {
    request: string
    response: string[]
  }
  removeCustomDir: {
    request: string
    response: string[]
  }
  getCustomDirs: {
    request: never
    response: string[]
  }
  getDirectoryPreview: {
    request: string
    response: ReturnType<SkillLoader['previewDirectory']>
  }
  getStorageInfo: {
    request: never
    response: ReturnType<SkillLoader['getStorageInfo']>
  }
  remove: {
    request: string
    response: ReturnType<SkillLoader['removeSkill']>
  }
  toggle: {
    request: [skillId: string, enabled: boolean]
    response: void
  }
  setSecurityApproval: {
    request: [skillId: string, approved: boolean]
    response: boolean
  }
  reload: {
    request: never
    response: SkillState[]
  }
  importFile: {
    request: string
    response: SkillsImportWire
  }
  importUrl: {
    request: string
    response: SkillsImportWire
  }
  importZip: {
    request: string
    response: SkillsImportWire
  }
  importFolder: {
    request: string
    response: SkillsImportWire
  }
  mergeCandidates: {
    request: never
    response: SkillsMergeCandidate[]
  }
  performMerge: {
    request: [skillId1: string, skillId2: string]
    response: { mergedTo: string }
  }
  clawhubRegistryList: {
    request: string | undefined
    response:
      | { success: true; data: ClawHubRegistryItem[]; registry?: string }
      | { success: false; error: string; code?: ClawHubRegistryErrorCode }
  }
  clawhubRegistryInstall: {
    request: [entryId: string, baseUrl?: string]
    response:
      | { success: true; skillId?: string; data: SkillState[] }
      | { success: false; error?: string }
  }
}

type SkillsSchemaKeysMatchChannelKeys = [keyof SkillsChannelSchemas] extends [SkillsChannelKey]
  ? ([SkillsChannelKey] extends [keyof SkillsChannelSchemas] ? true : false)
  : false
const skillsSchemaKeysMatchChannelKeys: SkillsSchemaKeysMatchChannelKeys = true
void skillsSchemaKeysMatchChannelKeys

/**
 * mcp 域通道清单:MCP 服务管理(electron/ipc/mcp.ts 承载,inc-136 迁移)。
 * 配置面(add/update/remove/toggle 只改 ConfigStore 里的 mcpServers)与
 * 运行时面(start/stop/list-servers 管 McpManager 里的进程与工具表)是两层。
 * mcp:elicit-request / mcp:elicit-reply 是 elicitation 事件通道
 * (main↔renderer:前者 webContents.send 推送、后者 ipcRenderer.send +
 * ipcMain.on,承载在 McpElicitationBroker),不走 ipcMain.handle,不属本
 * 清单;守卫以 eventChannels 显式排除。
 */
export const mcpChannels = {
  list: 'mcp:list',
  add: 'mcp:add',
  update: 'mcp:update',
  remove: 'mcp:remove',
  toggle: 'mcp:toggle',
  test: 'mcp:test',
  startServer: 'mcp:start-server',
  stopServer: 'mcp:stop-server',
  startAllEnabled: 'mcp:start-all-enabled',
  stopAll: 'mcp:stop-all',
  listServers: 'mcp:list-servers',
  listTools: 'mcp:list-tools',
  listToolsByServer: 'mcp:list-tools-by-server',
  invoke: 'mcp:invoke',
  listResources: 'mcp:list-resources',
  listResourcesByServer: 'mcp:list-resources-by-server',
  readResource: 'mcp:read-resource',
  listPrompts: 'mcp:list-prompts',
  listPromptsByServer: 'mcp:list-prompts-by-server',
  getPrompt: 'mcp:get-prompt',
} as const

export type McpChannelKey = keyof typeof mcpChannels

/**
 * 请求/响应 schema,口径同既有域(响应 = data 载荷)。
 * 配置面 add/update 的 wire 声明(preload api 与 handler)是 any,按领域真
 * 签名建模:McpConfigStore.add 接受 McpServerConfig & { id? },update 以
 * data.name 为键、整对象作 Partial patch;两者的 data 是 StoredMcpServerConfig
 * (未导出类型,经 ReturnType<McpConfigStore[...]> 钉住)。
 * test 仅当 state==='ready' 才回 data: status,否则 success:false 不带状态;
 * start-server 启动失败(crashed)时 handler throw(不假装 success:false),
 * 由自身 catch 转 { success:false, error: message };就绪后同步触发
 * LlmAgentBrain.syncMcpTools(非致命)。start-all-enabled 只启动 enabled 的
 * server,单个失败不抛错、状态如实入列(可能含 crashed);stop-all 只停进程
 * 不删配置。
 * read-resource/get-prompt/invoke 的 data 是完整操作结果对象
 * (McpOperationResult/McpInvokeResult,自带 success/error/errorCode/
 * durationMs,信封 success/error 与其镜像双份);invoke 两种寻址:
 * qualifiedName 优先,否则 server+toolName,任一缺失失败关闭不猜。
 * remove/toggle/stop-server/stop-all 响应无 data(仅 { success })。
 */
export interface McpChannelSchemas {
  list: {
    request: never
    response: ReturnType<McpConfigStore['list']>
  }
  add: {
    request: McpServerConfig & { id?: string }
    response: ReturnType<McpConfigStore['add']>
  }
  update: {
    request: Partial<McpServerConfig> & { name: string }
    response: ReturnType<McpConfigStore['update']>
  }
  remove: {
    request: string
    response: void
  }
  toggle: {
    request: [name: string, enabled: boolean]
    response: void
  }
  test: {
    request: string
    response: McpServerStatus
  }
  startServer: {
    request: McpServerConfig
    response: McpServerStatus
  }
  stopServer: {
    request: string
    response: void
  }
  startAllEnabled: {
    request: never
    response: McpServerStatus[]
  }
  stopAll: {
    request: never
    response: void
  }
  listServers: {
    request: never
    response: McpServerStatus[]
  }
  listTools: {
    request: never
    response: Array<McpTool & { server: string }>
  }
  listToolsByServer: {
    request: never
    response: Record<string, McpTool[]>
  }
  invoke: {
    request: {
      server?: string
      toolName?: string
      qualifiedName?: string
      args?: Record<string, unknown>
    }
    response: McpInvokeResult
  }
  listResources: {
    request: never
    response: Array<McpResource & { server: string }>
  }
  listResourcesByServer: {
    request: never
    response: Record<string, { resources: McpResource[]; templates: McpResourceTemplate[] }>
  }
  readResource: {
    request: [server: string, uri: string]
    response: McpOperationResult<McpResourceReadResult>
  }
  listPrompts: {
    request: never
    response: Array<McpPrompt & { server: string }>
  }
  listPromptsByServer: {
    request: never
    response: Record<string, McpPrompt[]>
  }
  getPrompt: {
    request: [server: string, name: string, args?: Record<string, string>]
    response: McpOperationResult<McpPromptResult>
  }
}

type McpSchemaKeysMatchChannelKeys = [keyof McpChannelSchemas] extends [McpChannelKey]
  ? ([McpChannelKey] extends [keyof McpChannelSchemas] ? true : false)
  : false
const mcpSchemaKeysMatchChannelKeys: McpSchemaKeysMatchChannelKeys = true
void mcpSchemaKeysMatchChannelKeys

/**
 * chat 域通道清单:会话与消息(electron/ipc/chat.ts 承载,inc-137 迁移)。
 * chat:screenshot:captured / chat:streamUpdate / chat:usage 是 main→渲染端
 * 的事件推送(webContents.send),不走 ipcMain.handle,不属本清单;守卫以
 * eventChannels 显式排除(chat:on* 命名的按约定自动排除)。
 */
export const chatChannels = {
  conversations: 'chat:conversations',
  conversationGet: 'chat:conversation:get',
  conversationCreate: 'chat:conversation:create',
  conversationUpdate: 'chat:conversation:update',
  conversationDelete: 'chat:conversation:delete',
  conversationArchive: 'chat:conversation:archive',
  conversationPin: 'chat:conversation:pin',
  conversationSearch: 'chat:conversation:search',
  messageSend: 'chat:message:send',
  screenshotAsk: 'chat:screenshot:ask',
  messageStop: 'chat:message:stop',
  messageContinue: 'chat:message:continue',
  checkpointList: 'chat:checkpoint:list',
  checkpointAbandon: 'chat:checkpoint:abandon',
  checkpointsList: 'chat:checkpoints:list',
  lastModelGet: 'chat:lastModel:get',
  settingsGet: 'chat:settings:get',
  settingsUpdate: 'chat:settings:update',
  taskConfirm: 'chat:task:confirm',
} as const

export type ChatChannelKey = keyof typeof chatChannels

/**
 * 请求/响应 schema,口径同既有域(响应 = data 载荷)。
 * conversation:create/update 与 settings:update 的 wire 声明是 any,按领域
 * 真签名建模(createConversation 的 data 为 { title?; providerId?; modelId? }、
 * updateConversation 的 updates 为 Partial<Conversation>、updateSettings 为
 * Partial<ChatSettings>)。conversation:get/archive/pin/update 的 data 可能
 * 是 null/undefined(会话不存在),如实建模。
 * message:send 的第 5 参 settings 由 handler 硬编码 undefined 不经边界;
 * clientMessageId 是幂等重试契约(重试传同一 id,用户消息原地更新)。
 * screenshot:ask 缺 conversationId 或 imageDataUrl 失败关闭(参数不完整),
 * 不猜不兜底。checkpoint:abandon 成功时 data 恒为 true,checkpoint 不存在/
 * 已结束/仍由活跃任务持有则 success:false 无 data。task:confirm 响应无
 * data(仅 { success }),未知 planId 一律失败(fail-safe)。
 * lastModel:get 的 handler 经 as any 触及 ChatManager 私有 config 字段
 * (getLastProvider/getLastModel 可选调用),取不到时回 null 不编造。
 */
export interface ChatChannelSchemas {
  conversations: {
    request: never
    response: Conversation[]
  }
  conversationGet: {
    request: string
    response: Conversation | undefined
  }
  conversationCreate: {
    request: { title?: string; providerId?: string; modelId?: string } | undefined
    response: Conversation
  }
  conversationUpdate: {
    request: [id: string, updates: Partial<Conversation>]
    response: Conversation | null
  }
  conversationDelete: {
    request: string
    response: boolean
  }
  conversationArchive: {
    request: string
    response: Conversation | null
  }
  conversationPin: {
    request: [id: string, pinned: boolean]
    response: Conversation | null
  }
  conversationSearch: {
    request: [query: string, options?: ConversationSearchOptions]
    response: ConversationSearchHit[]
  }
  messageSend: {
    request: [conversationId: string, content: string, providerId?: string, modelId?: string, clientMessageId?: string]
    response: ChatMessage
  }
  screenshotAsk: {
    request: [
      conversationId: string,
      payload: { question?: string; imageDataUrl?: string; providerId?: string; modelId?: string; clientMessageId?: string },
    ]
    response: ChatMessage
  }
  messageStop: {
    request: string
    response: void
  }
  messageContinue: {
    request: string
    response: void
  }
  checkpointList: {
    request: string | undefined
    response: RecoverableRun[]
  }
  checkpointAbandon: {
    request: [conversationId: string, runId: string]
    response: boolean
  }
  /** 【inc-430】会话检查点摘要列表(回退/分叉 UX 数据源) */
  checkpointsList: {
    request: string
    response: CheckpointSummary[]
  }
  lastModelGet: {
    request: never
    response: { providerId: string | null; modelId: string | null }
  }
  settingsGet: {
    request: never
    response: ChatSettings
  }
  settingsUpdate: {
    request: Partial<ChatSettings>
    response: ChatSettings
  }
  taskConfirm: {
    request: { planId: string; confirmed: boolean }
    response: void
  }
}

type ChatSchemaKeysMatchChannelKeys = [keyof ChatChannelSchemas] extends [ChatChannelKey]
  ? ([ChatChannelKey] extends [keyof ChatChannelSchemas] ? true : false)
  : false
const chatSchemaKeysMatchChannelKeys: ChatSchemaKeysMatchChannelKeys = true
void chatSchemaKeysMatchChannelKeys

/**
 * browser 域通道清单:内置浏览器面板(electron/browser/browserIpc.ts 承载,
 * inc-138 迁移)。原 browserIpc.ts 本地 CH.* 常量表与 preload channels.ts 的
 * BROWSER_PANEL_* 重复(四地问题的又一体现),收拢后 registry 为唯一真源。
 * browser:panel:show/hide/navigated 是 main→渲染端的事件推送
 * (webContents.send,preload browser.onShow/onHide/onNavigated 订阅),
 * 不走 ipcMain.handle,不属本清单;守卫以 eventChannels 显式排除。
 */
export const browserChannels = {
  setBounds: 'browser:panel:set-bounds',
  state: 'browser:panel:state',
  go: 'browser:panel:go',
  close: 'browser:panel:close',
  connectCdp: 'browser:panel:connect-cdp',
  disconnectCdp: 'browser:panel:disconnect-cdp',
} as const

export type BrowserChannelKey = keyof typeof browserChannels

/**
 * 请求/响应 schema。注意 browser 域信封非标准 —— handler 直接回 BrowserSessionRouter
 * 的路由结果(BrowserActionResult:ok=true 携带 action/snapshot?/message、
 * ok=false 携带 action/error),不是 { success, data };catch 分支回
 * { ok:false, action, error } 亦在该联合内。state 无 try/catch,回面板状态
 * 投影(open/url/title/backend),经 ReturnType<BrowserSessionRouter['getPanelState']>
 * 钉住;connectCdp 的 data 经 Awaited 剥 Promise(运行期与 catch 分支同为
 * BrowserActionResult)。CDP 接管仅限 127.0.0.1(领域层纪律)。
 */
export interface BrowserChannelSchemas {
  setBounds: {
    request: BrowserPanelRect
    response: BrowserActionResult
  }
  state: {
    request: never
    response: ReturnType<BrowserSessionRouter['getPanelState']>
  }
  go: {
    request: string
    response: BrowserActionResult
  }
  close: {
    request: never
    response: BrowserActionResult
  }
  connectCdp: {
    request: string
    response: Awaited<ReturnType<BrowserSessionRouter['connectCdp']>>
  }
  disconnectCdp: {
    request: never
    response: ReturnType<BrowserSessionRouter['disconnectCdp']>
  }
}

type BrowserSchemaKeysMatchChannelKeys = [keyof BrowserChannelSchemas] extends [BrowserChannelKey]
  ? ([BrowserChannelKey] extends [keyof BrowserChannelSchemas] ? true : false)
  : false
const browserSchemaKeysMatchChannelKeys: BrowserSchemaKeysMatchChannelKeys = true
void browserSchemaKeysMatchChannelKeys

/** shortcut 域通道清单:全局快捷键配置(electron/ipc/shortcut.ts 承载,inc-157);
 *  设置页「全局唤起快捷键」条目经此读写,桥接主进程 GlobalShortcut 的
 *  getShortcutConfig/updateShortcut(此前渲染端 useShortcutConfig 调用的
 *  shortcut.get/set 从未接线,UI 静默失效,inc-143 调用点守卫冻结清单入账)。
 *  shortcut:newConversation 是 main→渲染端事件推送(GlobalShortcut.registerNewConversation
 *  经 webContents.send 发送,preload shortcut.onNewConversation 订阅),不遵循 :on*
 *  约定,守卫以 eventChannels 显式排除,不属本清单。 */
export const shortcutChannels = {
  get: 'shortcut:get',
  set: 'shortcut:set',
} as const

export type ShortcutChannelKey = keyof typeof shortcutChannels

/**
 * 请求/响应 schema,口径同既有域(响应 = data 载荷)。
 * get 的 data 是 { toggle } —— 渲染端契约键,映射主进程配置键
 * shortcuts.toggleWindow(同一档:全局唤起/隐藏主窗口);set 的请求是
 * (key, accelerator) 二元参数,handler 白名单只收 'toggle' 并做加速键
 * 基础校验(非空字符串、长度上限),映射 updateShortcut('toggleWindow', 新值);
 * 成功响应无 data(void),失败携带 error 字符串。
 */
export interface ShortcutChannelSchemas {
  get: {
    request: never
    response: { toggle: string }
  }
  set: {
    request: { key: 'toggle'; accelerator: string }
    response: void
  }
}

type ShortcutSchemaKeysMatchChannelKeys = [keyof ShortcutChannelSchemas] extends [ShortcutChannelKey]
  ? ([ShortcutChannelKey] extends [keyof ShortcutChannelSchemas] ? true : false)
  : false
const shortcutSchemaKeysMatchChannelKeys: ShortcutSchemaKeysMatchChannelKeys = true
void shortcutSchemaKeysMatchChannelKeys
