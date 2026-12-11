/**
 * Agent 运行趋势聚合（纯函数）
 *
 * P1-9 观测看板数据层：按天分桶、周期对比、异常下钻过滤。
 * 数据源是 AgentRunMetrics 的有界账本（默认上限 2000 条）；本模块不做 I/O、
 * 不触碰 Electron API。账本本身不保存提示词、截图、工具参数或原始错误文本，
 * 聚合与导出因此不扩大隐私边界。
 *
 * 按天分桶基于本地时区的日界：产品主场景是本地桌面，运营口径应与用户的
 * “一天”一致。日界用 Date 逐日步进得到，避免固定 86400000ms 在 DST 下的漂移。
 */

import type { AgentRunRecord } from './AgentRunMetrics'

/** 比率可作为发布证据前的最小终态样本数（与账本 summarize 口径一致）。 */
export const DEFAULT_SAMPLE_GATE = 30
export const DEFAULT_TREND_DAYS = 14
export const MIN_TREND_DAYS = 1
export const MAX_TREND_DAYS = 30
export const DEFAULT_ANOMALY_LIMIT = 50
export const MAX_ANOMALY_LIMIT = 200

/** 异常下钻口径：incomplete = 未记录终态；unpriced = 模型未定价，成本不可信。 */
export type AgentRunAnomalyFilter = 'failed' | 'cancelled' | 'incomplete' | 'unpriced' | 'all'

export interface RunTrendBucket {
  /** 本地日期 YYYY-MM-DD */
  dateKey: string
  /** 当天本地零点时间戳 */
  dayStart: number
  total: number
  success: number
  failed: number
  cancelled: number
  incomplete: number
  terminal: number
  /** success / terminal；无终态样本时为 undefined */
  successRate?: number
  /** 成功 run 时长的 p50（ms） */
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
  /** 账本上限（调用方未提供时为 0） */
  maxRuns: number
  stored: number
  oldestAt?: number
  newestAt?: number
}

export interface RunTrendComparison {
  days: number
  /** 当前窗口 [from, to)：from = 最老日界，to = now */
  currentRange: { from: number; to: number }
  previousRange: { from: number; to: number }
  current: RunPeriodSummary
  previous: RunPeriodSummary
}

export interface RunTrendsResult {
  days: number
  /** 从旧到新的按天桶，长度 = days */
  buckets: RunTrendBucket[]
  comparison: RunTrendComparison
  retention: RunTrendRetention
  sampleGate: number
  /** 当前窗口终态样本是否达到门槛 */
  sampleSufficient: boolean
}

export interface RunAnomaliesResult {
  filter: AgentRunAnomalyFilter
  /** 命中总数（不受 limit 截断） */
  total: number
  runs: AgentRunRecord[]
}

function clampDays(value: unknown): number {
  const n = Number(value)
  if (!Number.isFinite(n)) return DEFAULT_TREND_DAYS
  return Math.max(MIN_TREND_DAYS, Math.min(MAX_TREND_DAYS, Math.floor(n)))
}

function clampLimit(value: unknown): number {
  const n = Number(value)
  if (!Number.isFinite(n)) return DEFAULT_ANOMALY_LIMIT
  return Math.max(1, Math.min(MAX_ANOMALY_LIMIT, Math.floor(n)))
}

function localDayStart(ts: number | Date): number {
  const d = ts instanceof Date ? new Date(ts.getTime()) : new Date(ts)
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}

/**
 * 趋势/下钻共用的窗口起点:本地日界逐日步进 days-1 天。
 * 与 buildRunTrends 内部 dayStarts[0] 同口径;run-breakdown 测试钉死两者一致,
 * 改动任一处须同步。
 */
export function trendWindowStart(now: number, days: number): number {
  const cursor = new Date(now)
  cursor.setHours(0, 0, 0, 0)
  cursor.setDate(cursor.getDate() - (days - 1))
  return cursor.getTime()
}

function dateKey(ts: number): string {
  const d = new Date(ts)
  const month = `${d.getMonth() + 1}`.padStart(2, '0')
  const day = `${d.getDate()}`.padStart(2, '0')
  return `${d.getFullYear()}-${month}-${day}`
}

function percentile(values: number[], p: number): number | undefined {
  if (values.length === 0) return undefined
  const sorted = [...values].sort((a, b) => a - b)
  const index = Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)
  return sorted[index]
}

function safeRate(numerator: number, denominator: number): number | undefined {
  return denominator > 0 ? numerator / denominator : undefined
}

function positiveTime(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : fallback
}

function summarizeRange(
  runs: readonly AgentRunRecord[],
  from: number,
  toExclusive: number,
): RunPeriodSummary {
  let sampleSize = 0
  let success = 0
  let failed = 0
  let cancelled = 0
  let incomplete = 0
  let costUsd = 0
  let toolCalls = 0
  let toolFailures = 0
  const durations: number[] = []

  for (const run of runs) {
    if (run.startedAt < from || run.startedAt >= toExclusive) continue
    sampleSize += 1
    if (run.status === 'success') {
      success += 1
      if (typeof run.durationMs === 'number') durations.push(run.durationMs)
    } else if (run.status === 'failed') {
      failed += 1
    } else if (run.status === 'cancelled') {
      cancelled += 1
    } else {
      incomplete += 1
    }
    costUsd += run.costUsd
    toolCalls += run.toolCallCount
    toolFailures += run.toolFailureCount
  }

  const terminal = success + failed + cancelled
  const successRate = safeRate(success, terminal)
  const p50 = percentile(durations, 50)
  const p95 = percentile(durations, 95)
  return {
    sampleSize,
    terminal,
    success,
    failed,
    cancelled,
    incomplete,
    ...(successRate !== undefined ? { successRate } : {}),
    ...(p50 !== undefined ? { p50Ms: p50 } : {}),
    ...(p95 !== undefined ? { p95Ms: p95 } : {}),
    costUsd,
    toolCalls,
    toolFailures,
  }
}

