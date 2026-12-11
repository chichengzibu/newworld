/**
 * P1-9 观测看板纯函数测试：RunTrends 与 MetricsExport。
 * 盯的是诚实口径：成功率按终态样本、百分位只计成功 run、窗口边界、
 * 保留元数据、CSV 转义与导出结构。
 */
import { describe, expect, it } from 'vitest'
import {
  buildRunTrends,
  filterAnomalies,
  DEFAULT_SAMPLE_GATE,
  MAX_TREND_DAYS,
} from '../../electron/insight/RunTrends'
import {
  buildMetricsExport,
  runsToCsv,
  EXPORT_SCHEMA_VERSION,
} from '../../electron/insight/MetricsExport'
import type { AgentRunRecord } from '../../electron/insight/AgentRunMetrics'

/** 固定本地时刻：2026-12-08 15:30（分桶与断言共用同一本地口径）。 */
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

describe('buildRunTrends', () => {
  it('默认 14 天，桶从旧到新，最后一天是本地今天', () => {
    const result = buildRunTrends([], { now: NOW, maxRuns: 2000 })
    expect(result.days).toBe(14)
    expect(result.buckets).toHaveLength(14)
    expect(result.buckets[13].dayStart).toBe(localDayStart(NOW))
    expect(result.buckets[0].dayStart).toBeLessThan(result.buckets[1].dayStart)
    expect(result.buckets[13].dateKey).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    expect(result.retention).toEqual({ maxRuns: 2000, stored: 0 })
    expect(result.sampleGate).toBe(DEFAULT_SAMPLE_GATE)
    expect(result.sampleSufficient).toBe(false)
  })

  it('记录按本地日归桶，窗口外记录不进桶但计入保留元数据', () => {
    const today = localDayStart(NOW) + 9 * 3600_000
    const yesterday = localDayStart(NOW) - 86_400_000 + 3600_000
    const old = localDayStart(NOW) - 40 * 86_400_000
    const result = buildRunTrends(
      [makeRun({ startedAt: today }), makeRun({ startedAt: yesterday }), makeRun({ startedAt: old })],
      { now: NOW },
    )
    const todayBucket = result.buckets[result.buckets.length - 1]
    const yesterdayBucket = result.buckets[result.buckets.length - 2]
    expect(todayBucket.total).toBe(1)
    expect(yesterdayBucket.total).toBe(1)
    expect(result.buckets.slice(0, 12).every((b) => b.total === 0)).toBe(true)
    expect(result.retention.stored).toBe(3)
    expect(result.retention.oldestAt).toBe(old)
    expect(result.retention.newestAt).toBe(today)
  })

  it('成功率按终态样本计算，未完成不进分母', () => {
    const today = localDayStart(NOW) + 3600_000
    const result = buildRunTrends(
      [
        makeRun({ startedAt: today, status: 'success', durationMs: 1000 }),
        makeRun({ startedAt: today + 1, status: 'failed' }),
        makeRun({ startedAt: today + 2, status: 'unknown' }),
      ],
      { now: NOW },
    )
    const bucket = result.buckets[result.buckets.length - 1]
    expect(bucket.total).toBe(3)
    expect(bucket.terminal).toBe(2)
    expect(bucket.incomplete).toBe(1)
    expect(bucket.successRate).toBe(0.5)
  })

  it('百分位只统计成功 run 的时长', () => {
    const today = localDayStart(NOW) + 3600_000
    const result = buildRunTrends(
      [
        makeRun({ startedAt: today, status: 'success', durationMs: 1000 }),
        makeRun({ startedAt: today + 1, status: 'success', durationMs: 2000 }),
        makeRun({ startedAt: today + 2, status: 'success', durationMs: 3000 }),
        makeRun({ startedAt: today + 3, status: 'failed', durationMs: 99999 }),
      ],
      { now: NOW },
    )
    const bucket = result.buckets[result.buckets.length - 1]
    expect(bucket.p50Ms).toBe(2000)
    expect(bucket.p95Ms).toBe(3000)
  })

  it('周期对比：上一窗口同长度日数，窗口起点当天属于当前窗口', () => {
    const windowStart = localDayStart(NOW) - 86_400_000 // days=2 → 窗口为昨天+今天
    const result = buildRunTrends(
      [
        makeRun({ startedAt: localDayStart(NOW) + 3600_000 }),
        makeRun({ startedAt: windowStart }),
        makeRun({ startedAt: windowStart - 1 }),
      ],
      { days: 2, now: NOW },
    )
    expect(result.days).toBe(2)
    expect(result.buckets).toHaveLength(2)
    expect(result.comparison.current.sampleSize).toBe(2)
    expect(result.comparison.previous.sampleSize).toBe(1)
    expect(result.comparison.previousRange.to).toBe(windowStart)
    expect(result.comparison.currentRange.from).toBe(windowStart)
  })

  it('days 钳制到 1-30，非法值回退 14', () => {
    expect(buildRunTrends([], { days: 0, now: NOW }).days).toBe(1)
    expect(buildRunTrends([], { days: -5, now: NOW }).days).toBe(1)
    expect(buildRunTrends([], { days: 999, now: NOW }).days).toBe(MAX_TREND_DAYS)
    expect(buildRunTrends([], { days: 'abc', now: NOW }).days).toBe(14)
    expect(buildRunTrends([], { now: NOW }).days).toBe(14)
  })

  it('终态样本达到门槛时 sampleSufficient 为真', () => {
    const today = localDayStart(NOW) + 3600_000
    const runs = Array.from({ length: DEFAULT_SAMPLE_GATE }, (_, i) =>
      makeRun({ startedAt: today + i }),
    )
    const result = buildRunTrends(runs, { now: NOW })
    expect(result.sampleSufficient).toBe(true)
    expect(result.comparison.current.terminal).toBe(DEFAULT_SAMPLE_GATE)
  })
})

