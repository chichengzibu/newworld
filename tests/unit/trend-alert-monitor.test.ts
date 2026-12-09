/**
 * P1-9 观测趋势告警服务层测试。
 * 盯的是:TrendAlertMonitor 的触发→历史/持久化/通知链路、冷却跨评估、
 * 开关持久化跨实例、损坏/未来版本存储的 fail-closed 行为、账本读取失败
 * 的跳过语义,以及视图形状与 start/stop 生命周期。
 */
import { describe, expect, it, vi } from 'vitest'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { TrendAlertMonitor } from '../../electron/insight/TrendAlertMonitor'
import { TREND_ALERT_DEFAULTS, type TrendAlertEvent, defaultThresholds } from '../../electron/insight/TrendAlerts'
import type { AgentRunRecord } from '../../electron/insight/AgentRunMetrics'
import { TEST_USER_DATA } from './test-host'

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

function failingRuns(count = 3): AgentRunRecord[] {
  return Array.from({ length: count }, (_, i) =>
    makeRun({ startedAt: NOW - (i + 1) * HOUR, status: 'failed', runId: `f${i + 1}` }),
  )
}

function storePathFor(name: string): string {
  return path.join(TEST_USER_DATA, 'insight', `${name}.json`)
}

interface Harness {
  monitor: TrendAlertMonitor
  notified: TrendAlertEvent[]
  storePath: string
  advance: (ms: number) => void
}

function createHarness(name: string, runs?: AgentRunRecord[]): Harness {
  const notified: TrendAlertEvent[] = []
  let current = NOW
  const storePath = storePathFor(name)
  const monitor = TrendAlertMonitor.createForTest({
    listRuns: () => runs ?? failingRuns(),
    notify: (event) => { notified.push(event) },
    now: () => current,
    storePath,
    intervalMs: 0,
  })
  return { monitor, notified, storePath, advance: (ms: number) => { current += ms } }
}

function readStore(storePath: string): Record<string, unknown> {
  return JSON.parse(fs.readFileSync(storePath, 'utf-8')) as Record<string, unknown>
}

describe('TrendAlertMonitor', () => {
  it('触发告警:入历史、发通知、落盘冷却时间戳', async () => {
    const h = createHarness('fire')
    const view = await h.monitor.evaluateNow()
    expect(view.recentAlerts).toHaveLength(1)
    expect(view.recentAlerts[0].ruleId).toBe('consecutive-failures')
    expect(h.notified).toHaveLength(1)
    expect(h.notified[0].ruleId).toBe('consecutive-failures')

    const stored = readStore(h.storePath)
    expect(stored.schemaVersion).toBe(1)
    expect(stored.history).toHaveLength(1)
    const settings = stored.settings as Record<string, unknown>
    const lastFired = settings.lastFiredAt as Record<string, number>
    expect(lastFired['consecutive-failures']).toBe(NOW)
  })

  it('冷却期内第二次评估不重复触发、不重复通知', async () => {
    const h = createHarness('cooldown')
    await h.monitor.evaluateNow()
    expect(h.notified).toHaveLength(1)

    const view2 = await h.monitor.evaluateNow()
    expect(view2.recentAlerts).toHaveLength(1)
    expect(h.notified).toHaveLength(1)
    expect(
      view2.suppressed.some(
        (item) => item.ruleId === 'consecutive-failures' && item.reason.includes('冷却中'),
      ),
    ).toBe(true)
  })

  it('冷却过期后再次触发并累积历史', async () => {
    const h = createHarness('cooldown-expire')
    await h.monitor.evaluateNow()
    h.advance(TREND_ALERT_DEFAULTS.cooldownMs + 60_000)
    const view = await h.monitor.evaluateNow()
    expect(view.recentAlerts).toHaveLength(2)
    expect(h.notified).toHaveLength(2)
  })

  it('开关配置跨实例持久化', () => {
    const h1 = createHarness('persist')
    h1.monitor.setConfig({ ruleId: 'p95-slow', enabled: false })

    const h2 = createHarness('persist')
    const p95 = h2.monitor.getView().rules.find((rule) => rule.id === 'p95-slow')
    expect(p95?.enabled).toBe(false)
  })

  it('notificationsEnabled=false 时触发但不通知,且设置落盘', async () => {
    const h = createHarness('no-notify')
    h.monitor.setConfig({ notificationsEnabled: false })
    const view = await h.monitor.evaluateNow()
    expect(view.recentAlerts).toHaveLength(1)
    expect(h.notified).toHaveLength(0)
    const settings = readStore(h.storePath).settings as Record<string, unknown>
    expect(settings.notificationsEnabled).toBe(false)
  })

  it('setConfig 非法入参当场抛错', () => {
    const h = createHarness('invalid')
    expect(() => h.monitor.setConfig({ ruleId: 'nope', enabled: true })).toThrow(/未知/)
    expect(() => h.monitor.setConfig({ ruleId: 'p95-slow' })).toThrow(/enabled/)
    expect(() => h.monitor.setConfig({ notificationsEnabled: 'yes' as unknown as boolean })).toThrow(/布尔/)
  })

  it('损坏存储回落默认并留档,之后照常评估', async () => {
    const storePath = storePathFor('corrupt')
    fs.mkdirSync(path.dirname(storePath), { recursive: true })
    fs.writeFileSync(storePath, '{ not json')

    const notified: TrendAlertEvent[] = []
    const monitor = TrendAlertMonitor.createForTest({
      listRuns: () => failingRuns(),
      notify: (event) => { notified.push(event) },
      now: () => NOW,
      storePath,
      intervalMs: 0,
    })
    const health = monitor.getPersistenceHealth()
    expect(health?.status).toBe('recovered')
    expect(health?.preservedPath).toBeTruthy()
    expect(fs.existsSync(health?.preservedPath ?? '')).toBe(true)

    const view = await monitor.evaluateNow()
    expect(view.recentAlerts).toHaveLength(1)
    expect(notified).toHaveLength(1)
    // 评估触发后重新落盘,新文件是健康 schema
    expect(readStore(storePath).schemaVersion).toBe(1)
  })

  it('未来版本存储受保护:内存照常评估,写入跳过', async () => {
    const storePath = storePathFor('future')
    fs.mkdirSync(path.dirname(storePath), { recursive: true })
    fs.writeFileSync(
      storePath,
      JSON.stringify({ schemaVersion: 99, settings: {}, history: [] }),
    )

    const monitor = TrendAlertMonitor.createForTest({
      listRuns: () => failingRuns(),
      notify: () => {},
      now: () => NOW,
      storePath,
      intervalMs: 0,
    })
    expect(monitor.isWritesProtected()).toBe(true)
    expect(monitor.getPersistenceHealth()?.status).toBe('protected')

    const view = await monitor.evaluateNow()
    expect(view.recentAlerts).toHaveLength(1)
    // 磁盘文件原样未动
    expect(readStore(storePath).schemaVersion).toBe(99)
  })

  it('账本读取失败本轮跳过,不冒充评估结果', async () => {
    const monitor = TrendAlertMonitor.createForTest({
      listRuns: () => { throw new Error('ledger down') },
      notify: () => {},
      now: () => NOW,
      storePath: storePathFor('ledger-down'),
      intervalMs: 0,
    })
    const view = await monitor.evaluateNow()
    expect(view.evaluatedAt).toBeNull()
    expect(view.recentAlerts).toHaveLength(0)
  })

  it('视图形状:6 条规则、限制说明与冷却分钟', async () => {
    const h = createHarness('shape')
    const view = await h.monitor.evaluateNow()
    expect(view.rules).toHaveLength(6)
    expect(
      view.rules.every((rule) => rule.id && rule.title && rule.description && rule.severity),
    ).toBe(true)
    expect(view.cooldownMinutes).toBe(60)
    expect(view.notificationsEnabled).toBe(true)
    expect(view.limitations).toHaveLength(3)
    expect(view.limitations.join()).toContain('没有告警不等于没有问题')
  })

  it('start 触发一次评估,intervalMs=0 不挂定时器;stop 可重复调用', async () => {
    let calls = 0
    const monitor = TrendAlertMonitor.createForTest({
      listRuns: () => { calls += 1; return [] },
      notify: () => {},
      now: () => NOW,
      storePath: storePathFor('start'),
      intervalMs: 0,
    })
    monitor.start()
    await vi.waitFor(() => { expect(calls).toBe(1) })
    monitor.stop()
    monitor.stop()
  })
})

