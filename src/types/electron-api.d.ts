/**
 * New World — window.electronAPI 全局类型声明(P0 工程规范批次)
 *
 * 【为什么存在】
 * 渲染端此前到处 `(window as any).electronAPI` —— IPC 面完全脱离类型检查。
 * 本文件把高频命名空间按 electron/preload.ts 的真实签名收编(e2e 里也用
 * 同名 mock, 签名一致), 其余低频命名空间由索引签名兜底, 允许渐进迁移:
 *   - 新代码: 直接 window.electronAPI.models.list() 拿到完整类型
 *   - 旧代码: (window as any) 的写法仍可用, 迁移一个删一个
 *
 * 【同步纪律】preload.ts 改签名时同步本文件 —— 自动化守卫 tests/unit/preload-api-dts-guard.test.ts(单向子集:d.ts 命名空间的方法/属性名必须在 preload 导出中真实存在);PR 模板"涉及 IPC 的改动"项继续提醒。
 *   类型来源: electron/preload.ts(真源), 本文件是其渲染端投影。
 */

/** IPC 统一响应壳(与主进程 IpcServer 约定一致) */
export interface IpcResponse<T> {
  success: boolean
  data?: T
  error?: string
}

/** 崩溃报告数据(inc-167: electron/insight/CrashReport.ts CrashReportData 同形镜像,crash 域 list/get 投影载荷) */
export interface CrashReportData {
  timestamp: string
  type: 'uncaughtException' | 'unhandledRejection' | 'render-process-gone'
  error: { name: string; message: string; stack?: string }
  context?: Record<string, unknown>
  appVersion: string
  platform: string
  arch: string
  nodeVersion: string
  uptimeMs: number
}

export interface ProviderConfig {
  id: string
  name: string
  type: string
  baseUrl?: string
  apiKey?: string
  enabled?: boolean
  timeout?: number
  models?: ModelInfo[]
  createdAt?: number
  updatedAt?: number
}

export interface ModelInfo {
  id: string
  name: string
  capabilities?: string[]
}

export interface ModelTestResult {
  ok: boolean
  latencyMs?: number
  error?: string
  model?: string
}

export interface SkillQualityIssue {
  code: string
  message: string
}

export interface SkillQuality {
  valid: boolean
  errors: SkillQualityIssue[]
  warnings: SkillQualityIssue[]
  checkedAt: number
}

/** 【inc-82】安全扫描单项发现(SkillSecurityScan 启发式规则集) */
export interface SkillSecurityFinding {
  code: string
  severity: 'danger' | 'warn'
  message: string
}

/** 【inc-82】技能安全扫描结果;旧数据可能缺失 */
export interface SkillSecurityScan {
  findings: SkillSecurityFinding[]
  hasDanger: boolean
  hasWarn: boolean
}

export interface SkillSummary {
  id: string
  name: string
  description: string
  enabled: boolean
  triggerKeywords: string[]
  usageCount: number
  successRate: number | null
  fileSize?: number
  /** 【inc-79】结构健康检查(SkillDraftValidator 已安装技能宽松口径);旧数据可能缺失 */
  quality?: SkillQuality
  /** 【inc-82】安全扫描启发式结果(SkillSecurityScan);旧数据可能缺失 */
  security?: SkillSecurityScan
  /** 【inc-82】frontmatter allowed-tools 工具限制声明;undefined = 未声明 */
  allowedTools?: string[]
  /** 【inc-83】高风险允许状态;false/缺失 = 默认门控(不进 L1 清单、load_skill 拒绝) */
  securityApproved?: boolean
}

export interface SkillHistoryEntry {
  id: string
  revision: number
  at: number
}

/** 【inc-430】回退标记:anchor 之后 ts <= at 的消息折叠出历史上下文;置空 = 恢复 */
export interface RewindMarker {
  checkpointId: string
  runId: string
  anchorMessageId: string
  at: number
}

/** 【inc-430】分叉标记:记录本会话由哪个父会话的哪个分叉点派生 */
export interface ForkMarker {
  parentId: string
  checkpointId: string
  at: number
  /** 【inc-430】分叉点检查点的迭代序号(侧栏血缘子行消费;缺失时降级为「来自父会话」) */
  iteration?: number
}

export interface Conversation {
  id: string
  title: string
  providerId?: string
  modelId?: string
  pinned?: boolean
  archived?: boolean
  createdAt?: number
  updatedAt?: number
  /** 【inc-430】回退标记:写入后 anchor 之后 ts <= at 的消息折叠出历史上下文 */
  rewindTo?: RewindMarker
  /** 【inc-430】分叉标记:本会话由父会话哪个分叉点派生 */
  forkInfo?: ForkMarker
}

/** 会话全文检索命中（main 侧排序/摘要后的单会话最佳命中） */
export interface ConversationSearchHit {
  conversationId: string
  title: string
  snippet: string
  timestamp: number
  matchCount: number
  score: number
}

/** agent 真实落盘的成品文件（主进程 stat 得到的真实值） */
export interface ProducedArtifact {
  path: string
  name: string
  mimeType: string
  size: number
  kind: 'document' | 'spreadsheet' | 'presentation' | 'other'
}

export type McpElicitationPrimitive = string | number | boolean

export interface McpElicitationFieldSchema {
  type: 'string' | 'number' | 'integer' | 'boolean'
  title?: string
  description?: string
  default?: McpElicitationPrimitive
  enum?: McpElicitationPrimitive[]
  format?: string
  minLength?: number
  maxLength?: number
  minimum?: number
  maximum?: number
}

export interface McpElicitationPrompt {
  requestId: string
  server: string
  message: string
  requestedSchema: {
    type: 'object'
    properties: Record<string, McpElicitationFieldSchema>
    required?: string[]
  }
}

export interface McpElicitationResponse {
  action: 'accept' | 'decline' | 'cancel'
  content?: Record<string, McpElicitationPrimitive>
}

export interface ChatMessage {
  id: string
  role: 'user' | 'assistant' | 'system' | 'tool'
  content: string
  status?: 'sending' | 'streaming' | 'done' | 'error'
  error?: string
  providerId?: string
  modelId?: string
  timestamp?: number
  usage?: { promptTokens?: number; completionTokens?: number; totalTokens?: number; reasoningTokens?: number }
  /** 【P2】provider 真实回传的思考 token 数；未回传时不存在 */
  thinkingTokens?: number
  /** 本轮 agent 生成的成品，刷新后仍可点击打开 */
  artifacts?: ProducedArtifact[]
  [key: string]: unknown
}

export interface RecoverableRun {
  runId: string
  conversationId: string
  iteration: number
  messageCount: number
  status: 'running' | 'interrupted'
  requiresReconciliation: boolean
}

/** 【inc-430】会话检查点摘要(回退/分叉 UX 的可见面;与主进程 RunCheckpointManager.CheckpointSummary 同构) */
export interface CheckpointSummary {
  id: string
  runId: string
  conversationId: string
  /** appendEvent 写入时落的 ts;缺失为 0(UI 降级为只展示序号) */
  ts: number
  iteration: number
  /** 即将提交的工具名;空数组 = 无待提交工具的快照 */
  pendingTools: string[]
  /** 是否含 sideEffect 待提交调用 */
  guardsSideEffect: boolean
  status: 'running' | 'interrupted' | 'finalized' | 'abandoned'
  /** 该检查点所属 assistant 消息 id;空串 = 无法定位锚点,UI 隐藏回退入口 */
  anchorMessageId: string
}

export interface ChatSettings {
  [key: string]: unknown
}

export interface D1ScreenshotPayload {
  success: boolean
  ts: number
  dataUrl?: string
  width?: number
  height?: number
  sizeBytes?: number
  error?: string
}

export interface MemoryItemSummary {
  id: string
  type: 'core' | 'experience' | 'conversation'
  content: string
  timestamp: number
  tags?: string[]
  importance?: number
}

export interface MemoryEditSummary {
  editId: string
  ts: string
  action: 'add' | 'update' | 'delete' | 'rollback'
  targetId: string
  beforeSummary: string
  afterSummary: string
}

