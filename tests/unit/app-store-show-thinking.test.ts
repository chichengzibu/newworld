/**
 * New World - appStore showThinking 接线单测(inc-169,装饰性显示思维链开关收口)
 *
 * initialize 加载(布尔 false → 更新 / 布尔 true → 更新 / 非布尔或坏形状 → 保持默认 true /
 * 读取异常 → initialize 外层兜底落账不中断,保持默认)/
 * setShowThinking(config:set success → 更新 ref 并返回 true / 失败信封 → 不更新返回 false /
 * API 缺失 → 返回 false 落账 / 调用异常 → 返回 false)。
 * 宽容 electronAPI 替身(initialize 主流程 version/platform/firstRun/theme 全回成功信封);
 * window.electronAPI defineProperty 注入 + createPinia(同 Settings.test.ts mock 形态)。
 * 注:Chat.vue ThinkingBlock 渲染门消费(v-if appStore.showThinking)为单行 v-if,
 * 由 vue-tsc 与挂载面守卫覆盖,无独立 Chat.vue 挂载套件可附——如实入账。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'

interface MockOptions {
  showThinkingConfig?: { success: boolean; data?: unknown }
  showThinkingThrows?: boolean
  setConfig?: { success: boolean; error?: string }
}

let api: any

function mockApi(options: MockOptions = {}) {
  api = {
    app: {
      getVersion: vi.fn().mockResolvedValue({ success: true, data: '1.0.0' }),
      getPlatform: vi.fn(() => 'win32'),
    },
    config: {
      get: vi.fn(async (key: string) => {
        if (key === 'app.showThinking') {
          if (options.showThinkingThrows) throw new Error('ipc failure')
          return options.showThinkingConfig ?? { success: true, data: undefined }
        }
        return { success: true, data: undefined }
      }),
      set: vi.fn().mockResolvedValue(options.setConfig ?? { success: true }),
    },
  }
  Object.defineProperty(window, 'electronAPI', { configurable: true, value: api })
  return api
}

import { useAppStore } from '../../src/stores/app'

beforeEach(() => {
  setActivePinia(createPinia())
  vi.clearAllMocks()
})

describe('appStore showThinking - initialize 加载', () => {
  it('布尔 false → 更新为 false', async () => {
    mockApi({ showThinkingConfig: { success: true, data: false } })
    const appStore = useAppStore()
    await appStore.initialize()
    expect(appStore.showThinking).toBe(false)
  })

  it('布尔 true → 更新为 true(显式持久化值)', async () => {
    mockApi({ showThinkingConfig: { success: true, data: true } })
    const appStore = useAppStore()
    await appStore.initialize()
    expect(appStore.showThinking).toBe(true)
  })

  it('非布尔(字符串)→ 保持默认 true(仅接受布尔)', async () => {
    mockApi({ showThinkingConfig: { success: true, data: 'false' } })
    const appStore = useAppStore()
    await appStore.initialize()
    expect(appStore.showThinking).toBe(true)
  })

  it('缺失(data undefined)→ 保持默认 true', async () => {
    mockApi({ showThinkingConfig: { success: true, data: undefined } })
    const appStore = useAppStore()
    await appStore.initialize()
    expect(appStore.showThinking).toBe(true)
  })

  it('读取异常 → initialize 外层兜底落账不中断,保持默认', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    mockApi({ showThinkingThrows: true })
    const appStore = useAppStore()
    await appStore.initialize()
    expect(appStore.showThinking).toBe(true)
    expect(spy).toHaveBeenCalled()
    spy.mockRestore()
  })
})

describe('appStore showThinking - setShowThinking', () => {
  it('config:set success → 更新 ref 并返回 true', async () => {
    mockApi()
    const appStore = useAppStore()
    const ok = await appStore.setShowThinking(false)
    expect(ok).toBe(true)
    expect(appStore.showThinking).toBe(false)
    expect(api.config.set).toHaveBeenCalledWith('app.showThinking', false)
  })

  it('失败信封 → 不更新并返回 false', async () => {
    mockApi({ setConfig: { success: false, error: 'write failure' } })
    const appStore = useAppStore()
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const ok = await appStore.setShowThinking(false)
    expect(ok).toBe(false)
    expect(appStore.showThinking).toBe(true)
    spy.mockRestore()
  })

  it('API 缺失 → 返回 false 并落账', async () => {
    Object.defineProperty(window, 'electronAPI', { configurable: true, value: undefined })
    const appStore = useAppStore()
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const ok = await appStore.setShowThinking(false)
    expect(ok).toBe(false)
    expect(appStore.showThinking).toBe(true)
    expect(spy).toHaveBeenCalled()
    spy.mockRestore()
  })

  it('调用异常 → 返回 false', async () => {
    mockApi()
    api.config.set = vi.fn().mockRejectedValue(new Error('ipc failure'))
    const appStore = useAppStore()
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const ok = await appStore.setShowThinking(false)
    expect(ok).toBe(false)
    expect(appStore.showThinking).toBe(true)
    spy.mockRestore()
  })
})
