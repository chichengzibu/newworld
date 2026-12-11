/**
 * New World - executionMode store 单测 (inc-201, fail-safe 默认与严格归一)
 *
 * 默认(fetch 前)safe / fetch craft → 执行档 / fetch safe → 纯对话 /
 * 非法值与旧值落纯对话 / 失败信封保持纯对话 / 调用异常保持纯对话不外抛 /
 * API 缺失保持纯对话 / setMode success 翻转并按约定写入。
 * store 在模块求值时捕获 window.electronAPI, mock 必须先于动态 import 布置(vi.resetModules)。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'

async function mountStore(getMode?: (...a: any[]) => any, setMode?: (...a: any[]) => any) {
  vi.resetModules()
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    value: {
      execution: {
        getMode: getMode ?? vi.fn(async () => ({ success: true, data: 'safe' })),
        setMode: setMode ?? vi.fn(async () => ({ success: true })),
      },
    },
  })
  const mod = await import('../../src/stores/executionMode')
  setActivePinia(createPinia())
  return { store: mod.useExecutionModeStore() }
}

describe('executionMode store fail-safe 默认', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('默认(fetch 前)为纯对话, 不亮执行开关', async () => {
    const { store } = await mountStore()
    expect(store.currentMode).toBe('safe')
    expect(store.allowExecution).toBe(false)
  })

  it('fetch 返回 craft → 执行档', async () => {
    const { store } = await mountStore(async () => ({ success: true, data: 'craft' }))
    await store.fetchMode()
    expect(store.currentMode).toBe('craft')
    expect(store.allowExecution).toBe(true)
  })

  it('fetch 返回 safe → 纯对话', async () => {
    const { store } = await mountStore(async () => ({ success: true, data: 'safe' }))
    await store.fetchMode()
    expect(store.currentMode).toBe('safe')
  })

  it('非法值与旧值一律落纯对话(严格归一)', async () => {
    for (const data of ['plan', 'auto', '', null, 42]) {
      const { store } = await mountStore(async () => ({ success: true, data }))
      await store.fetchMode()
      expect(store.currentMode, `data=${String(data)}`).toBe('safe')
    }
  })

  it('失败信封保持纯对话', async () => {
    const { store } = await mountStore(async () => ({ success: false, error: 'boom' }))
    await store.fetchMode()
    expect(store.currentMode).toBe('safe')
  })

  it('调用异常保持纯对话且不外抛', async () => {
    const { store } = await mountStore(async () => { throw new Error('ipc down') })
    await expect(store.fetchMode()).resolves.toBeUndefined()
    expect(store.currentMode).toBe('safe')
  })

  it('API 缺失保持纯对话', async () => {
    vi.resetModules()
    Object.defineProperty(window, 'electronAPI', { configurable: true, value: {} })
    const mod = await import('../../src/stores/executionMode')
    setActivePinia(createPinia())
    const store = mod.useExecutionModeStore()
    await store.fetchMode()
    expect(store.currentMode).toBe('safe')
  })

  it('setMode success 翻转并按约定写入', async () => {
    const setMode = vi.fn(async () => ({ success: true }))
    const { store } = await mountStore(undefined, setMode)
    const ok = await store.setMode('craft')
    expect(ok).toBe(true)
    expect(setMode).toHaveBeenCalledWith('craft')
    expect(store.currentMode).toBe('craft')
  })
})
