/**
 * P1-9 多维下钻纯函数测试:RunBreakdown。
 * 盯的是诚实口径:与趋势同窗口(windowStart = 趋势首桶日界)、维度展开语义
 * (一 run 多桶、占位桶不丢 run)、top 截断如实标注、排序确定性、
 * 比率/百分位与趋势同算法、样本门槛按全窗口终态口径。
 */
import { describe, expect, it } from 'vitest'
import {
  buildRunBreakdown,
  DEFAULT_BREAKDOWN_TOP,
  MAX_BREAKDOWN_TOP,
} from '../../electron/insight/RunBreakdown'
import { buildRunTrends, trendWindowStart } from '../../electron/insight/RunTrends'
import type { AgentRunRecord } from '../../electron/insight/AgentRunMetrics'

/** 固定本地时刻:2026-12-08 15:30(与 run-trends 测试同一口径)。 */
const NOW = new Date(2026, 11, 8, 15, 30, 0).getTime()

function localDayStart(ts: number): number {
  const d = new Date(ts)
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}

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

function bucketOf(result: ReturnType<typeof buildRunBreakdown>, key: string) {
  const bucket = result.buckets.find((b) => b.key === key)
  if (!bucket) throw new Error(`bucket missing: ${key}`)
  return bucket
}

describe('buildRunBreakdown', () => {
  it('缺省维度为 model,窗口与趋势同口径(windowStart = 趋势首桶日界)', () => {
    const result = buildRunBreakdown([], { now: NOW })
    expect(result.dimension).toBe('model')
    expect(result.days).toBe(14)
    expect(result.windowStart).toBe(trendWindowStart(NOW, 14))
    expect(result.windowStart).toBe(buildRunTrends([], { now: NOW }).buckets[0].dayStart)
    expect(result.windowEnd).toBe(NOW)
    expect(result.buckets).toEqual([])
    expect(result.distinctCount).toBe(0)
    expect(result.truncated).toBe(false)
    expect(result.sampleGate).toBe(30)
    expect(result.sampleSufficient).toBe(false)
    expect(result.limitations).toHaveLength(3)
  })

  it('非法维度回落 model;days/top 钳制到边界', () => {
    expect(buildRunBreakdown([], { dimension: 'bogus', now: NOW }).dimension).toBe('model')
    expect(buildRunBreakdown([], { dimension: 42, now: NOW }).dimension).toBe('model')
    expect(buildRunBreakdown([], { days: 0, now: NOW }).days).toBe(1)
    expect(buildRunBreakdown([], { days: 99, now: NOW }).days).toBe(30)
    expect(buildRunBreakdown([], { days: 'x', now: NOW }).days).toBe(14)
    expect(buildRunBreakdown([], { top: -5, now: NOW }).buckets).toEqual([])
    expect(buildRunBreakdown([], { top: 1e9, now: NOW }).buckets).toEqual([])
  })

  it('model 维度:provider/model 组合、仅 model、双缺占位 (unknown),空白 trim', () => {
    const today = localDayStart(NOW) + 9 * 3600_000
    const runs = [
      makeRun({ startedAt: today, provider: 'deepseek', model: 'deepseek-chat' }),
      makeRun({ startedAt: today, provider: 'ollama', model: 'qwen3:14b' }),
      makeRun({ startedAt: today, model: 'local-only' }),
      makeRun({ startedAt: today, provider: '  ', model: '  ' }),
      makeRun({ startedAt: today, provider: 'deepseek', model: ' deepseek-chat ' }),
    ]
    const result = buildRunBreakdown(runs, { dimension: 'model', now: NOW })
    expect(result.distinctCount).toBe(4)
    expect(bucketOf(result, 'deepseek/deepseek-chat').sampleSize).toBe(2) // trim 后同键
    expect(bucketOf(result, 'ollama/qwen3:14b').sampleSize).toBe(1)
    expect(bucketOf(result, 'local-only').sampleSize).toBe(1)
    expect(bucketOf(result, '(unknown)').sampleSize).toBe(1)
  })

  it('source 维度:四来源各自分桶', () => {
    const today = localDayStart(NOW) + 9 * 3600_000
    const runs = (['ui', 'scheduler', 'im_inbound', 'headless'] as const).map((source) =>
      makeRun({ startedAt: today, source }),
    )
    const result = buildRunBreakdown(runs, { dimension: 'source', now: NOW })
    expect(result.dimension).toBe('source')
    expect(result.distinctCount).toBe(4)
    for (const source of ['ui', 'scheduler', 'im_inbound', 'headless']) {
      expect(bucketOf(result, source).sampleSize).toBe(1)
    }
  })

  it('skill 维度:一 run 多技能进多桶,空技能落 (none),重复技能去重', () => {
    const today = localDayStart(NOW) + 9 * 3600_000
    const runs = [
      makeRun({ startedAt: today, appliedSkills: ['weekly-report', 'weekly-report', 'code-review'] }),
      makeRun({ startedAt: today, appliedSkills: [] }),
    ]
    const result = buildRunBreakdown(runs, { dimension: 'skill', now: NOW })
    expect(bucketOf(result, 'weekly-report').sampleSize).toBe(1) // 同 run 内去重
    expect(bucketOf(result, 'code-review').sampleSize).toBe(1)
    expect(bucketOf(result, '(none)').sampleSize).toBe(1)
    expect(result.distinctCount).toBe(3)
  })

  it('toolCategory 维度:复用账本分类器,多类别多桶,无工具落 (no-tools)', () => {
    const today = localDayStart(NOW) + 9 * 3600_000
    const runs = [
      makeRun({
        startedAt: today,
        tools: [
          { name: 'mcp-filesystem', calls: 2, failures: 1 },
          { name: 'read-file', calls: 1, failures: 0 },
        ],
      }),
      makeRun({ startedAt: today, tools: [] }),
    ]
    const result = buildRunBreakdown(runs, { dimension: 'toolCategory', now: NOW })
    expect(bucketOf(result, 'mcp').sampleSize).toBe(1)
    expect(bucketOf(result, 'file').sampleSize).toBe(1)
    expect(bucketOf(result, '(no-tools)').sampleSize).toBe(1)
    expect(result.distinctCount).toBe(3)
  })

  it('hour 维度:本地小时补零键,窗外 run 不进桶', () => {
    const today = localDayStart(NOW) + 9 * 3600_000 // 09:00
    const old = localDayStart(NOW) - 40 * 86_400_000
    const runs = [
      makeRun({ startedAt: today }),
      makeRun({ startedAt: today + 3600_000 }), // 10:00
      makeRun({ startedAt: old }), // 窗外
    ]
    const result = buildRunBreakdown(runs, { dimension: 'hour', now: NOW })
    expect(result.distinctCount).toBe(2)
    expect(bucketOf(result, '09').sampleSize).toBe(1)
    expect(bucketOf(result, '10').sampleSize).toBe(1)
    expect(result.buckets.find((b) => b.key === '15')).toBeUndefined()
  })

  it('排序:样本量降序、同量键升序;top 截断时 truncated/distinctCount 如实', () => {
    const today = localDayStart(NOW) + 9 * 3600_000
    const runs = [
      makeRun({ startedAt: today, source: 'ui' }),
      makeRun({ startedAt: today, source: 'ui' }),
      makeRun({ startedAt: today, source: 'scheduler' }),
      makeRun({ startedAt: today, source: 'headless' }),
      makeRun({ startedAt: today, source: 'im_inbound' }),
    ]
    const full = buildRunBreakdown(runs, { dimension: 'source', now: NOW, top: MAX_BREAKDOWN_TOP })
    expect(full.buckets.map((b) => b.key)).toEqual(['ui', 'headless', 'im_inbound', 'scheduler'])
    expect(full.truncated).toBe(false)

    const cut = buildRunBreakdown(runs, { dimension: 'source', now: NOW, top: 2 })
    expect(cut.buckets.map((b) => b.key)).toEqual(['ui', 'headless'])
    expect(cut.truncated).toBe(true)
    expect(cut.distinctCount).toBe(4)
    expect(cut.buckets).toHaveLength(2)
  })

  it('比率/百分位与趋势同算法:successRate=success/terminal,p50/p95 只计成功 run', () => {
    const today = localDayStart(NOW) + 9 * 3600_000
    const runs = [
      makeRun({ startedAt: today, status: 'success', durationMs: 100 }),
      makeRun({ startedAt: today, status: 'success', durationMs: 300 }),
      makeRun({ startedAt: today, status: 'failed' }),
      makeRun({ startedAt: today, status: 'cancelled' }),
      makeRun({ startedAt: today, status: 'unknown' }),
    ]
    const result = buildRunBreakdown(runs, { dimension: 'source', now: NOW })
    const bucket = bucketOf(result, 'ui')
    expect(bucket.sampleSize).toBe(5)
    expect(bucket.terminal).toBe(4)
    expect(bucket.success).toBe(2)
    expect(bucket.failed).toBe(1)
    expect(bucket.cancelled).toBe(1)
    expect(bucket.incomplete).toBe(1)
    expect(bucket.successRate).toBe(0.5)
    expect(bucket.p50Ms).toBe(100) // [100,300] 的 p50
    expect(bucket.p95Ms).toBe(300)
    expect(bucket.costUsd).toBe(0)
  })

  it('全成功桶 successRate=1;无终态桶不带 successRate 键', () => {
    const today = localDayStart(NOW) + 9 * 3600_000
    const runs = [
      makeRun({ startedAt: today, status: 'success', source: 'ui' }),
      makeRun({ startedAt: today, status: 'unknown', source: 'scheduler' }),
    ]
    const result = buildRunBreakdown(runs, { dimension: 'source', now: NOW })
    expect(bucketOf(result, 'ui').successRate).toBe(1)
    expect(bucketOf(result, 'scheduler').successRate).toBeUndefined()
    expect('successRate' in bucketOf(result, 'scheduler')).toBe(false)
  })

  it('sampleSufficient 按全窗口终态口径:一 run 多桶不重复计', () => {
    const today = localDayStart(NOW) + 9 * 3600_000
    const runs = Array.from({ length: 30 }, (_, i) =>
      makeRun({ startedAt: today + i * 1000, status: 'success', appliedSkills: ['a', 'b'] }),
    )
    const result = buildRunBreakdown(runs, { dimension: 'skill', now: NOW, top: 10 })
    expect(result.sampleSufficient).toBe(true)
    expect(result.distinctCount).toBe(2)

    const short = buildRunBreakdown(runs.slice(0, 29), { dimension: 'skill', now: NOW })
    expect(short.sampleSufficient).toBe(false)
  })

  it('窗口边界:第 14 天日界含,窗口外 1ms 不含,也不计 terminalTotal', () => {
    const today = localDayStart(NOW) + 9 * 3600_000
    const oldest = trendWindowStart(NOW, 14) // 第 14 天本地零点,含
    const outside = oldest - 1
    const runs = [
      makeRun({ startedAt: today, status: 'failed' }),
      makeRun({ startedAt: oldest }),
      makeRun({ startedAt: outside }),
    ]
    const result = buildRunBreakdown(runs, { dimension: 'source', now: NOW })
    expect(bucketOf(result, 'ui').sampleSize).toBe(2)
    expect(result.sampleSufficient).toBe(false) // 窗口内终态 2 < 30
  })

  it('桶数不超过 top;超出时 truncated=true 且 distinctCount 为全量', () => {
    expect(DEFAULT_BREAKDOWN_TOP).toBe(10)
    const hourRuns = Array.from({ length: 15 }, (_, i) =>
      makeRun({ startedAt: localDayStart(NOW) + i * 3600_000 }),
    )
    const result = buildRunBreakdown(hourRuns, { dimension: 'hour', now: NOW })
    expect(result.distinctCount).toBe(15)
    expect(result.buckets).toHaveLength(DEFAULT_BREAKDOWN_TOP)
    expect(result.truncated).toBe(true)
  })

  it('limitations 固定 3 条且口径如实(相关性/多桶/窗口)', () => {
    const result = buildRunBreakdown([], { now: NOW })
    expect(result.limitations).toHaveLength(3)
    expect(result.limitations[0]).toContain('不构成因果结论')
    expect(result.limitations[1]).toContain('一个 run 可计入多个桶')
    expect(result.limitations[2]).toContain('窗口与每日趋势一致')
  })
})
