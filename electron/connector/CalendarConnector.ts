/**
 * New World - Connector / CalendarConnector
 *
 * 日历连接器。inc-37 起接入第一层真实能力：ICS 订阅只读拉取（见 ics/IcsFeed）。
 *
 * 【v1 能力边界（如实，不假装全支持）】
 *   · list_today / list_upcoming / list_range —— 从配置的 ICS 订阅源读**真实日程**
 *     （list_range 为 inc-52：任意 [start, end) 窗口查询，end 是开区间上界）
 *   · find_free_slot —— inc-52：基于订阅源真实事件的闲忙计算（纯客户端集合运算，
 *     无需新凭据；RRULE 展开后的真实事件为准，绝不伪造空档）
 *   · add_event —— 写入需要日历服务商 API + OAuth，本层不做，显式返回不可用（绝不伪造）。
 *     CalDAV 写入已评估并放弃：目标用户（腾讯企业邮箱/阿里邮箱/钉钉/Outlook）均不支持
 *     CalDAV 写入，Google 亦已对消费级账号弃用 —— 做了也是对大多数用户的「伪支持」，
 *     不如如实保留 stub。
 *   · 未配置订阅源时，所有 verb 维持原有「日历未接入」显式失败语义
 *
 * 【配置】CalendarConfigStore（加密 store，含订阅源 Basic Auth 口令；ipc/connector-config 读写）：
 *   { enabled?: boolean, cacheTtlMs?: number,
 *     sources: [{ id?, url, label?, username?, password? }] }
 *   sources 支持多个订阅源（聚合、按开始时间排序、单源失败不影响其它）。
 *
 * 【为什么不再返回假数据】（保留原纪律）
 * 此前的实现是 ok:true + 硬编码假日程（"今日会议/午休/项目复盘"），
 * D3RemoteCommand 会把它当真实结果继续推理 —— 这比直接报错危险得多。
 * 现在未配置/拉取失败都显式 ok:false，绝不伪造。
 */

import { LogManager } from '../core/LogManager'
import { CalendarConfigStore, type CalendarSourceConfig } from './CalendarConfigStore'
import { fetchIcsText, materializeInRange, parseIcs, type IcsEvent } from './ics/IcsFeed'
import { findFreeSlots } from './ics/freeSlots'
import type {
  Connector,
  ConnectorIntent,
  ConnectorContext,
  ConnectorResult,
} from '../contracts/types'

/** 统一的"未接入"结果 —— 显式失败，绝不伪造数据（与未接 API 时代语义一致） */
function unavailable(verb: string): ConnectorResult {
  return {
    ok: false,
    error: `日历未接入：无法执行 ${verb}。请在设置中配置日历服务后重试。`,
  }
}


/**
 * 订阅源内容缓存（模块级）。
 * D3RemoteCommand 每次调用都 new CalendarConnector()，实例级缓存活不过一次调用；
 * 缓存按 URL 维度共享，TTL（默认 5 分钟）内不重复拉取。
 */
const feedCache = new Map<string, { text: string; fetchedAt: number }>()

function startOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, 0, 0, 0)
}

/** list_upcoming 的 days 参数归一（非法/缺省 7，上限 90） */
function toDays(raw: unknown): number {
  const n = Number(raw)
  if (!Number.isFinite(n) || n < 1) return 7
  return Math.min(90, Math.floor(n))
}

/**
 * D3RemoteCommand 消费的形状：{ title, start, end }（start/end 为可读时间串）。
 * list_upcoming（days>0）额外带 date（M-DD）便于跨天展示。
 */
