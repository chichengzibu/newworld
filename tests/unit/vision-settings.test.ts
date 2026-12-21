/**
 * New World - useVisionSettings 单测(自 Settings.vue 抽出)
 *
 * 视觉模型配置簇的直接单测:初始状态与选项 / 加载(成功-非字符串防御-异常) /
 * 保存(成功含 model trim 与提示-异常含错误信息)。electronAPI.config 全替身,
 * ElMessage 深路径桩,t 为键直通桩(named.error 拼入便于断言)。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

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

const configApi = vi.hoisted(() => ({
  get: vi.fn(),
  set: vi.fn(),
}))

import { useVisionSettings } from '../../src/composables/useVisionSettings'

const t = (key: string, named?: Record<string, unknown>) => {
  if (named && typeof named.error === 'string') return `${key}:${named.error}`
  return key
}

function setup() {
  return useVisionSettings({ t })
}

beforeEach(() => {
  ui.success = []
  ui.errors = []
  for (const fn of Object.values(configApi)) fn.mockReset()
  ;(globalThis as any).window = (globalThis as any).window || {}
  ;(globalThis as any).window.electronAPI = { config: configApi }
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('useVisionSettings: 初始状态与选项', () => {
  it('初始:provider/model 为空,选项为四家供应商', () => {
    const m = setup()
    expect(m.visionProvider.value).toBe('')
    expect(m.visionModel.value).toBe('')
    expect(m.visionProviderOptions.value.map(o => o.value)).toEqual(['openai', 'anthropic', 'zhipu', 'openai-compatible'])
  })
})

describe('useVisionSettings: 加载', () => {
  it('loadVisionSettings 成功填充 provider 与 model', async () => {
    configApi.get.mockImplementation((key: string) =>
      Promise.resolve({ data: key === 'nova.vision.provider' ? 'zhipu' : 'glm-4v' }))
    const m = setup()
    await m.loadVisionSettings()
    expect(m.visionProvider.value).toBe('zhipu')
    expect(m.visionModel.value).toBe('glm-4v')
  })

  it('loadVisionSettings 非字符串数据回退为空', async () => {
    configApi.get.mockResolvedValue({ data: 42 })
    const m = setup()
    await m.loadVisionSettings()
    expect(m.visionProvider.value).toBe('')
    expect(m.visionModel.value).toBe('')
  })

  it('loadVisionSettings 异常保持为空不上抛', async () => {
    configApi.get.mockRejectedValue(new Error('boom'))
    const m = setup()
    await m.loadVisionSettings()
    expect(m.visionProvider.value).toBe('')
    expect(m.visionModel.value).toBe('')
  })
})

describe('useVisionSettings: 保存', () => {
  it('saveVisionSettings 成功:写入 provider 与 trim 后的 model,成功提示', async () => {
    configApi.set.mockResolvedValue({ success: true })
    const m = setup()
    m.visionProvider.value = 'openai'
    m.visionModel.value = '  gpt-4o  '
    await m.saveVisionSettings()
    expect(configApi.set).toHaveBeenCalledWith('nova.vision.provider', 'openai')
    expect(configApi.set).toHaveBeenCalledWith('nova.vision.model', 'gpt-4o')
    expect(ui.success).toEqual(['models.visionSaved'])
    expect(ui.errors).toEqual([])
  })

  it('saveVisionSettings 异常:失败提示携带错误信息', async () => {
    configApi.set.mockRejectedValue(new Error('disk full'))
    const m = setup()
    await m.saveVisionSettings()
    expect(ui.errors.length).toBe(1)
    expect(ui.errors[0]).toContain('models.visionSaveFail')
    expect(ui.errors[0]).toContain('disk full')
  })
})