export interface MemoryRollbackResult {
  editId: string
  originalEditId: string
  previousCount: number
  restoredCount: number
}

/** 本地备份清单（主进程校验过 format/version） */
export interface BackupManifestInfo {
  format: string
  version: number
  createdAt: number
  appVersion: string
  includes: string[]
  apiKeysIncluded: boolean
  skillCount: number
  schemaVersions?: Record<string, number>
}

export interface BackupInfo {
  fileName: string
  filePath: string
  createdAt: number
  size: number
  appVersion: string
  apiKeysIncluded: boolean
  version: number
}

export interface BackupCreated {
  filePath: string
  size: number
  manifest: BackupManifestInfo
}

export interface BackupRestoreResult {
  manifest: BackupManifestInfo
  safetyBackupPath: string
  restored: string[]
  redactedKeys: number
  skillCount: number
}

export interface StartupRecoveryRuntimeInfo {
  safeMode: boolean
  reason: 'explicit' | 'requested' | 'crash-loop' | 'fatal-error' | null
  consecutiveUncleanStarts: number
  skipped: string[]
  startedAt: number
  lastHealthyAt: number | null
  lastFailureAt: number | null
  lastFailureReason: string | null
  // inc-373: 安全模式请求状态可见面 —— 一次性请求挂起态透出
  safeModeRequested: boolean
  safeModeRequestReason: string | null
}

export interface UpdateRecoveryRuntimeInfo {
  updatePending: boolean
  currentVersion: string
  rollbackAvailable: boolean
  rollbackTargetVersion: string | null
  pendingTargetVersion: string | null
  lastHealthyVersion: string | null
  lastRollbackAt: number | null
}

export interface GitCredentialSummary {
  id: string
  origin: string
  pathPrefix: string
  username: string
  label?: string
  hasSecret: true
  createdAt: number
  updatedAt: number
}

export interface GitCredentialStatus {
  encryptionAvailable: boolean
  count: number
  maxCredentials: number
  persistence: PersistenceHealthInfo | null
}

/** 日历订阅源脱敏视图（inc-38）：不含口令，附 hasPassword 标志 */
export interface CalendarSourceView {
  id?: string
  url: string
  label?: string
  username?: string
  hasPassword: boolean
}

export interface CalendarConfigData {
  enabled?: boolean
  cacheTtlMs?: number
  sources: CalendarSourceView[]
}

