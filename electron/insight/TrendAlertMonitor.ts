/**
 * New World - 观测趋势告警(TrendAlertMonitor,服务层)
 *
 * 【要补的短板】TrendAlerts 纯核心把账本信号变成告警,但「谁在什么时候
 * 评估、触发后记住什么、通知怎么发」需要一个有状态的服务层。本模块是
 * 唯一持有定时器与持久化的地方:默认 60s 一轮评估,触发即入历史、发系统
 * 通知、落盘冷却时间戳;看板视图从这里读,不直接碰账本。
 *
 * 【信任模型】本地账本 → 本地规则 → 本地通知,数据不出进程。通知走
 * Electron Notification(懒加载,不支持时静默跳过);通知失败只记日志,
 * 绝不让告警链路把主流程带崩。
 *
 * 【fail-closed】
 * - 存储损坏/未来版本:回落默认设置继续评估,写入分别留档/保护,
 *   绝不把损坏状态当成「一切正常」的惊喜。
 * - 账本读取失败:本轮跳过,下一轮再来;不拿旧数据冒充本轮评估。
 * - 配置入参:非法 ruleId / 非布尔开关当场抛错,不静默吞掉。
 * - 「没有告警」不等于「没有问题」:视图永远带 limitations 与抑制清单。
 */
import * as path from 'node:path'
import { LogManager } from '../core/LogManager'
import {
  healthForRead,
  preserveJsonFile,
  readVersionedJson,
  writeVersionedJson,
  type PersistenceHealth,
} from '../core/persistedJson'
import { getHost } from '../platform/runtime'
import {
  TREND_ALERT_IDS,
  TREND_ALERT_RULES,
  type TrendAlertEvent,
  type TrendAlertRuleId,
  type TrendAlertRuleSettings,
  type TrendAlertSuppression,
  type TrendAlertsView,
  evaluateTrendAlerts,
  normalizeTrendAlertSettings,
  normalizeThresholds,
  resolveThresholds,
} from './TrendAlerts'
import type { AgentRunRecord } from './AgentRunMetrics'

/** 存储 schema 版本:settings/history 结构变更时 +1,旧版本文件走保护分支 */
const SCHEMA_VERSION = 1
/** 历史上限(最新在前);视图只暴露前 VIEW_HISTORY_LIMIT 条 */
const MAX_HISTORY = 100
const VIEW_HISTORY_LIMIT = 50
/** 单轮评估最多读取的账本记录数(与 listRecent 上限一致) */
const LIST_RUNS_LIMIT = 500
/** 默认定时评估间隔 */
const DEFAULT_INTERVAL_MS = 60_000

const VIEW_LIMITATIONS: readonly string[] = [
  '本地规则告警:评估窗口固定(24h/突增 12h/单次成本预测 14 天),阈值可自定义(见视图 thresholds)',
  '只覆盖账本可观测的信号:窗口外或样本不足的劣化不会触发(见抑制清单)',
  '没有告警不等于没有问题:本模块不能替代完整可观测平台',
]

export interface TrendAlertMonitorOptions {
  /** 账本读取(最新在前);默认 AgentRunMetrics.listRecent(LIST_RUNS_LIMIT) */
  listRuns?: (limit: number) => AgentRunRecord[] | Promise<AgentRunRecord[]>
  /** 通知发送;默认 Electron Notification(不支持时静默跳过) */
  notify?: (event: TrendAlertEvent) => void | Promise<void>
  /** 时钟;默认 Date.now */
  now?: () => number
  /** 持久化路径;默认 userData/insight/trend-alerts.json */
  storePath?: string
  /** 定时评估间隔;<= 0 表示 start() 只评估一次不挂定时器(测试用) */
  intervalMs?: number
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 历史条目的 fail-closed 归一化:坏字段回落规则默认,整条非法则丢弃 */
function normalizeHistory(value: unknown): TrendAlertEvent[] {
  if (!Array.isArray(value)) return []
  const out: TrendAlertEvent[] = []
  for (const item of value) {
    if (!isRecord(item)) continue
    const ruleId = item.ruleId
    if (typeof ruleId !== 'string') continue
    if (!(TREND_ALERT_IDS as readonly string[]).includes(ruleId)) continue
    const firedAt = item.firedAt
    if (typeof firedAt !== 'number' || !Number.isFinite(firedAt) || firedAt < 0) continue
    const def = TREND_ALERT_RULES.find((rule) => rule.id === ruleId)
    if (!def) continue
    const severity = item.severity === 'critical' || item.severity === 'warning'
      ? item.severity
      : def.severity
    out.push({
      id: typeof item.id === 'string' && item.id ? item.id : `${ruleId}@${Math.floor(firedAt)}`,
      ruleId: ruleId as TrendAlertRuleId,
      severity,
      title: typeof item.title === 'string' && item.title ? item.title : def.title,
      message: typeof item.message === 'string' && item.message ? item.message : def.description,
      firedAt: Math.floor(firedAt),
      runIds: Array.isArray(item.runIds)
        ? item.runIds.filter((id): id is string => typeof id === 'string').slice(0, 20)
        : [],
      snapshot: isRecord(item.snapshot) ? (item.snapshot as Record<string, number>) : {},
    })
    if (out.length >= MAX_HISTORY) break
  }
  return out
}

export class TrendAlertMonitor {
  private static instance: TrendAlertMonitor | null = null
  private log = LogManager.getInstance()
  private settings: TrendAlertRuleSettings = normalizeTrendAlertSettings(null)
  private history: TrendAlertEvent[] = []
  private lastSuppressed: TrendAlertSuppression[] = []
  private lastEvaluatedAt: number | null = null
  private writesProtected = false
  private health: PersistenceHealth | null = null
  private timer: NodeJS.Timeout | null = null
  private evaluating: Promise<void> | null = null
  private readonly listRuns: (limit: number) => AgentRunRecord[] | Promise<AgentRunRecord[]>
  private readonly notify: (event: TrendAlertEvent) => void | Promise<void>
  private readonly now: () => number
  private readonly storePath: string
  private readonly intervalMs: number

