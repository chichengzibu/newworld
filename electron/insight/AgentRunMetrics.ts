/**
 * Agent run metrics
 *
 * Lightweight, local-only operational metrics for real agent runs. This is a
 * deliberately narrow record: identifiers, timings, counters, model routing,
 * approval decisions and cost. Prompts, screenshots, tool arguments and raw
 * error text never belong in this store.
 */

import * as path from 'node:path'
import { randomUUID } from 'node:crypto'
import { LogManager } from '../core/LogManager'
import {
  healthForRead,
  isPlainRecord,
  preserveJsonFile,
  readVersionedJson,
  writeVersionedJson,
  type PersistenceHealth,
} from '../core/persistedJson'
import { getHost } from '../platform/runtime'
import {
  buildRunTrends,
  filterAnomalies,
  DEFAULT_SAMPLE_GATE,
  type RunAnomaliesResult,
  type RunTrendsResult,
} from './RunTrends'
import { buildMetricsExport, EXPORT_TREND_DAYS, type MetricsExportFile } from './MetricsExport'
import { attributeFailures, type FailureAttributionResult } from './FailureAttribution'
import { buildRunBreakdown, type RunBreakdownResult } from './RunBreakdown'
import { buildBudgetForecast, type BudgetForecastResult } from './BudgetForecast'
import { buildModelRoutingEvidence, buildRoutingEvidence, type ModelRoutingEvidenceResult, type RoutingEvidenceResult } from './RoutingEvidence'
import { categoryOf } from './toolCategories'

const SCHEMA_VERSION = 1
const DEFAULT_MAX_RUNS = 2_000

export type AgentRunSource = 'ui' | 'scheduler' | 'im_inbound' | 'headless'
export type AgentRunStatus = 'success' | 'failed' | 'cancelled' | 'unknown'
export type AgentRunCostStatus = 'known' | 'unpriced' | 'no-usage' | 'unavailable'
export type AgentToolCategory =
  | 'file'
  | 'shell'
  | 'browser'
  | 'web'
  | 'memory'
  | 'skill'
  | 'mcp'
  | 'artifact'
  | 'other'

export interface AgentRunToolStat {
  name: string
  calls: number
  failures: number
}

