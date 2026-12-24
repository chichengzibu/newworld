/**
 * New World - localeFormat 单测 (inc-445B)
 *
 * 共享语言格式化助手: 列举/子句分隔符与日期格式跟随当前 locale。
 * 直接操作真实 i18n 实例的 locale ref (与组件内 setLocale 同一条真源),
 * 用毕还原 zh-CN, 避免污染其它用例。
 */
import { describe, it, expect, afterAll } from 'vitest'
import i18n from '@/locales'
import {
  currentLocale,
  listSeparator,
  clauseSeparator,
  formatDateTime,
  formatClockTime,
  formatMonthDay,
  formatDateTimeMedium,
} from '@/utils/localeFormat'

const ts = new Date(2026, 11, 24, 14, 30).getTime()

afterAll(() => {
  i18n.global.locale.value = 'zh-CN'
})

describe('localeFormat', () => {
  it('zh-CN: 分隔符为中文标点', () => {
    i18n.global.locale.value = 'zh-CN'
    expect(currentLocale()).toBe('zh-CN')
    expect(listSeparator()).toBe('、')
    expect(clauseSeparator()).toBe('；')
    expect(['探索', '证据'].join(listSeparator())).toBe('探索、证据')
    expect(['原因A', '原因B'].join(clauseSeparator())).toBe('原因A；原因B')
  })

  it('en-US: 分隔符切为西文标点', () => {
    i18n.global.locale.value = 'en-US'
    expect(currentLocale()).toBe('en-US')
    expect(listSeparator()).toBe(', ')
    expect(clauseSeparator()).toBe('; ')
    expect(['a', 'b'].join(listSeparator())).toBe('a, b')
  })

  it('zh-CN: 日期时间按中文 locale 渲染 (24 小时制)', () => {
    i18n.global.locale.value = 'zh-CN'
    expect(formatClockTime(ts)).toBe('14:30')
    // ICU 对 zh-CN 的数字月/日即斜杠形态 (与原 ChatSidebar 行为一致)
    expect(formatMonthDay(ts)).toBe('12/24')
    expect(formatDateTime(ts)).toContain('2026/12/24')
    expect(formatDateTime(ts)).toContain('14:30')
    expect(formatDateTimeMedium(ts)).toContain('2026')
  })

  it('en-US: 同一时刻切换为西文 12 小时制渲染', () => {
    i18n.global.locale.value = 'en-US'
    expect(formatClockTime(ts)).toMatch(/AM|PM/)
    expect(formatDateTime(ts)).toMatch(/AM|PM/)
    expect(formatMonthDay(ts)).toBe('12/24')
    expect(formatDateTimeMedium(ts)).toMatch(/AM|PM/)
  })
})