/** 邮箱账号脱敏视图（inc-39）：不含口令/授权码，附 hasPassword 与 configured 标志 */
export interface EmailAccountView {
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

/** 收件箱摘要条目（inc-66） */
export interface EmailInboxMessage {
  uid: string
  subject: string
  from: string
  date: string
}

/** 邮件附件元数据视图（inc-66；与主进程 EmailAttachmentView 同形） */
export interface EmailAttachmentMeta {
  filename: string
  contentType: string
  size: number
  text?: string
  textTruncated?: boolean
}

/** 单封邮件详情视图（inc-66）；html 为原始 HTML 正文，渲染前必须经 EMAIL_SANITIZE_CONFIG 消毒 */
export interface EmailMessageDetail {
  uid: string
  subject: string
  from: string
  to: string
  date: string
  text: string
  attachments?: EmailAttachmentMeta[]
  convertedFromHtml?: boolean
  html?: string
  htmlTruncated?: boolean
}

/** 云盘账号脱敏视图（inc-45）：不含口令，附 hasPassword 与 configured 标志 */
export interface WebDavAccountView {
  enabled?: boolean
  serverUrl?: string
  username?: string
  label?: string
  hasPassword: boolean
  configured: boolean
}

/** GitHub 账号脱敏视图（inc-49）：不含令牌，附 hasToken 与 configured 标志 */
export interface GitHubAccountView {
  enabled?: boolean
  label?: string
  defaultOwner?: string
  defaultRepo?: string
  hasToken: boolean
  configured: boolean
}

export interface PersistenceHealthInfo {
  status: 'healthy' | 'migrated' | 'recovered' | 'protected' | 'write-error'
  filePath: string
  schemaVersion: number
  sourceSchemaVersion?: number
  preservedPath?: string
  error?: string
  detectedAt: number
}

export interface AppRuntimeInfo extends StartupRecoveryRuntimeInfo {
  updateRecovery: UpdateRecoveryRuntimeInfo
  persistence?: {
    config: PersistenceHealthInfo | null
    permissions: PersistenceHealthInfo | null
    chat: PersistenceHealthInfo | null
    llm: PersistenceHealthInfo | null
    im: PersistenceHealthInfo | null
    mcp: PersistenceHealthInfo | null
  }
}

export type AgentRunSource = 'ui' | 'scheduler' | 'im_inbound' | 'headless'
export type AgentRunStatus = 'success' | 'failed' | 'cancelled' | 'unknown'
export type AgentRunCostStatus = 'known' | 'unpriced' | 'no-usage' | 'unavailable'

export interface AgentRunRecord {
  id: string
  runId: string
  source: AgentRunSource
  conversationId: string
  messageId?: string
  provider?: string
  model?: string
  startedAt: number
  endedAt?: number
  durationMs?: number
  status: AgentRunStatus
  iterations: number
  toolCallCount: number
  toolFailureCount: number
  tools: Array<{ name: string; calls: number; failures: number }>
  approvalRequested: number
  approvalApproved: number
  approvalDenied: number
  approvalTimedOut: number
  promptTokens: number
  completionTokens: number
  totalTokens: number
  costUsd: number
  costStatus: AgentRunCostStatus
  appliedSkills: string[]
  errorCode?: string
}

export type AgentRunAnomalyFilter = 'failed' | 'cancelled' | 'incomplete' | 'unpriced' | 'all'

export interface RunTrendBucket {
  dateKey: string
  dayStart: number
  total: number
  success: number
  failed: number
  cancelled: number
  incomplete: number
  terminal: number
  successRate?: number
  p50Ms?: number
  p95Ms?: number
  costUsd: number
  toolCalls: number
  toolFailures: number
}

export interface RunPeriodSummary {
  sampleSize: number
  terminal: number
  success: number
  failed: number
  cancelled: number
  incomplete: number
  successRate?: number
  p50Ms?: number
  p95Ms?: number
  costUsd: number
  toolCalls: number
  toolFailures: number
}

export interface RunTrendRetention {
  maxRuns: number
  stored: number
  oldestAt?: number
  newestAt?: number
}

export interface RunTrendComparison {
  days: number
  currentRange: { from: number; to: number }
  previousRange: { from: number; to: number }
  current: RunPeriodSummary
  previous: RunPeriodSummary
}

export interface RunTrendsResult {
  days: number
  buckets: RunTrendBucket[]
  comparison: RunTrendComparison
  retention: RunTrendRetention
  sampleGate: number
  sampleSufficient: boolean
}

export interface AgentRunRecordView {
  id: string
  runId: string
  source: string
  conversationId: string
  provider?: string
  model?: string
  startedAt: number
  endedAt?: number
  durationMs?: number
  status: string
  iterations: number
  toolCallCount: number
  toolFailureCount: number
  tools: Array<{ name: string; calls: number; failures: number }>
  approvalRequested: number
  approvalApproved: number
  approvalDenied: number
  approvalTimedOut: number
  promptTokens: number
  completionTokens: number
  totalTokens: number
  costUsd: number
  costStatus: string
  appliedSkills: string[]
  errorCode?: string
}

export interface AgentRunAnomaliesResult {
  filter: AgentRunAnomalyFilter
  total: number
  runs: AgentRunRecordView[]
}

/** 【P1-9 多维下钻】维度分桶视图（与 insight/RunBreakdown 的 RunBreakdownResult 同构） */
export interface RunBreakdownBucketView {
  key: string
  sampleSize: number
  terminal: number
  success: number
  failed: number
  cancelled: number
  incomplete: number
  successRate?: number
  p50Ms?: number
  p95Ms?: number
  costUsd: number
  toolCalls: number
  toolFailures: number
}

export interface RunBreakdownResultView {
  dimension: string
  days: number
  windowStart: number
  windowEnd: number
  buckets: RunBreakdownBucketView[]
  distinctCount: number
  truncated: boolean
  sampleGate: number
  sampleSufficient: boolean
  limitations: string[]
}

export interface BudgetForecastEntryView {
  /** Model key (same convention as RunBreakdown's model dimension: provider/model or model) */
  key: string
  samples: number
  /** Average cost per run (USD) */
  avgCostUsd: number
  /** p95 of per-run cost (nearest-rank) */
  p95CostUsd: number
  /** Average total tokens per run */
  avgTotalTokens: number
  confidence: 'low' | 'medium' | 'high'
}

export interface BudgetForecastResultView {
  days: number
  windowStart: number
  windowEnd: number
  /** Sample threshold; models below this threshold produce no entries */
  minSamples: number
  entries: BudgetForecastEntryView[]
  attributedRuns: number
  pricedRuns: number
  unpricedRuns: number
  unattributedRuns: number
  excludedRuns: number
  limitations: string[]
}

/** 【inc-88】路由证据条目(与 insight/RoutingEvidence 的 RoutingEvidenceEntry 同构) */
export interface RoutingEvidenceEntryView {
  /** Provider config id (same key space as routing candidates; not provider type) */
  providerId: string
  samples: number
  successes: number
  failures: number
  /** successes / samples, rounded to 4 decimals */
  successRate: number
  /** Avg per-run duration (ms, includes tool execution and approvals); null when no valid durations */
  avgDurationMs: number | null
  /** Runs with known pricing among samples */
  pricedRuns: number
  /** Avg cost per run (USD); null when no priced samples */
  avgCostUsd: number | null
  confidence: 'low' | 'medium' | 'high'
}

/** 【inc-88】路由证据结果(与 insight/RoutingEvidence 的 RoutingEvidenceResult 同构) */
export interface RoutingEvidenceResultView {
  days: number
  windowStart: number
  windowEnd: number
  /** Sample threshold; providers below this threshold produce no entries */
  minSamples: number
  entries: RoutingEvidenceEntryView[]
  attributedRuns: number
  excludedRuns: number
  unattributedRuns: number
  limitations: string[]
  /** 【inc-92】模型级证据下钻(附加字段;旧主进程响应无此字段,消费端需容错) */
  models?: ModelRoutingEvidenceResultView
}

/** 【inc-92】模型级证据条目(与 insight/RoutingEvidence 的 ModelRoutingEvidenceEntry 同构) */
export interface ModelRoutingEvidenceEntryView {
  providerId: string
  model: string
  samples: number
  successes: number
  failures: number
  /** successes / samples, rounded to 4 decimals */
  successRate: number
  /** Avg per-run duration (ms); null when no valid durations */
  avgDurationMs: number | null
  /** Runs with known pricing among samples */
  pricedRuns: number
  /** Avg cost per run (USD); null when no priced samples */
  avgCostUsd: number | null
  confidence: 'low' | 'medium' | 'high'
}

/** 【inc-92】模型级证据结果(观测看板下钻展示;仅数据层,不参与模型选型) */
export interface ModelRoutingEvidenceResultView {
  days: number
  windowStart: number
  windowEnd: number
  minSamples: number
  entries: ModelRoutingEvidenceEntryView[]
  attributedRuns: number
  /** Runs with provider attribution but missing model field (no entry produced) */
  unattributedModelRuns: number
  excludedRuns: number
  unattributedRuns: number
  limitations: string[]
}

export interface MetricsExportResult {
  format: 'json' | 'csv'
  filename: string
  content: string
}

export type FailureAttributionCategory =
  | 'checkpoint'
  | 'fail-closed'
  | 'approval'
  | 'tool'
  | 'exception'
  | 'run-error'
  | 'unknown'

export interface FailureAttributionBucket {
  category: FailureAttributionCategory
  count: number
  rate?: number
  samples: string[]
}

export interface FailureAttributionResult {
  totalFailures: number
  attributed: number
  buckets: FailureAttributionBucket[]
  limitations: string[]
}

export type TrendAlertRuleId =
  | 'consecutive-failures'
  | 'success-rate-low'
  | 'p95-slow'
  | 'error-spike'
  | 'cost-burn'
  | 'forecast-cost-high'

export type TrendAlertSeverity = 'critical' | 'warning'

export interface TrendAlertEvent {
  id: string
  ruleId: TrendAlertRuleId
  severity: TrendAlertSeverity
  title: string
  message: string
  firedAt: number
  runIds: string[]
  snapshot: Record<string, number>
}

export interface TrendAlertSuppression {
  ruleId: TrendAlertRuleId
  reason: string
}

/** 【P1-9 趋势告警 v2】可自定义的告警阈值(与 insight/TrendAlerts 的 TrendAlertThresholds 同构) */
export interface TrendAlertThresholdsView {
  consecutiveFailures: { count: number }
  successRate: { minSamples: number; thresholdPercent: number }
  p95: { minSamples: number; thresholdMs: number }
  spike: { minSamplesPerWindow: number; spikePercentPoints: number }
  cost: { minKnownRuns: number; thresholdUsd: number }
  forecast: { minSamples: number; thresholdUsd: number }
}

export interface TrendAlertsView {
  notificationsEnabled: boolean
  cooldownMinutes: number
  rules: Array<{
    id: TrendAlertRuleId
    title: string
    description: string
    severity: TrendAlertSeverity
    enabled: boolean
    lastFiredAt: number | null
  }>
  recentAlerts: TrendAlertEvent[]
  suppressed: TrendAlertSuppression[]
  evaluatedAt: number | null
  limitations: string[]
  /** 【P1-9 趋势告警 v2】当前生效的自定义阈值(UI 编辑回显;窗口/冷却不在此列) */
  thresholds: TrendAlertThresholdsView
}

/** 【用户画像 v2/v3】运行账本归纳的统计画像视图(与 hermes/UserProfile 的 UserProfileStats 同构) */
export interface UserProfileStatsView {
  totalRuns: number
  decidedRuns: number
  successRuns: number
  successRate: number | null
  avgDurationMs: number | null
  periodStart: number | null
  periodEnd: number | null
  topModels: Array<{ provider: string; model: string; uses: number }>
  topSkills: Array<{ name: string; uses: number }>
  topHours: Array<{ hour: number; runs: number }>
  topTools: Array<{ name: string; calls: number; failures: number }>
  approvalStats: { requested: number; approved: number; denied: number; timedOut: number } | null
  topErrorCodes: Array<{ errorCode: string; runs: number }>
  avgIterations: number | null
}

/** 【用户画像 v2】画像视图 + 归纳门槛(渲染层按同一门槛标注样本不足) */
export interface UserProfileView {
  stats: UserProfileStatsView
  minRuns: number
}

export interface AgentRunMetricsReport {
  summary: {
    source: 'agent_run_metrics'
    sampleSize: number
    sampleGate: number
    sampleSufficient: boolean
    completedRuns: number
    successRate?: number
    failureRate?: number
    cancellationRate?: number
    failedRuns: number
    cancelledRuns: number
    incompleteRuns: number
    completionTime: { sampleSize: number; p50Ms?: number; p95Ms?: number }
    approval: {
      runsWithRequest: number
      requested: number
      approved: number
      denied: number
      timedOut: number
      requestRate?: number
      rejectionRate?: number
    }
    cost: {
      totalTokens: number
      promptTokens: number
      completionTokens: number
      totalCostUsd: number
      knownCostRuns: number
      unpricedRuns: number
      coverageRate?: number
    }
    toolCalls: number
    toolFailures: number
    toolFailureRate?: number
    bySource: Array<Record<string, unknown>>
    byToolCategory: Array<Record<string, unknown>>
    limitations: string[]
  }
  recent: AgentRunRecord[]
  persistence: PersistenceHealthInfo | null
}

/**
 * 插件 SDK 类型(与 electron/plugin/PluginTypes.ts 同构)。
 * 信任模型:启用插件在主进程内执行,无沙箱;工具默认走 ToolGate 确认门。
 */
export interface PluginToolContribution {
  name: string
  description: string
  parameters?: Record<string, unknown>
  requiresPermission?: boolean
  sideEffect?: boolean
}

export interface PluginManifest {
  id: string
  name: string
  version: string
  description: string
  author?: string
  license?: string
  main: string
  permissions?: string[]
  contributes?: { tools?: PluginToolContribution[] }
}

export type PluginState = 'disabled' | 'active' | 'error' | 'deactivated'

export interface PluginRecord {
  manifest: PluginManifest
  dir: string
  enabled: boolean
  state: PluginState
  tools: string[]
  error?: string
  activatedAt?: number
}

/** 用户级生命周期 hook 规则(electron/hooks/HookTypes.ts HookRule 同形镜像,inc-413) */
export interface HookRule {
  id: string
  event: 'PreToolUse' | 'PostToolUse'
  /** 工具名匹配器:'*' 全匹配;逗号分隔;每段支持尾随 '*' 前缀通配 */
  matcher: string
  command: string
  timeoutMs: number
  enabled: boolean
}

/** hooks 存储快照(list/setEnabled/add/update/remove 统一响应载荷) */
export interface HookSnapshot {
  enabled: boolean
  rules: HookRule[]
}

/** 单次 hook 运行的审计/回报条目(HookOutcome 同形镜像) */
export interface HookOutcome {
  ruleId: string
  event: 'PreToolUse' | 'PostToolUse'
  toolName: string
  decision: 'allow' | 'block' | 'error'
  reason?: string
  exitCode: number | null
  durationMs: number
  timedOut: boolean
  stdoutTruncated: boolean
  stderrTruncated: boolean
  /** 仅「试运行」携带: 供面板核对输出 */
  stdout?: string
  stderr?: string
}

export interface PluginSyncResult {
  added: string[]
  skipped: string[]
}

export interface PluginEnableResult {
  plugin: PluginRecord
  sync: PluginSyncResult | null
}

export interface PluginDisableResult {
  plugin: PluginRecord
  removed: number
}

export interface PluginRefreshResult {
  plugins: PluginRecord[]
  sync: PluginSyncResult | null
}

/** zip 包安装插件的结果(plugins 为 refresh 后的最新列表) */
export interface PluginInstallResult {
  pluginId: string
  dir: string
  plugins: PluginRecord[]
}

/** 用户 Office 模板目录条目(内置/用户共用形状) */
export interface OfficeTemplateCatalogEntry {
  id: string
  label: string
  description: string
  author?: string
  fileName?: string
  /** 母版导入来源文件名(仅母版导入条目有) */
  importedFrom?: string
  /** 母版格式(仅母版导入条目有) */
  importedFormat?: 'word' | 'spreadsheet' | 'presentation'
}

/** 清单无效的模板条目(如实列出,不静默丢弃) */
export interface OfficeTemplateCatalogError {
  fileName: string
  error: string
}

/** 模板目录视图:内置 + 用户 + 无效条目 */
export interface OfficeTemplateCatalogView {
  builtin: OfficeTemplateCatalogEntry[]
  user: OfficeTemplateCatalogEntry[]
  errors: OfficeTemplateCatalogError[]
}

/** 模板主题令牌(内置/用户共用;颜色为不带 # 的 6 位 hex) */
export interface OfficeTemplateTheme {
  id: string
  label: string
  description: string
  fontFamily: string
  titleFontFamily: string
  primary: string
  primaryDark: string
  accent: string
  highlight: string
  surface: string
  surfaceAlt: string
  text: string
  muted: string
  border: string
}
/** 高频命名空间的精确签名(与 preload.ts 逐字对齐) */
export interface NWElectronAPI {
  insight: {
    costToday: () => Promise<IpcResponse<{
      totalCostUsd: number
      totalTokens: number
      totalInputTokens: number
      totalOutputTokens: number
      byModel: Record<string, number>
      recent: unknown[]
      stub: boolean
    }>>
    getPricing: () => Promise<IpcResponse<Array<Record<string, unknown>>>>
    setPricing: (payload: {
      model: string
      inputPer1kUsd: number
      outputPer1kUsd: number
    }) => Promise<IpcResponse<Record<string, unknown>>>
    agentRuns: (limit?: number) => Promise<IpcResponse<AgentRunMetricsReport>>
    /** 【P1-9】趋势聚合：按天分桶 + 周期对比 + 保留元数据 */
    agentRunsTrends: (days?: number) => Promise<IpcResponse<RunTrendsResult>>
    /** 【P1-9】异常下钻：有界列表（最新在前），total 为命中总数 */
    agentRunsAnomalies: (payload?: { filter?: AgentRunAnomalyFilter | string; limit?: number }) => Promise<IpcResponse<AgentRunAnomaliesResult>>
    /** 【P1-9】多维下钻：按维度分桶聚合（与趋势同窗口，top 截断如实标注） */
    agentRunsBreakdown: (payload?: { dimension?: string; days?: number; top?: number }) => Promise<IpcResponse<RunBreakdownResultView>>
    /** 【P1-6】Budget forecast: per-model cost/token evidence aggregated from ledger samples (display only, not used for selection) */
    agentRunsBudgetForecast: (payload?: { days?: number }) => Promise<IpcResponse<BudgetForecastResultView>>
    /** 【inc-88】路由证据:按 provider 配置 id 聚合账本终态 run 证据(v1 仅数据层,不参与选型) */
    agentRunsRoutingEvidence: (payload?: { days?: number }) => Promise<IpcResponse<RoutingEvidenceResultView>>
    /** 【P1-9】指标导出：JSON 快照或 CSV 明细 */
    exportMetrics: (payload?: { format?: 'json' | 'csv'; days?: number }) => Promise<IpcResponse<MetricsExportResult>>
    /** 【P1】失败归因：失败 run 的规则化主归因类别（相关性证据） */
    agentRunsAttribution: () => Promise<IpcResponse<FailureAttributionResult>>
    /** 【用户画像 v2】账本归纳的统计画像(只读派生) */
    userProfile: () => Promise<IpcResponse<UserProfileView>>
    /** 【P1-9】趋势告警视图：规则开关 + 最近告警 + 抑制清单 + 限制说明 */
    alertsView: () => Promise<IpcResponse<TrendAlertsView>>
    /** 【P1-9】趋势告警配置：单规则启停或系统通知总开关 */
    alertsConfig: (payload: { ruleId?: string; enabled?: boolean; notificationsEnabled?: boolean; thresholds?: TrendAlertThresholdsView }) => Promise<IpcResponse<TrendAlertsView>>
  }