export interface AgentRunRecord {
  id: string
  runId: string
  source: AgentRunSource
  conversationId: string
  messageId?: string
  provider?: string
  /** provider 配置 id(与模型路由候选同键空间,非 provider 类型;inc-88 起记录) */
  providerId?: string
  model?: string
  startedAt: number
  endedAt?: number
  durationMs?: number
  status: AgentRunStatus
  iterations: number
  toolCallCount: number
  toolFailureCount: number
  tools: AgentRunToolStat[]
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

export interface AgentRunStartInput {
  runId: string
  source: AgentRunSource
  conversationId: string
  messageId?: string
  provider?: string
  providerId?: string
  model?: string
}

export interface AgentRunStart {
  recordId: string
  runId: string
  startedAt: number
}

export interface AgentRunToolCallResult {
  name: string
  ok: boolean
}

export interface AgentRunCompletion {
  status: Exclude<AgentRunStatus, 'unknown'>
  endedAt?: number
  provider?: string
  providerId?: string
  model?: string
  iterations?: number
  toolCalls?: AgentRunToolCallResult[]
  approvalRequested?: number
  approvalApproved?: number
  approvalDenied?: number
  approvalTimedOut?: number
  promptTokens?: number
  completionTokens?: number
  totalTokens?: number
  costUsd?: number
  costStatus?: AgentRunCostStatus
  appliedSkills?: string[]
  errorCode?: string
}

export interface AgentRunRateSummary {
  sampleSize: number
  successRate?: number
  failureRate?: number
  cancellationRate?: number
}

export interface AgentRunLatencySummary {
  sampleSize: number
  p50Ms?: number
  p95Ms?: number
}

export interface AgentRunApprovalSummary {
  runsWithRequest: number
  requested: number
  approved: number
  denied: number
  timedOut: number
  requestRate?: number
  rejectionRate?: number
}

export interface AgentRunCostSummary {
  totalTokens: number
  promptTokens: number
  completionTokens: number
  totalCostUsd: number
  knownCostRuns: number
  unpricedRuns: number
  coverageRate?: number
}

export interface AgentRunSourceSummary extends AgentRunRateSummary {
  source: AgentRunSource
  totalTokens: number
  costUsd: number
  completionTime: AgentRunLatencySummary
}

export interface AgentRunToolCategorySummary {
  category: AgentToolCategory
  runs: number
  calls: number
  failures: number
  failureRate?: number
}

export interface AgentRunMetricsSummary extends AgentRunRateSummary {
  source: 'agent_run_metrics'
  sampleGate: number
  sampleSufficient: boolean
  completedRuns: number
  failedRuns: number
  cancelledRuns: number
  incompleteRuns: number
  completionTime: AgentRunLatencySummary
  approval: AgentRunApprovalSummary
  cost: AgentRunCostSummary
  toolCalls: number
  toolFailures: number
  toolFailureRate?: number
  bySource: AgentRunSourceSummary[]
  byToolCategory: AgentRunToolCategorySummary[]
  limitations: string[]
}

export interface AgentRunMetricsReport {
  summary: AgentRunMetricsSummary
  recent: AgentRunRecord[]
  persistence: PersistenceHealth | null
}

interface StoredMetrics {
  runs: AgentRunRecord[]
}

function clampCount(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return 0
  return Math.min(Math.floor(value), 1_000_000_000)
}

function clampTimestamp(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return 0
  return Math.min(Math.floor(value), 8_640_000_000_000_000)
}

function clampMoney(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return 0
  return Math.min(value, 1_000_000)
}

function cleanLabel(value: unknown, maxLength = 160): string {
  if (typeof value !== 'string') return ''
  const printable = [...value].filter((char) => {
    const code = char.charCodeAt(0)
    return code >= 32 && code !== 127
  }).join('')
  return printable.trim().slice(0, maxLength)
}

function cleanCode(value: unknown): string | undefined {
  const label = cleanLabel(value, 80).replace(/[^a-zA-Z0-9_.:-]/g, '_')
  return label || undefined
}

function sourceOf(value: unknown): AgentRunSource {
  return value === 'scheduler' || value === 'im_inbound' || value === 'headless'
    ? value
    : 'ui'
}

function statusOf(value: unknown): AgentRunStatus {
  return value === 'success' || value === 'failed' || value === 'cancelled' || value === 'unknown'
    ? value
    : 'unknown'
}

function costStatusOf(value: unknown): AgentRunCostStatus {
  return value === 'known' || value === 'unpriced' || value === 'no-usage' || value === 'unavailable'
    ? value
    : 'unavailable'
}

function percentile(values: number[], p: number): number | undefined {
  if (values.length === 0) return undefined
  const sorted = [...values].sort((a, b) => a - b)
  const index = Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)
  return sorted[index]
}

function rate(numerator: number, denominator: number): number | undefined {
  return denominator > 0 ? numerator / denominator : undefined
}

function latency(values: number[]): AgentRunLatencySummary {
  return {
    sampleSize: values.length,
    ...(percentile(values, 50) !== undefined ? { p50Ms: percentile(values, 50) } : {}),
    ...(percentile(values, 95) !== undefined ? { p95Ms: percentile(values, 95) } : {}),
  }
}

function aggregateTools(
  calls: AgentRunToolCallResult[],
): { tools: AgentRunToolStat[]; callCount: number; failureCount: number } {
  const byName = new Map<string, AgentRunToolStat>()
  let callCount = 0
  let failureCount = 0

  for (const call of calls) {
    const name = cleanLabel(call.name, 120)
    if (!name) continue
    const current = byName.get(name) ?? { name, calls: 0, failures: 0 }
    current.calls += 1
    if (!call.ok) current.failures += 1
    callCount += 1
    if (!call.ok) failureCount += 1
    byName.set(name, current)
  }

  return {
    tools: [...byName.values()].sort((a, b) => b.calls - a.calls || a.name.localeCompare(b.name)),
    callCount,
    failureCount,
  }
}