interface BucketState {
  bucket: RunTrendBucket
  durations: number[]
}

export function buildRunTrends(
  runs: readonly AgentRunRecord[],
  options: { days?: unknown; now?: unknown; maxRuns?: unknown } = {},
): RunTrendsResult {
  const days = clampDays(options.days)
  const now = positiveTime(options.now, Date.now())
  const maxRuns =
    typeof options.maxRuns === 'number' && Number.isFinite(options.maxRuns) && options.maxRuns > 0
      ? Math.floor(options.maxRuns)
      : 0

  // 当前窗口日界（旧 → 新），用 Date 逐日步进避免 DST 漂移。
  const dayStarts: number[] = []
  const cursor = new Date(now)
  cursor.setHours(0, 0, 0, 0)
  for (let i = 0; i < days; i += 1) {
    dayStarts.push(cursor.getTime())
    cursor.setDate(cursor.getDate() - 1)
  }
  dayStarts.reverse()
  const windowStart = dayStarts[0]

  const states = new Map<number, BucketState>()
  for (const dayStart of dayStarts) {
    states.set(dayStart, {
      bucket: {
        dateKey: dateKey(dayStart),
        dayStart,
        total: 0,
        success: 0,
        failed: 0,
        cancelled: 0,
        incomplete: 0,
        terminal: 0,
        costUsd: 0,
        toolCalls: 0,
        toolFailures: 0,
      },
      durations: [],
    })
  }

  for (const run of runs) {
    const state = states.get(localDayStart(run.startedAt))
    if (!state) continue
    const bucket = state.bucket
    bucket.total += 1
    if (run.status === 'success') {
      bucket.success += 1
      bucket.terminal += 1
      if (typeof run.durationMs === 'number') state.durations.push(run.durationMs)
    } else if (run.status === 'failed') {
      bucket.failed += 1
      bucket.terminal += 1
    } else if (run.status === 'cancelled') {
      bucket.cancelled += 1
      bucket.terminal += 1
    } else {
      bucket.incomplete += 1
    }
    bucket.costUsd += run.costUsd
    bucket.toolCalls += run.toolCallCount
    bucket.toolFailures += run.toolFailureCount
  }

  const buckets = [...states.values()].map(({ bucket, durations }) => {
    const successRate = safeRate(bucket.success, bucket.terminal)
    const p50 = percentile(durations, 50)
    const p95 = percentile(durations, 95)
    return {
      ...bucket,
      ...(successRate !== undefined ? { successRate } : {}),
      ...(p50 !== undefined ? { p50Ms: p50 } : {}),
      ...(p95 !== undefined ? { p95Ms: p95 } : {}),
    }
  })

  // 周期对比：上一窗口与当前窗口同长度日数，止于当前窗口起点。
  const previousCursor = new Date(windowStart)
  previousCursor.setDate(previousCursor.getDate() - days)
  const previousStart = localDayStart(previousCursor)
  const comparison: RunTrendComparison = {
    days,
    currentRange: { from: windowStart, to: now },
    previousRange: { from: previousStart, to: windowStart },
    current: summarizeRange(runs, windowStart, now + 1),
    previous: summarizeRange(runs, previousStart, windowStart),
  }

  const oldestAt = runs.length
    ? runs.reduce((min, run) => Math.min(min, run.startedAt), Infinity)
    : undefined
  const newestAt = runs.length
    ? runs.reduce((max, run) => Math.max(max, run.startedAt), 0)
    : undefined

  return {
    days,
    buckets,
    comparison,
    retention: {
      maxRuns,
      stored: runs.length,
      ...(oldestAt !== undefined ? { oldestAt } : {}),
      ...(newestAt !== undefined ? { newestAt } : {}),
    },
    sampleGate: DEFAULT_SAMPLE_GATE,
    sampleSufficient: comparison.current.terminal >= DEFAULT_SAMPLE_GATE,
  }
}

const ANOMALY_MATCHERS: Record<AgentRunAnomalyFilter, (run: AgentRunRecord) => boolean> = {
  failed: (run) => run.status === 'failed',
  cancelled: (run) => run.status === 'cancelled',
  incomplete: (run) => run.status === 'unknown',
  unpriced: (run) => run.costStatus === 'unpriced',
  all: () => true,
}

export function filterAnomalies(
  runs: readonly AgentRunRecord[],
  filter: unknown,
  limit?: unknown,
): RunAnomaliesResult {
  const key: AgentRunAnomalyFilter =
    typeof filter === 'string' && filter in ANOMALY_MATCHERS
      ? (filter as AgentRunAnomalyFilter)
      : 'failed'
  const matched = runs
    .filter(ANOMALY_MATCHERS[key])
    .sort((a, b) => b.startedAt - a.startedAt)
  return {
    filter: key,
    total: matched.length,
    runs: matched.slice(0, clampLimit(limit)).map((run) => ({ ...run })),
  }
}