function formatEvent(e: IcsEvent, days: number): {
  title: string; start: string; end: string; date?: string; allDay?: boolean; location?: string
} {
  if (e.allDay) {
    return { title: e.title || '(无标题)', start: '全天', end: '全天', allDay: true, ...(e.location ? { location: e.location } : {}) }
  }
  const fmtTime = (d: Date): string =>
    String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0')
  const base: { title: string; start: string; end: string; date?: string; location?: string } = {
    title: e.title || '(无标题)',
    start: fmtTime(e.start),
    end: fmtTime(e.end),
  }
  if (days > 0) {
    base.date = (e.start.getMonth() + 1) + '-' + String(e.start.getDate()).padStart(2, '0')
  }
  if (e.location) base.location = e.location
  return base
}

/** 'YYYY-MM-DD' → 本地午夜 Date（回读校验，拒绝 2026-02-30 这类溢出日期）；其余字符串走 new Date() */
function parseCalendarDate(raw: string): Date | null {
  const str = raw.trim()
  if (str === '') return null
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(str)
  if (m) {
    const y = Number(m[1])
    const mo = Number(m[2])
    const d = Number(m[3])
    const dt = new Date(y, mo - 1, d, 0, 0, 0, 0)
    if (dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d) return null
    return dt
  }
  const dt = new Date(str)
  if (Number.isNaN(dt.getTime())) return null
  return dt
}

/** 'HH:mm'（0-23:0-59）→ 距午夜分钟数；非法返回 null */
function parseClock(raw: string): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(raw.trim())
  if (!m) return null
  const h = Number(m[1])
  const min = Number(m[2])
  if (h > 23 || min > 59) return null
  return h * 60 + min
}

/** Date → 'HH:mm'（本地） */
function fmtHM(d: Date): string {
  return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0')
}

/** Date → 'M-DD'（与 formatEvent 的 date 字段同口径） */
function fmtDate(d: Date): string {
  return (d.getMonth() + 1) + '-' + String(d.getDate()).padStart(2, '0')
}

/** 两个 Date 是否落在同一本地日 */
function sameDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()
}

export class CalendarConnector implements Connector {
  public readonly id: string = 'calendar'
  private log = LogManager.getInstance()

  async execute(
    intent: ConnectorIntent,
    _ctx: ConnectorContext,
  ): Promise<ConnectorResult> {
    switch (intent.verb) {
      case 'list_today':
        return this.listEvents(intent, 0)
      case 'list_upcoming':
        return this.listEvents(intent, toDays(intent.args.days))
      case 'list_range':
        return this.listRange(intent)
      case 'find_free_slot':
        return this.findFreeSlot(intent)
      case 'add_event':
        // 配置了订阅源也只读 —— 写入需要服务商 API + OAuth，不含糊其辞
        if (this.loadConfig()) {
          return {
            ok: false,
            error: `日历订阅 v1 只读：${intent.verb} 需要日历服务商 API 与 OAuth 授权，暂未接入（CalDAV 写入已评估：国内主流邮箱平台不支持，见文件头说明）。`,
          }
        }
        return unavailable(intent.verb)
      default:
        return { ok: false, error: `unknown verb: ${intent.verb}` }
    }
  }
  /** 读取配置；未启用/无有效订阅源返回 null（维持「日历未接入」语义） */
  private loadConfig(): { sources: CalendarSourceConfig[]; cacheTtlMs?: number } | null {
    const cfg = CalendarConfigStore.getInstance().get()
    if (cfg.enabled === false) return null
    const sources = (cfg.sources || []).filter((s) => s && typeof s.url === 'string' && s.url.trim() !== '')
    if (sources.length === 0) return null
    return { sources, cacheTtlMs: cfg.cacheTtlMs }
  }

