/**
 * New World - useAutostartSettings 单测(inc-169,装饰性开机自启开关收口)
 *
 * 设置页「开机自启」开关的 composable 接线:
 * 加载(信封 data true → 开 / false → 关 / 失败信封 → 关不误判为开 /
 * API 缺失静默保持关 / 调用异常落账不中断)/
 * 切换(success:true → 翻转 / success:false → 不翻转 + 主进程文案显式提示 /
 * 无文案回退通用提示 / API 缺失显式不可用提示不调用 / 调用异常显式失败提示)。
 * ElMessage 替身 + window.electronAPI defineProperty 注入(同 inc-166 window-mode-settings 单测模式)。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'

const holder = vi.hoisted(() => ({
  messageError: vi.fn(),
  messageWarning: vi.fn(),
}))

vi.mock('element-plus/es/components/message/index', () => ({
  ElMessage: {
    error: (...args: any[]) => holder.messageError(...args),
    warning: (...args: any[]) => holder.messageWarning(...args),
  },
}))

import { useAutostartSettings } from '../../src/composables/useAutostartSettings'

const t = (key: string) => `t:${key}`

function mockWindowApi(api: Record<string, unknown>) {
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    value: { app: api },
  })
}

function setup() {
  return useAutostartSettings({ t } as any)
}

beforeEach(() => {
  holder.messageError.mockReset()
  holder.messageWarning.mockReset()
  mockWindowApi({})
})

describe('useAutostartSettings - 加载', () => {
  it('信封 data true → 开', async () => {
    mockWindowApi({ isAutoLaunch: vi.fn().mockResolvedValue({ success: true, data: true }) })
    const { autostart, loadAutostart } = setup()
    await loadAutostart()
    expect(autostart.value).toBe(true)
  })

  it('信封 data false → 关', async () => {
    mockWindowApi({ isAutoLaunch: vi.fn().mockResolvedValue({ success: true, data: false }) })
    const { autostart, loadAutostart } = setup()
    await loadAutostart()
    expect(autostart.value).toBe(false)
  })

  it('失败信封 → 关(不误判为开)', async () => {
    mockWindowApi({ isAutoLaunch: vi.fn().mockResolvedValue({ success: false, error: 'boom' }) })
    const { autostart, loadAutostart } = setup()
    await loadAutostart()
    expect(autostart.value).toBe(false)
  })

  it('API 缺失 → 静默保持关', async () => {
    mockWindowApi({})
    const { autostart, loadAutostart } = setup()
    await loadAutostart()
    expect(autostart.value).toBe(false)
  })

  it('调用异常 → 落账不中断(保持关)', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    mockWindowApi({ isAutoLaunch: vi.fn().mockRejectedValue(new Error('x')) })
    const { autostart, loadAutostart } = setup()
    await loadAutostart()
    expect(autostart.value).toBe(false)
    expect(spy).toHaveBeenCalled()
    spy.mockRestore()
  })
})

describe('useAutostartSettings - 切换', () => {
  it('success:true → 翻转', async () => {
    mockWindowApi({ setAutoLaunch: vi.fn().mockResolvedValue({ success: true }) })
    const { autostart, handleAutostartChange } = setup()
    await handleAutostartChange(true)
    expect(autostart.value).toBe(true)
  })

  it('success:false → 不翻转 + 主进程文案', async () => {
    mockWindowApi({ setAutoLaunch: vi.fn().mockResolvedValue({ success: false, error: '开发环境' }) })
    const { autostart, handleAutostartChange } = setup()
    await handleAutostartChange(true)
    expect(autostart.value).toBe(false)
    expect(holder.messageError).toHaveBeenCalledWith('开发环境')
  })

  it('success:false 无文案 → 回退通用提示', async () => {
    mockWindowApi({ setAutoLaunch: vi.fn().mockResolvedValue({ success: false }) })
    const { handleAutostartChange } = setup()
    await handleAutostartChange(true)
    expect(holder.messageError).toHaveBeenCalledWith('t:settings.autostartFailed')
  })

  it('API 缺失 → 显式不可用提示,不调用', async () => {
    mockWindowApi({})
    const { autostart, handleAutostartChange } = setup()
    await handleAutostartChange(true)
    expect(autostart.value).toBe(false)
    expect(holder.messageWarning).toHaveBeenCalledWith('t:settings.autostartUnavailable')
    expect(holder.messageError).not.toHaveBeenCalled()
  })

  it('调用异常 → 显式失败提示', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    mockWindowApi({ setAutoLaunch: vi.fn().mockRejectedValue(new Error('x')) })
    const { autostart, handleAutostartChange } = setup()
    await handleAutostartChange(true)
    expect(autostart.value).toBe(false)
    expect(holder.messageError).toHaveBeenCalledWith('t:settings.autostartFailed')
    spy.mockRestore()
  })
})
