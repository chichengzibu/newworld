/**
 * Agent 运行预算预测(纯函数)
 *
 * P1-6「预算预测」数据层:把账本 run 的每 run 成本/token 证据按模型聚合,
 * 回答「这个模型的典型一次 run 大概花多少」。与 RunTrends/RunBreakdown 共用
 * 同一窗口口径(本地日界,默认 14 天),数字可与趋势和下钻直接对照。
 * 本模块不做 I/O、不触碰 Electron API;仅展示参考,不参与模型选型
 * (选型仍走显式规则 + 被动健康/延迟反馈,不宣传成自适应智能路由)。
 *
 * 【口径(如实)】
 *   · 预测样本只取窗口内已终态(success/failed)、模型可归属、且定价已知
 *     (costStatus=known)的 run;cancelled/unknown 的用量口径不确定,不计入。
 *   · 样本低于 MIN_FORECAST_SAMPLES 的模型不产出预测条目,排除数量经
 *     excludedRuns 如实上报,不静默吞掉。
 *   · avg/p95 是样本统计而非成本承诺;p95 取最近秩,小样本下可能低估。
 *     置信度按样本量分档(low < 10 / medium 10-29 / high >= 30,
 *     high 门槛与 DEFAULT_SAMPLE_GATE 对齐)。
 *   · 模型键与 RunBreakdown 的 model 维度同口径:provider/model 或 model。
 *   · 预测是窗口内相关性证据,不构成因果结论。
 */

import type { AgentRunRecord } from './AgentRunMetrics'
import {
  DEFAULT_SAMPLE_GATE,
  DEFAULT_TREND_DAYS,
  MIN_TREND_DAYS,
  MAX_TREND_DAYS,
  trendWindowStart,
} from './RunTrends'

/** 预测最低样本数:低于此数的模型不产出条目,只在 excludedRuns 里计数 */
export const MIN_FORECAST_SAMPLES = 5

/** 置信度分档:low < 10 / medium 10-29 / high >= DEFAULT_SAMPLE_GATE(30) */
export type ForecastConfidence = 'low' | 'medium' | 'high'

export interface BudgetForecastEntry {
  /** 模型键(与 RunBreakdown model 维度同口径:provider/model 或 model) */
  key: string
  samples: number
  /** 每 run 平均成本(美元,保留 6 位小数,覆盖低价模型的亚美分粒度) */
  avgCostUsd: number
  /** 每 run 成本 p95(最近秩,取真实样本值) */
  p95CostUsd: number
  /** 每 run 平均总 token(四舍五入到整数) */
  avgTotalTokens: number
  confidence: ForecastConfidence
}

export interface BudgetForecastResult {
  days: number
  windowStart: number
  windowEnd: number
  /** 样本门槛;低于门槛的模型不产出条目 */
  minSamples: number
  /** 排序:样本量降序、键升序 */
  entries: BudgetForecastEntry[]
  /** 窗口内有模型归属的终态 run 数(不论定价是否已知) */
  attributedRuns: number
  /** 其中定价已知、进入预测样本池的 run 数 */
  pricedRuns: number
  /** 终态但定价未知的 run 数(有 token 量,无法预测成本) */
  unpricedRuns: number
  /** 终态但无模型归属的 run 数(无法分组预测) */
  unattributedRuns: number
  /** 样本池内低于门槛、未产出条目的 run 数 */
  excludedRuns: number
  limitations: readonly string[]
}

const FORECAST_LIMITATIONS: readonly string[] = [
  '预测样本仅覆盖窗口内定价已知的终态 run;取消/未完成与未定价 run 不计入',
  'avg/p95 为样本统计而非成本承诺,p95 在小样本下可能低估',
  '预测是窗口内相关性证据,不构成因果结论,也不参与模型选型',
]

function clampDays(value: unknown): number {
  const n = Number(value)
  if (!Number.isFinite(n)) return DEFAULT_TREND_DAYS
  return Math.max(MIN_TREND_DAYS, Math.min(MAX_TREND_DAYS, Math.floor(n)))
}

function positiveTime(value: unknown, fallback: number): number {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? n : fallback
}