  /** list_today（days=0，仅今天）与 list_upcoming（days>=1，今日起 N 天）共用 */
  private async listEvents(intent: ConnectorIntent, days: number): Promise<ConnectorResult> {
    const cfg = this.loadConfig()
    if (!cfg) return unavailable(intent.verb)

    const rangeStart = startOfDay(new Date())
    const rangeEnd = new Date(rangeStart.getTime() + (days <= 0 ? 1 : days) * 86400_000)

    const { events, errors } = await this.collectInRange(cfg, rangeStart, rangeEnd)

    if (events.length === 0 && errors.length === cfg.sources.length) {
      // 全部订阅源都失败 —— 显式失败，不返回半真不假的空列表
      this.log.warn('CalendarConnector: 订阅全部拉取失败', errors.join('；'))
      return { ok: false, error: '日历订阅全部拉取失败：' + errors.join('；') }
    }

    events.sort((a, b) => a.start.getTime() - b.start.getTime())
    const data = events.map((e) => formatEvent(e, days))
    return { ok: true, data }
  }

  /** 聚合所有订阅源在 [rangeStart, rangeEnd) 窗口内的真实事件；单源失败不影响其它。
   *  inc-52 抽取：listEvents / listRange / findFreeSlot 共用，行为与原 inline 实现一致。 */
  private async collectInRange(
    cfg: { sources: CalendarSourceConfig[]; cacheTtlMs?: number },
    rangeStart: Date,
    rangeEnd: Date,
  ): Promise<{ events: IcsEvent[]; errors: string[] }> {
    const results = await Promise.allSettled(
      cfg.sources.map((s) => this.fetchFeed(s, cfg.cacheTtlMs)),
    )

    const events: IcsEvent[] = []
    const errors: string[] = []
    results.forEach((r, i) => {
      const source = cfg.sources[i]
      const label = source.label || source.id || source.url
      if (r.status === 'fulfilled') {
        events.push(...materializeInRange(r.value, rangeStart, rangeEnd))
      } else {
        errors.push(`${label}: ${r.reason instanceof Error ? r.reason.message : String(r.reason)}`)
      }
    })
    return { events, errors }
  }

  /** list_range（inc-52）：任意 [start, end) 窗口查询真实日程。end 是开区间上界 ——
   *  查整天要传次日日期（如查 12 月 15 日全天：start=2026-12-15、end=2026-12-16）。 */
  private async listRange(intent: ConnectorIntent): Promise<ConnectorResult> {
    const cfg = this.loadConfig()
    if (!cfg) return unavailable(intent.verb)

    const startRaw = intent.args.start
    const endRaw = intent.args.end
    if (typeof startRaw !== 'string' || startRaw.trim() === '') {
      return { ok: false, error: 'list_range 缺少 start 参数（ISO 日期 YYYY-MM-DD 或时间）' }
    }
    if (typeof endRaw !== 'string' || endRaw.trim() === '') {
      return { ok: false, error: 'list_range 缺少 end 参数（ISO 日期或时间，开区间上界）' }
    }
    const start = parseCalendarDate(startRaw)
    const end = parseCalendarDate(endRaw)
    if (!start || !end) {
      return { ok: false, error: 'list_range start/end 参数无法解析（支持 YYYY-MM-DD 或 ISO 时间）' }
    }
    if (end.getTime() <= start.getTime()) {
      return { ok: false, error: 'list_range end 必须晚于 start（窗口为空）' }
    }

    const { events, errors } = await this.collectInRange(cfg, start, end)
    if (events.length === 0 && errors.length === cfg.sources.length) {
      this.log.warn('CalendarConnector: list_range 订阅全部拉取失败', errors.join('；'))
      return { ok: false, error: '日历订阅全部拉取失败：' + errors.join('；') }
    }

    events.sort((a, b) => a.start.getTime() - b.start.getTime())
    const data = events.map((e) => formatEvent(e, 1))
    return { ok: true, data }
  }

