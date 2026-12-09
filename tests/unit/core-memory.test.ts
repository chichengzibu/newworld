/**
 * New World - useCoreMemory 单测(自 Settings.vue 抽出)
 *
 * 核心记忆簇的直接单测:输入防抖(500ms 合并,只存最新值,计时重置) /
 * 显式保存(写 store 编辑值 + 成功提示)/ 清空全部记忆(确认门取消静默,
 * 确认后逐项清空并持久化)。useHermesMemoryStore 全替身,
 * ElMessage/ElMessageBox 深路径桩(confirm 按 element-plus 口径拒绝 'cancel')。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

const ui = vi.hoisted(() => ({
  success: [] as string[],
  errors: [] as string[],
  confirmMode: 'ok' as 'ok' | 'cancel',
}))

vi.mock('element-plus/es/components/message/index', () => ({
  ElMessage: {
    success: (m: string) => { ui.success.push(String(m)) },
    error: (m: string) => { ui.errors.push(String(m)) },
  },
}))

vi.mock('element-plus/es/components/message-box/index', () => ({
  ElMessageBox: {
    confirm: async () => {
      if (ui.confirmMode === 'cancel') throw 'cancel'
    },
  },
}))

const store = vi.hoisted(() => ({
  editingCoreMemory: '',
  updateCoreMemory: vi.fn(),
  saveCoreMemory: vi.fn(),
  setCoreMemory: vi.fn(),
  setExperienceMemory: vi.fn(),
  setMemories: vi.fn(),
}))

vi.mock('@/stores/hermesMemory', () => ({
  useHermesMemoryStore: () => store,
}))

import { useCoreMemory } from '../../src/composables/useCoreMemory'

const t = (key: string) => key

function setup() {
  return useCoreMemory({ t })
}

beforeEach(() => {
  ui.success = []
  ui.errors = []
  ui.confirmMode = 'ok'
  store.editingCoreMemory = ''
  for (const fn of [store.updateCoreMemory, store.saveCoreMemory, store.setCoreMemory, store.setExperienceMemory, store.setMemories]) fn.mockReset()
  store.updateCoreMemory.mockResolvedValue(undefined)
  store.saveCoreMemory.mockResolvedValue(undefined)
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('useCoreMemory: 输入防抖', () => {
  it('连续输入 500ms 后只保存一次最新值', async () => {
    vi.useFakeTimers()
    const m = setup()
    m.handleCoreMemoryChange('first')
    m.handleCoreMemoryChange('second')
    await vi.advanceTimersByTimeAsync(500)
    expect(store.updateCoreMemory).toHaveBeenCalledTimes(1)
    expect(store.updateCoreMemory).toHaveBeenCalledWith('second')
  })

  it('再次输入重新计时,未到点不保存', async () => {
    vi.useFakeTimers()
    const m = setup()
    m.handleCoreMemoryChange('a')
    await vi.advanceTimersByTimeAsync(300)
    m.handleCoreMemoryChange('b')
    await vi.advanceTimersByTimeAsync(300)
    expect(store.updateCoreMemory).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(200)
    expect(store.updateCoreMemory).toHaveBeenCalledTimes(1)
    expect(store.updateCoreMemory).toHaveBeenCalledWith('b')
  })
})

describe('useCoreMemory: 显式保存', () => {
  it('saveCoreMemory 写入 store 编辑值并提示成功', async () => {
    store.editingCoreMemory = '核心记忆文本'
    const m = setup()
    await m.saveCoreMemory()
    expect(store.updateCoreMemory).toHaveBeenCalledWith('核心记忆文本')
    expect(ui.success).toEqual(['settings.coreMemorySaved'])
  })
})

describe('useCoreMemory: 清空全部记忆', () => {
  it('确认门取消:不触碰 store,不提示', async () => {
    ui.confirmMode = 'cancel'
    const m = setup()
    await m.clearAllMemories()
    expect(store.setCoreMemory).not.toHaveBeenCalled()
    expect(store.setMemories).not.toHaveBeenCalled()
    expect(store.saveCoreMemory).not.toHaveBeenCalled()
    expect(ui.success).toEqual([])
  })

  it('确认后逐项清空并持久化', async () => {
    const m = setup()
    await m.clearAllMemories()
    expect(store.setCoreMemory).toHaveBeenCalledWith('')
    expect(store.setExperienceMemory).toHaveBeenCalledWith('')
    expect(store.setMemories).toHaveBeenCalledWith([])
    expect(store.editingCoreMemory).toBe('')
    expect(store.saveCoreMemory).toHaveBeenCalledWith('')
    expect(ui.success).toEqual(['settings.memoriesCleared'])
  })
})