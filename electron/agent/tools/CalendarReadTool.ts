/**
 * New World - read_calendar / find_calendar_free_slots 工具（inc-41：连接器能力进入 agent 工具环；inc-52：闲忙查询）
 * ═══════════════════════════════════════════════════════════════
 * 【为什么需要这个工具】
 *
 * 日历连接器的真实能力（ICS 订阅只读，inc-37/38）此前与邮件同一处境：
 * 只有 D3RemoteCommand 一个消费者，agent 主工具环看不到真实日程。
 * 本工具把「今天有什么安排」「接下来一周的日程」变成模型可调用的能力。
 *
 * 【设计取舍】
 *   · 薄适配层：verb/参数校验 + 结果格式化；订阅拉取、RRULE 展开、TTL 缓存
 *     与「日历未接入」显式失败语义都在 CalendarConnector 内部 —— 工具绝不伪造日程。
 *   · read_calendar 只暴露只读 verb list_today / list_upcoming / list_range；add_event
 *     需要服务商 API + OAuth 授权，未接入前不暴露给模型（连接器也会显式失败）。
 *   · inc-52 新增 find_calendar_free_slots：基于订阅源真实事件的闲忙计算（纯客户端、
 *     无需新凭据）；与 read_calendar 同文件（WebDAV 双工具一文件先例）。
 *   · 授权面 = 设置页订阅配置：未配置订阅源时显式失败「日历未接入」，
 *     工具自身不另设开关。
 */

import { CalendarConnector } from '../../connector/CalendarConnector'
import { wrapUntrustedConnectorResult } from './untrustedContent'
import type { PiPiTool, ToolExecResult, RuntimeToolContext } from './Tool'

export const CalendarReadToolMetadata = {
  name: 'read_calendar',
  description:
    '只读日历（ICS 订阅）。action=list_today 返回今天的日程；action=list_upcoming 返回未来 N 天日程' +
    '（days 默认 7、最多 90，每条带日期）；action=list_range 返回 [start, end) 窗口内的日程' +
    '（start/end 为 ISO 日期 YYYY-MM-DD 或时间，end 是开区间上界——查整天要传次日日期）。' +
    '用户未在设置中配置日历订阅时显式失败「日历未接入」—— ' +
    '此时如实告知用户需先在设置里配置日历订阅，不要编造日程。只读：日程写入需服务商授权，暂未接入；闲忙查询请用 find_calendar_free_slots。',
  parametersJson: {
    type: 'object',
    properties: {
      action: {
        type: 'string',
        enum: ['list_today', 'list_upcoming', 'list_range'],
        description: 'list_today=今天日程；list_upcoming=未来 N 天日程；list_range=任意时间范围日程',
      },
      days: {
        type: 'integer',
        description: 'list_upcoming 的天数（默认 7，最多 90）',
      },
      start: {
        type: 'string',
        description: 'list_range 的窗口起点（ISO 日期 YYYY-MM-DD 或 ISO 时间）',
      },
      end: {
        type: 'string',
        description: 'list_range 的窗口终点（开区间上界；查整天要传次日日期）',
      },
    },
    required: ['action'],
  },
  requiresPermission: false,
  sideEffect: false,
  domain: 'connector',
}

interface CalendarEventView {
  title: string
  start: string
  end: string
  date?: string
  allDay?: boolean
  location?: string
}

export class CalendarReadTool implements PiPiTool {
  metadata = CalendarReadToolMetadata
  private calendar: CalendarConnector

  constructor(calendar: CalendarConnector = new CalendarConnector()) {
    this.calendar = calendar
  }

  async execute(
    args: Record<string, unknown>,
    _ctx?: RuntimeToolContext,
  ): Promise<ToolExecResult> {
    const action = args.action
    if (action !== 'list_today' && action !== 'list_upcoming' && action !== 'list_range') {
      return { ok: false, result: '', error: 'action 只支持 list_today / list_upcoming / list_range（本工具只读）' }
    }
    const intentArgs: Record<string, unknown> = {}
    if (typeof args.days !== 'undefined') intentArgs.days = args.days
    if (action === 'list_range') {
      const start = args.start
      const end = args.end
      if (typeof start !== 'string' || start.trim() === '' || typeof end !== 'string' || end.trim() === '') {
        return { ok: false, result: '', error: 'list_range 需要 start/end 参数（ISO 日期或时间）' }
      }
      intentArgs.start = start.trim()
      intentArgs.end = end.trim()
    }

    const result = await this.calendar.execute({ verb: action, args: intentArgs }, {})
    if (!result.ok) {
      return { ok: false, result: '', error: result.error ?? '日历读取失败' }
    }
    return { ok: true, result: wrapUntrustedConnectorResult('read_calendar', this.format(action, result.data)) }
  }

