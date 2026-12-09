/**
 * CalendarConfigStore 测试（inc-38）
 *
 * 【这个测试守的是什么】
 * 日历订阅源可能带 Basic Auth 口令（敏感）。本 store 与 LLM/IM/Embedding 同一纪律：
 * 落盘必须加密（safeStorage），明文口令绝不出现在 .enc 文件里；
 * 且 set/get 往返、跨重启恢复、get 返回副本（防外部改坏内部态）、归一校验失败关闭。
 */
import { describe, expect, it } from 'vitest'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { TEST_USER_DATA } from './test-host'

const STORE_PATH = (): string => path.join(TEST_USER_DATA, 'calendar-config.json.enc')

describe('CalendarConfigStore', () => {
  it('set/get 往返：订阅源（含口令）原样读回', async () => {
    const { CalendarConfigStore } = await import('../../electron/connector/CalendarConfigStore')
    ;(CalendarConfigStore as unknown as { instance: unknown }).instance = undefined
    const store = CalendarConfigStore.getInstance()
    store.set({
      enabled: true,
      cacheTtlMs: 60000,
      sources: [{ id: 'work', url: 'https://cal.example.com/a.ics', label: '工作', username: 'u', password: 'p@ss' }],
    })
    expect(store.get()).toEqual({
      enabled: true,
      cacheTtlMs: 60000,
      sources: [{ id: 'work', url: 'https://cal.example.com/a.ics', label: '工作', username: 'u', password: 'p@ss' }],
    })
  })

  it('口令落盘加密：.enc 文件不含明文', async () => {
    const { CalendarConfigStore } = await import('../../electron/connector/CalendarConfigStore')
    ;(CalendarConfigStore as unknown as { instance: unknown }).instance = undefined
    CalendarConfigStore.getInstance().set({ sources: [{ url: 'https://cal.example.com/a.ics', password: 'SECRET-TOKEN-XYZ' }] })
    expect(fs.existsSync(STORE_PATH())).toBe(true)
    expect(fs.readFileSync(STORE_PATH(), 'utf-8')).not.toContain('SECRET-TOKEN-XYZ')
  })

  it('跨重启恢复：复位单例后从加密盘读回', async () => {
    const { CalendarConfigStore } = await import('../../electron/connector/CalendarConfigStore')
    ;(CalendarConfigStore as unknown as { instance: unknown }).instance = undefined
    CalendarConfigStore.getInstance().set({ sources: [{ url: 'https://cal.example.com/a.ics', label: 'L' }] })
    ;(CalendarConfigStore as unknown as { instance: unknown }).instance = undefined
    expect(CalendarConfigStore.getInstance().get().sources).toEqual([{ url: 'https://cal.example.com/a.ics', label: 'L' }])
  })

  it('get 返回副本：改返回值不污染 store 内部态', async () => {
    const { CalendarConfigStore } = await import('../../electron/connector/CalendarConfigStore')
    ;(CalendarConfigStore as unknown as { instance: unknown }).instance = undefined
    const store = CalendarConfigStore.getInstance()
    store.set({ sources: [{ url: 'https://cal.example.com/a.ics' }] })
    const got = store.get()
    got.sources.push({ url: 'https://evil.example.com/x.ics' })
    expect(store.get().sources).toHaveLength(1)
  })

  it('归一校验：缺 url / 非法字段 / 非法 cacheTtlMs / 非法 enabled 抛错（失败关闭）', async () => {
    const { normalizeCalendarConfig } = await import('../../electron/connector/CalendarConfigStore')
    expect(() => normalizeCalendarConfig({ sources: [{ label: 'no url' }] })).toThrow('缺少 url')
    expect(() => normalizeCalendarConfig({ sources: 'nope' })).toThrow('sources 必须是数组')
    expect(() => normalizeCalendarConfig({ cacheTtlMs: -1, sources: [] })).toThrow('cacheTtlMs')
    expect(() => normalizeCalendarConfig({ enabled: 'yes', sources: [] })).toThrow('enabled')
    expect(() => normalizeCalendarConfig({ sources: [{ url: 'u', password: 123 }] })).toThrow('password')
  })

  it('空配置：get 返回 { sources: [] }', async () => {
    const { CalendarConfigStore } = await import('../../electron/connector/CalendarConfigStore')
    ;(CalendarConfigStore as unknown as { instance: unknown }).instance = undefined
    expect(CalendarConfigStore.getInstance().get()).toEqual({ sources: [] })
  })

  it('clear() 撤销授权（inc-63）：清空订阅源与凭据、落盘为空、跨重启仍为空', async () => {
    const { CalendarConfigStore } = await import('../../electron/connector/CalendarConfigStore')
    ;(CalendarConfigStore as unknown as { instance: unknown }).instance = undefined
    const store = CalendarConfigStore.getInstance()
    store.set({ sources: [{ id: 'work', url: 'https://cal.example.com/a.ics', label: '工作', username: 'u', password: 'SECRET-CAL' }] })
    expect(store.get().sources).toHaveLength(1)

    store.clear()
    // 内存清空：订阅源为空数组
    expect(store.get()).toEqual({ sources: [] })
    // 落盘不含明文口令
    expect(fs.readFileSync(STORE_PATH(), 'utf-8')).not.toContain('SECRET-CAL')
    // 跨重启：复位单例后从盘读回仍为空（撤销已持久化）
    ;(CalendarConfigStore as unknown as { instance: unknown }).instance = undefined
    expect(CalendarConfigStore.getInstance().get()).toEqual({ sources: [] })
    // 幂等：对已空配置再次 clear 不抛错
    expect(() => store.clear()).not.toThrow()
  })
})
