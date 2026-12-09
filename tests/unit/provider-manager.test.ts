/**
 * New World - useProviderManager 单测(自 Settings.vue 抽出)
 *
 * provider 管理簇此前只有 Settings.test.ts 的全视图间接覆盖,
 * 本文件补 composable 直接单测:图标/类型名映射 / 火山引擎形态判定 /
 * 类型切换模板与默认值回退 / 新增编辑表单回填 / 提交(新增更新/校验分支/模型折叠)/
 * 启停在途集合 / 连通测试 / 远端模型拉取三态 / 模型列表编辑(增删与 chat 兜底)/
 * 保存成功与失败 / 删除确认门。useModelsStore 全替身(PROVIDER_DEFAULTS 用真实值)。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'

const ui = vi.hoisted(() => ({
  success: [] as string[],
  errors: [] as string[],
  warnings: [] as string[],
  confirmMode: 'ok' as 'ok' | 'cancel',
}))

vi.mock('element-plus/es/components/message/index', () => ({
  ElMessage: {
    success: (m: string) => { ui.success.push(String(m)) },
    error: (m: string) => { ui.errors.push(String(m)) },
    warning: (m: string) => { ui.warnings.push(String(m)) },
  },
}))

vi.mock('element-plus/es/components/message-box/index', () => ({
  ElMessageBox: {
    confirm: async () => {
      if (ui.confirmMode === 'cancel') throw new Error('cancel')
    },
  },
}))

const store = vi.hoisted(() => ({
  providerTemplates: [] as any[],
  fetchProviderTemplates: vi.fn(),
  updateProvider: vi.fn(),
  addProvider: vi.fn(),
  toggleProvider: vi.fn(),
  testProvider: vi.fn(),
  fetchModels: vi.fn(),
  deleteProvider: vi.fn(),
}))

vi.mock('@/stores/models', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/stores/models')>()
  return {
    ...actual,
    useModelsStore: () => store,
  }
})

/** t 替身: 把 count/error/name 命名参数拼进 key, 便于断言消息内容 */
const t = (key: string, named?: Record<string, unknown>) => {
  if (!named) return key
  if (typeof named.count === 'number') return `${key}:${named.count}`
  if (typeof named.error === 'string') return `${key}:${named.error}`
  if (typeof named.name === 'string') return `${key}:${named.name}`
  return key
}

import { useProviderManager } from '../../src/composables/useProviderManager'

function setup() {
  return useProviderManager({ t })
}

/** 给 modelFormRef 装最小 validate 替身 */
function stubFormValid(m: ReturnType<typeof setup>, valid: boolean) {
  m.modelFormRef.value = { validate: (cb: (v: boolean) => void) => cb(valid) }
}

const makeProvider = (overrides: any = {}) => ({
  id: 'p1',
  name: 'P1',
  type: 'openai',
  enabled: true,
  baseUrl: 'https://api.openai.com/v1',
  apiKey: 'sk-test',
  models: [{ id: 'gpt-4', name: 'GPT-4', provider: 'p1', capabilities: ['chat'] }],
  timeout: 60000,
  maxRetries: 3,
  ...overrides,
})

const storeFns = [
  store.fetchProviderTemplates,
  store.updateProvider,
  store.addProvider,
  store.toggleProvider,
  store.testProvider,
  store.fetchModels,
  store.deleteProvider,
]

beforeEach(() => {
  ui.success = []
  ui.errors = []
  ui.warnings = []
  ui.confirmMode = 'ok'
  store.providerTemplates = []
  for (const fn of storeFns) fn.mockReset()
})

describe('useProviderManager: 图标与类型名映射', () => {
  it('getProviderIcon 按类型返回图标名, 未知回退 Box', () => {
    const m = setup()
    expect(m.getProviderIcon('openai')).toBe('MagicStick')
    expect(m.getProviderIcon('volc_ark')).toBe('Lightning')
    expect(m.getProviderIcon('zzz')).toBe('Box')
  })

  it('getProviderTypeName 返回 i18n key, 未知类型原样返回', () => {
    const m = setup()
    expect(m.getProviderTypeName('openai')).toBe('models.typeOpenai')
    expect(m.getProviderTypeName('zzz')).toBe('zzz')
  })
})

