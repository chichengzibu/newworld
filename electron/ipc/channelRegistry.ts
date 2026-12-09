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
 *   · 覆盖 insight 域(14)、learning 域(10,inc-121)、llm-config/routing/crash 域(3/3/4,
 *     inc-122)、gateway 域(8,inc-123)与 nova 域(6,inc-124);其余域按此模式继续增量迁移。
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