  /** 插件 SDK 管理(信任模型见类型注释:主进程内执行,无沙箱) */
  plugin: {
    list: () => Promise<IpcResponse<PluginRecord[]>>
    get: (id: string) => Promise<IpcResponse<PluginRecord>>
    enable: (id: string) => Promise<IpcResponse<PluginEnableResult>>
    disable: (id: string) => Promise<IpcResponse<PluginDisableResult>>
    refresh: () => Promise<IpcResponse<PluginRefreshResult>>
    install: (zipPath: string) => Promise<IpcResponse<PluginInstallResult>>
  }

  /** 用户级生命周期 hooks(inc-413;命令以用户权限在本机 shell 执行,总开关可一键停用) */
  hooks: {
    list: () => Promise<IpcResponse<HookSnapshot>>
    setEnabled: (enabled: boolean) => Promise<IpcResponse<HookSnapshot>>
    add: (payload: { event: HookRule['event']; matcher: string; command: string; timeoutMs?: number; enabled?: boolean }) => Promise<IpcResponse<HookSnapshot>>
    update: (id: string, patch: Partial<Pick<HookRule, 'event' | 'matcher' | 'command' | 'timeoutMs' | 'enabled'>>) => Promise<IpcResponse<HookSnapshot>>
    remove: (id: string) => Promise<IpcResponse<HookSnapshot>>
    test: (id: string) => Promise<IpcResponse<{ outcome: HookOutcome }>>
  }

