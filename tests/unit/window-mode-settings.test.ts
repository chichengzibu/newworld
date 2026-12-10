/**
 * New World - useWindowModeSettings 单测(inc-166,窗口模式不可改收口)
 *
 * 设置页窗口置顶/贴边隐藏开关的 composable 接线:
 * 加载(isAlwaysOnTop/isEdgeHide 裸布尔回读 → ref;=== true 防御读取,旧信封形态不误判为开)/
 * API 缺失静默保持默认/读取异常显式落日志不中断/
 * 切换成功(主进程信封 success:true → 更新 ref)/失败信封(success:false → 不翻转 + 显式提示)/
 * 失败无文案回退通用提示/API 缺失(显式不可用提示,不调用)/调用异常(显式失败提示)/贴边镜像。
 * ElMessage 替身 + window.electronAPI defineProperty 注入(同 inc-165 chat-attachments 接线单测模式)。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'

const holder = vi.hoisted(() => ({
  messageSuccess: vi.fn(),
  messageError: vi.fn(),
  messageWarning: vi.fn(),
}))

vi.mock('element-plus/es/components/message/index', () => ({
  ElMessage: {
    success: (...args: any[]) => holder.messageSuccess(...args),
    error: (...args: any[]) => holder.messageError(...args),
    warning: (...args: any[]) => holder.messageWarning(...args),
  },
}))

import { useWindowModeSettings } from '../../src/composables/useWindowModeSettings'

const t = (key: string) => `t:${key}`

function mockWindowApi(api: Record<string, unknown>) {
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    value: { window: api },
  })
}

function setup() {
  return useWindowModeSettings({ t } as any)
}

beforeEach(() => {
  holder.messageSuccess.mockReset()
  holder.messageError.mockReset()
  holder.messageWarning.mockReset()
  mockWindowApi({})
})

describe('useWindowModeSettings - 加载', () => {
  it('isAlwaysOnTop/isEdgeHide 裸布尔回读更新 ref', async () => {
    mockWindowApi({
      isAlwaysOnTop: vi.fn().mockResolvedValue(true),
      isEdgeHide: vi.fn().mockResolvedValue(false),
    })
    const { alwaysOnTop, edgeHide, loadWindowMode } = setup()
    await loadWindowMode()
    expect(alwaysOnTop.value).toBe(true)
    expect(edgeHide.value).toBe(false)
  })

  it('=== true 防御读取:旧信封形态({ success, data })不误判为开', async () => {
    mockWindowApi({
      isAlwaysOnTop: vi.fn().mockResolvedValue({ success: true, data: true }),
      isEdgeHide: vi.fn().mockResolvedValue({ success: true, data: true }),
    })
    const { alwaysOnTop, edgeHide, loadWindowMode } = setup()
    await loadWindowMode()
    expect(alwaysOnTop.value).toBe(false)
    expect(edgeHide.value).toBe(false)
  })

  it('API 缺失静默保持默认,不抛出', async () => {
    Object.defineProperty(window, 'electronAPI', { configurable: true, value: {} })
    const { alwaysOnTop, edgeHide, loadWindowMode } = setup()
    await expect(loadWindowMode()).resolves.toBeUndefined()
    expect(alwaysOnTop.value).toBe(false)
    expect(edgeHide.value).toBe(false)
  })

  it('读取异常显式落日志不中断(默认保持)', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    mockWindowApi({
      isAlwaysOnTop: vi.fn().mockRejectedValue(new Error('boom')),
      isEdgeHide: vi.fn().mockResolvedValue(false),
    })
    const { alwaysOnTop, loadWindowMode } = setup()
    await expect(loadWindowMode()).resolves.toBeUndefined()
    expect(alwaysOnTop.value).toBe(false)
    expect(spy).toHaveBeenCalled()
    spy.mockRestore()
  })
})

describe('useWindowModeSettings - 置顶切换', () => {
  it('主进程成功信封 → 更新 ref', async () => {
    const setAlwaysOnTop = vi.fn().mockResolvedValue({ success: true })
    mockWindowApi({ setAlwaysOnTop })
    const { alwaysOnTop, handleAlwaysOnTopChange } = setup()
    await handleAlwaysOnTopChange(true)
    expect(setAlwaysOnTop).toHaveBeenCalledWith(true)
    expect(alwaysOnTop.value).toBe(true)
  })

  it('失败信封 → 不翻转 + 显式 error 提示(带主进程 error 文案)', async () => {
    mockWindowApi({ setAlwaysOnTop: vi.fn().mockResolvedValue({ success: false, error: '窗口已销毁' }) })
    const { alwaysOnTop, handleAlwaysOnTopChange } = setup()
    await handleAlwaysOnTopChange(true)
    expect(alwaysOnTop.value).toBe(false)
    expect(holder.messageError).toHaveBeenCalledWith('窗口已销毁')
  })

  it('失败信封无 error 文案 → 回退通用失败提示', async () => {
    mockWindowApi({ setAlwaysOnTop: vi.fn().mockResolvedValue({ success: false }) })
    const { handleAlwaysOnTopChange } = setup()
    await handleAlwaysOnTopChange(true)
    expect(holder.messageError).toHaveBeenCalledWith('t:settings.windowModeFailed')
  })

  it('API 缺失 → 显式不可用提示,不调用', async () => {
    Object.defineProperty(window, 'electronAPI', { configurable: true, value: {} })
    const { alwaysOnTop, handleAlwaysOnTopChange } = setup()
    await handleAlwaysOnTopChange(true)
    expect(alwaysOnTop.value).toBe(false)
    expect(holder.messageWarning).toHaveBeenCalledWith('t:settings.windowModeUnavailable')
  })

  it('调用异常 → 显式失败提示,不翻转', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    mockWindowApi({ setAlwaysOnTop: vi.fn().mockRejectedValue(new Error('ipc down')) })
    const { alwaysOnTop, handleAlwaysOnTopChange } = setup()
    await handleAlwaysOnTopChange(true)
    expect(alwaysOnTop.value).toBe(false)
    expect(holder.messageError).toHaveBeenCalledWith('t:settings.windowModeFailed')
    spy.mockRestore()
  })
})

describe('useWindowModeSettings - 贴边隐藏切换', () => {
  it('成功信封接线 setEdgeHide 并更新 ref', async () => {
    const setEdgeHide = vi.fn().mockResolvedValue({ success: true })
    mockWindowApi({ setEdgeHide })
    const { edgeHide, handleEdgeHideChange } = setup()
    await handleEdgeHideChange(true)
    expect(setEdgeHide).toHaveBeenCalledWith(true)
    expect(edgeHide.value).toBe(true)
  })

  it('失败信封不翻转 + 显式提示', async () => {
    mockWindowApi({ setEdgeHide: vi.fn().mockResolvedValue({ success: false, error: 'x' }) })
    const { edgeHide, handleEdgeHideChange } = setup()
    await handleEdgeHideChange(true)
    expect(edgeHide.value).toBe(false)
    expect(holder.messageError).toHaveBeenCalledWith('x')
  })
})
