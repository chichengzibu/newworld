import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  execute: vi.fn(),
}))

vi.mock('../../electron/connector/CalendarConnector', () => ({
  CalendarConnector: class {
    execute = mocks.execute
  },
}))

import { CalendarReadTool, CalendarFreeSlotsTool } from '../../electron/agent/tools/CalendarReadTool'

describe('CalendarReadTool', () => {
  const tool = new CalendarReadTool()

  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('元数据：只读声明（免权限门、无副作用、connector 域）', () => {
    expect(tool.metadata.name).toBe('read_calendar')
    expect(tool.metadata.requiresPermission).toBe(false)
    expect(tool.metadata.sideEffect).toBe(false)
    expect(tool.metadata.domain).toBe('connector')
  })

  it('非法 action 拒绝且不触连接器', async () => {
    const r = await tool.execute({ action: 'add_event' })
    expect(r.ok).toBe(false)
    expect(r.error).toContain('list_today / list_upcoming')
    expect(mocks.execute).not.toHaveBeenCalled()
  })

  it('list_today：时段/地点与全天事件格式化', async () => {
    mocks.execute.mockResolvedValue({
      ok: true,
      data: [
        { title: '评审会', start: '10:00', end: '11:00', location: '会议室A' },
        { title: '全员大会', start: '全天', end: '全天', allDay: true },
      ],
    })
    const r = await tool.execute({ action: 'list_today' })
    expect(r.ok).toBe(true)
    expect(mocks.execute).toHaveBeenCalledWith({ verb: 'list_today', args: {} }, {})
    expect(r.result).toContain('今日日程（2 条）')
    expect(r.result).toContain('- 10:00-11:00 | 评审会（会议室A）')
    expect(r.result).toContain('- 全天 | 全员大会')
  })

  it('list_upcoming：days 透传，行内带日期', async () => {
    mocks.execute.mockResolvedValue({
      ok: true,
      data: [{ title: '季度会', start: '09:30', end: '10:30', date: '12-15' }],
    })
    const r = await tool.execute({ action: 'list_upcoming', days: 14 })
    expect(r.ok).toBe(true)
    expect(mocks.execute).toHaveBeenCalledWith({ verb: 'list_upcoming', args: { days: 14 } }, {})
    expect(r.result).toContain('近期日程（1 条）')
    expect(r.result).toContain('- 12-15 09:30-10:30 | 季度会')
  })

  it('无日程如实提示', async () => {
    mocks.execute.mockResolvedValue({ ok: true, data: [] })
    const today = await tool.execute({ action: 'list_today' })
    expect(today.ok).toBe(true)
    expect(today.result).toContain('今天没有日程')
    const upcoming = await tool.execute({ action: 'list_upcoming' })
    expect(upcoming.ok).toBe(true)
    expect(upcoming.result).toContain('这段时间没有日程')
  })

  it('连接器未接入失败如实透传', async () => {
    mocks.execute.mockResolvedValue({
      ok: false,
      error: '日历未接入：无法执行 list_today。请在设置中配置日历订阅后重试。',
    })
    const r = await tool.execute({ action: 'list_today' })
    expect(r.ok).toBe(false)
    expect(r.error).toContain('日历未接入')
  })
})

describe('CalendarReadTool list_range（inc-52）', () => {
  const tool = new CalendarReadTool()

  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('list_range：start/end 透传（trim）并格式化输出', async () => {
    mocks.execute.mockResolvedValue({
      ok: true,
      data: [{ title: '季度会', start: '09:30', end: '10:30', date: '12-15' }],
    })
    const r = await tool.execute({ action: 'list_range', start: ' 2026-12-15 ', end: '2026-12-16' })
    expect(r.ok).toBe(true)
    expect(mocks.execute).toHaveBeenCalledWith({ verb: 'list_range', args: { start: '2026-12-15', end: '2026-12-16' } }, {})
    expect(r.result).toContain('范围日程（1 条）')
    expect(r.result).toContain('- 12-15 09:30-10:30 | 季度会')
  })

  it('list_range：缺 start/end 在工具层拦截，不触连接器', async () => {
    const r1 = await tool.execute({ action: 'list_range', end: '2026-12-16' })
    expect(r1.ok).toBe(false)
    expect(r1.error).toContain('需要 start/end 参数')
    const r2 = await tool.execute({ action: 'list_range', start: '2026-12-15' })
    expect(r2.ok).toBe(false)
    expect(r2.error).toContain('需要 start/end 参数')
    expect(mocks.execute).not.toHaveBeenCalled()
  })

  it('list_range：空结果如实提示', async () => {
    mocks.execute.mockResolvedValue({ ok: true, data: [] })
    const r = await tool.execute({ action: 'list_range', start: '2026-12-15', end: '2026-12-16' })
    expect(r.ok).toBe(true)
    expect(r.result).toContain('该时间范围内没有日程。')
  })
})

describe('CalendarFreeSlotsTool（inc-52）', () => {
  const tool = new CalendarFreeSlotsTool()

  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('元数据：只读声明（免权限门、无副作用、connector 域）', () => {
    expect(tool.metadata.name).toBe('find_calendar_free_slots')
    expect(tool.metadata.requiresPermission).toBe(false)
    expect(tool.metadata.sideEffect).toBe(false)
    expect(tool.metadata.domain).toBe('connector')
  })

  it('缺 start/end 在工具层拦截，不触连接器', async () => {
    const r1 = await tool.execute({})
    expect(r1.ok).toBe(false)
    expect(r1.error).toContain('需要 start 参数')
    const r2 = await tool.execute({ start: '2026-12-15' })
    expect(r2.ok).toBe(false)
    expect(r2.error).toContain('需要 end 参数')
    expect(mocks.execute).not.toHaveBeenCalled()
  })

  it('成功：空闲时段列表格式化（带时长与已考虑日程数）', async () => {
    mocks.execute.mockResolvedValue({
      ok: true,
      data: {
        durationMinutes: 30,
        eventCount: 2,
        slots: [
          { start: '09:00', end: '11:30' },
          { start: '14:00', end: '16:00', date: '12-16' },
        ],
      },
    })
    const r = await tool.execute({ start: '2026-12-15', end: '2026-12-16', durationMinutes: 30, workStart: '09:00', workEnd: '18:00' })
    expect(r.ok).toBe(true)
    expect(mocks.execute).toHaveBeenCalledWith(
      { verb: 'find_free_slot', args: { start: '2026-12-15', end: '2026-12-16', durationMinutes: 30, workStart: '09:00', workEnd: '18:00' } },
      {},
    )
    expect(r.result).toContain('空闲时段（≥30 分钟，已考虑 2 条日程）')
    expect(r.result).toContain('- 09:00-11:30')
    expect(r.result).toContain('- 12-16 14:00-16:00')
  })

  it('没有空档：如实带时长与日程数提示', async () => {
    mocks.execute.mockResolvedValue({ ok: true, data: { durationMinutes: 30, eventCount: 3, slots: [] } })
    const r = await tool.execute({ start: '2026-12-15', end: '2026-12-16' })
    expect(r.ok).toBe(true)
    expect(r.result).toContain('该窗口内没有 ≥30 分钟的空闲时段（已考虑 3 条日程）。')
  })

  it('连接器未接入失败如实透传', async () => {
    mocks.execute.mockResolvedValue({ ok: false, error: '日历未接入：无法执行 find_free_slot。请在设置中配置日历服务后重试。' })
    const r = await tool.execute({ start: '2026-12-15', end: '2026-12-16' })
    expect(r.ok).toBe(false)
    expect(r.error).toContain('日历未接入')
  })
})
