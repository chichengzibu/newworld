/**
 * Agent 运行路由证据(纯函数)
 *
 * 在线调优第一步(inc-88):把账本里的真实任务结果按 **provider 配置 id**
 * (与模型路由候选同一键空间)聚合,回答「用户已配置的 provider 里,哪些
 * 历史上更稳地完成了任务」。与 RunTrends/BudgetForecast 共用同一窗口口径
 * (本地日界,默认 14 天),数字可与趋势和预算预测直接对照。
 * 本模块不做 I/O、不触碰 Electron API;v1 只做数据层证据,不参与模型选型
 * (选型消费留给后续增量,且不得宣传成自适应智能路由)。
 *
 * 【口径(如实)】
 *   · 证据样本只取窗口内已终态(success/failed)且带 providerId 归属的 run;
 *     cancelled/unknown 的结果口径不确定,不计入。
 *   · providerId 是 inc-88 起账本记录的 provider 配置 id。旧账本 run 没有
 *     该字段,计入 unattributedRuns 如实抑制——不从 provider 类型猜测
 *     (同类型多个配置会互相污染证据,这正是 inc-87 暂缓的键口径问题)。
 *   · 样本低于 MIN_EVIDENCE_SAMPLES 的 provider 不产出条目,排除数量经
 *     excludedRuns 如实上报。
 *   · successRate 是窗口内相关性证据,不是因果结论或未来成功率承诺;
 *     avgDurationMs 是每 run 时长(含工具执行与审批),不是纯模型延迟。
 *   · 成本证据只取 costStatus=known 的 run;无定价样本时 avgCostUsd 为 null。
 *   · 置信度分档与预算预测一致(low < 10 / medium 10-29 / high >= DEFAULT_SAMPLE_GATE)。
 */

import type { AgentRunRecord } from './AgentRunMetrics'
import {
  DEFAULT_SAMPLE_GATE,
  DEFAULT_TREND_DAYS,
  MIN_TREND_DAYS,
  MAX_TREND_DAYS,
  trendWindowStart,
} from './RunTrends'

/** 证据最低样本数:低于此数的 provider 不产出条目,只在 excludedRuns 里计数 */
export const MIN_EVIDENCE_SAMPLES = 5

/** 置信度分档:与 BudgetForecast 一致(low < 10 / medium 10-29 / high >= DEFAULT_SAMPLE_GATE) */
export type EvidenceConfidence = 'low' | 'medium' | 'high'

export interface RoutingEvidenceEntry {
  /** provider 配置 id(与路由候选同键空间;不是 provider 类型) */
  providerId: string
  samples: number
  successes: number
  failures: number
  /** successes / samples,保留 4 位小数 */
  successRate: number
  /** 每 run 平均时长(ms,四舍五入到整数;含工具执行与审批,非纯模型延迟);无有效耗时时为 null */
  avgDurationMs: number | null
  /** 样本中定价已知的 run 数 */
  pricedRuns: number
  /** 每 run 平均成本(美元,保留 6 位小数);无定价样本时为 null */
  avgCostUsd: number | null
  confidence: EvidenceConfidence
}

export interface RoutingEvidenceResult {
  days: number
  windowStart: number
  windowEnd: number
  /** 样本门槛;低于门槛的 provider 不产出条目 */
  minSamples: number
  /** 排序:样本量降序、providerId 升序 */
  entries: RoutingEvidenceEntry[]
  /** 窗口内有 providerId 归属的终态 run 数 */
  attributedRuns: number
  /** 有归属但低于门槛、未产出条目的 run 数 */
  excludedRuns: number
  /** 终态但无 providerId 归属的 run 数(多为旧账本) */
  unattributedRuns: number
  limitations: readonly string[]
}

const EVIDENCE_LIMITATIONS: readonly string[] = [
  '证据样本仅覆盖窗口内带 providerId 归属的终态 run;cancelled/unknown 与无 providerId 的旧账本 run 不计入',
  'successRate 与 avgDurationMs 为窗口内相关性证据,不构成因果结论或未来表现承诺',
  'avgDurationMs 是每 run 时长(含工具执行与审批),不是纯模型响应延迟',
  '证据按 provider 配置 id 聚合,不下钻到模型;v1 仅数据层证据,不参与模型选型',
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

function confidenceOf(samples: number): EvidenceConfidence {
  if (samples >= DEFAULT_SAMPLE_GATE) return 'high'
  if (samples >= 10) return 'medium'
  return 'low'
}

/** provider 配置 id 归属;空/空白视为无归属(不从 provider 类型猜测) */
function providerIdOf(run: AgentRunRecord): string | null {
  const id = typeof run.providerId === 'string' ? run.providerId.trim() : ''
  return id || null
}

export function buildRoutingEvidence(
  runs: readonly AgentRunRecord[],
  options: { days?: unknown; now?: unknown } = {},
): RoutingEvidenceResult {
  const days = clampDays(options.days)
  const now = positiveTime(options.now, Date.now())
  const windowStart = trendWindowStart(now, days)
  const windowEnd = now

  let attributedRuns = 0
  let unattributedRuns = 0
  const groups = new Map<string, { successes: number; failures: number; durations: number[]; costs: number[] }>()

  for (const run of runs) {
    if (run.startedAt < windowStart || run.startedAt > windowEnd) continue
    // 只取结果口径确定的终态 run;cancelled/unknown 不计入
    if (run.status !== 'success' && run.status !== 'failed') continue
    const providerId = providerIdOf(run)
    if (!providerId) {
      unattributedRuns += 1
      continue
    }
    attributedRuns += 1
    const group = groups.get(providerId) ?? { successes: 0, failures: 0, durations: [], costs: [] }
    if (run.status === 'success') group.successes += 1
    else group.failures += 1
    const duration = run.durationMs
    if (typeof duration === 'number' && Number.isFinite(duration) && duration >= 0) group.durations.push(duration)
    if (run.costStatus === 'known') group.costs.push(run.costUsd)
    groups.set(providerId, group)
  }

  let excludedRuns = 0
  const entries: RoutingEvidenceEntry[] = []
  for (const [providerId, group] of groups) {
    const samples = group.successes + group.failures
    if (samples < MIN_EVIDENCE_SAMPLES) {
      excludedRuns += samples
      continue
    }
    const costTotal = group.costs.reduce((sum, cost) => sum + cost, 0)
    const durationTotal = group.durations.reduce((sum, ms) => sum + ms, 0)
    entries.push({
      providerId,
      samples,
      successes: group.successes,
      failures: group.failures,
      successRate: Math.round((group.successes / samples) * 1e4) / 1e4,
      avgDurationMs: group.durations.length > 0 ? Math.round(durationTotal / group.durations.length) : null,
      pricedRuns: group.costs.length,
      avgCostUsd: group.costs.length > 0 ? Math.round((costTotal / group.costs.length) * 1e6) / 1e6 : null,
      confidence: confidenceOf(samples),
    })
  }
  entries.sort((a, b) => b.samples - a.samples || a.providerId.localeCompare(b.providerId))

  return {
    days,
    windowStart,
    windowEnd,
    minSamples: MIN_EVIDENCE_SAMPLES,
    entries,
    attributedRuns,
    excludedRuns,
    unattributedRuns,
    limitations: EVIDENCE_LIMITATIONS,
  }
}