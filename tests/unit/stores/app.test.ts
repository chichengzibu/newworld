import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'

// Mock electron API
const mockConfigStore: Record<string, unknown> = {}
;(globalThis as any).window = (globalThis as any).window || {}
;(window as any).electronAPI = {
  app: {
    getVersion: vi.fn().mockResolvedValue({ data: '4.1.0' }),
    getPlatform: vi.fn().mockReturnValue('win32'),
    requestSafeMode: vi.fn().mockResolvedValue({ success: true }),
  },
  config: {
    get: vi.fn().mockImplementation(async (key: string) => ({ success: true, data: mockConfigStore[key] })),
    set: vi.fn().mockImplementation(async (key: string, value: unknown) => {
      mockConfigStore[key] = value
      return { success: true }
    }),
  },
}

// Mock matchMedia
let prefersDark = false
;(window as any).matchMedia = vi.fn().mockImplementation((query: string) => ({
  matches: query.includes('dark') ? prefersDark : false,
  media: query,
  addEventListener: vi.fn(),
  removeEventListener: vi.fn(),
}))

import { useAppStore } from '../../../src/stores/app'

describe('P5-UX: AppStore 主题系统 (light/dark/system)', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    prefersDark = false
    // 清空 mock config
    for (const k of Object.keys(mockConfigStore)) delete mockConfigStore[k]
    vi.clearAllMocks()
  })

  afterEach(() => {
    // 清理 data-theme
    if (typeof document !== 'undefined') {
      delete document.documentElement.dataset.theme
      document.documentElement.classList.remove('dark', 'theme-transition')
    }
  })

  it('singleton', () => {
    const a = useAppStore()
    const b = useAppStore()
    expect(a).toBe(b)
  })

  // inc-435: 默认主题改 light 纸墨(对齐已批准效果图美术方向), 契约随默认值更新
  it('默认 themeMode = light', () => {
    const store = useAppStore()
    expect(store.themeMode).toBe('light')
  })

  it('system 模式 + 系统浅色 → currentTheme = light', () => {
    prefersDark = false
    const store = useAppStore()
    store.setTheme('system')
    expect(store.currentTheme).toBe('light')
  })

  it('system 模式 + 系统深色 → currentTheme = dark', () => {
    prefersDark = true
    const store = useAppStore()
    store.setTheme('system')
    expect(store.currentTheme).toBe('dark')
  })

  it('setTheme("dark") → themeMode = dark + currentTheme = dark', () => {
    const store = useAppStore()
    store.setTheme('dark')
    expect(store.themeMode).toBe('dark')
    expect(store.currentTheme).toBe('dark')
  })

  it('setTheme("light") → themeMode = light + currentTheme = light', () => {
    const store = useAppStore()
    store.setTheme('light')
    expect(store.themeMode).toBe('light')
    expect(store.currentTheme).toBe('light')
  })

  it('inc-459: Web 预览(electronAPI 缺失) setTheme 回退写 localStorage nw:theme', () => {
    const mock = (window as any).electronAPI
    ;(window as any).electronAPI = undefined
    localStorage.removeItem('nw:theme')
    const store = useAppStore()
    store.setTheme('dark')
    expect(localStorage.getItem('nw:theme')).toBe('dark')
    ;(window as any).electronAPI = mock
    localStorage.removeItem('nw:theme')
  })

  it('setTheme 持久化到 config.set (P1-7: key 用 app.theme 匹配 schema)', async () => {
    const store = useAppStore()
    await store.setTheme('dark')
    expect((window as any).electronAPI.config.set).toHaveBeenCalledWith('app.theme', 'dark')
  })

  it('toggleTheme:light → dark', () => {
    const store = useAppStore()
    store.setTheme('light')
    store.toggleTheme()
    expect(store.themeMode).toBe('dark')
  })

  it('toggleTheme:dark → light', () => {
    const store = useAppStore()
    store.setTheme('dark')
    store.toggleTheme()
    expect(store.themeMode).toBe('light')
  })

  it('toggleTheme:system + 系统浅色 → dark', () => {
    prefersDark = false
    const store = useAppStore()
    store.setTheme('system')
    store.toggleTheme()
    expect(store.themeMode).toBe('dark')
  })

  it('toggleTheme:system + 系统深色 → light', () => {
    prefersDark = true
    const store = useAppStore()
    store.setTheme('system')
    store.toggleTheme()
    expect(store.themeMode).toBe('light')
  })

  it('applyTheme:light → data-theme="light" + html.dark 移除', () => {
    const store = useAppStore()
    store.setTheme('light')
    expect(document.documentElement.dataset.theme).toBe('light')
    expect(document.documentElement.classList.contains('dark')).toBe(false)
  })

  it('applyTheme:dark → data-theme="dark" + html.dark 添加', () => {
    const store = useAppStore()
    store.setTheme('dark')
    expect(document.documentElement.dataset.theme).toBe('dark')
    expect(document.documentElement.classList.contains('dark')).toBe(true)
  })

  it('applyTheme:system → 移除 data-theme attribute', () => {
    const store = useAppStore()
    document.documentElement.dataset.theme = 'dark'
    store.setTheme('system')
    expect(document.documentElement.dataset.theme).toBeUndefined()
  })

  it('applyTheme 切换时短暂添加 theme-transition class', async () => {
    const store = useAppStore()
    store.setTheme('dark')
    // applyTheme 同步设置,class 存在
    expect(document.documentElement.classList.contains('theme-transition')).toBe(true)
  })

  it('initialize:读取已保存的主题', async () => {
    mockConfigStore['app.theme'] = 'dark'
    const store = useAppStore()
    await store.initialize()
    expect(store.themeMode).toBe('dark')
  })

  it('initialize:保存的主题非法 → 保持 light', async () => {
    mockConfigStore['app.theme'] = 'rainbow'
    const store = useAppStore()
    await store.initialize()
    expect(store.themeMode).toBe('light')
  })

  it('initialize:无保存主题 → light', async () => {
    const store = useAppStore()
    await store.initialize()
    expect(store.themeMode).toBe('light')
  })

  it('initialize 后 initialized = true', async () => {
    const store = useAppStore()
    await store.initialize()
    expect(store.initialized).toBe(true)
  })

  it('initialize 异常时不抛错', async () => {
    ;(window as any).electronAPI.app.getVersion = vi.fn().mockRejectedValue(new Error('IPC fail'))
    const store = useAppStore()
    await expect(store.initialize()).resolves.toBeUndefined()
    expect(store.initialized).toBe(false)
    expect(store.initStatus).toBe('初始化失败')
  })

  // v4.8：首次引导已移除，showGuide/openGuide/closeGuide 一并删除；
  // 仅保留 isFirstLaunch + markFirstLaunchComplete 供未来空态/提示使用。
  it('markFirstLaunchComplete → isFirstLaunch=false', async () => {
    const store = useAppStore()
    store.isFirstLaunch = true
    await store.markFirstLaunchComplete()
    expect(store.isFirstLaunch).toBe(false)
  })

  it('setLanguage', () => {
    const store = useAppStore()
    store.setLanguage('en-US')
    expect(store.language).toBe('en-US')
  })
})

describe('AppStore 恢复动作 (inc-352)', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.clearAllMocks()
  })

  it('requestSafeMode: 信封透传', async () => {
    const store = useAppStore()
    const result = await store.requestSafeMode()
    expect(result.success).toBe(true)
    expect((window as any).electronAPI.app.requestSafeMode).toHaveBeenCalled()
  })

  it('requestSafeMode: 无 Electron API → 失败关闭', async () => {
    const saved = (window as any).electronAPI
    ;(window as any).electronAPI = undefined
    try {
      const store = useAppStore()
      const result = await store.requestSafeMode()
      expect(result.success).toBe(false)
      expect(result.error).toContain('Electron API')
    } finally {
      ;(window as any).electronAPI = saved
    }
  })
})