function normalizeStoredRecord(value: unknown): AgentRunRecord | null {
  if (!isPlainRecord(value)) return null

  const id = cleanLabel(value.id, 120)
  const runId = cleanLabel(value.runId, 160)
  const conversationId = cleanLabel(value.conversationId, 160)
  const startedAt = clampTimestamp(value.startedAt)
  if (!id || !runId || !conversationId || startedAt === 0) return null

  const endedAt = value.endedAt === undefined ? undefined : clampTimestamp(value.endedAt)
  const durationMs = value.durationMs === undefined ? undefined : clampCount(value.durationMs)
  const tools = Array.isArray(value.tools)
    ? value.tools.flatMap((entry) => {
        if (!isPlainRecord(entry)) return []
        const name = cleanLabel(entry.name, 120)
        if (!name) return []
        return [{
          name,
          calls: clampCount(entry.calls),
          failures: clampCount(entry.failures),
        }]
      })
    : []
  const appliedSkills = Array.isArray(value.appliedSkills)
    ? value.appliedSkills
        .map((entry) => cleanLabel(entry, 120))
        .filter(Boolean)
        .slice(0, 64)
    : []

  return {
    id,
    runId,
    source: sourceOf(value.source),
    conversationId,
    ...(cleanLabel(value.messageId, 160) ? { messageId: cleanLabel(value.messageId, 160) } : {}),
    ...(cleanLabel(value.provider, 120) ? { provider: cleanLabel(value.provider, 120) } : {}),
    ...(cleanLabel(value.providerId, 160) ? { providerId: cleanLabel(value.providerId, 160) } : {}),
    ...(cleanLabel(value.model, 160) ? { model: cleanLabel(value.model, 160) } : {}),
    startedAt,
    ...(endedAt !== undefined && endedAt > 0 ? { endedAt } : {}),
    ...(durationMs !== undefined ? { durationMs } : {}),
    status: statusOf(value.status),
    iterations: clampCount(value.iterations),
    toolCallCount: clampCount(value.toolCallCount),
    toolFailureCount: clampCount(value.toolFailureCount),
    tools,
    approvalRequested: clampCount(value.approvalRequested),
    approvalApproved: clampCount(value.approvalApproved),
    approvalDenied: clampCount(value.approvalDenied),
    approvalTimedOut: clampCount(value.approvalTimedOut),
    promptTokens: clampCount(value.promptTokens),
    completionTokens: clampCount(value.completionTokens),
    totalTokens: clampCount(value.totalTokens),
    costUsd: clampMoney(value.costUsd),
    costStatus: costStatusOf(value.costStatus),
    appliedSkills,
    ...(cleanCode(value.errorCode) ? { errorCode: cleanCode(value.errorCode) } : {}),
  }
}

export class AgentRunMetrics {
  private static instance: AgentRunMetrics
  private log = LogManager.getInstance()
  private runs: AgentRunRecord[] = []
  private health: PersistenceHealth | null = null
  private writesProtected = false
  private maxRuns = DEFAULT_MAX_RUNS
  private readonly storePath: string

  private constructor() {
    this.storePath = path.join(getHost().getPath('userData'), 'insight', 'agent-runs.json')
    this.load()
  }

  public static getInstance(): AgentRunMetrics {
    if (!AgentRunMetrics.instance) AgentRunMetrics.instance = new AgentRunMetrics()
    return AgentRunMetrics.instance
  }

  public static destroy(): void {
    AgentRunMetrics.instance = null as unknown as AgentRunMetrics
  }

  public start(input: AgentRunStartInput): AgentRunStart {
    const startedAt = Date.now()
    const record: AgentRunRecord = {
      id: randomUUID(),
      runId: cleanLabel(input.runId, 160) || randomUUID(),
      source: sourceOf(input.source),
      conversationId: cleanLabel(input.conversationId, 160),
      ...(cleanLabel(input.messageId, 160) ? { messageId: cleanLabel(input.messageId, 160) } : {}),
      ...(cleanLabel(input.provider, 120) ? { provider: cleanLabel(input.provider, 120) } : {}),
      ...(cleanLabel(input.providerId, 160) ? { providerId: cleanLabel(input.providerId, 160) } : {}),
      ...(cleanLabel(input.model, 160) ? { model: cleanLabel(input.model, 160) } : {}),
      startedAt,
      status: 'unknown',
      iterations: 0,
      toolCallCount: 0,
      toolFailureCount: 0,
      tools: [],
      approvalRequested: 0,
      approvalApproved: 0,
      approvalDenied: 0,
      approvalTimedOut: 0,
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
      costUsd: 0,
      costStatus: 'no-usage',
      appliedSkills: [],
    }

    this.runs.push(record)
    this.trim()
    this.persist()
    return { recordId: record.id, runId: record.runId, startedAt }
  }

