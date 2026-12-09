/**
 * inc-88 路由证据纯函数测试:RoutingEvidence。
 * 盯的是诚实口径:与趋势同窗口、样本资格(只取带 providerId 归属的终态 run)、
 * 不从 provider 类型猜测归属(inc-87 暂缓的键口径)、门槛排除计入
 * excludedRuns 不静默、置信度分档与 DEFAULT_SAMPLE_GATE 对齐、排序确定性、
 * days 钳制。
 */
import { describe, expect, it } from 'vitest'
import { buildRoutingEvidence, MIN_EVIDENCE_SAMPLES } from '../../electron/insight/RoutingEvidence'
import {
  DEFAULT_SAMPLE_GATE,
  MIN_TREND_DAYS,
  MAX_TREND_DAYS,
  trendWindowStart,
} from '../../electron/insight/RunTrends'
import type { AgentRunRecord } from '../../electron/insight/AgentRunMetrics'

/** 固定本地时刻:2026-12-08 15:30(与 run-breakdown/run-trends/budget-forecast 测试同一口径)。 */
const NOW = new Date(2026, 11, 8, 15, 30, 0).getTime()

function makeRun(overrides: Partial<AgentRunRecord> & { startedAt: number }): AgentRunRecord {
  return {
    id: `id-${overrides.startedAt}-${Math.random().toString(36).slice(2, 8)}`,
    runId: 'run-x',
    source: 'ui',
    conversationId: 'conv-x',
    status: 'success',
    iterations: 1,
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
    ...overrides,
  }
}

/** 进入证据样本池的标准 run:窗口内、终态、带 providerId 归属、有有效耗时。 */
function evidenceRun(startedAt: number, overrides: Partial<AgentRunRecord> = {}): AgentRunRecord {
  return makeRun({
    startedAt,
    provider: 'openai',
    providerId: 'p-config-1',
    model: 'gpt-4o-mini',
    durationMs: 1000,
    ...overrides,
  })
}

/** 构造同一 provider 的 n 个终态 run:前 successes 个 success,其余 failed。 */
function nRuns(providerId: string, successes: number, failures: number): AgentRunRecord[] {
  const runs: AgentRunRecord[] = []
  let seq = 0
  for (let i = 0; i < successes; i += 1) {
    seq += 1
    runs.push(evidenceRun(NOW - seq * 1000, { providerId, status: 'success' }))
  }
  for (let i = 0; i < failures; i += 1) {
    seq += 1
    runs.push(evidenceRun(NOW - seq * 1000, { providerId, status: 'failed' }))
  }
  return runs
}