  private constructor(options: TrendAlertMonitorOptions = {}) {
    this.listRuns = options.listRuns ?? ((limit: number) => this.defaultListRuns(limit))
    this.notify = options.notify ?? ((event: TrendAlertEvent) => this.defaultNotify(event))
    this.now = options.now ?? (() => Date.now())
    this.intervalMs = typeof options.intervalMs === 'number' && Number.isFinite(options.intervalMs)
      ? Math.max(0, Math.floor(options.intervalMs))
      : DEFAULT_INTERVAL_MS
    this.storePath = options.storePath
      ?? path.join(getHost().getPath('userData'), 'insight', 'trend-alerts.json')
    this.load()
  }

  public static getInstance(): TrendAlertMonitor {
    if (!TrendAlertMonitor.instance) TrendAlertMonitor.instance = new TrendAlertMonitor()
    return TrendAlertMonitor.instance
  }

  public static destroy(): void {
    TrendAlertMonitor.instance?.stop()
    TrendAlertMonitor.instance = null
  }

  /** 测试接缝:显式注入路径与假依赖,不碰单例与默认 userData */
  public static createForTest(options: TrendAlertMonitorOptions = {}): TrendAlertMonitor {
    return new TrendAlertMonitor(options)
  }

  public getPersistenceHealth(): PersistenceHealth | null {
    return this.health ? { ...this.health } : null
  }

  public isWritesProtected(): boolean {
    return this.writesProtected
  }

  /** 启动:立即评估一次,然后按间隔定时评估(unref,不阻止进程退出) */
  public start(): void {
    if (this.timer) return
    this.evaluateNow().catch((error) => {
      this.log.warn('[TrendAlerts] 启动评估失败(非致命)', error)
    })
    if (this.intervalMs <= 0) return
    this.timer = setInterval(() => {
      this.evaluateNow().catch((error) => {
        this.log.warn('[TrendAlerts] 定时评估失败(非致命)', error)
      })
    }, this.intervalMs)
    this.timer.unref?.()
  }

  public stop(): void {
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
  }

  /** 立即评估一轮并返回看板视图;并发调用合并到同一轮 */
  public async evaluateNow(): Promise<TrendAlertsView> {
    if (this.evaluating) {
      await this.evaluating
      return this.getView()
    }
    const run = this.doEvaluate()
    this.evaluating = run
    try {
      await run
    } finally {
      this.evaluating = null
    }
    return this.getView()
  }

  /**
   * 看板视图:规则开关/上次触发时间 + 最近告警 + 本轮抑制清单 + 限制说明。
   * 纯读内存状态,不触发评估(评估由 start 定时器或 IPC 显式驱动)。
   */
  public getView(): TrendAlertsView {
    const th = resolveThresholds(this.settings)
    return {
      notificationsEnabled: this.settings.notificationsEnabled,
      cooldownMinutes: Math.round(this.settings.cooldownMs / 60_000),
      rules: TREND_ALERT_RULES.map((def) => ({
        id: def.id,
        title: def.title,
        description: def.description,
        severity: def.severity,
        enabled: this.settings.enabled[def.id] === true,
        lastFiredAt: typeof this.settings.lastFiredAt[def.id] === 'number'
          ? (this.settings.lastFiredAt[def.id] as number)
          : null,
      })),
      recentAlerts: this.history.slice(0, VIEW_HISTORY_LIMIT),
      suppressed: this.lastSuppressed.map((item) => ({ ...item })),
      evaluatedAt: this.lastEvaluatedAt,
      limitations: [...VIEW_LIMITATIONS],
      thresholds: {
        consecutiveFailures: { ...th.consecutiveFailures },
        successRate: { ...th.successRate },
        p95: { ...th.p95 },
        spike: { ...th.spike },
        cost: { ...th.cost },
        forecast: { ...th.forecast },
      },
    }
  }

