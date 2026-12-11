/**
 * P1-6 预算预测纯函数测试:BudgetForecast。
 * 盯的是诚实口径:与趋势同窗口、样本资格(只取有模型归属且定价已知的
 * 终态 run)、门槛排除计入 excludedRuns 不静默、置信度分档与
 * DEFAULT_SAMPLE_GATE 对齐、p95 最近秩与下钻同算法、排序确定性、days 钳制。
 */
import { describe, expect, it } from 'vitest'
import { buildBudgetForecast, forecastRunIdsForKeys, MIN_FORECAST_SAMPLES } from '../../electron/insight/BudgetForecast'
import { trendWindowStart } from '../../electron/insight/RunTrends'
import type { AgentRunRecord } from '../../electron/insight/AgentRunMetrics'

/** 固定本地时刻:2026-12-08 15:30(与 run-breakdown/run-trends 测试同一口径)。 */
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

/** 进入预测样本池的标准 run:窗口内、终态、有模型、定价已知。 */
function pricedRun(startedAt: number, overrides: Partial<AgentRunRecord> = {}): AgentRunRecord {
  return makeRun({
    startedAt,
    provider: 'ollama',
    model: 'qwen3.5:9b',
    costStatus: 'known',
    costUsd: 0.01,
    totalTokens: 1000,
    ...overrides,
  })
}

describe('buildBudgetForecast', () => {
  it('空账本 → 空条目与全零计数,窗口与趋势同口径', () => {
    const result = buildBudgetForecast([], { now: NOW })
    expect(result.days).toBe(14)
    expect(result.windowStart).toBe(trendWindowStart(NOW, 14))
    expect(result.windowEnd).toBe(NOW)
    expect(result.minSamples).toBe(MIN_FORECAST_SAMPLES)
    expect(result.entries).toEqual([])
    expect(result.attributedRuns).toBe(0)
    expect(result.pricedRuns).toBe(0)
    expect(result.unpricedRuns).toBe(0)
    expect(result.unattributedRuns).toBe(0)
    expect(result.excludedRuns).toBe(0)
    expect(result.limitations).toHaveLength(3)
  })

  it('样本资格:cancelled/unknown 不计入,failed 计入,未定价与无归属分列计数', () => {
    const runs = [
      pricedRun(NOW - 1000), // success + known → 样本池
      pricedRun(NOW - 2000, { status: 'failed' }), // failed 也消耗了成本 → 样本池
      pricedRun(NOW - 3000, { status: 'cancelled' }), // 用量口径不确定 → 不计入任何计数
      pricedRun(NOW - 4000, { status: 'unknown' }), // 同上
      pricedRun(NOW - 5000, { costStatus: 'unpriced' }), // 有 token 无成本 → unpricedRuns
      pricedRun(NOW - 6000, { costStatus: 'no-usage' }), // → unpricedRuns
      pricedRun(NOW - 7000, { model: '', provider: '' }), // 无模型归属 → unattributedRuns
      pricedRun(NOW - 8000, { provider: '' }), // 只有 model → 仍可归属
    ]
    const result = buildBudgetForecast(runs, { now: NOW })
    expect(result.attributedRuns).toBe(5) // 3 样本池 + 2 未定价(无归属 run 单独计数,不在 attributedRuns)
    expect(result.pricedRuns).toBe(3)
    expect(result.unpricedRuns).toBe(2)
    expect(result.unattributedRuns).toBe(1)
  })

  it('模型键与下钻同口径:provider/model、仅 model、仅 provider 不可归属', () => {
    const runs = [
      pricedRun(NOW - 1000), // ollama/qwen3.5:9b
      pricedRun(NOW - 2000, { provider: 'deepseek', model: 'deepseek-chat' }), // deepseek/deepseek-chat
      pricedRun(NOW - 3000, { provider: '' }), // 仅 model
      pricedRun(NOW - 4000, { model: '   ' }), // 空白 model → 不可归属
    ]
    const result = buildBudgetForecast(runs, { now: NOW })
    expect(result.unattributedRuns).toBe(1)
    const keys = result.entries.map((entry) => entry.key)
    // 每个键都低于样本门槛,不产出条目;用大样本验证键形态
    expect(keys).toEqual([])
    const big = buildBudgetForecast(
      Array.from({ length: MIN_FORECAST_SAMPLES }, (_, i) =>
        pricedRun(NOW - (i + 1) * 1000, { provider: '', model: 'local-model' })),
      { now: NOW },
    )
    expect(big.entries[0]?.key).toBe('local-model')
  })

  it('窗口外 run 不计入;days 非法/越界钳制', () => {
    const old = pricedRun(NOW - 20 * 24 * 3600 * 1000) // 20 天前,默认 14 天窗口外
    const inside = pricedRun(NOW - 1000)
    expect(buildBudgetForecast([old, inside], { now: NOW }).pricedRuns).toBe(1)
    expect(buildBudgetForecast([old], { now: NOW, days: 30 }).pricedRuns).toBe(1)
    expect(buildBudgetForecast([], { now: NOW, days: 0 }).days).toBe(1)
    expect(buildBudgetForecast([], { now: NOW, days: 999 }).days).toBe(30)
    expect(buildBudgetForecast([], { now: NOW, days: 'bogus' }).days).toBe(14)
  })

  it('样本门槛:低于 MIN_FORECAST_SAMPLES 不产出条目且计入 excludedRuns', () => {
    const runs = Array.from({ length: MIN_FORECAST_SAMPLES - 1 }, (_, i) =>
      pricedRun(NOW - (i + 1) * 1000, { model: 'few-samples' }))
    const result = buildBudgetForecast(runs, { now: NOW })
    expect(result.entries).toEqual([])
    expect(result.pricedRuns).toBe(MIN_FORECAST_SAMPLES - 1)
    expect(result.excludedRuns).toBe(MIN_FORECAST_SAMPLES - 1)
    const enough = buildBudgetForecast([...runs, pricedRun(NOW - 99 * 1000, { model: 'few-samples' })], { now: NOW })
    expect(enough.entries).toHaveLength(1)
    expect(enough.excludedRuns).toBe(0)
  })

  it('置信度分档:low < 10 / medium 10-29 / high >= 30(与 DEFAULT_SAMPLE_GATE 对齐)', () => {
    const make = (count: number) => Array.from({ length: count }, (_, i) =>
      pricedRun(NOW - (i + 1) * 1000, { model: 'tier-model' }))
    expect(buildBudgetForecast(make(5), { now: NOW }).entries[0]?.confidence).toBe('low')
    expect(buildBudgetForecast(make(10), { now: NOW }).entries[0]?.confidence).toBe('medium')
    expect(buildBudgetForecast(make(30), { now: NOW }).entries[0]?.confidence).toBe('high')
  })

  it('avg/p95/平均 token 计算正确:6 位小数均值、最近秩 p95、token 取整', () => {
    const costs = [0.001, 0.002, 0.003, 0.004, 0.02]
    const runs = costs.map((cost, i) => pricedRun(NOW - (i + 1) * 1000, {
      model: 'calc-model',
      costUsd: cost,
      totalTokens: 100 + i, // 100..104,平均 102
    }))
    const entry = buildBudgetForecast(runs, { now: NOW }).entries[0]
    expect(entry).toBeDefined()
    if (!entry) return
    expect(entry.samples).toBe(5)
    // avg = (0.001+0.002+0.003+0.004+0.02)/5 = 0.006
    expect(entry.avgCostUsd).toBe(0.006)
    // p95 最近秩:ceil(0.95*5)=5 → 第 5 个 = 最大值 0.02
    expect(entry.p95CostUsd).toBe(0.02)
    expect(entry.avgTotalTokens).toBe(102)
  })

  it('排序确定性:样本量降序、键升序', () => {
    const runs = [
      ...Array.from({ length: 6 }, (_, i) => pricedRun(NOW - (i + 1) * 1000, { model: 'zz-model' })),
      ...Array.from({ length: 8 }, (_, i) => pricedRun(NOW - (i + 10) * 1000, { model: 'aa-model' })),
      ...Array.from({ length: 6 }, (_, i) => pricedRun(NOW - (i + 20) * 1000, { model: 'bb-model' })),
    ]
    const keys = buildBudgetForecast(runs, { now: NOW }).entries.map((entry) => entry.key)
    expect(keys).toEqual(['ollama/aa-model', 'ollama/bb-model', 'ollama/zz-model'])
  })
})

