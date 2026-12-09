/**
 * New World - 观测趋势告警(Trend Alerts v1,纯规则核心)
 *
 * 【要补的短板】P1-9 看板闭环了「只读观测」,但缺趋势告警:账本里已经
 * 在连续失败、成功率跳水、p95 变慢、成本烧穿时,用户不会被告知,只能
 * 自己打开看板盯趋势。本模块把账本信号变成有界、可冷却、诚实的告警。
 *
 * 【设计边界】
 * - 纯函数核心:输入是账本记录(最新在前)+ 时间 + 设置,输出是触发的
 *   告警与「为什么没触发」的如实清单;不做 I/O、不碰 Electron API。
 * - 六条内置规则(连续失败 / 成功率过低 / p95 超标 / 失败率突增 / 成本
 *   烧穿 / 单次成本过高),评估窗口为固定默认;阈值 v2 起支持自定义(归一化校验 + UI 编辑)。
 * - 样本门槛与看板同口径:比率类规则只统计终态样本(success/failed/
 *   cancelled),样本不足如实抑制并给出计数,不拿小样本冒充趋势。
 * - 新鲜度:窗口基于最近 24h(突增规则用两个 12h 窗口;单次成本过高
 *   规则用 14 天预测窗口,与预算预测同口径);太老的历史劣化不告警——
 *   那是看板趋势图的职责,不是告警的。
 * - 冷却:同一规则触发后默认 60 分钟内不再重复触发(持久化 lastFiredAt),
 *   避免每次评估都刷屏。
 *
 * 【诚实口径】这是本地规则告警,不是完整可观测平台:没有多维下钻、
 * 没有外部通知通道、阈值 v2 起可自定义(评估窗口仍固定);「没有告警」不等于「没有
 * 问题」,抑制清单会如实列出每条规则未触发的原因。
 */
import type { AgentRunRecord } from './AgentRunMetrics'
import { buildBudgetForecast, forecastRunIdsForKeys } from './BudgetForecast'

export type TrendAlertRuleId =
  | 'consecutive-failures'
  | 'success-rate-low'
  | 'p95-slow'
  | 'error-spike'
  | 'cost-burn'
  | 'forecast-cost-high'

export type TrendAlertSeverity = 'critical' | 'warning'

export interface TrendAlertRuleDef {
  id: TrendAlertRuleId
  title: string
  description: string
  severity: TrendAlertSeverity
}

export const TREND_ALERT_RULES: readonly TrendAlertRuleDef[] = [
  {
    id: 'consecutive-failures',
    title: '连续失败',
    severity: 'critical',
    description: '最近窗口内连续多个终态 run 全部失败',
  },
  {
    id: 'success-rate-low',
    title: '成功率过低',
    severity: 'warning',
    description: '最近 24h 终态样本成功率低于阈值(需达到最小样本数)',
  },
  {
    id: 'p95-slow',
    title: 'p95 时长超标',
    severity: 'warning',
    description: '最近 24h 成功 run 的 p95 时长超过阈值(需达到最小样本数)',
  },
  {
    id: 'error-spike',
    title: '失败率突增',
    severity: 'warning',
    description: '最近 12h 失败率比前 12h 明显上升(两窗都需达到最小样本数)',
  },
  {
    id: 'cost-burn',
    title: '成本烧穿',
    severity: 'warning',
    description: '最近 24h 已知成本累计超过阈值(未定价 run 不计入但如实注明)',
  },
  {
    id: 'forecast-cost-high',
    title: '单次成本过高',
    severity: 'warning',
    description: '模型按 run 平均成本超过阈值(14 天预测窗口口径,需达到最小样本数)',
  },
]

export const TREND_ALERT_IDS: readonly TrendAlertRuleId[] = TREND_ALERT_RULES.map(rule => rule.id)

