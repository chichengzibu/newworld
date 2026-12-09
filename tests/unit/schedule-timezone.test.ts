/**
 * 【inc-91】定时任务 IANA 时区支持测试。
 * 全部用例以显式 UTC 时刻为输入、断言精确 UTC 输出，与机器本地时区无关。
 * DST 参照（真实转换时刻）：
 * - America/New_York：2026-03-08 春进（02:00→03:00，转换于 07:00Z）、2026-11-01 秋退（02:00→01:00，转换于 06:00Z）
 * - Australia/Sydney：2026-10-04 春进（02:00→03:00，AEST→AEDT，转换于 2026-10-03T16:00Z）
 * - 美国 2027 年 DST 始于 2027-03-14（三月第二个周日）。
 */
import { describe, expect, it } from 'vitest'
import { calculateNextRun, validateSchedule, isValidTimeZone } from '../../electron/task/ScheduleTime'

describe('定时任务时区支持（inc-91）', () => {
  it('daily 按目标时区墙钟计算（Asia/Shanghai 当天未到点）', () => {
    // 2026-12-09T00:30Z = 北京 08:30，当天 09:00 未到 → 01:00Z
    expect(calculateNextRun(
      { scheduleType: 'daily', scheduleValue: '09:00', timezone: 'Asia/Shanghai' },
      new Date(Date.UTC(2026, 11, 9, 0, 30)),
    )?.getTime()).toBe(Date.UTC(2026, 11, 9, 1, 0))
  })

  it('daily 墙钟时间已过滚动到次日', () => {
    // 2026-12-09T02:00Z = 北京 10:00，09:00 已过 → 次日 01:00Z
    expect(calculateNextRun(
      { scheduleType: 'daily', scheduleValue: '09:00', timezone: 'Asia/Shanghai' },
      new Date(Date.UTC(2026, 11, 9, 2, 0)),
    )?.getTime()).toBe(Date.UTC(2026, 11, 10, 1, 0))
  })

  it('daily 支持半小时偏移时区（Asia/Kolkata +5:30）', () => {
    expect(calculateNextRun(
      { scheduleType: 'daily', scheduleValue: '09:00', timezone: 'Asia/Kolkata' },
      new Date(Date.UTC(2026, 11, 9, 0, 0)),
    )?.getTime()).toBe(Date.UTC(2026, 11, 9, 3, 30))
  })

  it('daily 跨 DST 切换日按切换后偏移计算（Australia/Sydney）', () => {
    // 悉尼 2026-10-03T16:00Z 春进（02:00→03:00，AEST+10→AEDT+11）；
    // after = 10-03T15:00Z（当地 10-04 01:00 AEST），当天 09:00 存在且为 AEDT → 10-03T22:00Z
    expect(calculateNextRun(
      { scheduleType: 'daily', scheduleValue: '09:00', timezone: 'Australia/Sydney' },
      new Date(Date.UTC(2026, 9, 3, 15, 0)),
    )?.getTime()).toBe(Date.UTC(2026, 9, 3, 22, 0))
  })

  it('daily 跳过不存在的墙钟时间（悉尼春进日 02:30 不存在）', () => {
    // 10-04 当地 02:30 被跳过（02:00→03:00）→ 次日 10-05 02:30 AEDT = 10-04T15:30Z
    expect(calculateNextRun(
      { scheduleType: 'daily', scheduleValue: '02:30', timezone: 'Australia/Sydney' },
      new Date(Date.UTC(2026, 9, 3, 15, 0)),
    )?.getTime()).toBe(Date.UTC(2026, 9, 4, 15, 30))
  })

  it('daily 跳过春进日不存在的墙钟时间（America/New_York 02:30）', () => {
    // 2026-03-08 02:30 不存在 → 03-09 02:30 EDT = 06:30Z
    expect(calculateNextRun(
      { scheduleType: 'daily', scheduleValue: '02:30', timezone: 'America/New_York' },
      new Date(Date.UTC(2026, 2, 7, 12, 0)),
    )?.getTime()).toBe(Date.UTC(2026, 2, 9, 6, 30))
  })

  it('weekly 按目标时区计算（America/New_York 周一 09:00 EST）', () => {
    // after = 2026-12-06T12:00Z（周日 07:00 EST）→ 12-07 09:00 EST = 14:00Z
    expect(calculateNextRun(
      { scheduleType: 'weekly', scheduleValue: '1,09:00', timezone: 'America/New_York' },
      new Date(Date.UTC(2026, 11, 6, 12, 0)),
    )?.getTime()).toBe(Date.UTC(2026, 11, 7, 14, 0))
  })

  it('monthly 按目标时区计算（America/New_York 31 日 09:00 EST）', () => {
    // after = 2026-12-31T20:00Z（当地 15:00 EST，09:00 已过）→ 2027-01-31 09:00 EST = 14:00Z
    expect(calculateNextRun(
      { scheduleType: 'monthly', scheduleValue: '31,09:00', timezone: 'America/New_York' },
      new Date(Date.UTC(2026, 11, 31, 20, 0)),
    )?.getTime()).toBe(Date.UTC(2027, 0, 31, 14, 0))
  })

  it('monthly 跳过不存在的日期且切换 DST 偏移（2 月 31 日 → 3 月 31 日 EDT）', () => {
    // after = 2027-01-31T20:00Z；2027-02-31 不存在 → 2027-03-31（DST 已于 03-14 开始）09:00 EDT = 13:00Z
    expect(calculateNextRun(
      { scheduleType: 'monthly', scheduleValue: '31,09:00', timezone: 'America/New_York' },
      new Date(Date.UTC(2027, 0, 31, 20, 0)),
    )?.getTime()).toBe(Date.UTC(2027, 2, 31, 13, 0))
  })

  it('cron 跳过春进日不存在的时刻（America/New_York 30 2 * * *）', () => {
    // 2026-03-08 02:30 不存在 → 03-09 02:30 EDT = 06:30Z
    expect(calculateNextRun(
      { scheduleType: 'cron', scheduleValue: '30 2 * * *', timezone: 'America/New_York' },
      new Date(Date.UTC(2026, 2, 7, 12, 0)),
    )?.getTime()).toBe(Date.UTC(2026, 2, 9, 6, 30))
  })

  it('cron 秋退重复墙钟取第一次出现（America/New_York 30 1 * * *）', () => {
    // 2026-11-01 01:30 出现两次（EDT/EST）→ 第一次 EDT = 05:30Z
    expect(calculateNextRun(
      { scheduleType: 'cron', scheduleValue: '30 1 * * *', timezone: 'America/New_York' },
      new Date(Date.UTC(2026, 9, 31, 12, 0)),
    )?.getTime()).toBe(Date.UTC(2026, 10, 1, 5, 30))
  })

  it('cron 固定偏移时区（Asia/Shanghai 每日 09:00）', () => {
    expect(calculateNextRun(
      { scheduleType: 'cron', scheduleValue: '0 9 * * *', timezone: 'Asia/Shanghai' },
      new Date(Date.UTC(2026, 11, 9, 0, 0)),
    )?.getTime()).toBe(Date.UTC(2026, 11, 9, 1, 0))
  })

  it('cron 多时刻与 UTC 时区（0 9,18 * * *）', () => {
    expect(calculateNextRun(
      { scheduleType: 'cron', scheduleValue: '0 9,18 * * *', timezone: 'UTC' },
      new Date(Date.UTC(2026, 11, 9, 10, 0)),
    )?.getTime()).toBe(Date.UTC(2026, 11, 9, 18, 0))
  })

  it('无效时区失败关闭（计算抛错、校验返回错误、isValidTimeZone 判定）', () => {
    expect(isValidTimeZone('Asia/Shanghai')).toBe(true)
    expect(isValidTimeZone('UTC')).toBe(true)
    expect(isValidTimeZone('Mars/Olympus_Mons')).toBe(false)
    expect(() => calculateNextRun(
      { scheduleType: 'daily', scheduleValue: '09:00', timezone: 'Mars/Olympus_Mons' },
      new Date(0),
    )).toThrow(/无效时区/)
    expect(validateSchedule({ scheduleType: 'cron', scheduleValue: '0 9 * * *', timezone: 'Not/AZone' }))
      ?.toContain('无效时区')
  })

  it('once 是绝对时间，携带时区也不参与换算', () => {
    const value = '2026-12-09T10:00:00Z'
    const after = new Date(Date.UTC(2026, 11, 8, 0, 0))
    expect(calculateNextRun({ scheduleType: 'once', scheduleValue: value }, after)?.getTime())
      .toBe(Date.UTC(2026, 11, 9, 10, 0))
    expect(calculateNextRun(
      { scheduleType: 'once', scheduleValue: value, timezone: 'America/New_York' },
      after,
    )?.getTime()).toBe(Date.UTC(2026, 11, 9, 10, 0))
  })

  it('空串时区与未提供时区行为一致（均走系统本地路径）', () => {
    const after = new Date(Date.UTC(2026, 11, 9, 0, 0))
    const withoutTimezone = calculateNextRun({ scheduleType: 'daily', scheduleValue: '09:00' }, after)
    const withEmptyTimezone = calculateNextRun(
      { scheduleType: 'daily', scheduleValue: '09:00', timezone: '' },
      after,
    )
    expect(withEmptyTimezone?.getTime()).toBe(withoutTimezone?.getTime())
  })
})