  /** MCP 暴露开关(inc-416;v1 只读三工具,默认关闭,调用仍走 OpenClaw 权限校验与审计) */
  mcpExposure: {
    status: () => Promise<IpcResponse<{ enabled: boolean; updatedAt: number | null; scriptPath: string | null; gatewayPort: number }>>
    setEnabled: (enabled: boolean) => Promise<IpcResponse<{ enabled: boolean; updatedAt: number | null }>>
  }

  /** 用户 Office 模板目录(惰性数据,无可执行代码;含 OOXML 母版导入) */
  officeTemplate: {
    list: () => Promise<IpcResponse<OfficeTemplateCatalogView>>
    refresh: () => Promise<IpcResponse<OfficeTemplateCatalogView>>
    remove: (id: string) => Promise<IpcResponse<OfficeTemplateCatalogView>>
    preview: (id: string) => Promise<IpcResponse<OfficeTemplateTheme>>
    importMaster: (filePath: string) => Promise<IpcResponse<{
      entry: OfficeTemplateCatalogEntry
      view: OfficeTemplateCatalogView
    }>>
  }

  // ========== 应用信息 ==========
  app: {
    /** app:version handler 返回 { success, data }，与 preload 真源一致 */
    getVersion: () => Promise<IpcResponse<string>>
    getPlatform: () => string
    getRuntimeInfo: () => Promise<IpcResponse<AppRuntimeInfo>>
    restartNormal: () => Promise<IpcResponse<boolean>>
    rollbackUpdate: () => Promise<IpcResponse<{ targetVersion: string }>>
    requestSafeMode: () => Promise<IpcResponse<boolean>>
    // inc-372: 安全模式请求取消面 —— 取消待处理的一次性请求(诚实返回 data.canceled)
    cancelSafeModeRequest: () => Promise<IpcResponse<{ canceled: boolean }>>
    /** inc-169: 设置页「开机自启」——isAutoLaunch 读 OS 真实状态;setAutoLaunch 动作信封(非打包环境失败关闭) */
    isAutoLaunch: () => Promise<IpcResponse<boolean>>
    setAutoLaunch: (enabled: boolean) => Promise<IpcResponse<void>>
  }

  // ========== IM 通道(v4.13: 收编入站状态，供 IM 管理页展示真实连通性) ==========
  channel: {
    /** 各通道入站真实状态 —— key 是通道 kind，running 表示入站循环是否在跑 */
    inboundStatus: () => Promise<IpcResponse<Record<string, {
      running: boolean
      messages: number
      /** inc-25/28/30/32/34：企业微信/飞书/钉钉/微信公众号/WhatsApp 回调端点状态（仅回调配置齐备且启用时存在） */
      callback?: { running: boolean; host: string; port: number; path: string; accepted: number; rejected: number; portSource?: 'configured' | 'ephemeral'; lastError?: string; lastAcceptedAt?: number }
    }>>>
    /** inc-239: 发送失败台账(dead letter) —— 跨重启可见; payload 存在才可重投 */
    sendFailureLedger: () => Promise<IpcResponse<Array<{
      id: string
      channelId: string
      ts: number
      error: string
      partial: boolean
      sentChunks?: number
      totalChunks?: number
      /** 【inc-291】部分失败前已实际投递块的平台 id（缺位 = 旧版快照记录无证据 / 通道无法回报 id） */
      sentChunkIds?: string[]
      cooldownArmed: boolean
      rejectedByCooldown: boolean
      cooldownRemainingMs: number
      attempts: number
      /** inc-241: 投递确定性(传输层判定; 旧版快照记录可缺位) */
      certainty?: 'definitely-not-delivered' | 'possibly-delivered' | 'unknown'
      /** inc-270: 调度终端核算(缺位 = 旧版快照记录无核算) */
      dispatch?: { outcome: 'sent' } | { outcome: 'suppressed'; reason: 'cooldown-gate' | 'channel-missing' } | { outcome: 'failed' | 'unknown'; stage: 'platform_send' | 'queue' | 'unknown'; sentBeforeError: boolean }
      payload?: { to: string; from?: string; text: string }
    }>>>
    /** inc-239: 死信重投 —— 按原目标原文本重发一次 */
    sendFailureResend: (id: string) => Promise<IpcResponse<{ ok: boolean; kind: 'reconciled' | 'resubmitted' | 'failed' | 'not-found' | 'unrecoverable'; error?: string; duplicated?: boolean }>>
    /** 【inc-327】附件投递台账 —— 逐路径诚实结果可见(根守卫丢弃/无上传面/上传失败均如实入账; 持久化有界环, 跨重启可恢复) */
    attachDeliveryLedger: () => Promise<IpcResponse<Array<{
      id: string
      atMs: number
      channelKind: string
      channelId: string
      targetUserId: string
      requestedCount: number
      outcomes: Array<{ path: string; ok: boolean; error?: string; messageId?: string }>
      /** 【inc-328】重投血缘: 本次尝试指向的原始台账条目 id(缺位 = 原始投递) */
      sourceId?: string
    }>>>
    /** 【inc-328】附件重投面 —— 失败附件重新投递(openclaw dead-letter resubmit kind 状态机等价; 重投尝试入账 sourceId 血缘) */
    attachDeliveryResubmit: (id: string) => Promise<IpcResponse<{
      kind: 'resubmitted' | 'upload-partial' | 'upload-failed' | 'not-found' | 'nothing-to-resubmit' | 'no-upload-surface'
      id: string
      outcomes?: Array<{ path: string; ok: boolean; error?: string; messageId?: string }>
      error?: string
    }>>
    /** 【inc-332】附件自动重试观测面 —— 调度快照(id/attempt/下次重试/在途; openclaw nextRetryAt 纪律等价) */
    attachRetryStatus: () => Promise<IpcResponse<Array<{
      id: string
      attempt: number
      running: boolean
      nextRetryAt?: number
    }>>>
    /** 【inc-338】EventBus 历史面 —— 近期事件观测(有界环 100 条仅进程内; 载荷超限诚实截断 truncated=true) */
    eventHistory: (opts?: { topic?: string; limit?: number }) => Promise<IpcResponse<Array<{
      id: string
      topic: string
      timestamp: number
      source?: string
      payload: unknown
      truncated?: boolean
    }>>>
    /** inc-240: 失败冷却态 —— 每通道冷却截止/连续失败数 */
    sendGuardState: () => Promise<IpcResponse<Array<{
      channelId: string
      displayName: string
      inCooldown: boolean
      cooldownUntil?: number
      remainingMs: number
      consecutiveFailures: number
      /** inc-267: 未送达失败回执追踪(缺位 = 无) */
      noticeTraces?: Array<{ scopeKey: string; atMs: number; error: string }>
    }>>>
    /** inc-287: bot 线程所有权展示面 —— bot 线程参与(出站跟踪)事实依据与提及策略; entries 为最近 200 条(ownedAt 降序), total 为全量 */
    threadOwnershipList: () => Promise<IpcResponse<{
      total: number
      entries: Array<{ channelId: string; conversationId: string; threadId: string; ownedAt: number }>
    }>>
    /** 【inc-294】消息反应操作面 —— 锚定平台消息 id 调通道 reaction 原语(add/remove; 无原语通道诚实拒绝) */
    messageReact: (req: { channelId: string; chatRef: string; messageRef: string; emoji: string; action?: 'add' | 'remove' }) => Promise<IpcResponse<{ ok: boolean; error?: string }>>
    /** 【inc-295】会话允许反应预取 —— 反应操作前知悉会话允许集(supported=false = 通道无预取原语; allowed 缺位 = 平台未回报) */
    allowedReactions: (req: { channelId: string; chatRef: string }) => Promise<IpcResponse<{ ok: boolean; supported: boolean; allowed?: string[]; error?: string }>>
    messageReactions: (req: { channelId: string; chatRef: string; messageRef: string; includeOperators?: boolean }) => Promise<IpcResponse<{ ok: boolean; supported: boolean; reactions?: Array<{ emoji: string; count: number; operators?: Array<{ id: string; kind: 'app' | 'user' | 'unknown'; name?: string }> }>; error?: string }>>
    reactionRemoveOwn: (req: { channelId: string; chatRef: string; messageRef: string }) => Promise<IpcResponse<{ ok: boolean; supported: boolean; removed?: string[]; error?: string }>>
    messageAction: (req: { channelId: string; chatRef: string; messageRef: string; action: 'edit' | 'delete' | 'pin' | 'unpin'; text?: string }) => Promise<IpcResponse<{ ok: boolean; supported: boolean; error?: string }>>
    pinnedMessages: (req: { channelId: string; chatRef: string }) => Promise<IpcResponse<{ ok: boolean; supported: boolean; pinned?: Array<{ messageRef: string; pinnedBy?: string; pinnedAtMs?: number }>; error?: string }>>
    /** 【inc-307 → inc-311】入站反应事件留痕(持久化快照(persistedJson 原子写, 跨重启保留, 有界 200)) */
    reactionEvents: (req: { channelId: string; limit?: number }) => Promise<IpcResponse<{ ok: boolean; supported: boolean; events?: Array<{ chatRef: string; messageRef: string; operatorId?: string; added: string[]; removed: string[]; atMs?: number }>; error?: string }>>
    /** 【inc-316】入站置顶事件留痕(持久化快照(persistedJson 原子写, 跨重启保留, 有界 200)) */
    pinEvents: (req: { channelId: string; limit?: number }) => Promise<IpcResponse<{ ok: boolean; supported: boolean; events?: Array<{ chatRef: string; messageRef: string; operatorId?: string; action: 'pinned' | 'unpinned'; itemType?: string; atMs?: number }>; error?: string }>>
    /** 通道列表(启用/健康状态) */
    list: () => Promise<IpcResponse<Array<{
      id: string
      name: string
      kind: string
      enabled: boolean
      healthy: boolean
      healthError?: string
      /** 【inc-294】消息反应原语能力(UI 反应面板诚实显隐依据) */
      canReact: boolean
    }>>>
    /** Telegram 长轮询状态 */
    pollerStatus?: () => Promise<IpcResponse<{ running: boolean; offset: number; polls: number }>>
    [key: string]: unknown
  }