/** 窗口与阈值默认值(窗口固定;阈值是自定义缺省时的回落,可被 settings.thresholds 覆盖) */
export const TREND_ALERT_DEFAULTS = {
  /** 通用评估窗口(连续失败 / 成功率 / p95 / 成本) */
  windowMs: 24 * 60 * 60 * 1000,
  /** 同一规则重复触发的冷却时间 */
  cooldownMs: 60 * 60 * 1000,
  consecutiveFailures: { count: 3 },
  successRate: { minSamples: 10, thresholdPercent: 60 },
  p95: { minSamples: 5, thresholdMs: 5 * 60 * 1000 },
  spike: { windowMs: 12 * 60 * 60 * 1000, minSamplesPerWindow: 8, spikePercentPoints: 25 },
  cost: { minKnownRuns: 3, thresholdUsd: 10 },
  forecast: { minSamples: 10, thresholdUsd: 0.5 },
} as const

/**
 * 可自定义的告警阈值(v2)。每条规则都是「最小样本门槛 + 触发阈值」成对:
 * 样本不足如实抑制,达到样本后才按阈值判定。窗口(windowMs / spike.windowMs)
 * 与冷却属结构性参数不在此列——冷却已在 settings.cooldownMs,窗口固定 24h/12h。
 */
export interface TrendAlertThresholds {
  /** 连续失败:窗口内连续多少个终态 run 全部失败触发 */
  consecutiveFailures: { count: number }
  /** 成功率过低:最小终态样本数 + 成功率低于该百分比触发 */
  successRate: { minSamples: number; thresholdPercent: number }
  /** p95 超标:最小成功样本数 + p95 时长超过该毫秒数触发 */
  p95: { minSamples: number; thresholdMs: number }
  /** 失败率突增:每窗最小样本数 + 失败率上升多少个百分点触发 */
  spike: { minSamplesPerWindow: number; spikePercentPoints: number }
  /** 成本烧穿:最小已知成本 run 数 + 累计成本超过该美元数触发 */
  cost: { minKnownRuns: number; thresholdUsd: number }
  /** 单次成本过高:模型最小样本数 + 每 run 平均成本超过该美元数触发 */
  forecast: { minSamples: number; thresholdUsd: number }
}

export interface TrendAlertEvent {
  /** `${ruleId}@${firedAt}`;冷却保证同一规则不会同毫秒重复 */
  id: string
  ruleId: TrendAlertRuleId
  severity: TrendAlertSeverity
  title: string
  /** 带真实数字的中文说明(样本数、比率、阈值、金额) */
  message: string
  firedAt: number
  /** 触发涉及的 runId(最新在前,有界 20 条) */
  runIds: string[]
  /** 触发时的关键数字快照(比率已乘 100,保留 1 位小数) */
  snapshot: Record<string, number>
}

export interface TrendAlertRuleSettings {
  enabled: Record<TrendAlertRuleId, boolean>
  /** 系统通知开关(Electron Notification;仅 warning/critical 触发时) */
  notificationsEnabled: boolean
  cooldownMs: number
  lastFiredAt: Partial<Record<TrendAlertRuleId, number>>
  /** 自定义阈值(v2;缺省回落 TREND_ALERT_DEFAULTS 对应项,评估时经 resolveThresholds 解析) */
  thresholds?: TrendAlertThresholds
}

export interface TrendAlertSuppression {
  ruleId: TrendAlertRuleId
  /** 未触发的如实原因(带计数/当前值),不是笼统的「正常」 */
  reason: string
}

export interface TrendAlertEvaluationInput {
  /** 账本记录,最新在前(AgentRunMetrics.listRecent 的口径) */
  runs: readonly AgentRunRecord[]
  now: number
  settings: TrendAlertRuleSettings
}

export interface TrendAlertEvaluationResult {
  fired: TrendAlertEvent[]
  suppressed: TrendAlertSuppression[]
}