  /** 连接器 data（formatEvent 产物数组）→ 模型可读文本 */
  private format(action: string, data: unknown): string {
    const events = Array.isArray(data) ? (data as CalendarEventView[]) : []
    if (events.length === 0) {
      if (action === 'list_today') return '今天没有日程。'
      if (action === 'list_range') return '该时间范围内没有日程。'
      return '这段时间没有日程。'
    }
    const header =
      action === 'list_today' ? '今日日程（' + events.length + ' 条）：'
      : action === 'list_range' ? '范围日程（' + events.length + ' 条）：'
      : '近期日程（' + events.length + ' 条）：'
    const lines = events.map((e) => {
      const when = e.allDay ? '全天' : (e.date ? e.date + ' ' : '') + e.start + '-' + e.end
      const where = e.location ? '（' + e.location + '）' : ''
      return '- ' + when + ' | ' + (e.title || '(无标题)') + where
    })
    return header + '\n' + lines.join('\n')
  }
}

export const CalendarFreeSlotsToolMetadata = {
  name: 'find_calendar_free_slots',
  description:
    '日历闲忙查询：基于 ICS 订阅的真实日程计算空闲时段（纯客户端计算，无需新凭据）。' +
    'start/end 为 ISO 日期（YYYY-MM-DD）或时间，end 是开区间上界——查整天要传次日日期；' +
    'durationMinutes 为最少空闲时长（默认 30 分钟）；workStart/workEnd（HH:mm，24 小时制）可选，' +
    '限定每天的工作时间窗。结果反映订阅源覆盖的范围：用户未在设置中配置日历订阅时显式失败「日历未接入」，' +
    '此时如实告知用户需先配置，不要编造空档。只读计算，无副作用。',
  parametersJson: {
    type: 'object',
    properties: {
      start: {
        type: 'string',
        description: '窗口起点（ISO 日期 YYYY-MM-DD 或 ISO 时间）',
      },
      end: {
        type: 'string',
        description: '窗口终点（开区间上界；查整天要传次日日期）',
      },
      durationMinutes: {
        type: 'integer',
        description: '最少空闲时长（分钟，默认 30）',
      },
      workStart: {
        type: 'string',
        description: '每日工作时间窗起点 HH:mm（可选，如 09:00）',
      },
      workEnd: {
        type: 'string',
        description: '每日工作时间窗终点 HH:mm（可选，如 18:00）',
      },
    },
    required: ['start', 'end'],
  },
  requiresPermission: false,
  sideEffect: false,
  domain: 'connector',
}

interface FreeSlotView {
  start: string
  end: string
  date?: string
}

interface FreeSlotsData {
  durationMinutes?: number
  eventCount?: number
  slots?: FreeSlotView[]
}

export class CalendarFreeSlotsTool implements PiPiTool {
  metadata = CalendarFreeSlotsToolMetadata
  private calendar: CalendarConnector

  constructor(calendar: CalendarConnector = new CalendarConnector()) {
    this.calendar = calendar
  }

  async execute(
    args: Record<string, unknown>,
    _ctx?: RuntimeToolContext,
  ): Promise<ToolExecResult> {
    const start = args.start
    const end = args.end
    if (typeof start !== 'string' || start.trim() === '') {
      return { ok: false, result: '', error: 'find_calendar_free_slots 需要 start 参数（ISO 日期或时间）' }
    }
    if (typeof end !== 'string' || end.trim() === '') {
      return { ok: false, result: '', error: 'find_calendar_free_slots 需要 end 参数（ISO 日期或时间，开区间上界）' }
    }
    const intentArgs: Record<string, unknown> = { start: start.trim(), end: end.trim() }
    if (typeof args.durationMinutes !== 'undefined') intentArgs.durationMinutes = args.durationMinutes
    if (typeof args.workStart === 'string' && args.workStart.trim() !== '') intentArgs.workStart = args.workStart.trim()
    if (typeof args.workEnd === 'string' && args.workEnd.trim() !== '') intentArgs.workEnd = args.workEnd.trim()

    const result = await this.calendar.execute({ verb: 'find_free_slot', args: intentArgs }, {})
    if (!result.ok) {
      return { ok: false, result: '', error: result.error ?? '日历闲忙查询失败' }
    }
    return { ok: true, result: wrapUntrustedConnectorResult('find_calendar_free_slots', this.format(result.data)) }
  }

  /** 连接器 data（闲忙计算产物）→ 模型可读文本 */
  private format(data: unknown): string {
    const d = (data && typeof data === 'object' ? data : {}) as FreeSlotsData
    const duration = typeof d.durationMinutes === 'number' ? d.durationMinutes : 30
    const eventCount = typeof d.eventCount === 'number' ? d.eventCount : 0
    const slots = Array.isArray(d.slots) ? d.slots : []
    if (slots.length === 0) {
      return '该窗口内没有 ≥' + duration + ' 分钟的空闲时段（已考虑 ' + eventCount + ' 条日程）。'
    }
    const header = '空闲时段（≥' + duration + ' 分钟，已考虑 ' + eventCount + ' 条日程）：'
    const lines = slots.map((sl) => {
      const when = (sl.date ? sl.date + ' ' : '') + sl.start + '-' + sl.end
      return '- ' + when
    })
    return header + '\n' + lines.join('\n')
  }
}