describe('forecastRunIdsForKeys', () => {
  it('返回匹配键的已定价终态 runId,最新在前、有界 20 条', () => {
    const runs = Array.from({ length: 25 }, (_, i) =>
      pricedRun(NOW - (i + 1) * 60_000, { runId: `r-${i}` }),
    )
    const ids = forecastRunIdsForKeys(runs, ['ollama/qwen3.5:9b'], { now: NOW })
    expect(ids).toHaveLength(20)
    expect(ids[0]).toBe('r-0') // i=0 距今最近,最新在前
    expect(ids[19]).toBe('r-19')
    expect(ids).not.toContain('r-24') // 最旧的 5 条被有界裁掉
  })

  it('排除未定价、cancelled、窗口外、无归属与不匹配键的 run', () => {
    const runs = [
      pricedRun(NOW - 1000, { runId: 'ok-1' }),
      pricedRun(NOW - 2000, { runId: 'other-key', model: 'other-model' }), // ollama/other-model 不匹配
      pricedRun(NOW - 3000, { runId: 'unpriced', costStatus: 'unpriced' }),
      pricedRun(NOW - 4000, { runId: 'cancelled', status: 'cancelled' }),
      pricedRun(NOW - 20 * 24 * 3600_000, { runId: 'out-of-window' }), // 超 14 天窗口
      makeRun({ startedAt: NOW - 5000, runId: 'no-model' }), // 无模型归属
    ]
    expect(forecastRunIdsForKeys(runs, ['ollama/qwen3.5:9b'], { now: NOW })).toEqual(['ok-1'])
  })

  it('无 provider 的裸模型键同口径匹配;空键集合返回空', () => {
    const runs = [pricedRun(NOW - 1000, { runId: 'bare', provider: '' })]
    expect(forecastRunIdsForKeys(runs, ['qwen3.5:9b'], { now: NOW })).toEqual(['bare'])
    expect(forecastRunIdsForKeys(runs, [], { now: NOW })).toEqual([])
  })
})