/** 看板视图形状(IPC / preload / 渲染层共用口径) */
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
  /** 最近告警(最新在前,有界 50 条;全量在导出快照之外另说) */
  recentAlerts: TrendAlertEvent[]
  /** 本次评估未触发的规则及原因(诚实清单) */
  suppressed: TrendAlertSuppression[]
  evaluatedAt: number | null
  limitations: string[]
  /** 当前生效的自定义阈值(UI 编辑回显;v2。窗口/冷却不在此列) */
  thresholds: TrendAlertThresholds
}

const TERMINAL_STATUSES: readonly AgentRunRecord['status'][] = ['success', 'failed', 'cancelled']

function isTerminal(run: AgentRunRecord): boolean {
  return TERMINAL_STATUSES.includes(run.status)
}

function percentile(values: number[], p: number): number | undefined {
  if (values.length === 0) return undefined
  const sorted = [...values].sort((a, b) => a - b)
  const index = Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)
  return sorted[index]
}

function round1(value: number): number {
  return Math.round(value * 10) / 10
}

function pctText(rate: number): string {
  return `${round1(rate * 100).toFixed(1)}%`
}

function defaultSettings(): TrendAlertRuleSettings {
  return {
    enabled: {
      'consecutive-failures': true,
      'success-rate-low': true,
      'p95-slow': true,
      'error-spike': true,
      'cost-burn': true,
      'forecast-cost-high': true,
    },
    notificationsEnabled: true,
    cooldownMs: TREND_ALERT_DEFAULTS.cooldownMs,
    lastFiredAt: {},
    thresholds: defaultThresholds(),
  }
}

/** 阈值默认值的可变副本(归一化与覆盖的起点;不共享 TREND_ALERT_DEFAULTS 的 as const 引用) */
export function defaultThresholds(): TrendAlertThresholds {
  return {
    consecutiveFailures: { count: TREND_ALERT_DEFAULTS.consecutiveFailures.count },
    successRate: {
      minSamples: TREND_ALERT_DEFAULTS.successRate.minSamples,
      thresholdPercent: TREND_ALERT_DEFAULTS.successRate.thresholdPercent,
    },
    p95: {
      minSamples: TREND_ALERT_DEFAULTS.p95.minSamples,
      thresholdMs: TREND_ALERT_DEFAULTS.p95.thresholdMs,
    },
    spike: {
      minSamplesPerWindow: TREND_ALERT_DEFAULTS.spike.minSamplesPerWindow,
      spikePercentPoints: TREND_ALERT_DEFAULTS.spike.spikePercentPoints,
    },
    cost: {
      minKnownRuns: TREND_ALERT_DEFAULTS.cost.minKnownRuns,
      thresholdUsd: TREND_ALERT_DEFAULTS.cost.thresholdUsd,
    },
    forecast: {
      minSamples: TREND_ALERT_DEFAULTS.forecast.minSamples,
      thresholdUsd: TREND_ALERT_DEFAULTS.forecast.thresholdUsd,
    },
  }
}

/** 单个阈值字段的 fail-closed 夹取:非数字回落 fallback,越界夹到 [min, max],integer 取整 */
function clampThreshold(value: unknown, fallback: number, min: number, max: number, integer = false): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  const clamped = Math.min(max, Math.max(min, value))
  return integer ? Math.round(clamped) : clamped
}

/**
 * 阈值的 fail-closed 归一化:逐字段校验,非数字回落默认、越界夹到边界。
 * 入参可以是完整对象或部分对象(缺省字段回落默认);整体非法回落全默认。
 * 区间依据:计数/样本 ∈ [1,1000](桌面账本量级),百分比/百分点 ∈ [1,100],
 * p95 阈值 ∈ [1s, 24h],成本阈值 ∈ [$0.01, $100000]。
 */