  channelWebhook: {
    get: () => Promise<IpcResponse<{
      config: {
        enabled: boolean
        host: string
        port: number
        basePath: string
        tlsEnabled: boolean
        tlsConfigured: boolean
        maxBodyBytes: number
        clockSkewMs: number
        replayWindowMs: number
        channels: Array<{
          kind: string
          enabled: boolean
          keys: Array<{
            id: string
            state: 'active' | 'grace' | 'revoked' | 'expired'
            createdAt: number
            notAfter?: number
            revokedAt?: number
          }>
        }>
      }
      status: {
        running: boolean
        host: string
        port: number
        basePath: string
        protocol: 'http' | 'https'
        accepted: number
        rejected: number
        lastAcceptedAt?: number
        lastRejectedAt?: number
        lastErrorCode?: string
      }
    }>>
    saveSettings: (settings: {
      enabled?: boolean
      host?: string
      port?: number
      basePath?: string
      tlsEnabled?: boolean
      tlsCertificatePath?: string | null
      tlsPrivateKeyPath?: string | null
      maxBodyBytes?: number
      clockSkewMs?: number
      replayWindowMs?: number
    }) => Promise<IpcResponse<unknown>>
    setChannel: (args: {
      channelKind: string
      enabled: boolean
    }) => Promise<IpcResponse<void>>
    rotateKey: (args: {
      channelKind: string
      overlapMs?: number
    }) => Promise<IpcResponse<{
      keyId: string
      secret: string
      overlapUntil?: number
    }>>
    revokeKey: (args: {
      channelKind: string
      keyId: string
    }) => Promise<IpcResponse<{ revoked: boolean }>>
    status: () => Promise<IpcResponse<{
      config: {
        enabled: boolean
        host: string
        port: number
        basePath: string
        tlsEnabled: boolean
        tlsConfigured: boolean
        maxBodyBytes: number
        clockSkewMs: number
        replayWindowMs: number
        channels: Array<{
          kind: string
          enabled: boolean
          keys: Array<{
            id: string
            state: 'active' | 'grace' | 'revoked' | 'expired'
            createdAt: number
            notAfter?: number
            revokedAt?: number
          }>
        }>
        updatedAt: number
        persistence: {
          status: string
          filePath?: string
          schemaVersion?: number
          error?: string
          detectedAt?: number
        } | null
      }
      status: {
        running: boolean
        host: string
        port: number
        basePath: string
        protocol: 'http' | 'https'
        accepted: number
        rejected: number
        lastAcceptedAt?: number
        lastRejectedAt?: number
        lastErrorCode?: string
      }
    }>>
  }

  // ========== 错误台账(P0 工程规范可观测性) ==========
  errors: {
    report: (record: { kind?: string; message: string; source?: string; stack?: string }) =>
      Promise<{ success: boolean; error?: string }>
    summary: () => Promise<{ success: boolean; data?: { total: number; counts: Record<string, number>; recent: unknown[] }; error?: string }>
  }

  // ========== 网关（本机集成令牌与生命周期） ==========
  gateway: {
    getAuthToken: () => Promise<IpcResponse<{ token: string | null }>>
    [key: string]: unknown
  }

  // ========== 技能 ==========
  skills: {
    list: () => Promise<IpcResponse<SkillSummary[]>>
    toggle: (id: string, enabled: boolean) => Promise<IpcResponse<boolean>>
    /** 【inc-83】高风险技能允许:被安全扫描标记高危的技能默认不可用,须用户显式允许 */
    setSecurityApproval: (id: string, approved: boolean) => Promise<IpcResponse<boolean>>
    [key: string]: unknown
  }

  // ========== 学习闭环 / 技能自进化 ==========
  learning: {
    reviseSkill: (payload: {
      skillId: string
      additions: string[]
      note: string
      source?: 'observation' | 'correction'
    }) => Promise<IpcResponse<{ revision?: number; historyId?: string }>>
    getSkillHistory: (skillId: string) => Promise<IpcResponse<SkillHistoryEntry[]>>
    rollbackSkill: (payload: { skillId: string; historyId: string }) => Promise<IpcResponse<{
      revision?: number
    }>>
    [key: string]: unknown
  }

  // ========== Hermes 记忆与编辑审计 ==========
  hermes: {
    getMemories: () => Promise<IpcResponse<{
      coreMemory: string
      experienceMemory: string
      memories: MemoryItemSummary[]
    }>>
    saveCoreMemory: (content: string) => Promise<IpcResponse<void>>
    listEdits: (limit?: number) => Promise<IpcResponse<MemoryEditSummary[]>>
    rollbackEdit: (editId: string) => Promise<IpcResponse<MemoryRollbackResult>>
    embedding: {
      get: () => Promise<IpcResponse<{
        config: Record<string, unknown>
        model: string
        realVectors: boolean
      }>>
      set: (cfg: Record<string, unknown>) => Promise<IpcResponse<unknown>>
      detect: (baseUrl?: string) => Promise<IpcResponse<{
        available: boolean
        models: string[]
        error?: string
      }>>
      test: (opts?: Record<string, unknown>) => Promise<IpcResponse<unknown>>
    }
  }

  // ========== 模型管理 ==========
  models: {
    list: () => Promise<IpcResponse<ProviderConfig[]>>
    getTemplates: () => Promise<IpcResponse<Array<{ name: string; type: string; defaultConfig: Partial<ProviderConfig> }>>>
    get: (id: string) => Promise<IpcResponse<ProviderConfig>>
    add: (data: Omit<ProviderConfig, 'id' | 'createdAt' | 'updatedAt'>) => Promise<IpcResponse<ProviderConfig>>
    update: (id: string, updates: Partial<ProviderConfig>) => Promise<IpcResponse<ProviderConfig>>
    delete: (id: string) => Promise<IpcResponse<boolean>>
    toggle: (id: string, enabled: boolean) => Promise<IpcResponse<boolean>>
    test: (providerId: string, modelId?: string) => Promise<IpcResponse<ModelTestResult>>
    syncOllama: (providerId: string) => Promise<IpcResponse<ModelInfo[]>>
    fetch: (providerId: string) => Promise<IpcResponse<{ models: ModelInfo[]; error?: string }>>
  }

