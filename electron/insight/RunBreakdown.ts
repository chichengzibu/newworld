/**
 * Agent 运行多维下钻聚合(纯函数)
 *
 * P1-9 观测看板数据层:把账本 run 按维度(模型/来源/技能/工具类别/时段)分桶,
 * 与 RunTrends 共用同一窗口口径(本地日界,默认 14 天),分桶数字可与趋势直接对照。
 * 本模块不做 I/O、不触碰 Electron API;账本隐私边界(无提示词/截图/工具参数)
 * 因此不被扩大。
 *
 * 【口径(如实)】
 *   · skill 与 toolCategory 维度:一个 run 可计入多个桶(多技能/多类别),
 *     桶间样本数之和可能大于窗口 run 数,这是维度展开的固有语义。
 *   · 分桶是同窗口相关性视图,不构成因果结论;桶内样本通常较小,
 *     比率波动属正常,样本门槛随结果下发(sampleGate/sampleSufficient)。
 *   · top 截断只保留样本量最大的维度值,truncated/distinctCount 如实标注。
 */

import { categoryOf } from './toolCategories'
import type { AgentRunRecord } from './AgentRunMetrics'
import {
  DEFAULT_SAMPLE_GATE,
  DEFAULT_TREND_DAYS,
  MIN_TREND_DAYS,
  MAX_TREND_DAYS,
  trendWindowStart,
} from './RunTrends'

/** 下钻维度:model=provider/model 组合;source=触发来源;skill=应用技能;toolCategory=工具类别;hour=本地小时 */
export type RunBreakdownDimension = 'model' | 'source' | 'skill' | 'toolCategory' | 'hour'

export const DEFAULT_BREAKDOWN_TOP = 10
export const MAX_BREAKDOWN_TOP = 50

/** 维度缺失/未识别时的占位桶名(不丢 run,也不伪造维度值) */
const UNKNOWN_MODEL_KEY = '(unknown)'
const NO_SKILL_KEY = '(none)'
const NO_TOOL_KEY = '(no-tools)'

export interface RunBreakdownBucket {
  /** 维度值(时段为补零小时 '00'-'23';占位桶见上) */
  key: string
  sampleSize: number
  terminal: number
  success: number
  failed: number
  cancelled: number
  incomplete: number
  /** success / terminal;无终态样本时为 undefined */
  successRate?: number
  /** 成功 run 时长的 p50/p95(ms) */
  p50Ms?: number
  p95Ms?: number
  costUsd: number
  toolCalls: number
  toolFailures: number
}

export interface RunBreakdownResult {
  /** 实际生效的维度(非法入参回落 'model') */
  dimension: RunBreakdownDimension
  days: number
  /** 窗口 [windowStart, windowEnd]:本地日界起点,与趋势同口径 */
  windowStart: number
  windowEnd: number
  /** 按样本量降序、键升序;最多 top 个 */
  buckets: RunBreakdownBucket[]
  /** 窗口内该维度的不同取值总数(不受 top 截断) */
  distinctCount: number
  /** distinctCount 超过 top 时为 true */
  truncated: boolean
  sampleGate: number
  /** 窗口终态样本是否达到门槛(全窗口口径,非单桶) */
  sampleSufficient: boolean
  limitations: string[]
}

const BREAKDOWN_LIMITATIONS: readonly string[] = [
  '维度分桶是同窗口相关性视图,不构成因果结论',
  '技能与工具类别维度:一个 run 可计入多个桶(多技能/多类别),桶间样本之和可能大于窗口 run 数',
  '窗口与每日趋势一致(本地日界,默认 14 天);桶内样本通常较小,比率波动属正常',
]

function clampDays(value: unknown): number {
  const n = Number(value)
  if (!Number.isFinite(n)) return DEFAULT_TREND_DAYS
  return Math.max(MIN_TREND_DAYS, Math.min(MAX_TREND_DAYS, Math.floor(n)))
}

function clampTop(value: unknown): number {
  const n = Number(value)
  if (!Number.isFinite(n)) return DEFAULT_BREAKDOWN_TOP
  return Math.max(1, Math.min(MAX_BREAKDOWN_TOP, Math.floor(n)))
}

function positiveTime(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : fallback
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

function resolveDimension(value: unknown): RunBreakdownDimension {
  return value === 'model' || value === 'source' || value === 'skill' || value === 'toolCategory' || value === 'hour'
    ? value
    : 'model'
}

/** 一个 run 落入的维度键集合(技能/工具类别可多值;缺维度用占位键,不丢 run) */
function keysOf(run: AgentRunRecord, dimension: RunBreakdownDimension): string[] {
  switch (dimension) {
    case 'source':
      return [run.source]
    case 'skill': {
      const skills = [...new Set(run.appliedSkills.filter((name) => typeof name === 'string' && name))]
      return skills.length > 0 ? skills : [NO_SKILL_KEY]
    }
    case 'toolCategory': {
      const categories = [...new Set(run.tools.map((tool) => categoryOf(tool.name)))]
      return categories.length > 0 ? categories : [NO_TOOL_KEY]
    }
    case 'hour': {
      const hour = `${new Date(run.startedAt).getHours()}`.padStart(2, '0')
      return [hour]
    }
    case 'model':
    default: {
      const provider = typeof run.provider === 'string' ? run.provider.trim() : ''
      const model = typeof run.model === 'string' ? run.model.trim() : ''
      if (model && provider) return [`${provider}/${model}`]
      if (model) return [model]
      return [UNKNOWN_MODEL_KEY]
    }
  }
}

interface BucketState {
  bucket: RunBreakdownBucket
  durations: number[]
}

export function buildRunBreakdown(
  runs: readonly AgentRunRecord[],
  options: { dimension?: unknown; days?: unknown; now?: unknown; top?: unknown } = {},
): RunBreakdownResult {
  const dimension = resolveDimension(options.dimension)
  const days = clampDays(options.days)
  const now = positiveTime(options.now, Date.now())
  const top = clampTop(options.top)
  const windowStart = trendWindowStart(now, days)
  const windowEnd = now

  const states = new Map<string, BucketState>()
  let terminalTotal = 0
  for (const run of runs) {
    if (run.startedAt < windowStart || run.startedAt > windowEnd) continue
    if (run.status !== 'unknown') terminalTotal += 1
    for (const key of keysOf(run, dimension)) {
      let state = states.get(key)
      if (!state) {
        state = {
          bucket: {
            key,
            sampleSize: 0,
            terminal: 0,
            success: 0,
            failed: 0,
            cancelled: 0,
            incomplete: 0,
            costUsd: 0,
            toolCalls: 0,
            toolFailures: 0,
          },
          durations: [],
        }
        states.set(key, state)
      }
      const bucket = state.bucket
      bucket.sampleSize += 1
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
  }

  const sorted = [...states.values()].sort((a, b) => {
    if (b.bucket.sampleSize !== a.bucket.sampleSize) return b.bucket.sampleSize - a.bucket.sampleSize
    return a.bucket.key < b.bucket.key ? -1 : a.bucket.key > b.bucket.key ? 1 : 0
  })
  const buckets = sorted.slice(0, top).map(({ bucket, durations }) => {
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

  return {
    dimension,
    days,
    windowStart,
    windowEnd,
    buckets,
    distinctCount: states.size,
    truncated: states.size > buckets.length,
    sampleGate: DEFAULT_SAMPLE_GATE,
    sampleSufficient: terminalTotal >= DEFAULT_SAMPLE_GATE,
    limitations: [...BREAKDOWN_LIMITATIONS],
  }
}
