/**
 * freeSlots 闲忙计算单测（inc-52）
 *
 * 【这个测试守的是什么】
 * 闲忙计算是纯客户端集合运算，但它是「告诉用户有没有时间」的依据 ——
 * 算错闲忙比不算更糟（用户会据此安排事情）。所以这里用固定事件与窗口
 * 锁死语义：忙碌裁剪/合并、时长过滤、工作时间窗、全日事件、跨日窗口、
 * 空窗口 —— 每项都有确定性断言。测试不依赖当前时钟（固定 2026-12-15）。
 */
import { describe, it, expect } from 'vitest'
import { findFreeSlots } from '../../electron/connector/ics/freeSlots'
import type { IcsEvent } from '../../electron/connector/ics/IcsFeed'

/** 本地时间事件（固定日期 2026-12-15，周二） */
function ev(h1: number, m1: number, h2: number, m2: number, title = '事件'): IcsEvent {
  return {
    title,
    start: new Date(2026, 11, 15, h1, m1, 0, 0),
    end: new Date(2026, 11, 15, h2, m2, 0, 0),
    allDay: false,
  }
}

/** 本地时间窗口 [start, end) */
function win(h1: number, m1: number, h2: number, m2: number): { start: Date; end: Date } {
  return {
    start: new Date(2026, 11, 15, h1, m1, 0, 0),
    end: new Date(2026, 11, 15, h2, m2, 0, 0),
  }
}

const Q = { durationMinutes: 30 }

function slotStr(slots: Array<{ start: Date; end: Date }>): string[] {
  const p = (n: number): string => String(n).padStart(2, '0')
  return slots.map((sl) => p(sl.start.getHours()) + ':' + p(sl.start.getMinutes()) + '-' + p(sl.end.getHours()) + ':' + p(sl.end.getMinutes()))
}

describe('findFreeSlots', () => {
  it('空事件：整个窗口（工作时间窗内）都是空闲时段', () => {
    const slots = findFreeSlots([], { ...Q, ...win(9, 0, 18, 0), workStartMin: 540, workEndMin: 1080 })
    expect(slotStr(slots)).toEqual(['09:00-18:00'])
  })

  it('单事件扣除：前后分成两个空闲时段', () => {
    const slots = findFreeSlots([ev(10, 0, 11, 0)], { ...Q, ...win(9, 0, 18, 0) })
    expect(slotStr(slots)).toEqual(['09:00-10:00', '11:00-18:00'])
  })

  it('时长过滤：不足 durationMinutes 的空隙不算空闲时段', () => {
    // 10:00-10:20 的空隙只有 20 分钟 < 30 → 不算；11:00-12:00 有 60 分钟 → 算
    const slots = findFreeSlots([ev(9, 0, 10, 0), ev(10, 20, 11, 0)], { ...Q, ...win(9, 0, 12, 0) })
    expect(slotStr(slots)).toEqual(['11:00-12:00'])
  })

  it('恰好等于时长按空闲计（边界值）', () => {
    const slots = findFreeSlots([ev(9, 0, 10, 0)], { ...Q, ...win(9, 0, 10, 30) })
    expect(slotStr(slots)).toEqual(['10:00-10:30'])
  })

  it('重叠忙碌合并：两个交叠事件视作一段连续忙碌', () => {
    const slots = findFreeSlots([ev(9, 0, 10, 0), ev(9, 30, 10, 30)], { ...Q, ...win(9, 0, 18, 0) })
    expect(slotStr(slots)).toEqual(['10:30-18:00'])
  })

  it('全日事件挡住整天（end=start+24h 口径）', () => {
    const allDay: IcsEvent = {
      title: '公司外训',
      start: new Date(2026, 11, 15, 0, 0, 0, 0),
      end: new Date(2026, 11, 16, 0, 0, 0, 0),
      allDay: true,
    }
    const w = { start: new Date(2026, 11, 15, 0, 0, 0, 0), end: new Date(2026, 11, 16, 0, 0, 0, 0) }
    const slots = findFreeSlots([allDay], { ...Q, ...w, workStartMin: 540, workEndMin: 1080 })
    expect(slots).toEqual([])
  })

  it('跨日窗口：逐日计算，窗口外事件被忽略', () => {
    // 窗口 12-15 09:00 → 12-17 00:00（两天）；事件只在 12-16 10:00-11:00；另有一个在 12-18（窗口外）
    const w = { start: new Date(2026, 11, 15, 9, 0, 0, 0), end: new Date(2026, 11, 17, 0, 0, 0, 0) }
    const busyDec16: IcsEvent = { title: 'x', start: new Date(2026, 11, 16, 10, 0), end: new Date(2026, 11, 16, 11, 0), allDay: false }
    const outside: IcsEvent = { title: 'y', start: new Date(2026, 11, 18, 9, 0), end: new Date(2026, 11, 18, 10, 0), allDay: false }
    const slots = findFreeSlots([busyDec16, outside], { ...Q, ...w, workStartMin: 540, workEndMin: 1080 })
    expect(slots).toHaveLength(3)
    expect(slots[0].start.getDate()).toBe(15)
    expect(slotStr([slots[0]])).toEqual(['09:00-18:00'])
    expect(slots[1].start.getDate()).toBe(16)
    expect(slotStr([slots[1]])).toEqual(['09:00-10:00'])
    expect(slotStr([slots[2]])).toEqual(['11:00-18:00'])
  })

  it('end 开区间：越过 end 边界的事件被裁剪', () => {
    // 窗口 09:00-12:00，事件 11:00-14:00 → 忙碌裁剪到 11:00-12:00 → 空闲 09:00-11:00
    const slots = findFreeSlots([ev(11, 0, 14, 0)], { ...Q, ...win(9, 0, 12, 0) })
    expect(slotStr(slots)).toEqual(['09:00-11:00'])
  })

  it('空窗口（end <= start）：返回空列表', () => {
    expect(findFreeSlots([], { ...Q, ...win(10, 0, 10, 0) })).toEqual([])
    expect(findFreeSlots([], { ...Q, ...win(12, 0, 9, 0) })).toEqual([])
  })

  it('durationMinutes 下限：不足 1 按 1 分钟处理', () => {
    const slots = findFreeSlots([ev(9, 0, 9, 1)], { durationMinutes: 0, ...win(9, 0, 9, 30) })
    expect(slotStr(slots)).toEqual(['09:01-09:30'])
    const strict = findFreeSlots([ev(9, 0, 9, 1)], { ...Q, ...win(9, 0, 9, 30) })
    expect(strict).toEqual([])
  })

  it('工作时间窗：无 workStart/workEnd 时窗外也算空闲；有时只算窗内', () => {
    const wide = findFreeSlots([ev(12, 0, 13, 0)], { ...Q, ...win(8, 0, 20, 0) })
    expect(slotStr(wide)).toEqual(['08:00-12:00', '13:00-20:00'])
    const narrow = findFreeSlots([ev(12, 0, 13, 0)], { ...Q, ...win(8, 0, 20, 0), workStartMin: 540, workEndMin: 1080 })
    expect(slotStr(narrow)).toEqual(['09:00-12:00', '13:00-18:00'])
  })
})
