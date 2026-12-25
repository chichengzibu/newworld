/**
 * inc-474 Models.vue provider CRUD 组件级单测
 * ═══════════════════════════════════════════════════════════════════
 * 补 inc-474 模型管理从设置页迁往 /models 后的组件级单测空窗。
 * useModelsStore 全替身(PROVIDER_DEFAULTS 用真实值), 三个进阶配置 composable
 * (vision/audio/cli) 整体桩掉避免 onMounted 打未 mock 的 IPC, ElMessage/ElMessageBox 走替身。
 * 覆盖: 降级横幅 / 空态 / 网格渲染 / 图标与类型名映射 / 火山引擎识别与按钮收敛 /
 * 新增对话框模板拉取 / 类型切换回填 / chat capability 兜底 / 启停 / 删除确认门 /
 * 提交新增更新与校验降级 / 模型列表编辑保存 / 连通测试 / 远端模型拉取 / 开关点击接线。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'

// ---- ElMessage / ElMessageBox 替身(视图从 element-plus 子路径取用, vi.hoisted 共享同一对象) ----
const { ElMessageMock, ElMessageBoxMock } = vi.hoisted(() => ({
  ElMessageMock: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
  ElMessageBoxMock: { confirm: vi.fn() },
}))
vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: ElMessageMock }))
vi.mock('element-plus/es/components/message-box/index', () => ({ ElMessageBox: ElMessageBoxMock }))

// ---- useModelsStore 全替身: Models.vue 共读取这 15 个成员 ----
const store = vi.hoisted(() => ({
  providers: [] as any[],
  providerTemplates: [] as any[],
  apiAvailable: true,
  loading: false,
  enabledCount: 0,
  totalCount: 0,
  isTesting: vi.fn(() => false),
  fetchProviders: vi.fn(),
  fetchProviderTemplates: vi.fn(),
  addProvider: vi.fn(),
  updateProvider: vi.fn(),
  toggleProvider: vi.fn(),
  testProvider: vi.fn(),
  fetchModels: vi.fn(),
  deleteProvider: vi.fn(),
}))
vi.mock('@/stores/models', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/stores/models')>()
  return { ...actual, useModelsStore: () => store }
})

// ---- 表单校验控制: el-form stub 的 validate 读取此开关, handleSubmit 用例按分支翻转 ----
const formState = vi.hoisted(() => ({ valid: true }))

// ---- 三个进阶配置 composable 整体桩掉(onMounted 会触发大量 IPC 调用) ----
vi.mock('@/composables/useVisionSettings', async () => {
  const { ref } = await import('vue')
  return {
    useVisionSettings: () => ({
      visionProviderOptions: ref([]),
      visionProvider: ref(''),
      visionModel: ref(''),
      loadVisionSettings: vi.fn(),
      saveVisionSettings: vi.fn(),
    }),
  }
})
vi.mock('@/composables/useAudioSettings', async () => {
  const { ref } = await import('vue')
  return {
    useAudioSettings: () => ({
      audioProviderOptions: ref([]),
      audioProvider: ref(''),
      audioModel: ref(''),
      audioMaxDurationSeconds: ref(0),
      audioMaxBytesMb: ref(0),
      audioMaxChars: ref(0),
      audioProviderNormalizeFormat: ref(''),
      audioProviderChunkedUpload: ref('auto'),
      audioProviderSegmentMode: ref('auto'),
      audioVadNoiseDb: ref(-35),
      audioVadMinSilenceSeconds: ref(0.3),
      audioVadPreset: ref(''),
      subtitleTranslateTarget: ref(''),
      loadAudioSettings: vi.fn(),
      saveAudioSettings: vi.fn(),
    }),
  }
})
vi.mock('@/composables/useAudioCliSettings', async () => {
  const { ref } = await import('vue')
  return {
    useAudioCliSettings: () => ({
      cliCommand: ref(''), cliArgs: ref(''), cliWavRequired: ref(false),
      cliLanguage: ref(''), cliPrompt: ref(''), cliVadSegmentMode: ref('auto'),
      cliVadNoiseDb: ref(-35), cliVadMinSilenceSeconds: ref(0.3),
      cliDiagnosing: ref(false), cliActiveDiagnostic: ref(null),
      cliDiagnosticFromStartup: ref(false), cliStartupDiagnosticAt: ref(null),
      loadAudioCliSettings: vi.fn(), loadAudioCliStartupDiagnostic: vi.fn(),
      saveAudioCliSettings: vi.fn(), runAudioCliDiagnostic: vi.fn(),
      cliDiagnosticHistory: ref(null), cliHistoryLoading: ref(false),
      loadAudioCliDiagnosticHistory: vi.fn(), cliHistoryRows: ref([]),
      formatHistoryTimestamp: (x: unknown) => String(x ?? ''),
      formatHistoryFindings: () => '', formatFindingMessage: () => '',
      formatFindingFixHint: () => '', formatFindingCategory: (c: string) => c,
      formatHistorySource: () => '', cliHistoryExpandedRows: ref([]),
      toggleCliHistoryRow: vi.fn(), cliHistoryExporting: ref(false),
      exportAudioCliDiagnosticHistory: vi.fn(), cliHistoryImporting: ref(false),
      importAudioCliDiagnosticHistory: vi.fn(), cliDialogMemoryClearing: ref(false),
      clearAudioCliDialogMemory: vi.fn(),
      cliFindingSeverityShown: ref({ error: true, warning: true, info: true }),
      cliFindingCheckIdFilter: ref(''),
      cliFindingSeverityCounts: ref({ error: 0, warning: 0, info: 0 }),
      cliFindingCheckIdOptions: ref([]), cliFindingCategoryFilter: ref(''),
      cliFindingCategoryOptions: ref([]), loadAudioCliFilterSettings: vi.fn(),
      cliPanelFindings: ref([]), cliAcknowledgedCheckIds: ref([]),
      cliAcknowledgedExpanded: ref(false), cliAcknowledgedHiddenCount: ref(0),
      acknowledgeCliFinding: vi.fn(), unacknowledgeCliFinding: vi.fn(),
      clearCliAcknowledgedFindings: vi.fn(), loadAudioCliAcknowledgedSettings: vi.fn(),
    }),
  }
})

import Models from '../../../src/views/Models.vue'

// 20 个 el-* 组件 + EmptyState 全 stub; el-form 带 validate 方法供 handleSubmit 控制校验分支
const stubs = {
  'el-button': { template: '<button class="el-button-stub" @click="$emit(\'click\')"><slot /></button>' },
  'el-icon': { template: '<i class="el-icon-stub"><slot /></i>' },
  'el-tooltip': { template: '<div class="el-tooltip-stub"><slot /></div>' },
  'el-switch': { template: '<button class="el-switch-stub" @click="$emit(\'change\', false)"></button>', props: ['modelValue', 'loading'] },
  'el-tag': { template: '<span class="el-tag-stub"><slot /></span>' },
  'el-dropdown': { template: '<div class="el-dropdown-stub"><slot /><slot name="dropdown" /></div>' },
  'el-dropdown-menu': { template: '<div class="el-dropdown-menu-stub"><slot /></div>' },
  'el-dropdown-item': { template: '<div class="el-dropdown-item-stub"><slot /></div>' },
  'el-dialog': { template: '<div class="el-dialog-stub" v-if="modelValue"><slot /><slot name="footer" /></div>', props: ['modelValue', 'title'] },
  'el-form': {
    template: '<form class="el-form-stub"><slot /></form>',
    methods: { validate(cb: (valid: boolean) => void) { cb(formState.valid) } },
  },
  'el-form-item': { template: '<div class="el-form-item-stub"><slot /></div>', props: ['label', 'prop'] },
  'el-input': { template: '<input class="el-input-stub" />', props: ['modelValue'] },
  'el-input-number': { template: '<input class="el-input-number-stub" type="number" />', props: ['modelValue'] },
  'el-select': { template: '<select class="el-select-stub"><slot /></select>', props: ['modelValue'] },
  'el-option': { template: '<option class="el-option-stub"><slot /></option>', props: ['label', 'value'] },
  'el-checkbox': { template: '<label class="el-checkbox-stub"><slot /></label>', props: ['modelValue'] },
  'el-checkbox-group': { template: '<div class="el-checkbox-group-stub"><slot /></div>', props: ['modelValue'] },
  'el-checkbox-button': { template: '<button class="el-checkbox-button-stub"><slot /></button>', props: ['label'] },
  'el-result': { template: '<div class="el-result-stub"><slot /><slot name="sub-title" /></div>', props: ['icon', 'title'] },
  'el-divider': { template: '<hr class="el-divider-stub" />' },
  EmptyState: { template: '<div class="empty-state-stub"><slot /><slot name="action" /></div>' },
}

function makeProvider(overrides: Record<string, unknown> = {}) {
  return {
    id: 'p1',
    name: 'P1',
    type: 'openai',
    enabled: true,
    baseUrl: 'https://api.openai.com/v1',
    apiKey: 'sk-test',
    organization: '',
    deploymentName: '',
    apiVersion: '',
    timeout: 60000,
    maxRetries: 3,
    models: [{ id: 'gpt-4', name: 'GPT-4', provider: 'p1', capabilities: ['chat'] }],
    ...overrides,
  }
}

let wrapper: any
function mountComponent() {
  wrapper = mount(Models, { global: { stubs, directives: { loading: {} } }, attachTo: document.body })
  return wrapper
}

beforeEach(() => {
  vi.clearAllMocks()
  formState.valid = true
  store.providers = []
  store.providerTemplates = []
  store.apiAvailable = true
  store.loading = false
  store.enabledCount = 0
  store.totalCount = 0
  store.isTesting.mockReturnValue(false)
  ElMessageBoxMock.confirm.mockResolvedValue('confirm')
  store.fetchProviders.mockResolvedValue(undefined)
  store.fetchProviderTemplates.mockResolvedValue(undefined)
  store.addProvider.mockResolvedValue({ success: true })
  store.updateProvider.mockResolvedValue({ success: true })
  store.toggleProvider.mockResolvedValue(undefined)
  store.testProvider.mockResolvedValue({ success: false, error: 'boom' })
  store.fetchModels.mockResolvedValue({ success: true, models: [{ id: 'm1', name: 'M1', provider: 'p1', capabilities: ['chat'] }] })
  store.deleteProvider.mockResolvedValue(true)
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = undefined
  document.body.innerHTML = ''
})

describe('Models.vue: provider CRUD 组件接线', () => {
  it('onMounted 各拉取一次供应商列表与模板', async () => {
    mountComponent()
    await flushPromises()
    expect(store.fetchProviders).toHaveBeenCalledTimes(1)
    expect(store.fetchProviderTemplates).toHaveBeenCalledTimes(1)
  })

  it('apiAvailable 为假时渲染降级横幅', async () => {
    store.apiAvailable = false
    store.providers = [makeProvider()]
    mountComponent()
    await flushPromises()
    expect(wrapper.find('.models-degraded').exists()).toBe(true)
  })

  it('供应商为空时渲染空态而非网格', async () => {
    store.providers = []
    mountComponent()
    await flushPromises()
    expect(wrapper.find('.empty-state-stub').exists()).toBe(true)
    expect(wrapper.find('.provider-grid').exists()).toBe(false)
  })

  it('供应商非空时渲染网格与名称/模型', async () => {
    store.providers = [makeProvider(), makeProvider({ id: 'p2', name: 'P2', type: 'anthropic' })]
    store.enabledCount = 2
    store.totalCount = 2
    mountComponent()
    await flushPromises()
    expect(wrapper.find('.provider-grid').exists()).toBe(true)
    expect(wrapper.findAll('.provider-card')).toHaveLength(2)
    expect(wrapper.text()).toContain('P1')
    expect(wrapper.text()).toContain('GPT-4')
    expect(wrapper.text()).toContain('P2')
  })

  it('getProviderIcon 与 getProviderTypeName 映射', async () => {
    mountComponent()
    await flushPromises()
    const vm = wrapper.vm
    expect(vm.getProviderIcon('openai')).toBe('MagicStick')
    expect(vm.getProviderIcon('anthropic')).toBe('Memo')
    expect(vm.getProviderIcon('volc_ark')).toBe('Lightning')
    expect(vm.getProviderIcon('zzz')).toBe('Box')
    expect(vm.getProviderTypeName('openai')).toBe('OpenAI')
    expect(vm.getProviderTypeName('anthropic')).toBe('Anthropic Claude')
  })

  it('isVolcEngineProvider 识别 volc 类型与 coding/v3 地址', async () => {
    mountComponent()
    await flushPromises()
    const vm = wrapper.vm
    expect(vm.isVolcEngineProvider(makeProvider({ type: 'volc_ark' }))).toBe(true)
    expect(vm.isVolcEngineProvider(makeProvider({ baseUrl: 'https://x.com/api/coding/v3/models' }))).toBe(true)
    expect(vm.isVolcEngineProvider(makeProvider({ baseUrl: 'https://api.openai.com/v1' }))).toBe(false)
  })

  it('火山引擎 provider 隐藏拉模型按钮(3 个动作图标 vs 常规 4 个)', async () => {
    store.providers = [makeProvider({ type: 'volc_ark' })]
    mountComponent()
    await flushPromises()
    expect(wrapper.findAll('.provider-card .el-tooltip-stub')).toHaveLength(3)
    wrapper.unmount()
    store.providers = [makeProvider({ type: 'openai' })]
    mountComponent()
    await flushPromises()
    expect(wrapper.findAll('.provider-card .el-tooltip-stub')).toHaveLength(4)
  })

  it('新增按钮打开对话框并在模板为空时拉取', async () => {
    store.providerTemplates = []
    mountComponent()
    await flushPromises()
    const vm = wrapper.vm
    await vm.handleAddProvider()
    await flushPromises()
    expect(vm.dialogVisible).toBe(true)
    expect(vm.isEditing).toBe(false)
    expect(vm.formData.type).toBe('openai')
    expect(vm.formData.baseUrl).toBe('https://api.openai.com/v1')
    // onMounted 一次 + 模板为空新增再拉一次 = 2
    expect(store.fetchProviderTemplates).toHaveBeenCalledTimes(2)
  })

  it('模板已加载时不重复拉取', async () => {
    store.providerTemplates = [{ name: 'OpenAI', type: 'openai', defaultConfig: {} }]
    mountComponent()
    await flushPromises()
    const vm = wrapper.vm
    await vm.handleAddProvider()
    expect(store.fetchProviderTemplates).toHaveBeenCalledTimes(1)
    expect(vm.dialogVisible).toBe(true)
  })

  it('handleTypeChange 按模板回填 name/baseUrl/timeout', async () => {
    store.providerTemplates = [{
      name: 'Anthropic', type: 'anthropic',
      defaultConfig: { name: 'Anthropic', baseUrl: 'https://api.anthropic.com/v1', timeout: 60000, maxRetries: 3 },
    }]
    mountComponent()
    await flushPromises()
    const vm = wrapper.vm
    vm.handleTypeChange('anthropic')
    expect(vm.formData.baseUrl).toBe('https://api.anthropic.com/v1')
    expect(vm.formData.name).toBe('Anthropic')
    expect(vm.formData.timeout).toBe(60000)
    expect(vm.formData.maxRetries).toBe(3)
  })

  it('handleTypeChange custom 清空 name 与 baseUrl', async () => {
    store.providerTemplates = [{ name: 'OpenAI', type: 'openai', defaultConfig: { baseUrl: 'https://api.openai.com/v1' } }]
    mountComponent()
    await flushPromises()
    const vm = wrapper.vm
    vm.handleTypeChange('openai')
    vm.handleTypeChange('custom')
    expect(vm.formData.name).toBe('')
    expect(vm.formData.baseUrl).toBe('')
  })

  it('ensureChatCapability 保留 chat 且不重复', async () => {
    mountComponent()
    await flushPromises()
    const vm = wrapper.vm
    const model = { capabilities: ['vision', 'function'] }
    vm.ensureChatCapability(model)
    expect(model.capabilities).toEqual(['chat', 'vision', 'function'])
    const model2 = { capabilities: ['chat', 'vision'] }
    vm.ensureChatCapability(model2)
    expect(model2.capabilities).toEqual(['chat', 'vision'])
  })

  it('handleToggle 调 store 并提示', async () => {
    mountComponent()
    await flushPromises()
    const vm = wrapper.vm
    await vm.handleToggle('p1', false)
    expect(store.toggleProvider).toHaveBeenCalledWith('p1', false)
    expect(ElMessageMock.success).toHaveBeenCalled()
  })

  it('handleToggle 降级环境提示错误且不调 store', async () => {
    store.apiAvailable = false
    mountComponent()
    await flushPromises()
    const vm = wrapper.vm
    await vm.handleToggle('p1', false)
    expect(store.toggleProvider).not.toHaveBeenCalled()
    expect(ElMessageMock.error).toHaveBeenCalled()
  })

  it('开关点击接线: el-switch change 触发 handleToggle', async () => {
    store.providers = [makeProvider({ enabled: true })]
    mountComponent()
    await flushPromises()
    await wrapper.find('.el-switch-stub').trigger('click')
    await flushPromises()
    expect(store.toggleProvider).toHaveBeenCalledWith('p1', false)
  })

  it('handleDelete 确认后调 deleteProvider 并提示', async () => {
    mountComponent()
    await flushPromises()
    const vm = wrapper.vm
    await vm.handleDelete('p1', 'P1')
    expect(ElMessageBoxMock.confirm).toHaveBeenCalled()
    expect(store.deleteProvider).toHaveBeenCalledWith('p1')
    expect(ElMessageMock.success).toHaveBeenCalled()
  })

  it('handleDelete 取消确认时不删除', async () => {
    ElMessageBoxMock.confirm.mockRejectedValue(new Error('cancel'))
    mountComponent()
    await flushPromises()
    const vm = wrapper.vm
    await vm.handleDelete('p1', 'P1')
    expect(store.deleteProvider).not.toHaveBeenCalled()
  })

  it('handleDelete 降级环境不弹确认', async () => {
    store.apiAvailable = false
    mountComponent()
    await flushPromises()
    const vm = wrapper.vm
    await vm.handleDelete('p1', 'P1')
    expect(ElMessageBoxMock.confirm).not.toHaveBeenCalled()
    expect(store.deleteProvider).not.toHaveBeenCalled()
    expect(ElMessageMock.error).toHaveBeenCalled()
  })

  it('handleSubmit 新增路径: 调 addProvider 并关闭对话框', async () => {
    mountComponent()
    await flushPromises()
    const vm = wrapper.vm
    await vm.handleAddProvider()
    await flushPromises()
    vm.formData.name = 'NewP'
    vm.formData.modelId = 'gpt-4o'
    await vm.handleSubmit()
    await flushPromises()
    expect(store.addProvider).toHaveBeenCalledTimes(1)
    const arg = store.addProvider.mock.calls[0][0]
    expect(arg.name).toBe('NewP')
    expect(arg.models).toEqual([{ id: 'gpt-4o', name: 'gpt-4o', provider: 'openai', capabilities: ['chat'] }])
    expect(vm.dialogVisible).toBe(false)
  })

  it('handleSubmit 编辑路径: 调 updateProvider 且带 editingId', async () => {
    mountComponent()
    await flushPromises()
    const vm = wrapper.vm
    vm.handleEdit(makeProvider({ id: 'p9', name: 'P9' }))
    await flushPromises()
    expect(vm.isEditing).toBe(true)
    expect(vm.editingId).toBe('p9')
    await vm.handleSubmit()
    await flushPromises()
    expect(store.updateProvider).toHaveBeenCalledTimes(1)
    expect(store.updateProvider.mock.calls[0][0]).toBe('p9')
  })

  it('handleSubmit 校验失败时不提交', async () => {
    formState.valid = false
    mountComponent()
    await flushPromises()
    const vm = wrapper.vm
    await vm.handleAddProvider()
    await flushPromises()
    await vm.handleSubmit()
    await flushPromises()
    expect(store.addProvider).not.toHaveBeenCalled()
    expect(store.updateProvider).not.toHaveBeenCalled()
  })

  it('handleSubmit 降级环境提示错误且不调 store', async () => {
    store.apiAvailable = false
    mountComponent()
    await flushPromises()
    const vm = wrapper.vm
    await vm.handleAddProvider()
    await flushPromises()
    await vm.handleSubmit()
    await flushPromises()
    expect(store.addProvider).not.toHaveBeenCalled()
    expect(ElMessageMock.error).toHaveBeenCalled()
  })

  it('handleManageModels + saveModels 写回模型列表', async () => {
    const p = makeProvider({ id: 'pm' })
    store.providers = [p]
    mountComponent()
    await flushPromises()
    const vm = wrapper.vm
    vm.handleManageModels(p)
    expect(vm.manageModelsDialogVisible).toBe(true)
    expect(vm.editingModels).toHaveLength(1)
    vm.editingModels.push({ id: 'new-model', name: 'new-model', provider: 'pm', capabilities: ['chat'] })
    await vm.saveModels()
    await flushPromises()
    expect(store.updateProvider).toHaveBeenCalledTimes(1)
    const arg = store.updateProvider.mock.calls[0]
    expect(arg[0]).toBe('pm')
    expect(arg[1].models).toHaveLength(2)
  })

  it('handleTest 写入结果并打开结果对话框', async () => {
    mountComponent()
    await flushPromises()
    const vm = wrapper.vm
    await vm.handleTest('p1')
    expect(store.testProvider).toHaveBeenCalledWith('p1')
    expect(vm.testDialogVisible).toBe(true)
    expect(vm.testResult.success).toBe(false)
  })

  it('handleTest 降级环境提示错误且不开窗', async () => {
    store.apiAvailable = false
    mountComponent()
    await flushPromises()
    const vm = wrapper.vm
    await vm.handleTest('p1')
    expect(store.testProvider).not.toHaveBeenCalled()
    expect(vm.testDialogVisible).toBe(false)
    expect(ElMessageMock.error).toHaveBeenCalled()
  })

  it('handleFetchModels 成功提示模型数量', async () => {
    mountComponent()
    await flushPromises()
    const vm = wrapper.vm
    await vm.handleFetchModels('p1')
    expect(store.fetchModels).toHaveBeenCalledWith('p1')
    expect(ElMessageMock.success).toHaveBeenCalled()
  })

  it('handleFetchModels 降级环境提示错误且不调 store', async () => {
    store.apiAvailable = false
    mountComponent()
    await flushPromises()
    const vm = wrapper.vm
    await vm.handleFetchModels('p1')
    expect(store.fetchModels).not.toHaveBeenCalled()
    expect(ElMessageMock.error).toHaveBeenCalled()
  })
})