  public finish(handle: AgentRunStart, completion: AgentRunCompletion): AgentRunRecord | null {
    const record = this.runs.find((entry) => entry.id === handle.recordId)
    if (!record) return null
    if (record.status !== 'unknown' || record.endedAt !== undefined) return { ...record }

    const endedAt = Math.max(
      record.startedAt,
      clampTimestamp(completion.endedAt ?? Date.now()),
    )
    const toolAggregate = aggregateTools(completion.toolCalls ?? [])
    const appliedSkills = [...new Set(
      (completion.appliedSkills ?? [])
        .map((entry) => cleanLabel(entry, 120))
        .filter(Boolean),
    )].slice(0, 64)

    record.endedAt = endedAt
    record.durationMs = endedAt - record.startedAt
    record.status = completion.status
    if (cleanLabel(completion.provider, 120)) record.provider = cleanLabel(completion.provider, 120)
    if (cleanLabel(completion.providerId, 160)) record.providerId = cleanLabel(completion.providerId, 160)
    if (cleanLabel(completion.model, 160)) record.model = cleanLabel(completion.model, 160)
    record.iterations = clampCount(completion.iterations)
    record.toolCallCount = toolAggregate.callCount
    record.toolFailureCount = toolAggregate.failureCount
    record.tools = toolAggregate.tools
    record.approvalRequested = clampCount(completion.approvalRequested)
    record.approvalApproved = clampCount(completion.approvalApproved)
    record.approvalDenied = clampCount(completion.approvalDenied)
    record.approvalTimedOut = clampCount(completion.approvalTimedOut)
    record.promptTokens = clampCount(completion.promptTokens)
    record.completionTokens = clampCount(completion.completionTokens)
    record.totalTokens = clampCount(completion.totalTokens)
    record.costUsd = clampMoney(completion.costUsd)
    record.costStatus = costStatusOf(completion.costStatus)
    record.appliedSkills = appliedSkills
    if (cleanCode(completion.errorCode)) record.errorCode = cleanCode(completion.errorCode)
    else delete record.errorCode

    this.trim()
    this.persist()
    return { ...record }
  }

  public listRecent(limit = 50): AgentRunRecord[] {
    const count = Math.max(1, Math.min(500, Math.floor(limit) || 50))
    return this.runs.slice(-count).reverse().map((record) => ({ ...record }))
  }

  public getPersistenceHealth(): PersistenceHealth | null {
    return this.health ? { ...this.health } : null
  }

  public getReport(recentLimit = 20): AgentRunMetricsReport {
    return {
      summary: this.summarize(this.runs),
      recent: this.listRecent(recentLimit),
      persistence: this.getPersistenceHealth(),
    }
  }

  /** P1-9 趋势聚合：按天分桶 + 周期对比 + 保留元数据（纯函数实现见 RunTrends）。 */
  public getTrends(days?: number): RunTrendsResult {
    return buildRunTrends(this.runs, { days, now: Date.now(), maxRuns: this.maxRuns })
  }

  /** P1-9 异常下钻：按口径过滤（failed/cancelled/incomplete/unpriced/all），有界列表（最新在前）。 */
  public listAnomalies(filter: unknown = 'failed', limit?: unknown): RunAnomaliesResult {
    return filterAnomalies(this.runs, filter, limit)
  }

  /** P1-9 指标导出：JSON 全量快照（含 30 天趋势）或 CSV run 明细；内容边界与账本一致。 */
  public exportMetrics(format?: unknown, days = EXPORT_TREND_DAYS): MetricsExportFile {
    const trends = buildRunTrends(this.runs, { days, now: Date.now(), maxRuns: this.maxRuns })
    return buildMetricsExport({ runs: this.runs, trends, format })
  }

  /** P1 失败归因：对失败 run 按账本信号推断主要归因类别（纯函数实现见 FailureAttribution）。 */
  public getFailureAttribution(): FailureAttributionResult {
    return attributeFailures(this.runs)
  }

  /** P1-9 多维下钻：按维度分桶聚合（纯函数实现见 RunBreakdown；与趋势同窗口口径）。 */
  public getBreakdown(options: { dimension?: unknown; days?: unknown; now?: unknown; top?: unknown } = {}): RunBreakdownResult {
    return buildRunBreakdown(this.runs, options)
  }

  /** P1-6 预算预测：按模型聚合账本样本的每 run 成本/token 证据（纯函数实现见 BudgetForecast；仅展示，不参与选型）。 */
  public getBudgetForecast(options: { days?: unknown; now?: unknown } = {}): BudgetForecastResult {
    return buildBudgetForecast(this.runs, options)
  }