export function normalizeThresholds(value: unknown): TrendAlertThresholds {
  const base = defaultThresholds()
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return base
  const raw = value as Record<string, unknown>
  const pick = (group: string, key: string): unknown => {
    const g = raw[group]
    return typeof g === 'object' && g !== null && !Array.isArray(g)
      ? (g as Record<string, unknown>)[key]
      : undefined
  }
  base.consecutiveFailures.count = clampThreshold(
    pick('consecutiveFailures', 'count'), base.consecutiveFailures.count, 2, 100, true,
  )
  base.successRate.minSamples = clampThreshold(
    pick('successRate', 'minSamples'), base.successRate.minSamples, 1, 1000, true,
  )
  base.successRate.thresholdPercent = clampThreshold(
    pick('successRate', 'thresholdPercent'), base.successRate.thresholdPercent, 1, 100,
  )
  base.p95.minSamples = clampThreshold(
    pick('p95', 'minSamples'), base.p95.minSamples, 1, 1000, true,
  )
  base.p95.thresholdMs = clampThreshold(
    pick('p95', 'thresholdMs'), base.p95.thresholdMs, 1000, 86400000,
  )
  base.spike.minSamplesPerWindow = clampThreshold(
    pick('spike', 'minSamplesPerWindow'), base.spike.minSamplesPerWindow, 1, 1000, true,
  )
  base.spike.spikePercentPoints = clampThreshold(
    pick('spike', 'spikePercentPoints'), base.spike.spikePercentPoints, 1, 100,
  )
  base.cost.minKnownRuns = clampThreshold(
    pick('cost', 'minKnownRuns'), base.cost.minKnownRuns, 1, 1000, true,
  )
  base.cost.thresholdUsd = clampThreshold(
    pick('cost', 'thresholdUsd'), base.cost.thresholdUsd, 0.01, 100000,
  )
  base.forecast.minSamples = clampThreshold(
    pick('forecast', 'minSamples'), base.forecast.minSamples, 1, 1000, true,
  )
  base.forecast.thresholdUsd = clampThreshold(
    pick('forecast', 'thresholdUsd'), base.forecast.thresholdUsd, 0.01, 100000,
  )
  return base
}

/** 评估用阈值解析:settings.thresholds 缺失(旧存储/旧调用方)时回落默认,绝不误判为 0 */
export function resolveThresholds(settings: TrendAlertRuleSettings): TrendAlertThresholds {
  return settings.thresholds ?? defaultThresholds()
}

/**
 * 持久化状态的 fail-closed 归一化:任何一项非法都回落到该字段默认值,
 * 未知规则 id 忽略;绝不把损坏状态当成「全部开启」之外的惊喜。
 */
export function normalizeTrendAlertSettings(value: unknown): TrendAlertRuleSettings {
  const base = defaultSettings()
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return base
  const raw = value as Record<string, unknown>

  if (typeof raw.notificationsEnabled === 'boolean') {
    base.notificationsEnabled = raw.notificationsEnabled
  }
  if (typeof raw.cooldownMs === 'number' && Number.isFinite(raw.cooldownMs) && raw.cooldownMs >= 0) {
    base.cooldownMs = Math.min(Math.floor(raw.cooldownMs), 7 * 24 * 60 * 60 * 1000)
  }
  if (typeof raw.enabled === 'object' && raw.enabled !== null && !Array.isArray(raw.enabled)) {
    const rawEnabled = raw.enabled as Record<string, unknown>
    for (const id of TREND_ALERT_IDS) {
      if (typeof rawEnabled[id] === 'boolean') base.enabled[id] = rawEnabled[id] as boolean
    }
  }
  if (typeof raw.lastFiredAt === 'object' && raw.lastFiredAt !== null && !Array.isArray(raw.lastFiredAt)) {
    const rawFired = raw.lastFiredAt as Record<string, unknown>
    for (const id of TREND_ALERT_IDS) {
      const ts = rawFired[id]
      if (typeof ts === 'number' && Number.isFinite(ts) && ts >= 0) {
        base.lastFiredAt[id] = Math.floor(ts)
      }
    }
  }
  base.thresholds = normalizeThresholds(raw.thresholds)
  return base
}

