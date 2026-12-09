/**
 * New World - useShortcutConfig 单测(自 Settings.vue 抽出)
 *
 * 快捷键簇的直接单测:初始默认 / 加载(成功-空值回退-接口缺失-异常) /
 * ShortcutRecorder inline 自动保存(watch 触发与失败仅日志)/ 恢复默认
 * (成功提示-后端错误透传-异常提示)。electronAPI.shortcut 全替身,
 * ElMessage 深路径桩,t 为键直通桩。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { nextTick } from 'vue'

const ui = vi.hoisted(() => ({
  success: [] as string[],
  errors: [] as string[],
}))

vi.mock('element-plus/es/components/message/index', () => ({
  ElMessage: {
    success: (m: string) => { ui.success.push(String(m)) },
    error: (m: string) => { ui.errors.push(String(m)) },
  },
}))

const shortcutApi = vi.hoisted(() => ({
  get: vi.fn(),
  set: vi.fn(),
}))

import { useShortcutConfig } from '../../src/composables/useShortcutConfig'

const t = (key: string) => key

function setup() {
  return useShortcutConfig({ t })
}

async function flush() {
  await nextTick()
  await new Promise((resolve) => setTimeout(resolve, 0))
}

beforeEach(() => {
  ui.success = []
  ui.errors = []
  for (const fn of Object.values(shortcutApi)) fn.mockReset()
  ;(globalThis as any).window = (globalThis as any).window || {}
  ;(globalThis as any).window.electronAPI = { shortcut: shortcutApi }
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('useShortcutConfig: 初始状态与加载', () => {
  it('初始默认 Ctrl+Alt+P', () => {
    const m = setup()
    expect(m.shortcutConfig.value.toggle).toBe('Ctrl+Alt+P')
  })

  it('loadShortcutConfig 成功填充 toggle', async () => {
    shortcutApi.get.mockResolvedValue({ success: true, data: { toggle: 'Ctrl+Shift+X' } })
    const m = setup()
    await m.loadShortcutConfig()
    expect(m.shortcutConfig.value.toggle).toBe('Ctrl+Shift+X')
  })

  it('loadShortcutConfig 空值回退默认', async () => {
    shortcutApi.get.mockResolvedValue({ success: true, data: { toggle: '' } })
    const m = setup()
    await m.loadShortcutConfig()
    expect(m.shortcutConfig.value.toggle).toBe('Ctrl+Alt+P')
  })

  it('loadShortcutConfig 快捷键接口缺失时不报错不改状态', async () => {
    ;(globalThis as any).window.electronAPI = {}
    const m = setup()
    await m.loadShortcutConfig()
    expect(m.shortcutConfig.value.toggle).toBe('Ctrl+Alt+P')
    expect(console.error).not.toHaveBeenCalled()
  })

  it('loadShortcutConfig 异常只记日志', async () => {
    shortcutApi.get.mockRejectedValue(new Error('boom'))
    const m = setup()
    await m.loadShortcutConfig()
    expect(m.shortcutConfig.value.toggle).toBe('Ctrl+Alt+P')
    expect(console.error).toHaveBeenCalled()
  })
})

describe('useShortcutConfig: inline 自动保存(watch)', () => {
  it('toggle 变化自动保存一次', async () => {
    shortcutApi.set.mockResolvedValue({ success: true })
    const m = setup()
    m.shortcutConfig.value.toggle = 'Ctrl+Shift+P'
    await flush()
    expect(shortcutApi.set).toHaveBeenCalledTimes(1)
    expect(shortcutApi.set).toHaveBeenCalledWith('toggle', 'Ctrl+Shift+P')
  })

  it('值不变不触发', async () => {
    const m = setup()
    m.shortcutConfig.value = { toggle: m.shortcutConfig.value.toggle }
    await flush()
    expect(shortcutApi.set).not.toHaveBeenCalled()
  })

  it('保存抛错仅记日志不打断', async () => {
    shortcutApi.set.mockRejectedValue(new Error('boom'))
    const m = setup()
    m.shortcutConfig.value.toggle = 'Ctrl+Shift+P'
    await flush()
    expect(console.error).toHaveBeenCalled()
    expect(m.shortcutConfig.value.toggle).toBe('Ctrl+Shift+P')
  })
})

describe('useShortcutConfig: 恢复默认', () => {
  it('reset:恢复默认并保存,成功提示', async () => {
    shortcutApi.set.mockResolvedValue({ success: true })
    const m = setup()
    m.shortcutConfig.value.toggle = 'Ctrl+Shift+P'
    await flush()
    m.resetShortcutConfig()
    await flush()
    expect(m.shortcutConfig.value.toggle).toBe('Ctrl+Alt+P')
    expect(shortcutApi.set).toHaveBeenCalledWith('toggle', 'Ctrl+Alt+P')
    expect(ui.success).toEqual(['settings.shortcutSaved'])
  })

  it('reset:后端返回失败时透传后端错误', async () => {
    shortcutApi.set.mockResolvedValue({ success: false, error: 'boom' })
    const m = setup()
    m.resetShortcutConfig()
    await flush()
    expect(ui.errors).toContain('boom')
  })

  it('reset:保存抛错给异常提示', async () => {
    shortcutApi.set.mockRejectedValue(new Error('boom'))
    const m = setup()
    m.resetShortcutConfig()
    await flush()
    expect(ui.errors).toContain('settings.saveFailed')
    expect(console.error).toHaveBeenCalled()
  })
})