  /** find_free_slot（inc-52）：基于订阅源真实事件计算 [start, end) 窗口内的空闲时段。
   *  纯客户端计算（无需新凭据）：RRULE 已由 materializeInRange 展开，全日事件天然挡整天；
   *  可选 workStart/workEnd（HH:mm）限定每日工作时间窗。end 是开区间上界。 */
  private async findFreeSlot(intent: ConnectorIntent): Promise<ConnectorResult> {
    const cfg = this.loadConfig()
    if (!cfg) return unavailable(intent.verb)

    const startRaw = intent.args.start
    const endRaw = intent.args.end
    if (typeof startRaw !== 'string' || startRaw.trim() === '') {
      return { ok: false, error: 'find_free_slot 缺少 start 参数（ISO 日期 YYYY-MM-DD 或时间）' }
    }
    if (typeof endRaw !== 'string' || endRaw.trim() === '') {
      return { ok: false, error: 'find_free_slot 缺少 end 参数（ISO 日期或时间，开区间上界）' }
    }
    const start = parseCalendarDate(startRaw)
    const end = parseCalendarDate(endRaw)
    if (!start || !end) {
      return { ok: false, error: 'find_free_slot start/end 参数无法解析（支持 YYYY-MM-DD 或 ISO 时间）' }
    }
    if (end.getTime() <= start.getTime()) {
      return { ok: false, error: 'find_free_slot end 必须晚于 start（窗口为空）' }
    }

    let durationMinutes = 30
    if (typeof intent.args.durationMinutes !== 'undefined') {
      const n = Number(intent.args.durationMinutes)
      if (!Number.isFinite(n) || n < 1) {
        return { ok: false, error: 'find_free_slot durationMinutes 必须是 ≥1 的数字（分钟）' }
      }
      durationMinutes = Math.floor(n)
    }

    let workStartMin: number | undefined
    let workEndMin: number | undefined
    if (typeof intent.args.workStart !== 'undefined' && intent.args.workStart !== null && intent.args.workStart !== '') {
      const m = parseClock(String(intent.args.workStart))
      if (m === null) {
        return { ok: false, error: 'find_free_slot workStart 参数无效（HH:mm，24 小时制）' }
      }
      workStartMin = m
    }
    if (typeof intent.args.workEnd !== 'undefined' && intent.args.workEnd !== null && intent.args.workEnd !== '') {
      const m = parseClock(String(intent.args.workEnd))
      if (m === null) {
        return { ok: false, error: 'find_free_slot workEnd 参数无效（HH:mm，24 小时制）' }
      }
      workEndMin = m
    }
    if (workStartMin !== undefined && workEndMin !== undefined && workEndMin <= workStartMin) {
      return { ok: false, error: 'find_free_slot workEnd 必须晚于 workStart' }
    }

    const { events, errors } = await this.collectInRange(cfg, start, end)
    if (events.length === 0 && errors.length === cfg.sources.length) {
      this.log.warn('CalendarConnector: find_free_slot 订阅全部拉取失败', errors.join('；'))
      return { ok: false, error: '日历订阅全部拉取失败：' + errors.join('；') }
    }

    const slots = findFreeSlots(events, { start, end, durationMinutes, workStartMin, workEndMin })
    const data = {
      durationMinutes,
      eventCount: events.length,
      slots: slots.map((sl) => ({
        ...(sameDay(sl.start, start) ? {} : { date: fmtDate(sl.start) }),
        start: fmtHM(sl.start),
        end: fmtHM(sl.end),
      })),
    }
    return { ok: true, data }
  }

  /** 拉取并解析一个订阅源（TTL 缓存，默认 5 分钟） */
  private async fetchFeed(source: CalendarSourceConfig, cacheTtlMs?: number): Promise<IcsEvent[]> {
    const ttl = typeof cacheTtlMs === 'number' && cacheTtlMs > 0 ? cacheTtlMs : 300_000
    const hit = feedCache.get(source.url)
    let text: string
    if (hit && Date.now() - hit.fetchedAt < ttl) {
      text = hit.text
    } else {
      text = await fetchIcsText(source.url, { username: source.username, password: source.password })
      feedCache.set(source.url, { text, fetchedAt: Date.now() })
    }
    return parseIcs(text)
  }
}