  /** inc-88 路由证据：按 provider 配置 id 聚合账本终态 run 的成功率/时长/成本证据（纯函数实现见 RoutingEvidence；v1 仅数据层，不参与选型）。 */
  public getRoutingEvidence(options: { days?: unknown; now?: unknown } = {}): RoutingEvidenceResult {
    return buildRoutingEvidence(this.runs, options)
  }

  /** 【inc-92】模型级证据下钻：按 (provider 配置 id, model) 聚合账本终态 run（纯函数实现见 RoutingEvidence；仅观测看板展示，不参与选型）。 */
  public getRoutingEvidenceModels(options: { days?: unknown; now?: unknown } = {}): ModelRoutingEvidenceResult {
    return buildModelRoutingEvidence(this.runs, options)
  }

  private summarize(runs: AgentRunRecord[]): AgentRunMetricsSummary {
    const success = runs.filter((run) => run.status === 'success')
    const failed = runs.filter((run) => run.status === 'failed')
    const cancelled = runs.filter((run) => run.status === 'cancelled')
    const unknown = runs.filter((run) => run.status === 'unknown')
    const terminal = runs.filter((run) => run.status !== 'unknown')
    const completionDurations = success
      .map((run) => run.durationMs)
      .filter((value): value is number => typeof value === 'number')
    const tools = runs.flatMap((run) => run.tools)
    const toolCallCount = tools.reduce((sum, tool) => sum + tool.calls, 0)
    const toolFailureCount = tools.reduce((sum, tool) => sum + tool.failures, 0)
    const approvalRequested = runs.reduce((sum, run) => sum + run.approvalRequested, 0)
    const approvalApproved = runs.reduce((sum, run) => sum + run.approvalApproved, 0)
    const approvalDenied = runs.reduce((sum, run) => sum + run.approvalDenied, 0)
    const approvalTimedOut = runs.reduce((sum, run) => sum + run.approvalTimedOut, 0)
    const pricedRuns = runs.filter((run) => run.costStatus === 'known' || run.costStatus === 'unpriced')
    const knownCostRuns = pricedRuns.filter((run) => run.costStatus === 'known')
    const sources: AgentRunSource[] = ['ui', 'scheduler', 'im_inbound', 'headless']
    const bySource = sources.flatMap((source) => {
      const sourceRuns = runs.filter((run) => run.source === source)
      if (sourceRuns.length === 0) return []
      const sourceSuccess = sourceRuns.filter((run) => run.status === 'success')
      const sourceTerminal = sourceRuns.filter((run) => run.status !== 'unknown')
      return [{
        source,
        sampleSize: sourceRuns.length,
        successRate: rate(sourceSuccess.length, sourceTerminal.length),
        completionTime: latency(sourceSuccess
          .map((run) => run.durationMs)
          .filter((value): value is number => typeof value === 'number')),
        totalTokens: sourceRuns.reduce((sum, run) => sum + run.totalTokens, 0),
        costUsd: sourceRuns.reduce((sum, run) => sum + run.costUsd, 0),
      }]
    })

    const categories: AgentToolCategory[] = [
      'file', 'shell', 'browser', 'web', 'memory', 'skill', 'mcp', 'artifact', 'other',
    ]
    const byToolCategory = categories.flatMap((category) => {
      let categoryRuns = 0
      let calls = 0
      let failures = 0
      for (const run of runs) {
        let touched = false
        for (const tool of run.tools) {
          if (categoryOf(tool.name) !== category) continue
          touched = true
          calls += tool.calls
          failures += tool.failures
        }
        if (touched) categoryRuns += 1
      }
      if (categoryRuns === 0) return []
      return [{
        category,
        runs: categoryRuns,
        calls,
        failures,
        failureRate: rate(failures, calls),
      }]
    })

    const limitations = [
      'Completion time measures agent wall-clock time, not time until the user accepts the result.',
      'Approval request rate is not a complete manual-takeover metric.',
      'Cost coverage only counts runs with known model pricing; unpriced models are surfaced separately.',
      `At least ${DEFAULT_SAMPLE_GATE} completed runs are required before treating the rates as release evidence.`,
    ]

    return {
      source: 'agent_run_metrics',
      sampleSize: runs.length,
      sampleGate: DEFAULT_SAMPLE_GATE,
      sampleSufficient: terminal.length >= DEFAULT_SAMPLE_GATE,
      completedRuns: terminal.length,
      successRate: rate(success.length, terminal.length),
      failureRate: rate(failed.length, terminal.length),
      cancellationRate: rate(cancelled.length, terminal.length),
      failedRuns: failed.length,
      cancelledRuns: cancelled.length,
      incompleteRuns: unknown.length,
      completionTime: latency(completionDurations),
      approval: {
        runsWithRequest: runs.filter((run) => run.approvalRequested > 0).length,
        requested: approvalRequested,
        approved: approvalApproved,
        denied: approvalDenied,
        timedOut: approvalTimedOut,
        requestRate: rate(
          runs.filter((run) => run.approvalRequested > 0).length,
          terminal.length,
        ),
        rejectionRate: rate(
          approvalDenied + approvalTimedOut,
          approvalApproved + approvalDenied + approvalTimedOut,
        ),
      },
      cost: {
        totalTokens: runs.reduce((sum, run) => sum + run.totalTokens, 0),
        promptTokens: runs.reduce((sum, run) => sum + run.promptTokens, 0),
        completionTokens: runs.reduce((sum, run) => sum + run.completionTokens, 0),
        totalCostUsd: runs.reduce((sum, run) => sum + run.costUsd, 0),
        knownCostRuns: knownCostRuns.length,
        unpricedRuns: pricedRuns.length - knownCostRuns.length,
        coverageRate: rate(knownCostRuns.length, pricedRuns.length),
      },
      toolCalls: toolCallCount,
      toolFailures: toolFailureCount,
      toolFailureRate: rate(toolFailureCount, toolCallCount),
      bySource,
      byToolCategory,
      limitations,
    }
  }