  /**
   * 开关配置:单规则启停、系统通知总开关,或自定义阈值(v2)。非法入参当场
   * 抛错(不静默),成功即持久化并返回最新视图。thresholds 是完整对象语义:
   * 回传 getView().thresholds 的编辑结果,缺省字段回落默认。
   */
  public setConfig(payload: {
    ruleId?: string
    enabled?: boolean
    notificationsEnabled?: boolean
    thresholds?: unknown
  }): TrendAlertsView {
    if (!isRecord(payload)) throw new Error('配置参数必须是对象')
    if (payload.ruleId !== undefined) {
      const ruleId = String(payload.ruleId)
      if (!(TREND_ALERT_IDS as readonly string[]).includes(ruleId)) {
        throw new Error(`未知的告警规则: ${ruleId}`)
      }
      if (typeof payload.enabled !== 'boolean') {
        throw new Error('切换规则需要 enabled 布尔值')
      }
      this.settings.enabled[ruleId as TrendAlertRuleId] = payload.enabled
    }
    if (payload.notificationsEnabled !== undefined) {
      if (typeof payload.notificationsEnabled !== 'boolean') {
        throw new Error('notificationsEnabled 必须是布尔值')
      }
      this.settings.notificationsEnabled = payload.notificationsEnabled
    }
    if (payload.thresholds !== undefined) {
      if (typeof payload.thresholds !== 'object' || payload.thresholds === null || Array.isArray(payload.thresholds)) {
        throw new Error('thresholds 必须是对象')
      }
      this.settings.thresholds = normalizeThresholds(payload.thresholds)
    }
    this.persist()
    return this.getView()
  }

  private async doEvaluate(): Promise<void> {
    const now = this.now()
    let runs: AgentRunRecord[]
    try {
      runs = await this.listRuns(LIST_RUNS_LIMIT)
    } catch (error) {
      // 账本读不到 → 本轮跳过;不拿旧数据冒充本轮评估
      this.log.warn('[TrendAlerts] 读取账本失败,本轮跳过(非致命)', error)
      return
    }
    const result = evaluateTrendAlerts({ runs, now, settings: this.settings })
    this.lastSuppressed = result.suppressed
    this.lastEvaluatedAt = now
    if (result.fired.length === 0) return

    for (const event of result.fired) {
      this.history.unshift(event)
      this.settings.lastFiredAt[event.ruleId] = event.firedAt
    }
    if (this.history.length > MAX_HISTORY) this.history.length = MAX_HISTORY
    this.persist()

    if (!this.settings.notificationsEnabled) return
    for (const event of result.fired) {
      try {
        await this.notify(event)
      } catch (error) {
        this.log.warn(`[TrendAlerts] 通知发送失败(非致命): ${event.ruleId}`, error)
      }
    }
  }

  private load(): void {
    const result = readVersionedJson(this.storePath, SCHEMA_VERSION)
    if (result.kind === 'future-schema') {
      this.writesProtected = true
      this.health = healthForRead(this.storePath, SCHEMA_VERSION, result)
      this.log.warn(`[TrendAlerts] 存储 schema 高于当前版本,写入已保护: ${result.error ?? ''}`)
      return
    }
    if (result.kind === 'legacy') {
      let preserved: string | undefined
      try {
        preserved = preserveJsonFile(this.storePath, 'pre-migration')
      } catch {
        /* 留档失败不阻塞启动,继续用默认设置 */
      }
      this.health = healthForRead(this.storePath, SCHEMA_VERSION, result, preserved)
      return
    }
    if (result.kind === 'corrupt') {
      this.health = healthForRead(this.storePath, SCHEMA_VERSION, result)
      this.log.warn(
        `[TrendAlerts] 存储损坏,已回落默认设置${result.preservedPath ? '并留档' : '(留档失败)'}`,
      )
      return
    }
    if (result.kind === 'loaded' && result.value) {
      this.settings = normalizeTrendAlertSettings(result.value.settings)
      this.history = normalizeHistory(result.value.history)
    }
    this.health = healthForRead(this.storePath, SCHEMA_VERSION, result)
  }

  private persist(): void {
    if (this.writesProtected) {
      this.log.warn('[TrendAlerts] 存储被未来版本保护,跳过写入')
      return
    }
    try {
      writeVersionedJson(this.storePath, SCHEMA_VERSION, {
        settings: this.settings,
        history: this.history,
      })
    } catch (error) {
      this.log.error('[TrendAlerts] 持久化失败(非致命)', error)
    }
  }

  private async defaultListRuns(limit: number): Promise<AgentRunRecord[]> {
    const { AgentRunMetrics } = await import('./AgentRunMetrics')
    return AgentRunMetrics.getInstance().listRecent(limit)
  }

  private async defaultNotify(event: TrendAlertEvent): Promise<void> {
    const { Notification } = await import('electron')
    if (typeof Notification?.isSupported !== 'function' || !Notification.isSupported()) return
    new Notification({
      title: `[观测告警] ${event.title}`,
      body: event.message,
    }).show()
  }
}