describe('useProviderManager: 火山引擎形态判定', () => {
  it('isVolcEngineProvider 识别 volc_ark 类型与 coding/v3 地址', () => {
    const m = setup()
    expect(m.isVolcEngineProvider(makeProvider({ type: 'volc_ark' }))).toBe(true)
    expect(m.isVolcEngineProvider(makeProvider({ baseUrl: 'https://x.com/api/coding/v3/models' }))).toBe(true)
    expect(m.isVolcEngineProvider(makeProvider())).toBe(false)
  })

  it('isVolcEngineForm 跟随表单数据', () => {
    const m = setup()
    expect(m.isVolcEngineForm()).toBe(false)
    m.modelFormData.type = 'volc_ark'
    expect(m.isVolcEngineForm()).toBe(true)
    m.modelFormData.type = 'openai'
    m.modelFormData.baseUrl = 'https://x.com/api/coding/v3'
    expect(m.isVolcEngineForm()).toBe(true)
  })
})

describe('useProviderManager: 类型切换回填', () => {
  it('模板存在时回填 name/baseUrl/timeout/maxRetries', () => {
    store.providerTemplates = [
      { name: 'Anthropic', type: 'anthropic', defaultConfig: { name: 'tpl-name', baseUrl: 'https://tpl', timeout: 12345, maxRetries: 7 } },
    ]
    const m = setup()
    m.handleTypeChange('anthropic')
    expect(m.modelFormData.name).toBe('tpl-name')
    expect(m.modelFormData.baseUrl).toBe('https://tpl')
    expect(m.modelFormData.timeout).toBe(12345)
    expect(m.modelFormData.maxRetries).toBe(7)
  })

  it('custom 类型清空 name 与 baseUrl', () => {
    const m = setup()
    m.modelFormData.name = 'old'
    m.modelFormData.baseUrl = 'https://old'
    m.handleTypeChange('custom')
    expect(m.modelFormData.name).toBe('')
    expect(m.modelFormData.baseUrl).toBe('')
  })

  it('无模板时回退 PROVIDER_DEFAULTS 且不覆盖已有 name', () => {
    const m = setup()
    m.modelFormData.name = 'mine'
    m.handleTypeChange('ollama')
    expect(m.modelFormData.baseUrl).toBe('http://localhost:11434')
    expect(m.modelFormData.timeout).toBe(30000)
    expect(m.modelFormData.maxRetries).toBe(2)
    expect(m.modelFormData.name).toBe('mine')
  })

  it('未知类型且无默认配置时不改动表单', () => {
    const m = setup()
    m.modelFormData.baseUrl = 'https://keep'
    m.handleTypeChange('zzz')
    expect(m.modelFormData.baseUrl).toBe('https://keep')
  })
})

describe('useProviderManager: 新增/编辑表单', () => {
  it('handleAddProvider 加载模板、重置表单并打开对话框', async () => {
    store.fetchProviderTemplates.mockResolvedValue(undefined)
    const m = setup()
    m.isEditingModel.value = true
    m.editingModelId.value = 'old'
    await m.handleAddProvider()
    expect(store.fetchProviderTemplates).toHaveBeenCalledTimes(1)
    expect(m.isEditingModel.value).toBe(false)
    expect(m.editingModelId.value).toBe('')
    expect(m.modelDialogVisible.value).toBe(true)
    expect(m.modelFormData.type).toBe('openai')
    expect(m.modelFormData.baseUrl).toBe('https://api.openai.com/v1')
    expect(m.modelFormData.timeout).toBe(60000)
    expect(m.modelFormData.maxRetries).toBe(3)
    expect(m.modelFormData.modelId).toBe('')
  })

  it('模板已加载时不重复拉取', async () => {
    store.providerTemplates = [{ name: 'x', type: 'custom', defaultConfig: {} }]
    const m = setup()
    await m.handleAddProvider()
    expect(store.fetchProviderTemplates).not.toHaveBeenCalled()
  })

  it('handleEditProvider 回填表单并取首个模型 id', () => {
    const m = setup()
    m.handleEditProvider(makeProvider())
    expect(m.isEditingModel.value).toBe(true)
    expect(m.editingModelId.value).toBe('p1')
    expect(m.modelDialogVisible.value).toBe(true)
    expect(m.modelFormData.name).toBe('P1')
    expect(m.modelFormData.apiKey).toBe('sk-test')
    expect(m.modelFormData.modelId).toBe('gpt-4')
  })

  it('handleEditProvider 无模型时 modelId 置空', () => {
    const m = setup()
    m.handleEditProvider(makeProvider({ models: [] }))
    expect(m.modelFormData.modelId).toBe('')
  })
})