  private trim(): void {
    if (this.runs.length <= this.maxRuns) return
    this.runs = this.runs.slice(-this.maxRuns)
  }

  private persist(): void {
    if (this.writesProtected) return
    try {
      writeVersionedJson(this.storePath, SCHEMA_VERSION, {
        runs: this.runs,
      } satisfies StoredMetrics)
      if (this.health?.status === 'write-error') {
        this.health = {
          status: 'healthy',
          filePath: this.storePath,
          schemaVersion: SCHEMA_VERSION,
          detectedAt: Date.now(),
        }
      }
    } catch (error) {
      this.health = {
        status: 'write-error',
        filePath: this.storePath,
        schemaVersion: SCHEMA_VERSION,
        error: error instanceof Error ? error.message : String(error),
        detectedAt: Date.now(),
      }
      this.log.warn('AgentRunMetrics: persist failed', error)
    }
  }

  private load(): void {
    const result = readVersionedJson(this.storePath, SCHEMA_VERSION)
    if (result.kind === 'missing') {
      this.health = null
      return
    }
    if (result.kind === 'corrupt' || result.kind === 'future-schema') {
      this.health = healthForRead(this.storePath, SCHEMA_VERSION, result)
      this.writesProtected = result.kind === 'future-schema'
      return
    }

    const rawRuns = result.value?.runs
    if (!Array.isArray(rawRuns)) {
      let preservedPath: string | undefined
      try {
        preservedPath = preserveJsonFile(this.storePath, 'corrupt')
      } catch {
        // The original file remains untouched if preservation cannot complete.
      }
      this.health = {
        status: 'recovered',
        filePath: this.storePath,
        schemaVersion: SCHEMA_VERSION,
        preservedPath,
        error: 'runs 必须是数组',
        detectedAt: Date.now(),
      }
      return
    }

    const normalized = rawRuns.map(normalizeStoredRecord)
    if (normalized.some((entry) => entry === null)) {
      let preservedPath: string | undefined
      try {
        preservedPath = preserveJsonFile(this.storePath, 'corrupt')
      } catch {
        // See above.
      }
      this.health = {
        status: 'recovered',
        filePath: this.storePath,
        schemaVersion: SCHEMA_VERSION,
        preservedPath,
        error: '运行指标包含非法记录',
        detectedAt: Date.now(),
      }
      this.log.warn('AgentRunMetrics: invalid record isolated')
      return
    }

    this.runs = (normalized.filter(Boolean) as AgentRunRecord[]).slice(-this.maxRuns)
    this.health = healthForRead(this.storePath, SCHEMA_VERSION, result)
    if (result.kind === 'legacy') this.persist()
  }
}