describe('filterAnomalies', () => {
  const today = localDayStart(NOW) + 3600_000
  const runs = [
    makeRun({ startedAt: today, status: 'failed' }),
    makeRun({ startedAt: today + 1, status: 'cancelled' }),
    makeRun({ startedAt: today + 2, status: 'unknown' }),
    makeRun({ startedAt: today + 3, status: 'success', costStatus: 'unpriced' }),
    makeRun({ startedAt: today + 4, status: 'success' }),
  ]

  it('按口径过滤并最新在前', () => {
    const failed = filterAnomalies(runs, 'failed')
    expect(failed.filter).toBe('failed')
    expect(failed.total).toBe(1)
    expect(failed.runs[0].status).toBe('failed')

    const all = filterAnomalies(runs, 'all', 10)
    expect(all.total).toBe(5)
    expect(all.runs.map((run) => run.startedAt)).toEqual(
      [...runs].map((run) => run.startedAt).sort((a, b) => b - a),
    )

    const unpriced = filterAnomalies(runs, 'unpriced')
    expect(unpriced.total).toBe(1)
    expect(filterAnomalies(runs, 'incomplete').total).toBe(1)
    expect(filterAnomalies(runs, 'cancelled').total).toBe(1)
  })

  it('未知或缺省口径回退 failed', () => {
    expect(filterAnomalies(runs, undefined).filter).toBe('failed')
    expect(filterAnomalies(runs, 'garbage').filter).toBe('failed')
    expect(filterAnomalies(runs, 42).total).toBe(1)
  })

  it('limit 钳制且 total 不被截断', () => {
    const many = Array.from({ length: 250 }, (_, i) =>
      makeRun({ startedAt: today + i, status: 'failed' }),
    )
    const limited = filterAnomalies(many, 'failed', 0)
    expect(limited.runs).toHaveLength(1)
    expect(limited.total).toBe(250)
    const capped = filterAnomalies(many, 'failed', 999)
    expect(capped.runs).toHaveLength(200)
    expect(capped.total).toBe(250)
  })

  it('返回的记录是副本，改动不影响账本源数据', () => {
    const result = filterAnomalies(runs, 'failed')
    result.runs[0].status = 'success'
    expect(runs[0].status).toBe('failed')
  })
})

describe('MetricsExport', () => {
  const trends = buildRunTrends([], { now: NOW, maxRuns: 2000 })

  it('CSV 带表头、CRLF 行尾并转义逗号与引号', () => {
    const run = makeRun({ startedAt: NOW, runId: 'run,"quoted",x' })
    const csv = runsToCsv([run])
    const lines = csv.split('\r\n')
    expect(lines[0]).toContain('startedAt')
    expect(lines[0]).toContain('conversationId')
    expect(lines[1]).toContain('"run,""quoted"",x"')
    expect(csv.endsWith('\r\n')).toBe(true)
  })

  it('JSON 导出结构完整且文件名带时间戳', () => {
    const file = buildMetricsExport({
      runs: [makeRun({ startedAt: NOW })],
      trends,
      format: 'json',
      now: NOW,
    })
    expect(file.format).toBe('json')
    expect(file.filename).toMatch(/^agent-runs-\d{8}-\d{6}\.json$/)
    const bundle = JSON.parse(file.content)
    expect(bundle.exportedAt).toBe(NOW)
    expect(bundle.schemaVersion).toBe(EXPORT_SCHEMA_VERSION)
    expect(bundle.retention).toEqual(trends.retention)
    expect(bundle.trends.days).toBe(trends.days)
    expect(bundle.runs).toHaveLength(1)
  })

  it('format 非法时回退 json，csv 用 .csv 文件名与 CSV 内容', () => {
    const fallback = buildMetricsExport({ runs: [], trends, format: 'garbage', now: NOW })
    expect(fallback.format).toBe('json')
    const csvFile = buildMetricsExport({ runs: [], trends, format: 'csv', now: NOW })
    expect(csvFile.format).toBe('csv')
    expect(csvFile.filename.endsWith('.csv')).toBe(true)
    expect(csvFile.content.split('\r\n')[0]).toContain('startedAt')
  })
})
