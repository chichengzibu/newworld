/**
 * New World - Connector / ics / freeSlots（闲忙计算，inc-52）
 *
 * 【为什么是纯函数】
 * 闲忙查询不需要任何新凭据：ICS 订阅源已经给出真实事件（RRULE 已由
 * materializeInRange 展开），空闲时段计算就是纯客户端的集合运算。
 * 与日历连接器「绝不伪造」的纪律同源：闲忙结果必须由真实事件推导，
 * 本模块只做数学 —— 不触网、不读时钟、不打日志，可确定性单测。
 *
 * 【语义】
 *   · 窗口 [query.start, query.end) —— end 是开区间上界（查整天传次日日期）
 *   · 可选 workStartMin/workEndMin（距午夜分钟数）限定每日工作时间窗；
 *     缺省时全天都算空闲时间（仍受窗口边界裁剪）
 *   · 事件裁剪进当日窗口后排序扫描合并，空隙 ≥ durationMinutes 即空闲时段
 *   · 全日事件 end=start+24h（IcsFeed 口径），天然挡住整天
 *   · 日推进用毫秒算术（86400_000），中国无 DST，与 IcsFeed 的声明一致
 */

import type { IcsEvent } from './IcsFeed'

/** 一个空闲时段（本地时间口径；展示格式化由调用方决定） */
export interface FreeSlot {
  start: Date
  end: Date
}

export interface FreeSlotQuery {
  /** 窗口起点（含） */
  start: Date
  /** 窗口终点（不含） */
  end: Date
  /** 每个空闲时段的最短长度（分钟，≥1；不足 1 按 1 处理） */
  durationMinutes: number
  /** 每日工作时间窗起点（距午夜分钟数，如 9*60）；缺省不限工作时间 */
  workStartMin?: number
  /** 每日工作时间窗终点（距午夜分钟数）；须 > workStartMin 才生效 */
  workEndMin?: number
}

const DAY_MS = 86400_000

/** 给定日期所在本地午夜的毫秒时间戳 */
function dayStartMs(d: Date): number {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, 0, 0, 0).getTime()
}

/**
 * 在 [query.start, query.end) 内扣除事件后，计算长度 ≥ durationMinutes 的空闲时段。
 * 按时间升序返回。纯函数：无网络、无时钟读取、无日志。
 */
export function findFreeSlots(events: IcsEvent[], query: FreeSlotQuery): FreeSlot[] {
  const slots: FreeSlot[] = []
  const startMs = query.start.getTime()
  const endMs = query.end.getTime()
  if (!(endMs > startMs)) return slots

  const durationMs = Math.max(1, Math.floor(query.durationMinutes)) * 60_000
  const workStartMin = typeof query.workStartMin === 'number' ? query.workStartMin : undefined
  const workEndMin = typeof query.workEndMin === 'number' ? query.workEndMin : undefined
  const hasWorkWindow = workStartMin !== undefined && workEndMin !== undefined && workEndMin > workStartMin
  const workStartOffset = workStartMin !== undefined ? workStartMin * 60_000 : 0
  const workEndOffset = workEndMin !== undefined ? workEndMin * 60_000 : DAY_MS

  let dayMs = dayStartMs(query.start)
  while (dayMs < endMs) {
    let dayStart = Math.max(startMs, dayMs)
    let dayEnd = Math.min(endMs, dayMs + DAY_MS)
    if (hasWorkWindow) {
      dayStart = Math.max(dayStart, dayMs + workStartOffset)
      dayEnd = Math.min(dayEnd, dayMs + workEndOffset)
    }
    if (dayEnd > dayStart) {
      // 事件裁剪进当日窗口 [dayStart, dayEnd) 后排序扫描合并
      const busy: Array<{ start: number; end: number }> = []
      for (const ev of events) {
        const s = Math.max(ev.start.getTime(), dayStart)
        const e = Math.min(ev.end.getTime(), dayEnd)
        if (s < e) busy.push({ start: s, end: e })
      }
      busy.sort((a, b) => a.start - b.start)
      let cursor = dayStart
      for (const b of busy) {
        if (b.start - cursor >= durationMs) {
          slots.push({ start: new Date(cursor), end: new Date(b.start) })
        }
        if (b.end > cursor) cursor = b.end
      }
      if (dayEnd - cursor >= durationMs) {
        slots.push({ start: new Date(cursor), end: new Date(dayEnd) })
      }
    }
    dayMs += DAY_MS
  }
  return slots
}