  // ========== 聊天管理 ==========
  chat: {
    conversations: () => Promise<IpcResponse<Conversation[]>>
    getConversation: (id: string) => Promise<IpcResponse<Conversation>>
    createConversation: (data?: { title?: string; providerId?: string; modelId?: string }) =>
      Promise<IpcResponse<Conversation>>
    updateConversation: (id: string, updates: Partial<Conversation>) => Promise<IpcResponse<Conversation>>
    deleteConversation: (id: string) => Promise<IpcResponse<boolean>>
    archiveConversation: (id: string) => Promise<IpcResponse<Conversation>>
    pinConversation: (id: string, pinned: boolean) => Promise<IpcResponse<Conversation>>
    searchConversations: (query: string, options?: { limit?: number }) =>
      Promise<IpcResponse<ConversationSearchHit[]>>
    sendMessage: (conversationId: string, content: string, providerId?: string, modelId?: string, clientMessageId?: string) =>
      Promise<IpcResponse<ChatMessage>>
    sendScreenshotMessage: (
      conversationId: string,
      question: string,
      imageDataUrl: string,
      providerId?: string,
      modelId?: string,
      clientMessageId?: string,
    ) => Promise<IpcResponse<ChatMessage>>
    stopGeneration: (conversationId: string) => Promise<IpcResponse<void>>
    continueGeneration: (conversationId: string) => Promise<IpcResponse<void>>
    listRecoverableRuns: (conversationId?: string) => Promise<IpcResponse<RecoverableRun[]>>
    abandonRecoverableRun: (conversationId: string, runId: string) => Promise<IpcResponse<boolean>>
    getLastModel: () => Promise<IpcResponse<{ providerId: string | null; modelId: string | null }>>
    getSettings: () => Promise<IpcResponse<ChatSettings>>
    updateSettings: (settings: Partial<ChatSettings>) => Promise<IpcResponse<ChatSettings>>
    /** 流式事件订阅(签名宽松: 事件种类多, 由主进程 payload 自描述) */
    onMessage: (callback: (data: { conversationId: string; message: ChatMessage }) => void) => void
    onScreenshotCaptured: (callback: (payload: D1ScreenshotPayload) => void) => (() => void) | void
    onToolConfirm?: (callback: (data: {
      requestId: string
      conversationId: string
      runId: string
      toolName: string
      prompt: string
      createdAt: number
      timeoutMs: number
    }) => void) => (() => void) | void
    confirmToolRequest?: (requestId: string, confirmed: boolean) => Promise<IpcResponse<boolean>>
    /** 真实 token usage (与主进程 CostTracker 记账同源), 预算/遥测刷新用 */
    onUsage?: (callback: (data: {
      conversationId: string
      usage: {
        promptTokens: number
        completionTokens: number
        totalTokens: number
        reasoningTokens?: number
        model: string
        contextWindow?: number
      }
    }) => void) => (() => void) | void
    [key: string]: ((callback?: (...args: unknown[]) => void) => void) | unknown
  }

  // ========== 全局配置 ==========
  config: {
    get: (key: string) => Promise<IpcResponse<unknown>>
    set: (key: string, value: unknown) => Promise<IpcResponse<boolean>>
    getAll: () => Promise<IpcResponse<Record<string, unknown>>>
    // inc-374: 对话框记忆清除面 —— 对话框路径记忆双键的专用清除入口(诚实返回双键是否有记忆)
    clearDialogMemory: () => Promise<IpcResponse<{ cleared: { exportPath: boolean; importPath: boolean } }>>
  }

  // ========== 私有 HTTPS Git 凭据 ==========
  gitCredentials: {
    list: () => Promise<IpcResponse<GitCredentialSummary[]>>
    status: () => Promise<IpcResponse<GitCredentialStatus>>
    save: (input: {
      id?: string
      origin: string
      pathPrefix?: string
      username: string
      secret: string
      label?: string
    }) => Promise<IpcResponse<GitCredentialSummary>>
    remove: (id: string) => Promise<IpcResponse<{ removed: boolean }>>
  }

  // ========== 连接器配置（日历订阅源、邮箱账号；get 回脱敏视图，save 口令只写主进程） ==========
  connectorCalendar: {
    get: () => Promise<IpcResponse<CalendarConfigData>>
    save: (input: {
      enabled?: boolean
      cacheTtlMs?: number
      sources: Array<{ id?: string; url: string; label?: string; username?: string; password?: string }>
    }) => Promise<IpcResponse<CalendarConfigData>>
    test: (input: { url: string; username?: string; password?: string }) => Promise<IpcResponse<{ eventCount: number }>>
    /** inc-63 撤销授权：清空全部订阅源与口令（主动清除凭据的唯一入口） */
    revoke: () => Promise<IpcResponse<CalendarConfigData>>
  }

  connectorEmail: {
    get: () => Promise<IpcResponse<EmailAccountView>>
    save: (input: {
      enabled?: boolean
      host?: string
      port?: number
      username?: string
      password?: string
      mailbox?: string
      label?: string
      smtpHost?: string
      smtpPort?: number
    }) => Promise<IpcResponse<EmailAccountView>>
    test: (input: { host?: string; port?: number; username?: string; password?: string; mailbox?: string }) => Promise<IpcResponse<{ messageCount: number }>>
    /** inc-63 撤销授权：清除邮箱账号与授权码，回空视图（configured=false） */
    revoke: () => Promise<IpcResponse<EmailAccountView>>
    /** inc-66 邮箱查看：收件箱列举（只读，缺省 20 封、最多 50 封） */
    list: (input?: { limit?: number }) => Promise<IpcResponse<{ mailbox: string; messages: EmailInboxMessage[] }>>
    /** inc-66 邮箱查看：单封读取（只读；html 渲染前必须消毒） */
    read: (input: { uid: string }) => Promise<IpcResponse<EmailMessageDetail>>
    /** inc-67 邮箱搜索：IMAP UID SEARCH 只读（from/subject/unseen/since 至少一个） */
    search: (input: { from?: string; subject?: string; unseen?: boolean; since?: string; limit?: number }) => Promise<IpcResponse<{ mailbox: string; messages: EmailInboxMessage[] }>>
    /** inc-68 查看器附件下载：主进程保存对话框 + 'wx' 落盘（不覆盖既有文件）；取消回 canceled=true，字节不进渲染端 */
    download: (input: { uid: string; index: number }) => Promise<IpcResponse<{ canceled: boolean; filePath: string | null; filename?: string; size?: number }>>
  }

  connectorWebDav: {
    get: () => Promise<IpcResponse<WebDavAccountView>>
    save: (input: {
      enabled?: boolean
      serverUrl?: string
      username?: string
      password?: string
      label?: string
    }) => Promise<IpcResponse<WebDavAccountView>>
    test: (input: { serverUrl?: string; username?: string; password?: string }) => Promise<IpcResponse<{ entryCount: number }>>
    /** inc-63 撤销授权：清除云盘账号与口令，回空视图（configured=false） */
    revoke: () => Promise<IpcResponse<WebDavAccountView>>
  }

  connectorGitHub: {
    get: () => Promise<IpcResponse<GitHubAccountView>>
    save: (input: {
      enabled?: boolean
      token?: string
      label?: string
      defaultOwner?: string
      defaultRepo?: string
    }) => Promise<IpcResponse<GitHubAccountView>>
    test: (input: { token?: string }) => Promise<IpcResponse<{ repoCount: number }>>
    /** inc-63 撤销授权：清除 GitHub 访问令牌，回空视图（configured=false） */
    revoke: () => Promise<IpcResponse<GitHubAccountView>>
  }