describe('useProviderManager: provider 提交', () => {
  it('新增走 addProvider, modelId 折叠进 models', async () => {
    const m = setup()
    stubFormValid(m, true)
    m.modelFormData.modelId = 'gpt-4o'
    store.addProvider.mockResolvedValue(true)
    await m.handleModelSubmit()
    expect(store.addProvider).toHaveBeenCalledTimes(1)
    const submitted = store.addProvider.mock.calls[0][0]
    expect(submitted.modelId).toBe('gpt-4o')
    expect(submitted.models).toEqual([{ id: 'gpt-4o', name: 'gpt-4o', capabilities: ['chat'] }])
    expect(ui.success).toEqual(['models.providerAdded'])
    expect(m.modelDialogVisible.value).toBe(false)
    expect(m.modelSubmitting.value).toBe(false)
  })

  it('modelId 为空时提交空 models', async () => {
    const m = setup()
    stubFormValid(m, true)
    m.modelFormData.modelId = ''
    store.addProvider.mockResolvedValue(true)
    await m.handleModelSubmit()
    expect(store.addProvider.mock.calls[0][0].models).toEqual([])
  })

  it('校验失败不做任何 store 调用', async () => {
    const m = setup()
    stubFormValid(m, false)
    await m.handleModelSubmit()
    expect(store.addProvider).not.toHaveBeenCalled()
    expect(store.updateProvider).not.toHaveBeenCalled()
    expect(m.modelSubmitting.value).toBe(false)
  })

  it('编辑路径走 updateProvider 且带 editingModelId', async () => {
    const m = setup()
    stubFormValid(m, true)
    m.isEditingModel.value = true
    m.editingModelId.value = 'p1'
    store.updateProvider.mockResolvedValue(true)
    await m.handleModelSubmit()
    expect(store.updateProvider.mock.calls[0][0]).toBe('p1')
    expect(ui.success).toEqual(['models.providerSaved'])
    expect(m.modelDialogVisible.value).toBe(false)
  })

  it('addProvider 失败保持对话框打开且无成功提示', async () => {
    const m = setup()
    stubFormValid(m, true)
    m.modelDialogVisible.value = true
    store.addProvider.mockResolvedValue(false)
    await m.handleModelSubmit()
    expect(ui.success).toHaveLength(0)
    expect(m.modelDialogVisible.value).toBe(true)
  })

  it('form ref 缺失时直接返回', async () => {
    const m = setup()
    await m.handleModelSubmit()
    expect(store.addProvider).not.toHaveBeenCalled()
  })
})

describe('useProviderManager: 启停', () => {
  it('在途集合先加后删, 按 enabled 提示', async () => {
    let release: ((v: unknown) => void) | null = null
    store.toggleProvider.mockImplementation(() => new Promise<void>((res) => { release = res }))
    const m = setup()
    const pending = m.handleToggleProvider('p1', false)
    expect(m.isTogglingProvider('p1')).toBe(true)
    release?.(undefined)
    await pending
    expect(m.isTogglingProvider('p1')).toBe(false)
    expect(store.toggleProvider).toHaveBeenCalledWith('p1', false)
    expect(ui.success).toEqual(['models.disabled'])
  })

  it('enabled 提示分支', async () => {
    store.toggleProvider.mockResolvedValue(undefined)
    const m = setup()
    await m.handleToggleProvider('p1', true)
    expect(ui.success).toEqual(['models.enabled'])
  })

  it('失败时在途集合仍被移除且异常上抛', async () => {
    store.toggleProvider.mockRejectedValue(new Error('boom'))
    const m = setup()
    await expect(m.handleToggleProvider('p1', true)).rejects.toThrow('boom')
    expect(m.isTogglingProvider('p1')).toBe(false)
  })
})

describe('useProviderManager: 连通测试与远端模型拉取', () => {
  it('handleTestProvider 写入结果并打开对话框', async () => {
    store.testProvider.mockResolvedValue({ success: true, latency: 42 })
    const m = setup()
    await m.handleTestProvider('p1')
    expect(m.modelTestResult.value).toEqual({ success: true, latency: 42 })
    expect(m.modelTestDialogVisible.value).toBe(true)
  })

  it('拉取成功且有模型时提示数量', async () => {
    store.fetchModels.mockResolvedValue({ success: true, models: [{}, {}, {}] })
    const m = setup()
    await m.handleFetchModels('p1')
    expect(ui.success).toEqual(['models.modelsFound:3'])
  })

  it('拉取成功但为空且有 error 时 warning', async () => {
    store.fetchModels.mockResolvedValue({ success: true, models: [], error: 'rate limited' })
    const m = setup()
    await m.handleFetchModels('p1')
    expect(ui.warnings).toEqual(['rate limited'])
  })

  it('拉取失败提示 fetchFailed', async () => {
    store.fetchModels.mockResolvedValue({ success: false, error: 'timeout' })
    const m = setup()
    await m.handleFetchModels('p1')
    expect(ui.errors).toEqual(['models.fetchFailed:timeout'])
  })

  it('拉取失败无 error 时静默', async () => {
    store.fetchModels.mockResolvedValue({ success: false })
    const m = setup()
    await m.handleFetchModels('p1')
    expect(ui.errors).toHaveLength(0)
    expect(ui.warnings).toHaveLength(0)
  })
})

