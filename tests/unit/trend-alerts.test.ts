/**
 * P1-9 观测趋势告警纯函数测试。
 * 盯的是诚实口径:六条规则各自的触发/抑制、样本门槛、冷却、禁用规则
 * 零条目、24h 新鲜度窗口、runId 有界与事件形状,以及设置的 fail-closed
 * 归一化。
 */
import { describe, expect, it } from 'vitest'
import {
  TREND_ALERT_DEFAULTS,
  TREND_ALERT_IDS,
  type TrendAlertRuleId,
  type TrendAlertRuleSettings,
  evaluateTrendAlerts,
  normalizeTrendAlertSettings,
  normalizeThresholds,
  defaultThresholds,
  resolveThresholds,
} from '../../electron/insight/TrendAlerts'
import type { AgentRunRecord } from '../../electron/insight/AgentRunMetrics'

const NOW = new Date(2026, 11, 8, 12, 0, 0).getTime()
const HOUR = 3600_000

let seq = 0
function makeRun(overrides: Partial<AgentRunRecord> & { startedAt: number }): AgentRunRecord {
  seq += 1
  return {
    id: `id-${seq}`,
    runId: `run-${seq}`,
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

function allEnabled(): TrendAlertRuleSettings {
  return normalizeTrendAlertSettings(null)
}

/** 只保留一条规则启用:其余规则禁用后不产生任何条目,断言面最干净 */
function only(ruleId: TrendAlertRuleId): TrendAlertRuleSettings {
  const settings = allEnabled()
  for (const id of TREND_ALERT_IDS) settings.enabled[id] = id === ruleId
  return settings
}

function evaluate(runs: AgentRunRecord[], settings: TrendAlertRuleSettings, now = NOW) {
  return evaluateTrendAlerts({ runs, now, settings })
}

describe('evaluateTrendAlerts:连续失败', () => {
  it('达到阈值触发 critical,runId 保持最新在前', () => {
    const runs = [
      makeRun({ startedAt: NOW - HOUR, status: 'failed', runId: 'f1' }),
      makeRun({ startedAt: NOW - 2 * HOUR, status: 'failed', runId: 'f2' }),
      makeRun({ startedAt: NOW - 3 * HOUR, status: 'failed', runId: 'f3' }),
    ]
    const { fired, suppressed } = evaluate(runs, only('consecutive-failures'))
    expect(fired).toHaveLength(1)
    expect(fired[0].ruleId).toBe('consecutive-failures')
    expect(fired[0].severity).toBe('critical')
    expect(fired[0].id).toBe(`consecutive-failures@${NOW}`)
    expect(fired[0].runIds).toEqual(['f1', 'f2', 'f3'])
    expect(fired[0].snapshot.consecutiveFailures).toBe(3)
    expect(fired[0].message).toContain('连续 3')
    expect(suppressed).toHaveLength(0)
  })

  it('未达阈值时如实抑制并给出计数', () => {
    const runs = [
      makeRun({ startedAt: NOW - HOUR, status: 'failed' }),
      makeRun({ startedAt: NOW - 2 * HOUR, status: 'failed' }),
    ]
    const { fired, suppressed } = evaluate(runs, only('consecutive-failures'))
    expect(fired).toHaveLength(0)
    expect(suppressed).toHaveLength(1)
    expect(suppressed[0].ruleId).toBe('consecutive-failures')
    expect(suppressed[0].reason).toContain('未达阈值 3')
  })

  it('成功或已取消打断连续失败链', () => {
    const withSuccess = [
      makeRun({ startedAt: NOW - HOUR, status: 'failed' }),
      makeRun({ startedAt: NOW - 2 * HOUR, status: 'failed' }),
      makeRun({ startedAt: NOW - 3 * HOUR, status: 'success' }),
      makeRun({ startedAt: NOW - 4 * HOUR, status: 'failed' }),
    ]
    expect(evaluate(withSuccess, only('consecutive-failures')).fired).toHaveLength(0)

    const withCancelled = [
      makeRun({ startedAt: NOW - HOUR, status: 'failed' }),
      makeRun({ startedAt: NOW - 2 * HOUR, status: 'cancelled' }),
      makeRun({ startedAt: NOW - 3 * HOUR, status: 'failed' }),
      makeRun({ startedAt: NOW - 4 * HOUR, status: 'failed' }),
    ]
    const result = evaluate(withCancelled, only('consecutive-failures'))
    expect(result.fired).toHaveLength(0)
    expect(result.suppressed[0].reason).toContain('连续失败 1 个')
  })

  it('未终态 run 跳过,不计入连续链', () => {
    const runs = [
      makeRun({ startedAt: NOW - HOUR, status: 'unknown' }),
      makeRun({ startedAt: NOW - 2 * HOUR, status: 'failed' }),
      makeRun({ startedAt: NOW - 3 * HOUR, status: 'failed' }),
      makeRun({ startedAt: NOW - 4 * HOUR, status: 'failed' }),
    ]
    const { fired } = evaluate(runs, only('consecutive-failures'))
    expect(fired).toHaveLength(1)
    expect(fired[0].snapshot.consecutiveFailures).toBe(3)
  })

  it('窗口内没有终态样本时抑制', () => {
    const runs = [
      makeRun({ startedAt: NOW - HOUR, status: 'unknown' }),
      makeRun({ startedAt: NOW - 2 * HOUR, status: 'unknown' }),
    ]
    const { fired, suppressed } = evaluate(runs, only('consecutive-failures'))
    expect(fired).toHaveLength(0)
    expect(suppressed[0].reason).toBe('窗口内没有终态样本')
  })

  it('24h 窗口外的连续失败不触发(新鲜度)', () => {
    const runs = [
      makeRun({ startedAt: NOW - 47 * HOUR, status: 'failed' }),
      makeRun({ startedAt: NOW - 48 * HOUR, status: 'failed' }),
      makeRun({ startedAt: NOW - 49 * HOUR, status: 'failed' }),
    ]
    const { fired, suppressed } = evaluate(runs, only('consecutive-failures'))
    expect(fired).toHaveLength(0)
    expect(suppressed[0].reason).toBe('窗口内没有终态样本')
  })

  it('runIds 有界 20 条', () => {
    const runs = Array.from({ length: 25 }, (_, i) =>
      makeRun({ startedAt: NOW - (i + 1) * HOUR, status: 'failed' }),
    )
    const { fired } = evaluate(runs, only('consecutive-failures'))
    expect(fired[0].runIds).toHaveLength(20)
  })
})

describe('evaluateTrendAlerts:成功率过低', () => {
  it('终态样本达标且成功率低于阈值时触发', () => {
    const runs = [
      ...Array.from({ length: 5 }, (_, i) =>
        makeRun({ startedAt: NOW - (i + 1) * HOUR, status: 'success' }),
      ),
      ...Array.from({ length: 5 }, (_, i) =>
        makeRun({ startedAt: NOW - (i + 6) * HOUR, status: 'failed', runId: `f${i + 1}` }),
      ),
    ]
    const { fired, suppressed } = evaluate(runs, only('success-rate-low'))
    expect(fired).toHaveLength(1)
    expect(fired[0].snapshot.successRatePercent).toBe(50)
    expect(fired[0].snapshot.samples).toBe(10)
    expect(fired[0].message).toContain('50.0%')
    expect(fired[0].message).toContain('低于阈值 60%')
    expect(fired[0].runIds).toHaveLength(5)
    expect(suppressed).toHaveLength(0)
  })

  it('终态样本不足最小样本数时抑制', () => {
    const runs = [
      ...Array.from({ length: 5 }, (_, i) =>
        makeRun({ startedAt: NOW - (i + 1) * HOUR, status: 'success' }),
      ),
      ...Array.from({ length: 4 }, (_, i) =>
        makeRun({ startedAt: NOW - (i + 6) * HOUR, status: 'failed' }),
      ),
    ]
    const { fired, suppressed } = evaluate(runs, only('success-rate-low'))
    expect(fired).toHaveLength(0)
    expect(suppressed[0].reason).toContain('不足最小样本数')
  })

  it('成功率达标时抑制', () => {
    const runs = [
      ...Array.from({ length: 8 }, (_, i) =>
        makeRun({ startedAt: NOW - (i + 1) * HOUR, status: 'success' }),
      ),
      ...Array.from({ length: 2 }, (_, i) =>
        makeRun({ startedAt: NOW - (i + 9) * HOUR, status: 'failed' }),
      ),
    ]
    const { fired, suppressed } = evaluate(runs, only('success-rate-low'))
    expect(fired).toHaveLength(0)
    expect(suppressed[0].reason).toContain('不低于阈值 60%')
  })
})

describe('evaluateTrendAlerts:p95 超标', () => {
  it('成功样本达标且 p95 超过阈值时触发', () => {
    const runs = [
      makeRun({ startedAt: NOW - HOUR, status: 'success', durationMs: 400_000, runId: 'slow' }),
      ...Array.from({ length: 5 }, (_, i) =>
        makeRun({ startedAt: NOW - (i + 2) * HOUR, status: 'success', durationMs: 1000 }),
      ),
    ]
    const { fired, suppressed } = evaluate(runs, only('p95-slow'))
    expect(fired).toHaveLength(1)
    expect(fired[0].snapshot.p95Ms).toBe(400_000)
    expect(fired[0].snapshot.samples).toBe(6)
    expect(fired[0].message).toContain('400s')
    expect(fired[0].message).toContain('300s')
    expect(fired[0].runIds[0]).toBe('slow')
    expect(suppressed).toHaveLength(0)
  })

  it('成功样本不足时抑制', () => {
    const runs = Array.from({ length: 4 }, (_, i) =>
      makeRun({ startedAt: NOW - (i + 1) * HOUR, status: 'success', durationMs: 400_000 }),
    )
    const { fired, suppressed } = evaluate(runs, only('p95-slow'))
    expect(fired).toHaveLength(0)
    expect(suppressed[0].reason).toContain('不足最小样本数')
  })

  it('p95 未超标时抑制', () => {
    const runs = Array.from({ length: 6 }, (_, i) =>
      makeRun({ startedAt: NOW - (i + 1) * HOUR, status: 'success', durationMs: 1000 }),
    )
    const { fired, suppressed } = evaluate(runs, only('p95-slow'))
    expect(fired).toHaveLength(0)
    expect(suppressed[0].reason).toContain('不超过阈值 300s')
  })

  it('成功 run 都没有时长数据时按样本门槛抑制', () => {
    // 时长缺失的 run 不进 p95 样本集;0/5 直接走样本门槛,不冒充「不超标」
    const runs = Array.from({ length: 6 }, (_, i) =>
      makeRun({ startedAt: NOW - (i + 1) * HOUR, status: 'success' }),
    )
    const { fired, suppressed } = evaluate(runs, only('p95-slow'))
    expect(fired).toHaveLength(0)
    expect(suppressed[0].reason).toContain('成功且带时长的样本 0/5')
  })
})

describe('evaluateTrendAlerts:失败率突增', () => {
  it('两窗样本达标且突增达到百分点阈值时触发', () => {
    const current = [
      ...Array.from({ length: 8 }, (_, i) =>
        makeRun({ startedAt: NOW - (i + 1) * HOUR, status: 'failed', runId: `cf${i + 1}` }),
      ),
      ...Array.from({ length: 2 }, (_, i) =>
        makeRun({ startedAt: NOW - (i + 9) * HOUR, status: 'success' }),
      ),
    ]
    const previous = [
      ...Array.from({ length: 8 }, (_, i) =>
        makeRun({ startedAt: NOW - (i + 13) * HOUR, status: 'success' }),
      ),
      ...Array.from({ length: 2 }, (_, i) =>
        makeRun({ startedAt: NOW - (i + 21) * HOUR, status: 'failed' }),
      ),
    ]
    const { fired, suppressed } = evaluate([...current, ...previous], only('error-spike'))
    expect(fired).toHaveLength(1)
    expect(fired[0].snapshot.currentFailureRatePercent).toBe(80)
    expect(fired[0].snapshot.previousFailureRatePercent).toBe(20)
    expect(fired[0].snapshot.deltaPercentPoints).toBe(60)
    expect(fired[0].message).toContain('上升 60.0pp')
    expect(suppressed).toHaveLength(0)
  })

  it('两窗样本不足时抑制', () => {
    const current = Array.from({ length: 7 }, (_, i) =>
      makeRun({ startedAt: NOW - (i + 1) * HOUR, status: 'failed' }),
    )
    const previous = Array.from({ length: 10 }, (_, i) =>
      makeRun({ startedAt: NOW - (i + 13) * HOUR, status: 'success' }),
    )
    const { fired, suppressed } = evaluate([...current, ...previous], only('error-spike'))
    expect(fired).toHaveLength(0)
    expect(suppressed[0].reason).toContain('每窗至少 8 个')
  })

  it('突增未达阈值时抑制', () => {
    const current = [
      makeRun({ startedAt: NOW - HOUR, status: 'failed' }),
      ...Array.from({ length: 9 }, (_, i) =>
        makeRun({ startedAt: NOW - (i + 2) * HOUR, status: 'success' }),
      ),
    ]
    const previous = Array.from({ length: 10 }, (_, i) =>
      makeRun({ startedAt: NOW - (i + 13) * HOUR, status: 'success' }),
    )
    const { fired, suppressed } = evaluate([...current, ...previous], only('error-spike'))
    expect(fired).toHaveLength(0)
    expect(suppressed[0].reason).toContain('未达突增阈值 25pp')
  })
})

describe('evaluateTrendAlerts:成本烧穿', () => {
  it('已知成本累计超过阈值时触发并注明未定价', () => {
    const runs = [
      makeRun({ startedAt: NOW - HOUR, status: 'success', costUsd: 4, costStatus: 'known' }),
      makeRun({ startedAt: NOW - 2 * HOUR, status: 'success', costUsd: 4, costStatus: 'known' }),
      makeRun({ startedAt: NOW - 3 * HOUR, status: 'success', costUsd: 3, costStatus: 'known' }),
      makeRun({ startedAt: NOW - 4 * HOUR, status: 'success', costUsd: 0, costStatus: 'unpriced' }),
    ]
    const { fired, suppressed } = evaluate(runs, only('cost-burn'))
    expect(fired).toHaveLength(1)
    expect(fired[0].snapshot.totalCostUsd).toBe(11)
    expect(fired[0].snapshot.unpricedRuns).toBe(1)
    expect(fired[0].message).toContain('$11.0000')
    expect(fired[0].message).toContain('另有 1 个未定价 run 未计入')
    expect(suppressed).toHaveLength(0)
  })

  it('已知成本样本不足时抑制', () => {
    const runs = [
      makeRun({ startedAt: NOW - HOUR, status: 'success', costUsd: 9, costStatus: 'known' }),
      makeRun({ startedAt: NOW - 2 * HOUR, status: 'success', costUsd: 9, costStatus: 'known' }),
    ]
    const { fired, suppressed } = evaluate(runs, only('cost-burn'))
    expect(fired).toHaveLength(0)
    expect(suppressed[0].reason).toContain('不足最小样本数')
  })

  it('成本未超阈值时抑制', () => {
    const runs = [
      makeRun({ startedAt: NOW - HOUR, status: 'success', costUsd: 2, costStatus: 'known' }),
      makeRun({ startedAt: NOW - 2 * HOUR, status: 'success', costUsd: 2, costStatus: 'known' }),
      makeRun({ startedAt: NOW - 3 * HOUR, status: 'success', costUsd: 1, costStatus: 'known' }),
    ]
    const { fired, suppressed } = evaluate(runs, only('cost-burn'))
    expect(fired).toHaveLength(0)
    expect(suppressed[0].reason).toContain('不超过阈值 $10')
  })
})

describe('evaluateTrendAlerts:冷却与禁用', () => {
  it('冷却期内的规则不再触发并给出剩余时间', () => {
    const settings = only('consecutive-failures')
    settings.lastFiredAt['consecutive-failures'] = NOW - 30 * 60_000
    const runs = Array.from({ length: 3 }, (_, i) =>
      makeRun({ startedAt: NOW - (i + 1) * HOUR, status: 'failed' }),
    )
    const { fired, suppressed } = evaluate(runs, settings)
    expect(fired).toHaveLength(0)
    expect(suppressed).toHaveLength(1)
    expect(suppressed[0].reason).toBe('冷却中(30 分钟后重新评估)')
  })

  it('冷却过期后恢复触发', () => {
    const settings = only('consecutive-failures')
    settings.lastFiredAt['consecutive-failures'] = NOW - 61 * 60_000
    const runs = Array.from({ length: 3 }, (_, i) =>
      makeRun({ startedAt: NOW - (i + 1) * HOUR, status: 'failed' }),
    )
    const { fired } = evaluate(runs, settings)
    expect(fired).toHaveLength(1)
  })

  it('禁用的规则不产生任何条目', () => {
    const settings = allEnabled()
    for (const id of TREND_ALERT_IDS) settings.enabled[id] = false
    const runs = Array.from({ length: 3 }, (_, i) =>
      makeRun({ startedAt: NOW - (i + 1) * HOUR, status: 'failed' }),
    )
    const { fired, suppressed } = evaluate(runs, settings)
    expect(fired).toHaveLength(0)
    expect(suppressed).toHaveLength(0)
  })
})

describe('normalizeTrendAlertSettings', () => {
  it('null 回落全默认', () => {
    const settings = normalizeTrendAlertSettings(null)
    expect(settings.notificationsEnabled).toBe(true)
    expect(settings.cooldownMs).toBe(TREND_ALERT_DEFAULTS.cooldownMs)
    expect(settings.enabled).toEqual({
      'consecutive-failures': true,
      'success-rate-low': true,
      'p95-slow': true,
      'error-spike': true,
      'cost-burn': true,
      'forecast-cost-high': true,
    })
    expect(settings.lastFiredAt).toEqual({})
  })

  it('逐字段 fail-closed:非法回落默认,未知规则忽略', () => {
    const settings = normalizeTrendAlertSettings({
      notificationsEnabled: 'yes',
      cooldownMs: -5,
      enabled: { 'p95-slow': false, nope: false },
      lastFiredAt: { 'cost-burn': -1, 'p95-slow': 123 },
    })
    expect(settings.notificationsEnabled).toBe(true)
    expect(settings.cooldownMs).toBe(TREND_ALERT_DEFAULTS.cooldownMs)
    expect(settings.enabled['p95-slow']).toBe(false)
    expect(settings.enabled['consecutive-failures']).toBe(true)
    expect(settings.lastFiredAt).toEqual({ 'p95-slow': 123 })
  })

  it('冷却上限钳制到 7 天', () => {
    const settings = normalizeTrendAlertSettings({ cooldownMs: 8 * 24 * HOUR })
    expect(settings.cooldownMs).toBe(7 * 24 * HOUR)
  })
})

describe('自定义阈值 v2', () => {
  it('normalizeThresholds:null/非法/空对象回落全默认', () => {
    expect(normalizeThresholds(null)).toEqual(defaultThresholds())
    expect(normalizeThresholds('x')).toEqual(defaultThresholds())
    expect(normalizeThresholds([])).toEqual(defaultThresholds())
    expect(normalizeThresholds({})).toEqual(defaultThresholds())
  })

  it('normalizeThresholds:部分覆盖、越界夹取、计数取整', () => {
    const t = normalizeThresholds({
      successRate: { thresholdPercent: 150 },
      p95: { thresholdMs: -5 },
      consecutiveFailures: { count: 2.7 },
      cost: { thresholdUsd: 'abc' },
    })
    expect(t.successRate.thresholdPercent).toBe(100)
    expect(t.successRate.minSamples).toBe(TREND_ALERT_DEFAULTS.successRate.minSamples)
    expect(t.p95.thresholdMs).toBe(1000)
    expect(t.consecutiveFailures.count).toBe(3)
    expect(t.cost.thresholdUsd).toBe(TREND_ALERT_DEFAULTS.cost.thresholdUsd)
    expect(normalizeThresholds({ consecutiveFailures: { count: 1 } }).consecutiveFailures.count).toBe(2)
  })

  it('normalizeTrendAlertSettings 现在带 thresholds:缺省回落默认,提供时校验', () => {
    const base = normalizeTrendAlertSettings(null)
    expect(base.thresholds).toEqual(defaultThresholds())
    const custom = normalizeTrendAlertSettings({ thresholds: { successRate: { thresholdPercent: 75 } } })
    expect(custom.thresholds?.successRate.thresholdPercent).toBe(75)
    expect(custom.thresholds?.successRate.minSamples).toBe(TREND_ALERT_DEFAULTS.successRate.minSamples)
  })

  it('resolveThresholds:thresholds 缺省时回落默认,绝不误判为 0', () => {
    const settings = normalizeTrendAlertSettings(null)
    delete (settings as { thresholds?: unknown }).thresholds
    expect(resolveThresholds(settings)).toEqual(defaultThresholds())
  })

  it('evaluate 使用自定义成功率阈值:降到 40% 后 50% 成功率不再触发', () => {
    const settings = only('success-rate-low')
    settings.thresholds = normalizeThresholds({ successRate: { minSamples: 2, thresholdPercent: 40 } })
    const runs = [
      makeRun({ startedAt: NOW - HOUR, status: 'success' }),
      makeRun({ startedAt: NOW - 2 * HOUR, status: 'failed' }),
    ]
    const { fired, suppressed } = evaluate(runs, settings)
    expect(fired).toHaveLength(0)
    expect(suppressed[0].reason).toContain('不低于阈值 40%')
    // 对照:同样本数下默认阈值 60% 会触发 —— 证明是自定义阈值改变了结果
    const baseline = allEnabled()
    baseline.thresholds = normalizeThresholds({ successRate: { minSamples: 2 } })
    expect(evaluate(runs, baseline).fired).toHaveLength(1)
  })

  it('evaluate 使用自定义 p95 阈值:门槛降到 1s 后 2s 的 p95 触发', () => {
    const settings = only('p95-slow')
    settings.thresholds = normalizeThresholds({ p95: { minSamples: 5, thresholdMs: 1000 } })
    const runs = Array.from({ length: 5 }, (_, i) =>
      makeRun({ startedAt: NOW - (i + 1) * HOUR, status: 'success', durationMs: 2000 }),
    )
    const { fired } = evaluate(runs, settings)
    expect(fired).toHaveLength(1)
    expect(fired[0].message).toContain('超过阈值 1s')
  })

  it('evaluate 使用自定义成本阈值:门槛降到 $2 后 $3 累计触发', () => {
    const settings = only('cost-burn')
    settings.thresholds = normalizeThresholds({ cost: { minKnownRuns: 3, thresholdUsd: 2 } })
    const runs = Array.from({ length: 3 }, (_, i) =>
      makeRun({ startedAt: NOW - (i + 1) * HOUR, status: 'success', costStatus: 'known', costUsd: 1 }),
    )
    const { fired } = evaluate(runs, settings)
    expect(fired).toHaveLength(1)
    expect(fired[0].message).toContain('超过阈值 $2')
  })

  it('evaluate 使用自定义连续失败数:门槛降到 2 后连续 2 失败触发', () => {
    const settings = only('consecutive-failures')
    settings.thresholds = normalizeThresholds({ consecutiveFailures: { count: 2 } })
    const runs = [
      makeRun({ startedAt: NOW - HOUR, status: 'failed' }),
      makeRun({ startedAt: NOW - 2 * HOUR, status: 'failed' }),
    ]
    const { fired } = evaluate(runs, settings)
    expect(fired).toHaveLength(1)
    expect(fired[0].message).toContain('阈值 2')
  })

  it('evaluate 使用自定义突增阈值:升到 60pp 后 50pp 突增不再触发', () => {
    const settings = only('error-spike')
    settings.thresholds = normalizeThresholds({ spike: { minSamplesPerWindow: 8, spikePercentPoints: 60 } })
    const previous = Array.from({ length: 8 }, (_, i) =>
      makeRun({ startedAt: NOW - 13 * HOUR - i * 60000, status: 'success' }),
    )
    const current = [
      ...Array.from({ length: 4 }, (_, i) => makeRun({ startedAt: NOW - HOUR - i * 60000, status: 'failed' })),
      ...Array.from({ length: 4 }, (_, i) => makeRun({ startedAt: NOW - 3 * HOUR - i * 60000, status: 'success' })),
    ]
    const { fired, suppressed } = evaluate([...current, ...previous], settings)
    expect(fired).toHaveLength(0)
    expect(suppressed[0].reason).toContain('未达突增阈值 60pp')
  })
})

describe('evaluateTrendAlerts:单次成本过高', () => {
  /** 窗口内同一模型的已定价 success run 批次(与预算预测样本资格同口径) */
  function pricedRuns(model: string, count: number, costUsd: number): AgentRunRecord[] {
    return Array.from({ length: count }, (_, i) =>
      makeRun({
        startedAt: NOW - 24 * HOUR - i * 60_000,
        provider: 'openai',
        model,
        status: 'success',
        costStatus: 'known',
        costUsd,
        totalTokens: 1000,
      }),
    )
  }

  it('样本达标且平均成本超阈值时触发,消息带真实数字', () => {
    const runs = pricedRuns('gpt-heavy', 12, 0.6)
    const { fired, suppressed } = evaluate(runs, only('forecast-cost-high'))
    expect(fired).toHaveLength(1)
    expect(fired[0].ruleId).toBe('forecast-cost-high')
    expect(fired[0].severity).toBe('warning')
    expect(fired[0].message).toContain('gpt-heavy')
    expect(fired[0].message).toContain('$0.6000')
    expect(fired[0].message).toContain('超过阈值 $0.5')
    expect(fired[0].snapshot.violatingModels).toBe(1)
    expect(fired[0].runIds).toHaveLength(12)
    expect(suppressed).toHaveLength(0)
  })

  it('条目达标但低于规则最小样本数时如实抑制', () => {
    // 5 个样本恰好达到预算预测条目门槛(MIN_FORECAST_SAMPLES),但低于规则默认 minSamples=10
    const runs = pricedRuns('gpt-mid', 5, 2)
    const { fired, suppressed } = evaluate(runs, only('forecast-cost-high'))
    expect(fired).toHaveLength(0)
    expect(suppressed).toHaveLength(1)
    expect(suppressed[0].reason).toContain('预测样本 ≥ 10 的模型为 0')
    expect(suppressed[0].reason).toContain('达标模型条目 1 个')
  })

  it('没有任何达标模型条目时抑制(无归属与未定价都不算样本)', () => {
    const runs = [
      makeRun({ startedAt: NOW - HOUR }),
      makeRun({ startedAt: NOW - 2 * HOUR, provider: 'openai', model: 'gpt-unpriced', costStatus: 'unpriced', costUsd: 0, totalTokens: 500 }),
    ]
    const { fired, suppressed } = evaluate(runs, only('forecast-cost-high'))
    expect(fired).toHaveLength(0)
    expect(suppressed).toHaveLength(1)
    expect(suppressed[0].reason).toContain('达标模型条目 0 个')
  })

  it('平均成本不超阈值时抑制并给出最高值', () => {
    const runs = pricedRuns('gpt-cheap', 15, 0.1)
    const { fired, suppressed } = evaluate(runs, only('forecast-cost-high'))
    expect(fired).toHaveLength(0)
    expect(suppressed[0].reason).toContain('最高模型平均每次 run $0.1000')
    expect(suppressed[0].reason).toContain('不超过阈值 $0.5')
  })

  it('多模型超标时合并为一条告警并列出前三,runIds 有界', () => {
    const runs = [
      ...pricedRuns('model-a', 12, 0.6),
      ...pricedRuns('model-b', 10, 0.8),
      ...pricedRuns('model-c', 10, 0.9),
    ]
    const { fired } = evaluate(runs, only('forecast-cost-high'))
    expect(fired).toHaveLength(1)
    expect(fired[0].message).toContain('3 个模型')
    expect(fired[0].message).toContain('model-c')
    expect(fired[0].message).toContain('model-b')
    expect(fired[0].message).toContain('model-a')
    expect(fired[0].snapshot.violatingModels).toBe(3)
    expect(fired[0].snapshot.maxAvgCostUsd).toBe(0.9)
    // 32 个超标样本只带最新 20 个 runId
    expect(fired[0].runIds).toHaveLength(20)
  })

  it('自定义阈值改变结果:门槛降到 5 样本/0.2 美元后小样本触发', () => {
    const settings = only('forecast-cost-high')
    settings.thresholds = normalizeThresholds({ forecast: { minSamples: 5, thresholdUsd: 0.2 } })
    const runs = pricedRuns('gpt-light', 6, 0.3)
    expect(evaluate(runs, settings).fired).toHaveLength(1)
    // 对照:默认阈值 10 样本/0.5 美元不触发
    expect(evaluate(runs, only('forecast-cost-high')).fired).toHaveLength(0)
  })

  it('阈值归一化:forecast 组越界夹取、非法回落默认', () => {
    const t = normalizeThresholds({ forecast: { minSamples: 0, thresholdUsd: 'abc' } })
    expect(t.forecast.minSamples).toBe(1)
    expect(t.forecast.thresholdUsd).toBe(TREND_ALERT_DEFAULTS.forecast.thresholdUsd)
    expect(defaultThresholds().forecast).toEqual({ minSamples: 10, thresholdUsd: 0.5 })
  })
})