  // ========== 对话框 ==========
  dialog: {
    openFile: (options?: unknown) => Promise<IpcResponse<{ path?: string; canceled?: boolean }>>
    saveFile: (options?: {
      title?: string
      defaultPath?: string
      filters?: Array<{ name: string; extensions: string[] }>
    }) => Promise<{ canceled: boolean; filePath?: string }>
    /** 选择一个目录作为工作目录（工作区边界用） */
    selectDirectory: (options?: { title?: string; defaultPath?: string }) => Promise<IpcResponse<{ canceled: boolean; path: string | null }>>
  }

  // ========== 本地备份：配置/技能导出导入（无账号云同步） ==========
  backup: {
    create: (options?: { includeApiKeys?: boolean }) => Promise<IpcResponse<BackupCreated>>
    list: () => Promise<IpcResponse<BackupInfo[]>>
    restore: (filePath: string) => Promise<IpcResponse<BackupRestoreResult>>
    exportToFile: (filePath: string, options?: { includeApiKeys?: boolean }) => Promise<IpcResponse<BackupCreated>>
    exportSkills: (filePath: string) => Promise<IpcResponse<{ filePath: string; size: number; skillCount: number }>>
    copy: (sourcePath: string, targetPath: string) => Promise<IpcResponse<{ filePath: string; size: number }>>
    openFolder: () => Promise<IpcResponse<void>>
  }

  // ========== 成品文件打开 / 定位（主进程目录白名单校验） ==========
  file: {
    open: (filePath: string) => Promise<IpcResponse<{ path: string }>>
    showInFolder: (filePath: string) => Promise<IpcResponse<{ path: string }>>
    /** inc-165: office 附件内容提取(.xlsx/.docx base64 → 主进程解析,零 fs 访问) */
    extractOffice: (req: { ext: string; base64: string }) => Promise<IpcResponse<{ text: string }>>
  }

  // ========== 对话导出 ==========
  conversation: {
    export: (
      conversation: unknown,
      format: 'markdown' | 'pdf' | 'word',
      outputPath?: string,
    ) => Promise<IpcResponse<{ filePath: string; actualFormat?: string; degraded?: boolean }>>
  }

  // ========== 窗口管理 ==========
  window: {
    minimize: () => Promise<void>
    maximize: () => Promise<void>
    close: () => Promise<void>
    isMaximized: () => Promise<boolean>
    /** inc-166: 动作类 { success, error? } 信封口径(与主进程 handler 及 registry 动作类对齐,同 inc-157 shortcut.set 先例) */
    setAlwaysOnTop: (value: boolean) => Promise<{ success: boolean; error?: string }>
    isAlwaysOnTop: () => Promise<boolean>
    /** inc-166: 同上信封口径 */
    setEdgeHide: (value: boolean) => Promise<{ success: boolean; error?: string }>
    isEdgeHide: () => Promise<boolean>
    showMini: () => Promise<void>
    hideToTray: () => Promise<void>
    onMaximizeChange: (callback: (isMaximized: boolean) => void) => () => void
    /** inc-143: 「打开开发者工具」(主进程 ipcMain.on('open-devtools') 监听,fire-and-forget 无回执;inc-470 命令面板退役后暂无渲染层调用方) */
    openDevTools: () => void
  }

  // ========== 任务执行预览（Chat.vue 消费） ==========
  demo: {
    runD1: (args: { question: string; imageBase64?: string }) => Promise<IpcResponse<{
      ok?: boolean
      answer?: string
      error?: string
      captured?: { format: string; sizeBytes: number } | null
      visionAvailable?: boolean
    }>>
  }

  task: {
    /** inc-167: 崩溃报告读取/清除(P5-T5.4 收集面;list 投影载荷含完整 CrashReportData,crashGet 为单条补查) */
    crashList: () => Promise<IpcResponse<Array<{ id: string; data: CrashReportData }>>>
    crashGet: (id: string) => Promise<IpcResponse<CrashReportData | null>>
    crashClear: () => Promise<IpcResponse<{ cleared: number }>>
    crashCount: () => Promise<IpcResponse<{ count: number }>>
    [key: string]: unknown
  }

  // ========== 自动更新 ==========
  autoUpdater: {
    check: () => Promise<IpcResponse<{ version: string | null }>>
    download: () => Promise<IpcResponse<boolean>>
    install: () => Promise<IpcResponse<boolean>>
    getVersion: () => Promise<IpcResponse<string>>
    [key: string]: unknown
  }

  // ========== 沙箱 / 审批（M4.9 Codex 式双闸门）==========
  sandbox: {
    /** 读档位与自动审查配置 */
    getApprovalConfig: () => Promise<IpcResponse<{
      tier: 'read-only' | 'workspace' | 'full'
      autoReview: boolean
      limits: { maxConcurrent: number; maxMemoryMB: number; maxChildProcesses: number; sampleIntervalMs: number }
      workspaceDirs?: string[]
      defaultProjectDir?: string
    }>>
    /** 改档位 / 自动审查 / 资源限额 / 工作目录 */
    setApprovalConfig: (patch: {
      tier?: 'read-only' | 'workspace' | 'full'
      autoReview?: boolean
      limits?: Partial<{ maxConcurrent: number; maxMemoryMB: number; maxChildProcesses: number }>
      workspaceDirs?: string[]
    }) => Promise<IpcResponse<{ tier: string; autoReview: boolean; workspaceDirs?: string[] }>>
    /**
     * 网络请求归因（默认关闭）。
     * 只记录「哪个命令访问了哪个域名」用于审计；**不阻止**网络访问。
     */
    getNetworkAttribution: () => Promise<IpcResponse<{
      enabled: boolean
      running: boolean
      port: number
      note: string
    }>>
    /** 切换网络归因，重启后生效 */
    setNetworkAttribution: (enabled: boolean) => Promise<IpcResponse<{
      saved: boolean
      effectiveAfter: string
    }>>
    [key: string]: unknown
  }

  // ========== MCP server -> client 用户输入 ==========
  mcp: {
    onElicitationRequest: (callback: (prompt: McpElicitationPrompt) => void) => () => void
    replyElicitation: (requestId: string, response: McpElicitationResponse) => void
    [key: string]: unknown
  }

  // ========== 浏览器面板(v4.16 内置 + v4.17 CDP 接管双后端) ==========
  browser: {
    setBounds: (rect: { x: number; y: number; width: number; height: number }) => Promise<{ ok?: boolean; error?: string }>
    state: () => Promise<{ open: boolean; url: string; title: string; backend: 'webcontents' | 'cdp' }>
    go: (url: string) => Promise<{ ok: boolean; result?: string; error?: string }>
    close: () => Promise<{ ok: boolean; message?: string; error?: string }>
    connectCdp: (endpoint: string) => Promise<{ ok: boolean; message?: string; error?: string }>
    disconnectCdp: () => Promise<{ ok: boolean; message?: string; error?: string }>
    onShow: (cb: () => void) => () => void
    onHide: (cb: () => void) => () => void
    onNavigated: (cb: (info: { url: string; title: string }) => void) => () => void
  }

  // ========== 全局快捷键(inc-142 事件: 托盘「新建会话」+ Ctrl+Alt+N;inc-157 配置读写 get/set) ==========
  shortcut: {
    onNewConversation: (callback: () => void) => () => void
    get: () => Promise<{ success: boolean; data?: { toggle?: string }; error?: string }>
    set: (key: string, accelerator: string) => Promise<{ success: boolean; error?: string }>
  }

  // ========== 渐进迁移兜底: 其余 8 个命名空间(permissions/execution/openclaw/d5/channelConfig/nova/schedule/command) ==========
  // 未精确收编前保持 any-ish 调用可用; 收编一个就把签名挪进上面的接口。
  [key: string]: unknown
}

declare global {
  interface Window {
    electronAPI: NWElectronAPI
    /** 旧别名(部分 e2e/兼容代码使用) */
    newworld?: NWElectronAPI
  }
}

export {}
