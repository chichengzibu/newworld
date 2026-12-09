import { describe, expect, it } from 'vitest'
import { calculateNextRun, validateSchedule } from '../../electron/task/ScheduleTime'

describe('ScheduleTime', () => {
  it('计算每日下一次执行时间并跨天', () => {
    expect(calculateNextRun(
      { scheduleType: 'daily', scheduleValue: '09:30' },
      new Date(2026, 11, 4, 9, 30),
    )).toEqual(new Date(2026, 11, 5, 9, 30))
  })

  it('支持星期 7 作为周日', () => {
    expect(calculateNextRun(
      { scheduleType: 'weekly', scheduleValue: '7,08:00' },
      new Date(2026, 11, 4, 9, 0),
    )).toEqual(new Date(2026, 11, 6, 8, 0))
  })

  it('每月 31 日跳过不存在的月份', () => {
    expect(calculateNextRun(
      { scheduleType: 'monthly', scheduleValue: '31,09:00' },
      new Date(2026, 0, 31, 10, 0),
    )).toEqual(new Date(2026, 2, 31, 9, 0))
  })

  it('支持 Cron 列表、范围、步长和工作日', () => {
    expect(calculateNextRun(
      { scheduleType: 'cron', scheduleValue: '*/15 9-18 * * 1-5' },
      new Date(2026, 11, 7, 9, 5),
    )).toEqual(new Date(2026, 11, 7, 9, 15))
  })

  it('Cron 下一次执行严格晚于 now', () => {
    expect(calculateNextRun(
      { scheduleType: 'cron', scheduleValue: '0 * * * *' },
      new Date(2026, 11, 4, 10, 0),
    )).toEqual(new Date(2026, 11, 4, 11, 0))
  })

  it('拒绝字段数错误和越界值', () => {
    expect(validateSchedule({ scheduleType: 'cron', scheduleValue: '* * * *' })).toContain('5 段')
    expect(validateSchedule({ scheduleType: 'daily', scheduleValue: '24:00' })).toContain('超出范围')
    expect(validateSchedule({ scheduleType: 'weekly', scheduleValue: '8,09:00' })).toContain('超出范围')
  })
})