describe('useProviderManager: 模型列表编辑', () => {
  it('handleManageModels 深拷贝模型列表并打开对话框', () => {
    const m = setup()
    const provider = makeProvider()
    m.handleManageModels(provider)
    expect(m.manageModelsDialogVisible.value).toBe(true)
    expect(m.currentProvider.value).toEqual(provider)
    expect(m.newModelId.value).toBe('')
    m.editingModels.value.push({ id: 'x', name: 'x', capabilities: ['chat'] })
    expect(provider.models).toHaveLength(1)
  })

  it('addModel 忽略空白输入, trim 后补 chat 能力', () => {
    const m = setup()
    m.newModelId.value = '   '
    m.addModel()
    expect(m.editingModels.value).toHaveLength(0)
    m.newModelId.value = '  gpt  '
    m.addModel()
    expect(m.editingModels.value).toEqual([{ id: 'gpt', name: 'gpt', capabilities: ['chat'] }])
    expect(m.newModelId.value).toBe('')
  })

  it('removeModel 按索引移除', () => {
    const m = setup()
    m.handleManageModels(makeProvider({ models: [{ id: 'a', name: 'a', capabilities: [] }, { id: 'b', name: 'b', capabilities: [] }] }))
    m.removeModel(0)
    expect(m.editingModels.value.map((x: any) => x.id)).toEqual(['b'])
  })

  it('ensureChatCapability 缺失时前置 chat, 已有时不重复', () => {
    const m = setup()
    const model = { capabilities: ['tool'] }
    m.ensureChatCapability(model)
    expect(model.capabilities).toEqual(['chat', 'tool'])
    m.ensureChatCapability(model)
    expect(model.capabilities).toEqual(['chat', 'tool'])
  })
})

describe('useProviderManager: 保存模型与删除 provider', () => {
  it('saveModels 无 current provider 直接返回', async () => {
    const m = setup()
    await m.saveModels()
    expect(store.updateProvider).not.toHaveBeenCalled()
  })

  it('saveModels 提交编辑后列表并关闭对话框', async () => {
    const m = setup()
    m.handleManageModels(makeProvider())
    m.editingModels.value.push({ id: 'new', name: 'new', capabilities: ['chat'] })
    store.updateProvider.mockResolvedValue(true)
    await m.saveModels()
    expect(store.updateProvider.mock.calls[0][0]).toBe('p1')
    expect(store.updateProvider.mock.calls[0][1].models).toHaveLength(2)
    expect(ui.success).toEqual(['models.providerSaved'])
    expect(m.manageModelsDialogVisible.value).toBe(false)
  })

  it('saveModels 失败提示 saveFailed 且保持对话框打开', async () => {
    const m = setup()
    m.handleManageModels(makeProvider())
    store.updateProvider.mockRejectedValue(new Error('disk'))
    await m.saveModels()
    expect(ui.errors).toEqual(['settings.saveFailed'])
    expect(m.manageModelsDialogVisible.value).toBe(true)
  })

  it('handleDeleteProvider 确认门放行后删除', async () => {
    store.deleteProvider.mockResolvedValue(true)
    const m = setup()
    await m.handleDeleteProvider('p1', 'P1')
    expect(store.deleteProvider).toHaveBeenCalledWith('p1')
    expect(ui.success).toEqual(['models.providerDeleted'])
  })

  it('handleDeleteProvider 取消确认时零调用', async () => {
    ui.confirmMode = 'cancel'
    const m = setup()
    await m.handleDeleteProvider('p1', 'P1')
    expect(store.deleteProvider).not.toHaveBeenCalled()
  })

  it('handleDeleteProvider 删除返回 false 时无成功提示', async () => {
    store.deleteProvider.mockResolvedValue(false)
    const m = setup()
    await m.handleDeleteProvider('p1', 'P1')
    expect(ui.success).toHaveLength(0)
  })
})