describe('TrendAlertMonitor 自定义阈值 v2', () => {
  it('自定义阈值跨实例持久化并落盘', () => {
    const h1 = createHarness('thresholds-persist')
    h1.monitor.setConfig({ thresholds: { successRate: { minSamples: 5, thresholdPercent: 80 } } })
    const stored = readStore(h1.storePath)
    const settings = stored.settings as Record<string, unknown>
    const thresholds = settings.thresholds as Record<string, Record<string, number>>
    expect(thresholds.successRate.thresholdPercent).toBe(80)

    const h2 = createHarness('thresholds-persist')
    expect(h2.monitor.getView().thresholds.successRate.thresholdPercent).toBe(80)
    expect(h2.monitor.getView().thresholds.successRate.minSamples).toBe(5)
  })

  it('getView 回显当前阈值;缺省实例等于默认值', () => {
    const fresh = createHarness('thresholds-fresh')
    expect(fresh.monitor.getView().thresholds).toEqual(defaultThresholds())
  })

  it('getView 返回的阈值是拷贝:改动不回流到监控器', () => {
    const h = createHarness('thresholds-copy')
    const view = h.monitor.getView()
    view.thresholds.successRate.thresholdPercent = 1
    expect(h.monitor.getView().thresholds.successRate.thresholdPercent).toBe(
      TREND_ALERT_DEFAULTS.successRate.thresholdPercent,
    )
  })

  it('setConfig 非法 thresholds 当场抛错', () => {
    const h = createHarness('thresholds-invalid')
    expect(() => h.monitor.setConfig({ thresholds: 'x' })).toThrow('thresholds 必须是对象')
    expect(() => h.monitor.setConfig({ thresholds: [] })).toThrow('thresholds 必须是对象')
  })

  it('切换规则开关不重置已自定义的阈值', () => {
    const h = createHarness('thresholds-keep')
    h.monitor.setConfig({ thresholds: { successRate: { thresholdPercent: 80 } } })
    h.monitor.setConfig({ ruleId: 'p95-slow', enabled: false })
    expect(h.monitor.getView().thresholds.successRate.thresholdPercent).toBe(80)
  })

  it('自定义阈值改变评估行为:连续失败门槛升到 5 后 3 连败不再触发', async () => {
    const h = createHarness('threshold-behavior')
    h.monitor.setConfig({ thresholds: { consecutiveFailures: { count: 5 } } })
    const view = await h.monitor.evaluateNow()
    expect(view.recentAlerts).toHaveLength(0)
  })
})