/** 最近秩百分位;调用方保证 values 非空 */
function percentile(values: number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b)
  const index = Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)
  return sorted[index]
}

function confidenceOf(samples: number): ForecastConfidence {
  if (samples >= DEFAULT_SAMPLE_GATE) return 'high'
  if (samples >= 10) return 'medium'
  return 'low'
}

/** 模型键与 RunBreakdown 同口径;无模型归属返回 null(计入 unattributedRuns) */
function modelKeyOf(run: AgentRunRecord): string | null {
  const provider = typeof run.provider === 'string' ? run.provider.trim() : ''
  const model = typeof run.model === 'string' ? run.model.trim() : ''
  if (model && provider) return `${provider}/${model}`
  if (model) return model
  return null
}

export function buildBudgetForecast(
  runs: readonly AgentRunRecord[],
  options: { days?: unknown; now?: unknown } = {},
): BudgetForecastResult {
  const days = clampDays(options.days)
  const now = positiveTime(options.now, Date.now())
  const windowStart = trendWindowStart(now, days)
  const windowEnd = now

  let attributedRuns = 0
  let unpricedRuns = 0
  let unattributedRuns = 0
  const groups = new Map<string, { costs: number[]; tokens: number }>()

  for (const run of runs) {
    if (run.startedAt < windowStart || run.startedAt > windowEnd) continue
    // 只取已终态且用量口径确定的 run;cancelled/unknown 不计入预测
    if (run.status !== 'success' && run.status !== 'failed') continue
    const key = modelKeyOf(run)
    if (!key) {
      unattributedRuns += 1
      continue
    }
    attributedRuns += 1
    if (run.costStatus !== 'known') {
      unpricedRuns += 1
      continue
    }
    const group = groups.get(key) ?? { costs: [], tokens: 0 }
    group.costs.push(run.costUsd)
    group.tokens += run.totalTokens
    groups.set(key, group)
  }

  let pricedRuns = 0
  for (const group of groups.values()) pricedRuns += group.costs.length

  let excludedRuns = 0
  const entries: BudgetForecastEntry[] = []
  for (const [key, group] of groups) {
    if (group.costs.length < MIN_FORECAST_SAMPLES) {
      excludedRuns += group.costs.length
      continue
    }
    const costTotal = group.costs.reduce((sum, cost) => sum + cost, 0)
    entries.push({
      key,
      samples: group.costs.length,
      avgCostUsd: Math.round((costTotal / group.costs.length) * 1e6) / 1e6,
      p95CostUsd: percentile(group.costs, 95),
      avgTotalTokens: Math.round(group.tokens / group.costs.length),
      confidence: confidenceOf(group.costs.length),
    })
  }
  entries.sort((a, b) => b.samples - a.samples || a.key.localeCompare(b.key))

  return {
    days,
    windowStart,
    windowEnd,
    minSamples: MIN_FORECAST_SAMPLES,
    entries,
    attributedRuns,
    pricedRuns,
    unpricedRuns,
    unattributedRuns,
    excludedRuns,
    limitations: FORECAST_LIMITATIONS,
  }
}

/**
 * 取窗口内、指定模型键的已定价终态 runId(最新在前,有界 20 条)。
 * 与 buildBudgetForecast 的样本资格同口径(窗口/终态/模型归属/定价已知),
 * 供告警事件携带可下钻的 runId;键集合应来自预测条目(已过样本门槛)。
 */
export function forecastRunIdsForKeys(
  runs: readonly AgentRunRecord[],
  keys: readonly string[],
  options: { days?: unknown; now?: unknown } = {},
): string[] {
  if (keys.length === 0) return []
  const wanted = new Set(keys)
  const days = clampDays(options.days)
  const now = positiveTime(options.now, Date.now())
  const windowStart = trendWindowStart(now, days)
  const matched = runs.filter((run) => {
    if (run.startedAt < windowStart || run.startedAt > now) return false
    if (run.status !== 'success' && run.status !== 'failed') return false
    if (run.costStatus !== 'known') return false
    const key = modelKeyOf(run)
    return key !== null && wanted.has(key)
  })
  matched.sort((a, b) => b.startedAt - a.startedAt)
  return matched.slice(0, 20).map((run) => run.runId)
}