describe('buildRoutingEvidence', () => {
  it('空账本 → 空条目与全零计数,窗口与趋势同口径', () => {
    const result = buildRoutingEvidence([], { now: NOW })
    expect(result.days).toBe(14)
    expect(result.windowStart).toBe(trendWindowStart(NOW, 14))
    expect(result.windowEnd).toBe(NOW)
    expect(result.minSamples).toBe(MIN_EVIDENCE_SAMPLES)
    expect(result.entries).toEqual([])
    expect(result.attributedRuns).toBe(0)
    expect(result.excludedRuns).toBe(0)
    expect(result.unattributedRuns).toBe(0)
    expect(result.limitations).toHaveLength(4)
  })

  it('窗口外的 run 不计入任何计数', () => {
    const old = nRuns('p-old', 5, 0).map((run) => ({ ...run, startedAt: NOW - 15 * 24 * 3600 * 1000 }))
    const result = buildRoutingEvidence(old, { now: NOW })
    expect(result.attributedRuns).toBe(0)
    expect(result.unattributedRuns).toBe(0)
    expect(result.entries).toEqual([])
  })

  it('样本资格:cancelled/unknown 不计入,failed 计为失败,无 providerId 不从类型猜测', () => {
    const runs = [
      evidenceRun(NOW - 1000, { status: 'success' }),
      evidenceRun(NOW - 2000, { status: 'failed' }),
      evidenceRun(NOW - 3000, { status: 'cancelled' }), // 结果口径不确定 → 不计入
      evidenceRun(NOW - 4000, { status: 'unknown' }), // 同上
      evidenceRun(NOW - 5000, { providerId: undefined }), // 旧账本:有 provider 类型但无配置 id → 无归属
      evidenceRun(NOW - 6000, { providerId: '  ' }), // 空白配置id同样视为无归属
    ]
    const result = buildRoutingEvidence(runs, { now: NOW })
    expect(result.attributedRuns).toBe(2)
    expect(result.unattributedRuns).toBe(2)
    // 2 个样本低于门槛 → 不产出条目,但如实计入排除
    expect(result.entries).toEqual([])
    expect(result.excludedRuns).toBe(2)
  })

  it('低于门槛不产出条目,达到门槛产出条目且成功率/成败计数正确', () => {
    const below = nRuns('p-small', 3, 1) // 4 < 5
    const atGate = nRuns('p-ok', 4, 1) // 5 = 门槛
    const result = buildRoutingEvidence([...below, ...atGate], { now: NOW })
    expect(result.entries).toHaveLength(1)
    expect(result.entries[0]).toMatchObject({
      providerId: 'p-ok',
      samples: 5,
      successes: 4,
      failures: 1,
      successRate: 0.8,
    })
    expect(result.attributedRuns).toBe(9)
    expect(result.excludedRuns).toBe(4)
  })

  it('successRate 四舍五入保留 4 位小数', () => {
    // 10/15 = 0.66666... → 0.6667
    const result = buildRoutingEvidence(nRuns('p-round', 10, 5), { now: NOW })
    expect(result.entries).toHaveLength(1)
    expect(result.entries[0].successRate).toBe(0.6667)
  })

  it('avgDurationMs:整数舍入、无效耗时剔除、全部无效时为 null', () => {
    const mixed = nRuns('p-dur', 4, 1).map((run, index) => ({ ...run, durationMs: index === 0 ? 1500.6 : 1000 }))
    // (1500.6 + 4×1000) / 5 = 1100.12 → 1100
    const result = buildRoutingEvidence(mixed, { now: NOW })
    expect(result.entries[0].avgDurationMs).toBe(1100)

    const undefinedDurations = nRuns('p-undef', 3, 2).map((run) => ({ ...run, durationMs: undefined }))
    const undefResult = buildRoutingEvidence(undefinedDurations, { now: NOW })
    expect(undefResult.entries[0].avgDurationMs).toBeNull()

    const negative = nRuns('p-neg', 3, 2).map((run) => ({ ...run, durationMs: -5 }))
    const negResult = buildRoutingEvidence(negative, { now: NOW })
    expect(negResult.entries[0].avgDurationMs).toBeNull()
  })

  it('成本口径:只计 costStatus=known,无定价样本时 avgCostUsd 为 null,pricedRuns 如实', () => {
    const runs = [
      ...nRuns('p-cost', 4, 1).map((run) => ({ ...run, costStatus: 'known' as const, costUsd: 0.01 })),
      ...nRuns('p-nocost', 5, 0), // 全部 no-usage
    ]
    const result = buildRoutingEvidence(runs, { now: NOW })
    const cost = result.entries.find((entry) => entry.providerId === 'p-cost')
    const nocost = result.entries.find((entry) => entry.providerId === 'p-nocost')
    expect(cost).toMatchObject({ samples: 5, pricedRuns: 5, avgCostUsd: 0.01 })
    expect(nocost).toMatchObject({ samples: 5, pricedRuns: 0, avgCostUsd: null })
  })

  it('置信度分档与预算预测一致:low < 10 / medium 10-29 / high >= DEFAULT_SAMPLE_GATE', () => {
    const result = buildRoutingEvidence([
      ...nRuns('p-low', 4, 1), // 5 → low
      ...nRuns('p-medium', 7, 3), // 10 → medium
      ...nRuns('p-high', DEFAULT_SAMPLE_GATE, 0), // 30 → high
    ], { now: NOW })
    const byId = new Map(result.entries.map((entry) => [entry.providerId, entry]))
    expect(byId.get('p-low')?.confidence).toBe('low')
    expect(byId.get('p-medium')?.confidence).toBe('medium')
    expect(byId.get('p-high')?.confidence).toBe('high')
  })

  it('排序:样本量降序、providerId 升序(确定性)', () => {
    const result = buildRoutingEvidence([
      ...nRuns('p-zed', 4, 1), // 5
      ...nRuns('p-a', 6, 4), // 10
      ...nRuns('p-z', 6, 4), // 10,与 p-a 同样本量 → id 升序 p-a 在前
      ...nRuns('p-mid', 5, 2), // 7
    ], { now: NOW })
    expect(result.entries.map((entry) => entry.providerId)).toEqual(['p-a', 'p-z', 'p-mid', 'p-zed'])
  })

  it('days 钳制与趋势同口径', () => {
    expect(buildRoutingEvidence([], { days: 0, now: NOW }).days).toBe(MIN_TREND_DAYS)
    expect(buildRoutingEvidence([], { days: 999, now: NOW }).days).toBe(MAX_TREND_DAYS)
    expect(buildRoutingEvidence([], { days: 'x', now: NOW }).days).toBe(14)
  })
})