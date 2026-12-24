/**
 * New World - useAppearanceSettings 单测(自 Settings.vue 抽出)
 *
 * 外观设置簇此前只有全视图级覆盖, 本文件补 composable 直接单测:
 * 主题初始化自 appStore.themeMode / 选项列表经注入 t 生成 /
 * 切换调 appStore.setTheme + 成功提示 /
 * 语言初始化自 localStorage 'nw:locale'(缺省 zh-CN)/
 * 切换先更新 ref 再 await setLocale(顺序与错误透传口径)。
 * appStore / @locales / ElMessage 全替身(vi.hoisted holder 捕获调用口径)。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { ref } from 'vue'

const holder = vi.hoisted(() => ({
  app: null as any,
  setLocale: vi.fn(),
  messageSuccess: vi.fn(),
}))

vi.mock('@/stores/app', () => ({
  useAppStore: () => holder.app,
}))

vi.mock('@/locales', () => ({
  setLocale: (...args: any[]) => holder.setLocale(...args),
}))

vi.mock('element-plus/es/components/message/index', () => ({
  ElMessage: { success: (...args: any[]) => holder.messageSuccess(...args) },
}))

import { useAppearanceSettings } from '../../src/composables/useAppearanceSettings'

const t = (key: string) => `t:${key}`

function setup(opts: { themeMode?: string; locale?: string | null } = {}) {
  holder.app = {
    themeMode: opts.themeMode ?? 'system',
    setTheme: vi.fn(),
  }
  if (opts.locale === null) localStorage.removeItem('nw:locale')
  else if (opts.locale !== undefined) localStorage.setItem('nw:locale', opts.locale)
  return useAppearanceSettings({ t } as any)
}

beforeEach(() => {
  holder.app = null
  holder.setLocale.mockReset()
  holder.messageSuccess.mockReset()
  localStorage.clear()
})

describe('useAppearanceSettings - 主题', () => {
  it('selectedTheme 初始化自 appStore.themeMode', () => {
    const { selectedTheme } = setup({ themeMode: 'dark' })
    expect(selectedTheme.value).toBe('dark')
  })

  it('inc-459: selectedTheme 跟随 appStore.themeMode 响应式更新(分段控件选中态不再冻结)', () => {
    const modeRef = ref('light')
    holder.app = { get themeMode() { return modeRef.value }, setTheme: vi.fn() }
    const { selectedTheme } = useAppearanceSettings({ t } as any)
    expect(selectedTheme.value).toBe('light')
    modeRef.value = 'dark'
    expect(selectedTheme.value).toBe('dark')
  })

  it('themeOptions 三项经注入 t 生成文案', () => {
    const { themeOptions } = setup()
    expect(themeOptions.map((o) => o.value)).toEqual(['light', 'dark', 'system'])
    expect(themeOptions[0].label).toBe('t:settings.themeLight')
    expect(themeOptions[2].label).toBe('t:settings.themeSystem')
  })

  it('handleThemeChange 调 setTheme 并弹成功提示', () => {
    const { handleThemeChange } = setup()
    handleThemeChange('light')
    expect(holder.app.setTheme).toHaveBeenCalledWith('light')
    expect(holder.messageSuccess).toHaveBeenCalledWith('t:settings.themeChanged')
  })
})

describe('useAppearanceSettings - 语言', () => {
  it('currentLocale 初始化自 localStorage nw:locale', () => {
    const { currentLocale } = setup({ locale: 'en-US' })
    expect(currentLocale.value).toBe('en-US')
  })

  it('无存储/缺省回退 zh-CN', () => {
    const { currentLocale } = setup({ locale: null })
    expect(currentLocale.value).toBe('zh-CN')
  })

  it('languageOptions 两项固定值', () => {
    const { languageOptions } = setup()
    expect(languageOptions.map((o) => o.value)).toEqual(['zh-CN', 'en-US'])
  })

  it('handleLanguageChange 同步更新 ref, await 在 setLocale 兑现后才完成', async () => {
    const order: string[] = []
    holder.setLocale.mockImplementation(() => new Promise((resolve) => {
      setTimeout(() => { order.push('setLocale-resolved'); resolve(undefined) }, 0)
    }))
    const { currentLocale, handleLanguageChange } = setup()
    const p = handleLanguageChange('en-US')
    // 调用未 await 时 ref 已同步更新(setLocale 已被调用但尚未兑现)
    expect(currentLocale.value).toBe('en-US')
    order.push('call-returned')
    await p
    expect(order).toEqual(['call-returned', 'setLocale-resolved'])
    expect(holder.setLocale).toHaveBeenCalledWith('en-US')
  })

  it('setLocale 失败时错误透传(ref 已更新口径与抽出源一致)', async () => {
    holder.setLocale.mockRejectedValue(new Error('boom'))
    const { currentLocale, handleLanguageChange } = setup()
    await expect(handleLanguageChange('en-US')).rejects.toThrow('boom')
    expect(currentLocale.value).toBe('en-US')
  })
})