function consecutiveFailures(
  windowed: readonly AgentRunRecord[],
  required: number,
): { fired: boolean; count: number; runIds: string[]; terminalSeen: number } {
  let count = 0
  let terminalSeen = 0
  const runIds: string[] = []
  for (const run of windowed) {
    if (!isTerminal(run)) continue // 未完成的 run 还没有结论,跳过
    terminalSeen += 1
    if (run.status === 'failed') {
      count += 1
      runIds.push(run.runId)
    } else {
      break // 成功 / 已取消都打断连续失败链(保守口径,避免误报)
    }
  }
  return { fired: count >= required, count, runIds: runIds.slice(0, 20), terminalSeen }
}

/**
 * 纯函数评估:对每条启用且不在冷却期的规则算一次。
 * 触发 → fired 事件;未触发 → suppressed 如实原因(样本不足 / 未达阈值 / 冷却)。
 * 禁用的规则不产生任何条目(用户自己关的,不需要解释)。
 */
export function evaluateTrendAlerts(
  input: TrendAlertEvaluationInput,
): TrendAlertEvaluationResult {
  const { runs, now, settings } = input
  const fired: TrendAlertEvent[] = []
  const suppressed: TrendAlertSuppression[] = []
  const cooldownMs = settings.cooldownMs || TREND_ALERT_DEFAULTS.cooldownMs
  const windowFrom = now - TREND_ALERT_DEFAULTS.windowMs
  const thresholds = resolveThresholds(settings)

  const inWindow = runs.filter(run => run.startedAt >= windowFrom)
  const terminal = inWindow.filter(isTerminal)

  const makeEvent = (
    ruleId: TrendAlertRuleId,
    message: string,
    runIds: string[],
    snapshot: Record<string, number>,
  ): TrendAlertEvent => {
    const def = TREND_ALERT_RULES.find(item => item.id === ruleId)!
    return {
      id: `${ruleId}@${now}`,
      ruleId,
      severity: def.severity,
      title: def.title,
      message,
      firedAt: now,
      runIds,
      snapshot,
    }
  }

  for (const def of TREND_ALERT_RULES) {
    if (!settings.enabled[def.id]) continue
    const lastFired = settings.lastFiredAt[def.id]
    if (typeof lastFired === 'number' && now - lastFired < cooldownMs) {
      suppressed.push({
        ruleId: def.id,
        reason: `冷却中(${Math.ceil((cooldownMs - (now - lastFired)) / 60000)} 分钟后重新评估)`,
      })
      continue
    }

    if (def.id === 'consecutive-failures') {
      const required = thresholds.consecutiveFailures.count
      const result = consecutiveFailures(inWindow, required)
      if (result.fired) {
        fired.push(makeEvent(
          def.id,
          `最近 24h 内连续 ${result.count} 个 run 失败(阈值 ${required})`,
          result.runIds,
          { consecutiveFailures: result.count, required },
        ))
      } else if (result.terminalSeen === 0) {
        suppressed.push({ ruleId: def.id, reason: '窗口内没有终态样本' })
      } else {
        suppressed.push({
          ruleId: def.id,
          reason: `连续失败 ${result.count} 个,未达阈值 ${required}`,
        })
      }
      continue
    }

    if (def.id === 'success-rate-low') {
      const { minSamples, thresholdPercent } = thresholds.successRate
      if (terminal.length < minSamples) {
        suppressed.push({
          ruleId: def.id,
          reason: `终态样本 ${terminal.length}/${minSamples},不足最小样本数`,
        })
        continue
      }
      const success = terminal.filter(run => run.status === 'success').length
      const rate = success / terminal.length
      if (rate * 100 < thresholdPercent) {
        const failedIds = terminal
          .filter(run => run.status === 'failed')
          .map(run => run.runId)
          .slice(0, 20)
        fired.push(makeEvent(
          def.id,
          `最近 24h 成功率 ${pctText(rate)}(${success}/${terminal.length}),低于阈值 ${thresholdPercent}%`,
          failedIds,
          { successRatePercent: round1(rate * 100), thresholdPercent, samples: terminal.length },
        ))
      } else {
        suppressed.push({
          ruleId: def.id,
          reason: `成功率 ${pctText(rate)},不低于阈值 ${thresholdPercent}%`,
        })
      }
      continue
    }

    if (def.id === 'p95-slow') {
      const { minSamples, thresholdMs } = thresholds.p95
      const successful = terminal.filter(
        run => run.status === 'success' && typeof run.durationMs === 'number' && run.durationMs > 0,
      )
      if (successful.length < minSamples) {
        suppressed.push({
          ruleId: def.id,
          reason: `成功且带时长的样本 ${successful.length}/${minSamples},不足最小样本数`,
        })
        continue
      }
      const durations = successful.map(run => run.durationMs as number)
      const p95 = percentile(durations, 95)
      if (p95 !== undefined && p95 > thresholdMs) {
        const slowest = [...successful]
          .sort((a, b) => (b.durationMs ?? 0) - (a.durationMs ?? 0))
          .slice(0, 20)
          .map(run => run.runId)
        fired.push(makeEvent(
          def.id,
          `最近 24h 成功 run p95 时长 ${Math.round(p95 / 1000)}s,超过阈值 ${Math.round(thresholdMs / 1000)}s(样本 ${successful.length})`,
          slowest,
          { p95Ms: Math.round(p95), thresholdMs, samples: successful.length },
        ))
      } else {
        suppressed.push({
          ruleId: def.id,
          reason: p95 === undefined
            ? '成功 run 都没有时长数据'
            : `p95 ${Math.round(p95 / 1000)}s,不超过阈值 ${Math.round(thresholdMs / 1000)}s`,
        })
      }
      continue
    }

    if (def.id === 'error-spike') {
      const { minSamplesPerWindow, spikePercentPoints } = thresholds.spike
      const windowMs = TREND_ALERT_DEFAULTS.spike.windowMs
      const currentFrom = now - windowMs
      const previousFrom = now - windowMs * 2
      const current = terminal.filter(run => run.startedAt >= currentFrom)
      const previous = terminal.filter(run => run.startedAt >= previousFrom && run.startedAt < currentFrom)
      if (current.length < minSamplesPerWindow || previous.length < minSamplesPerWindow) {
        suppressed.push({
          ruleId: def.id,
          reason: `两窗终态样本 ${current.length}/${previous.length},每窗至少 ${minSamplesPerWindow} 个`,
        })
        continue
      }
      const currentFailed = current.filter(run => run.status === 'failed').length
      const previousFailed = previous.filter(run => run.status === 'failed').length
      const currentRate = currentFailed / current.length
      const previousRate = previousFailed / previous.length
      const deltaPoints = (currentRate - previousRate) * 100
      if (deltaPoints >= spikePercentPoints) {
        const failedIds = current
          .filter(run => run.status === 'failed')
          .map(run => run.runId)
          .slice(0, 20)
        fired.push(makeEvent(
          def.id,
          `最近 12h 失败率 ${pctText(currentRate)},比前 12h 的 ${pctText(previousRate)} 上升 ${round1(deltaPoints).toFixed(1)}pp(阈值 ${spikePercentPoints}pp)`,
          failedIds,
          {
            currentFailureRatePercent: round1(currentRate * 100),
            previousFailureRatePercent: round1(previousRate * 100),
            deltaPercentPoints: round1(deltaPoints),
          },
        ))
      } else {
        suppressed.push({
          ruleId: def.id,
          reason: `失败率变化 ${deltaPoints >= 0 ? '+' : ''}${round1(deltaPoints).toFixed(1)}pp,未达突增阈值 ${spikePercentPoints}pp`,
        })
      }
      continue
    }

    if (def.id === 'cost-burn') {
      const { minKnownRuns, thresholdUsd } = thresholds.cost
      const known = inWindow.filter(run => run.costStatus === 'known' && run.costUsd > 0)
      const unpriced = inWindow.filter(run => run.costStatus === 'unpriced').length
      if (known.length < minKnownRuns) {
        suppressed.push({
          ruleId: def.id,
          reason: `已知成本样本 ${known.length}/${minKnownRuns},不足最小样本数`,
        })
        continue
      }
      const total = known.reduce((sum, run) => sum + run.costUsd, 0)
      if (total >= thresholdUsd) {
        const costly = [...known]
          .sort((a, b) => b.costUsd - a.costUsd)
          .slice(0, 20)
          .map(run => run.runId)
        const unpricedNote = unpriced > 0 ? `;另有 ${unpriced} 个未定价 run 未计入` : ''
        fired.push(makeEvent(
          def.id,
          `最近 24h 已知成本累计 $${total.toFixed(4)},超过阈值 $${thresholdUsd}(样本 ${known.length})${unpricedNote}`,
          costly,
          { totalCostUsd: Math.round(total * 10000) / 10000, thresholdUsd, knownRuns: known.length, unpricedRuns: unpriced },
        ))
      } else {
        suppressed.push({
          ruleId: def.id,
          reason: `已知成本 $${total.toFixed(4)},不超过阈值 $${thresholdUsd}`,
        })
      }
      continue
    }

    // forecast-cost-high:与预算预测同口径(14 天窗口/样本资格/模型键),
    // 盯「结构性单次成本」——平均每次 run 就超阈值的模型,提前于累计烧穿给出信号。
    {
      const { minSamples, thresholdUsd: forecastThresholdUsd } = thresholds.forecast
      const forecast = buildBudgetForecast(runs, { now })
      const eligible = forecast.entries.filter(entry => entry.samples >= minSamples)
      if (eligible.length === 0) {
        suppressed.push({
          ruleId: def.id,
          reason: `近 ${forecast.days} 天预测样本 ≥ ${minSamples} 的模型为 0(达标模型条目 ${forecast.entries.length} 个)`,
        })
        continue
      }
      const violations = eligible.filter(entry => entry.avgCostUsd > forecastThresholdUsd)
      if (violations.length === 0) {
        const top = eligible.reduce((best, entry) => (entry.avgCostUsd > best.avgCostUsd ? entry : best), eligible[0])
        suppressed.push({
          ruleId: def.id,
          reason: `最高模型平均每次 run $${top.avgCostUsd.toFixed(4)},不超过阈值 $${forecastThresholdUsd}`,
        })
        continue
      }
      const worst = [...violations].sort((a, b) => b.avgCostUsd - a.avgCostUsd)
      const listed = worst.slice(0, 3)
      const modelText = listed
        .map(entry => `${entry.key} $${entry.avgCostUsd.toFixed(4)}(${entry.samples} 样本)`)
        .join('、')
      const message = violations.length > 1
        ? `近 ${forecast.days} 天 ${violations.length} 个模型平均每次 run 成本超过阈值 $${forecastThresholdUsd}: ${modelText}${violations.length > listed.length ? ' 等' : ''}`
        : `近 ${forecast.days} 天 ${listed[0].key} 平均每次 run $${listed[0].avgCostUsd.toFixed(4)}(${listed[0].samples} 样本),超过阈值 $${forecastThresholdUsd}`
      fired.push(makeEvent(
        def.id,
        message,
        forecastRunIdsForKeys(runs, violations.map(entry => entry.key), { now }),
        {
          violatingModels: violations.length,
          maxAvgCostUsd: Math.round(worst[0].avgCostUsd * 10000) / 10000,
          thresholdUsd: forecastThresholdUsd,
        },
      ))
    }
  }

  return { fired, suppressed }
}