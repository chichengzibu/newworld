/**
 * connector:calendar IPC 测试（inc-38）
 *
 * 守的是「口令脱敏 + 保存合并」两条安全底线：
 *   · get/save 回渲染端一律脱敏（hasPassword 标志），明文口令不出主进程；
 *   · save 留空口令时按 url 保留已存口令（脱敏视图下用户无需重输）；
 *   · test 只回事件数，失败不回显口令、不落日志。
 */
import { ipcMain } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CalendarConfigStore } from '../../electron/connector/CalendarConfigStore'
import { registerConnectorConfigIpc } from '../../electron/ipc/connector-config'

describe('connector:calendar IPC', () => {
  beforeEach(() => {
    vi.mocked(ipcMain.handle).mockClear()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  function register() {
    ;(CalendarConfigStore as unknown as { instance: unknown }).instance = undefined
    const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }
    registerConnectorConfigIpc({ log } as never)
    const invoke = (channel: string, ...args: unknown[]): unknown => {
      const call = vi.mocked(ipcMain.handle).mock.calls.find(([name]) => name === channel)
      if (!call) throw new Error('missing IPC handler: ' + channel)
      return (call[1] as (event: unknown, ...args: unknown[]) => unknown)({}, ...args)
    }
    return { invoke, log }
  }

  it('get 脱敏：不回明文口令，只回 hasPassword 标志', async () => {
    const { invoke } = register()
    await invoke('connector:calendar:set', {
      sources: [{ url: 'https://cal.example.com/a.ics', username: 'u', password: 'TOP-SECRET' }],
    })
    const got = await invoke('connector:calendar:get') as { success: boolean; data: { sources: Array<Record<string, unknown>> } }
    expect(got.success).toBe(true)
    expect(got.data.sources).toHaveLength(1)
    expect(got.data.sources[0]).not.toHaveProperty('password')
    expect(got.data.sources[0]).toMatchObject({ url: 'https://cal.example.com/a.ics', username: 'u', hasPassword: true })
  })

  it('set 口令合并：留空按 url 保留已存口令，新值则替换', async () => {
    const { invoke } = register()
    await invoke('connector:calendar:set', {
      sources: [{ url: 'https://cal.example.com/a.ics', password: 'OLD-PASS' }],
    })
    // 留空保存（模拟脱敏视图下用户没重输口令）→ 保留 OLD-PASS
    await invoke('connector:calendar:set', {
      sources: [{ url: 'https://cal.example.com/a.ics', label: '改名' }],
    })
    const view = await invoke('connector:calendar:get') as { data: { sources: Array<Record<string, unknown>> } }
    expect(view.data.sources[0]).toMatchObject({ label: '改名', hasPassword: true })
    // 新口令 → 替换（get 脱敏看不到口令，直接读 store 验证）
    await invoke('connector:calendar:set', {
      sources: [{ url: 'https://cal.example.com/a.ics', password: 'NEW-PASS' }],
    })
    expect(CalendarConfigStore.getInstance().get().sources[0].password).toBe('NEW-PASS')
  })

  it('test：stub fetch 回事件数；失败不回显口令、不落日志', async () => {
    const { invoke, log } = register()
    const icsText = ['BEGIN:VCALENDAR', 'BEGIN:VEVENT', 'SUMMARY:x', 'DTSTART:20261209T100000Z', 'END:VEVENT', 'END:VCALENDAR'].join('\r\n')
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, body: null, text: async () => icsText })))
    const ok = await invoke('connector:calendar:test', { url: 'https://cal.example.com/a.ics' }) as { success: boolean; data: { eventCount: number } }
    expect(ok).toMatchObject({ success: true, data: { eventCount: 1 } })
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 404, body: null, text: async () => '' })))
    const bad = await invoke('connector:calendar:test', { url: 'https://cal.example.com/a.ics', password: 'SECRET-IN-ERROR' }) as { success: boolean; error?: string }
    expect(bad.success).toBe(false)
    expect(JSON.stringify(log.error.mock.calls)).not.toContain('SECRET-IN-ERROR')
  })

  it('revoke 撤销授权（inc-63）：清空订阅源并回空视图，后续 get 无源', async () => {
    const { invoke } = register()
    await invoke('connector:calendar:set', { sources: [{ url: 'https://cal.example.com/a.ics', username: 'u', password: 'TOP-SECRET' }] })
    const before = await invoke('connector:calendar:get') as { success: boolean; data: { sources: unknown[] } }
    expect(before.data.sources).toHaveLength(1)

    const revoked = await invoke('connector:calendar:revoke') as { success: boolean; data: { sources: unknown[] } }
    expect(revoked.success).toBe(true)
    expect(revoked.data.sources).toHaveLength(0)
    // store 内存已清，后续 get 无源
    expect(CalendarConfigStore.getInstance().get().sources).toHaveLength(0)
    const after = await invoke('connector:calendar:get') as { success: boolean; data: { sources: unknown[] } }
    expect(after.data.sources).toHaveLength(0)
  })
})
