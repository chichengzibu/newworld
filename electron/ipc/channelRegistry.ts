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
 *     execution(2)/channel-config(4)/git(4)(后四者 inc-126);其余域按此模式继续增量迁移。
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
import type { LlmConfig, LlmResponse } from '../llm/types'
import type { RouteRule } from '../channel/ChannelTypes'
import type { CrashReportData } from '../insight/CrashReport'
import type { GatewayStatus } from '../openclaw/OpenClawGateway'
import type { OpenClawAuditLogEntry } from '../types/openclaw'
import type { SearchQuery, SearchResult } from '../core/search/types'
import type {
  OpenClawOperationRequest, OpenClawBatchRequest, OpenClawPermissionCheckRequest,
  OpenClawOperationResult, OpenClawBatchResult, OpenClawPermissionCheckResult,
} from '../types/openclaw'
import type { GatewayState } from '../openclaw/OpenClawGateway'
import type { MemoryItem } from '../hermes/HermesMemory'
import type { MemoryEditSummary, MemoryRollbackResult } from '../hermes/MemoryEditService'
import type { EmbeddingConfig, EmbeddingModel, EmbeddingProbeResult, OllamaEmbeddingModels } from '../hermes/EmbeddingService'
import type { OfficeTemplateCatalogView, OfficeTemplateCatalogEntry } from '../agent/artifacts/userTemplates'
import type { OfficeRenderTheme } from '../agent/artifacts/officeTemplates'
import type { ExecutionMode } from '../task/TaskExecutionMode'
import type { IMConfig } from '../channel/IMConfigStore'
import type { GitCredentialInput, GitCredentialView } from '../git/GitCredentialStore'
import type { PersistenceHealth } from '../core/persistedJson'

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

/** llm-config 域通道清单:键是语义名(代码内引用),值是 wire 上的 channel 字符串 */
export const llmConfigChannels = {
  list: 'llm-config:list',
  upsert: 'llm-config:upsert',
  test: 'llm-config:test',
} as const

export type LlmConfigChannelKey = keyof typeof llmConfigChannels

/**
 * 请求/响应 schema,口径同 insight/learning 域。
 * upsert/test 的 provider 联合按 handler 实参如实收窄为三家具名厂商
 * (LlmProvider 还含 'openai-compatible',但该域 handler 不接受它)。
 * list/upsert 的响应复用 LlmConfigStore 的领域类型(list 为脱敏视图,
 * upsert 返回 get(provider),未命中时为 undefined)。
 */
export interface LlmConfigChannelSchemas {
  list: {
    request: never
    response: LlmConfig[]
  }
  upsert: {
    request: { provider: 'openai' | 'anthropic' | 'zhipu'; apiKey?: string; defaultModel?: string; apiBaseUrl?: string; enabled: boolean }
    response: LlmConfig | undefined
  }
  test: {
    request: { provider: 'openai' | 'anthropic' | 'zhipu'; prompt?: string }
    response: LlmResponse
  }
}

type LlmConfigSchemaKeysMatchChannelKeys = [keyof LlmConfigChannelSchemas] extends [LlmConfigChannelKey]
  ? ([LlmConfigChannelKey] extends [keyof LlmConfigChannelSchemas] ? true : false)
  : false
const llmConfigSchemaKeysMatchChannelKeys: LlmConfigSchemaKeysMatchChannelKeys = true
void llmConfigSchemaKeysMatchChannelKeys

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

/** crash 域通道清单:本地崩溃报告只读出口(clear 只清已读列表不删磁盘证据) */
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
}

type NovaSchemaKeysMatchChannelKeys = [keyof NovaChannelSchemas] extends [NovaChannelKey]
  ? ([NovaChannelKey] extends [keyof NovaChannelSchemas] ? true : false)
  : false
const novaSchemaKeysMatchChannelKeys: NovaSchemaKeysMatchChannelKeys = true
void novaSchemaKeysMatchChannelKeys


// =====================================================================
// openclaw 域(inc-125:执行引擎,与 gateway 域的进程生命周期分属)
// =====================================================================

/** openclaw 域通道清单:键是语义名(代码内引用),值是 wire 上的 channel 字符串 */
export const openclawChannels = {
  execute: 'openclaw:execute',
  batchExecute: 'openclaw:batch-execute',
  checkPermission: 'openclaw:check-permission',
  getAuditLogs: 'openclaw:get-audit-logs',
  healthCheck: 'openclaw:health-check',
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
  batchExecute: {
    request: OpenClawBatchRequest
    response: OpenClawBatchResult
  }
  checkPermission: {
    request: OpenClawPermissionCheckRequest
    response: OpenClawPermissionCheckResult
  }
  getAuditLogs: {
    // 请求体是裸标量 limit(缺省 100,见 OpenClawGateway.getAuditLogs)
    request: number | undefined
    response: OpenClawAuditLogEntry[]
  }
  healthCheck: {
    request: never
    // 成功路径 version 必有;catch 路径返回无 version 的降级形状
    // (healthy:false / status:'failed'),故 version 如实建模为可选
    response: { healthy: boolean; status: GatewayState; version?: string; timestamp: number; error?: string }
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
