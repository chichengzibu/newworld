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
  '证据按 provider 配置 id 聚合;模型级下钻见同响应的 models 字段(inc-92),两者均仅数据层证据,不参与模型选型',
]

/** 【inc-92】模型级证据条目:(provider 配置 id, model) 二元组一条,口径与 provider 级一致 */
export interface ModelRoutingEvidenceEntry {
  providerId: string
  model: string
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

/** 【inc-92】模型级证据结果(观测看板下钻展示;仅数据层,不参与模型选型) */
export interface ModelRoutingEvidenceResult {
  days: number
  windowStart: number
  windowEnd: number
  minSamples: number
  /** 排序:样本量降序、providerId 升序、model 升序 */
  entries: ModelRoutingEvidenceEntry[]
  /** 窗口内有 providerId 归属的终态 run 数(与 provider 级同口径;含缺 model 字段者) */
  attributedRuns: number
  /** 有 provider 归属但缺 model 字段、未产出条目的 run 数(如实抑制,不猜测) */
  unattributedModelRuns: number
  /** 有归属但低于门槛、未产出条目的 run 数 */
  excludedRuns: number
  /** 终态但无 providerId 归属的 run 数(多为旧账本) */
  unattributedRuns: number
  limitations: readonly string[]
}

const MODEL_EVIDENCE_LIMITATIONS: readonly string[] = [
  '证据样本仅覆盖窗口内带 providerId 与 model 归属的终态 run;cancelled/unknown、无 providerId 与缺 model 的 run 不计入',
  'successRate 与 avgDurationMs 为窗口内相关性证据,不构成因果结论或未来表现承诺',
  'avgDurationMs 是每 run 时长(含工具执行与审批),不是纯模型响应延迟',
  '模型级证据按 (provider 配置 id, model) 聚合,仅供观测看板下钻展示,不参与模型选型',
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

/** 【inc-92】model 字段归属;空/空白视为缺归属(不从 run 其他字段猜测) */
function modelOf(run: AgentRunRecord): string | null {
  const model = typeof run.model === 'string' ? run.model.trim() : ''
  return model || null
}

interface EvidenceGroup {
  successes: number
  failures: number
  durations: number[]
  costs: number[]
}

interface EvidenceCollection {
  days: number
  windowStart: number
  windowEnd: number
  groups: Map<string, EvidenceGroup>
  attributedRuns: number
  unattributedRuns: number
  /** 有 providerId 归属但缺次级键(模型级下钻时为 model)的 run 数 */
  missingKeyRuns: number
}

/**
 * 【inc-92 共用收集器】窗口/终态/provider 归属过滤与分组累加。
 * keyOf 返回 null 表示缺次级归属(计 missingKeyRuns,不猜测);
 * provider 级传 providerId(恒非 null),模型级传 providerId+model 复合键。
 */
function collectEvidenceGroups(
  runs: readonly AgentRunRecord[],
  options: { days?: unknown; now?: unknown },
  keyOf: (run: AgentRunRecord) => string | null,
): EvidenceCollection {
  const days = clampDays(options.days)
  const now = positiveTime(options.now, Date.now())
  const windowStart = trendWindowStart(now, days)
  const windowEnd = now

  let attributedRuns = 0
  let unattributedRuns = 0
  let missingKeyRuns = 0
  const groups = new Map<string, EvidenceGroup>()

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
    const key = keyOf(run)
    if (key === null) {
      missingKeyRuns += 1
      continue
    }
    const group = groups.get(key) ?? { successes: 0, failures: 0, durations: [], costs: [] }
    if (run.status === 'success') group.successes += 1
    else group.failures += 1
    const duration = run.durationMs
    if (typeof duration === 'number' && Number.isFinite(duration) && duration >= 0) group.durations.push(duration)
    if (run.costStatus === 'known') group.costs.push(run.costUsd)
    groups.set(key, group)
  }

  return { days, windowStart, windowEnd, groups, attributedRuns, unattributedRuns, missingKeyRuns }
}

/** 分组 → 证据聚合字段(provider 级与模型级共用;舍入口径与 inc-88 一致) */
function evidenceAggregates(group: EvidenceGroup): Omit<RoutingEvidenceEntry, 'providerId'> {
  const samples = group.successes + group.failures
  const costTotal = group.costs.reduce((sum, cost) => sum + cost, 0)
  const durationTotal = group.durations.reduce((sum, ms) => sum + ms, 0)
  return {
    samples,
    successes: group.successes,
    failures: group.failures,
    successRate: Math.round((group.successes / samples) * 1e4) / 1e4,
    avgDurationMs: group.durations.length > 0 ? Math.round(durationTotal / group.durations.length) : null,
    pricedRuns: group.costs.length,
    avgCostUsd: group.costs.length > 0 ? Math.round((costTotal / group.costs.length) * 1e6) / 1e6 : null,
    confidence: confidenceOf(samples),
  }
}

export function buildRoutingEvidence(
  runs: readonly AgentRunRecord[],
  options: { days?: unknown; now?: unknown } = {},
): RoutingEvidenceResult {
  const collection = collectEvidenceGroups(runs, options, (run) => providerIdOf(run))

  let excludedRuns = 0
  const entries: RoutingEvidenceEntry[] = []
  for (const [providerId, group] of collection.groups) {
    const samples = group.successes + group.failures
    if (samples < MIN_EVIDENCE_SAMPLES) {
      excludedRuns += samples
      continue
    }
    entries.push({ providerId, ...evidenceAggregates(group) })
  }
  entries.sort((a, b) => b.samples - a.samples || a.providerId.localeCompare(b.providerId))

  return {
    days: collection.days,
    windowStart: collection.windowStart,
    windowEnd: collection.windowEnd,
    minSamples: MIN_EVIDENCE_SAMPLES,
    entries,
    attributedRuns: collection.attributedRuns,
    excludedRuns,
    unattributedRuns: collection.unattributedRuns,
    limitations: EVIDENCE_LIMITATIONS,
  }
}

/** 复合键分隔符:不会出现在清洗后的 providerId/model 中 */
const MODEL_EVIDENCE_KEY_SEPARATOR = '\u0000'

/**
 * 【inc-92】模型级证据下钻:同一账本按 (provider 配置 id, model) 聚合。
 * 与 provider 级共用窗口/终态/门槛/舍入口径;缺 model 字段的 run 计入
 * unattributedModelRuns 如实抑制。仅供观测看板下钻展示,不参与模型选型。
 */
export function buildModelRoutingEvidence(
  runs: readonly AgentRunRecord[],
  options: { days?: unknown; now?: unknown } = {},
): ModelRoutingEvidenceResult {
  const collection = collectEvidenceGroups(runs, options, (run) => {
    const providerId = providerIdOf(run)
    const model = modelOf(run)
    if (!providerId || !model) return null
    return `${providerId}${MODEL_EVIDENCE_KEY_SEPARATOR}${model}`
  })

  let excludedRuns = 0
  const entries: ModelRoutingEvidenceEntry[] = []
  for (const [key, group] of collection.groups) {
    const separatorIndex = key.indexOf(MODEL_EVIDENCE_KEY_SEPARATOR)
    const samples = group.successes + group.failures
    if (samples < MIN_EVIDENCE_SAMPLES) {
      excludedRuns += samples
      continue
    }
    entries.push({
      providerId: key.slice(0, separatorIndex),
      model: key.slice(separatorIndex + 1),
      ...evidenceAggregates(group),
    })
  }
  entries.sort((a, b) =>
    b.samples - a.samples ||
    a.providerId.localeCompare(b.providerId) ||
    a.model.localeCompare(b.model),
  )

  return {
    days: collection.days,
    windowStart: collection.windowStart,
    windowEnd: collection.windowEnd,
    minSamples: MIN_EVIDENCE_SAMPLES,
    entries,
    attributedRuns: collection.attributedRuns,
    unattributedModelRuns: collection.missingKeyRuns,
    excludedRuns,
    unattributedRuns: collection.unattributedRuns,
    limitations: MODEL_EVIDENCE_LIMITATIONS,
  }
}