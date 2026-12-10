/**
 * inc-163 · 决策队列 #2 B 批 —— 渲染端 voice store(Pinia)设置 IPC 接线单测
 *
 * 背景:旧版 ipcVoice() 错引用不存在的 window.electronAPI.nova.voice.* 嵌套,
 * 而 preload 实际投影是 nova 命名空间顶层 getSettings/setSettings
 * (electron/preload/api/system.ts,通道 nova:voice:get-settings / nova:voice:set-settings);
 * 后果是 Voice.vue 设置开关只改内存态,持久化与重载静默 no-op。
 * 本文件钉住修复后的接线、失败/缺失降级语义,并充当错引用缺陷的回归哨兵:
 * mock 只提供顶层 getSettings/setSettings(无 voice 嵌套),旧代码在此形态下必红。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'
import { reportToLedger } from '@/utils/reportLedger'
import { useVoiceStore } from '../../../src/stores/voice'
import type { VoiceSettings } from '../../../src/stores/voice'

vi.mock('@/utils/reportLedger', () => ({
  reportToLedger: vi.fn(),
}))

const LEDGER_SOURCE = 'voice:settings'
const LEDGER_KIND = 'voice-settings'

function fullSettings(over: Partial<VoiceSettings> = {}): VoiceSettings {
  return { enabled: true, autoRead: true, rate: 1.2, pitch: 0.9, volume: 0.8, ...over }
}

interface NovaMock {
  getSettings: ReturnType<typeof vi.fn>
  setSettings: ReturnType<typeof vi.fn>
}

describe('渲染端 voice store · 设置 IPC 接线(inc-163)', () => {
  let nova: NovaMock

  beforeEach(() => {
    setActivePinia(createPinia())
    nova = { getSettings: vi.fn(), setSettings: vi.fn() }
    vi.mocked(reportToLedger).mockClear()
    ;(window as unknown as { electronAPI: unknown }).electronAPI = { nova }
  })

  afterEach(() => {
    delete (window as unknown as { electronAPI?: unknown }).electronAPI
  })

  it('loadSettings: 成功时经 nova.getSettings 回读设置到 state(回归哨兵:旧代码错引用 nova.voice.* 在此形态下必红)', async () => {
    nova.getSettings.mockResolvedValue({ success: true, data: fullSettings() })
    const store = useVoiceStore()
    await store.loadSettings()
    expect(nova.getSettings).toHaveBeenCalledTimes(1)
    expect(store.settings).toEqual(fullSettings())
    expect(reportToLedger).not.toHaveBeenCalled()
  })

  it('loadSettings: success:false 时保持默认设置并落台账', async () => {
    nova.getSettings.mockResolvedValue({ success: false, error: 'boom' })
    const store = useVoiceStore()
    const before = { ...store.settings }
    await store.loadSettings()
    expect(store.settings).toEqual(before)
    expect(reportToLedger).toHaveBeenCalledWith(LEDGER_SOURCE, expect.any(Error), LEDGER_KIND)
  })

  it('loadSettings: 调用抛异常时落台账不中断', async () => {
    nova.getSettings.mockRejectedValue(new Error('ipc down'))
    const store = useVoiceStore()
    await expect(store.loadSettings()).resolves.toBeUndefined()
    expect(reportToLedger).toHaveBeenCalledWith(LEDGER_SOURCE, expect.any(Error), LEDGER_KIND)
  })

  it('persistSettings: patch 原样透传 nova.setSettings 并以响应为准', async () => {
    const persisted = fullSettings({ rate: 1.5 })
    nova.setSettings.mockResolvedValue({ success: true, data: persisted })
    const store = useVoiceStore()
    await store.persistSettings({ rate: 1.5 })
    expect(nova.setSettings).toHaveBeenCalledTimes(1)
    expect(nova.setSettings).toHaveBeenCalledWith({ rate: 1.5 })
    expect(store.settings).toEqual(persisted)
    expect(reportToLedger).not.toHaveBeenCalled()
  })

  it('persistSettings: success:false 时渲染层真值已设且不回滚,失败落台账', async () => {
    nova.setSettings.mockResolvedValue({ success: false, error: 'disk' })
    const store = useVoiceStore()
    await store.persistSettings({ enabled: true })
    expect(store.settings.enabled).toBe(true)
    expect(reportToLedger).toHaveBeenCalledWith(LEDGER_SOURCE, expect.any(Error), LEDGER_KIND)
  })

  it('persistSettings: 调用抛异常时真值保留且落台账', async () => {
    nova.setSettings.mockRejectedValue(new Error('ipc down'))
    const store = useVoiceStore()
    await store.persistSettings({ volume: 0.5 })
    expect(store.settings.volume).toBe(0.5)
    expect(reportToLedger).toHaveBeenCalledWith(LEDGER_SOURCE, expect.any(Error), LEDGER_KIND)
  })

  it('electronAPI.nova 缺失时静默降级:不抛错不落台账,本地真值仍更新', async () => {
    ;(window as unknown as { electronAPI: unknown }).electronAPI = {}
    const store = useVoiceStore()
    await expect(store.loadSettings()).resolves.toBeUndefined()
    await store.persistSettings({ autoRead: true })
    expect(store.settings.autoRead).toBe(true)
    expect(reportToLedger).not.toHaveBeenCalled()
  })
})
