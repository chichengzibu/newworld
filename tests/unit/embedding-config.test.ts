/**
 * New World - useEmbeddingConfig 单测(自 Settings.vue 抽出)
 *
 * 嵌入后端配置簇的直接单测:初始状态 / 加载(apiKey 永不回填-缺省回退-异常) /
 * 本地模型检测(有列表-空列表双警告-异常) / 保存(stub 最小配置-非 stub 全量与
 * 成功态更新-失败-异常) / 密钥清除(确认门取消与成功) / 连通探针(成功-失败-异常) /
 * 探针标题与详情文案。electronAPI.hermes.embedding 全替身,
 * ElMessage/ElMessageBox 深路径桩(confirm 按 element-plus 口径拒绝 'cancel' 字符串)。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

const ui = vi.hoisted(() => ({
  success: [] as string[],
  warnings: [] as string[],
  errors: [] as string[],
  confirmMode: 'ok' as 'ok' | 'cancel',
}))

vi.mock('element-plus/es/components/message/index', () => ({
  ElMessage: {
    success: (m: string) => { ui.success.push(String(m)) },
    warning: (m: string) => { ui.warnings.push(String(m)) },
    error: (m: string) => { ui.errors.push(String(m)) },
  },
}))

vi.mock('element-plus/es/components/message-box/index', () => ({
  ElMessageBox: {
    confirm: async () => {
      // element-plus 取消时以字符串 'cancel' 拒绝,被测代码按字符串判 cancel/close
      if (ui.confirmMode === 'cancel') throw 'cancel'
    },
  },
}))

const embeddingApi = vi.hoisted(() => ({
  get: vi.fn(),
  set: vi.fn(),
  detect: vi.fn(),
  test: vi.fn(),
}))

import { useEmbeddingConfig } from '../../src/composables/useEmbeddingConfig'

const t = (key: string) => key

function setup() {
  return useEmbeddingConfig({ t })
}

beforeEach(() => {
  ui.success = []
  ui.warnings = []
  ui.errors = []
  ui.confirmMode = 'ok'
  for (const fn of Object.values(embeddingApi)) fn.mockReset()
  ;(globalThis as any).window = (globalThis as any).window || {}
  ;(globalThis as any).window.electronAPI = { hermes: { embedding: embeddingApi } }
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('useEmbeddingConfig: 初始状态', () => {
  it('表单默认 stub,派生状态全空', () => {
    const m = setup()
    expect(m.embeddingForm.provider).toBe('stub')
    expect(m.embeddingForm.baseUrl).toBe('')
    expect(m.embeddingForm.apiKey).toBe('')
    expect(m.embeddingForm.model).toBe('')
    expect(m.embeddingRealVectors.value).toBe(false)
    expect(m.embeddingApiKeyConfigured.value).toBe(false)
    expect(m.localEmbeddingModels.value).toEqual([])
    expect(m.embeddingProbe.value).toBeNull()
  })
})

describe('useEmbeddingConfig: 配置读取', () => {
  it('loadEmbeddingConfig 成功填充表单与派生状态,apiKey 永不回填', async () => {
    embeddingApi.get.mockResolvedValue({
      success: true,
      data: {
        config: { provider: 'ollama', baseUrl: 'http://127.0.0.1:11434', apiKey: 'secret-from-disk', model: 'bge-m3', apiKeyConfigured: true },
        realVectors: true,
      },
    })
    const m = setup()
    await m.loadEmbeddingConfig()
    expect(m.embeddingForm.provider).toBe('ollama')
    expect(m.embeddingForm.baseUrl).toBe('http://127.0.0.1:11434')
    expect(m.embeddingForm.apiKey).toBe('')
    expect(m.embeddingForm.model).toBe('bge-m3')
    expect(m.embeddingApiKeyConfigured.value).toBe(true)
    expect(m.embeddingRealVectors.value).toBe(true)
  })

  it('loadEmbeddingConfig 缺省字段回退默认', async () => {
    embeddingApi.get.mockResolvedValue({ success: true, data: {} })
    const m = setup()
    await m.loadEmbeddingConfig()
    expect(m.embeddingForm.provider).toBe('stub')
    expect(m.embeddingForm.model).toBe('')
    expect(m.embeddingRealVectors.value).toBe(false)
  })

  it('loadEmbeddingConfig 异常只记日志保持默认', async () => {
    embeddingApi.get.mockRejectedValue(new Error('boom'))
    const m = setup()
    await m.loadEmbeddingConfig()
    expect(m.embeddingForm.provider).toBe('stub')
    expect(console.error).toHaveBeenCalled()
  })
})

describe('useEmbeddingConfig: 本地模型检测', () => {
  it('detectLocalEmbeddingModels 成功填充列表', async () => {
    embeddingApi.detect.mockResolvedValue({ success: true, data: { models: ['bge-m3', 'nomic-embed'], available: true } })
    const m = setup()
    await m.detectLocalEmbeddingModels()
    expect(m.localEmbeddingModels.value).toEqual(['bge-m3', 'nomic-embed'])
    expect(ui.warnings).toEqual([])
  })

  it('detectLocalEmbeddingModels 空列表:可用提示无模型,不可用提示服务关闭', async () => {
    const m = setup()
    embeddingApi.detect.mockResolvedValue({ success: true, data: { models: [], available: true } })
    await m.detectLocalEmbeddingModels()
    expect(ui.warnings).toEqual(['settings.embeddingNoLocalModels'])

    embeddingApi.detect.mockResolvedValue({ success: true, data: { models: [], available: false } })
    await m.detectLocalEmbeddingModels()
    expect(ui.warnings).toEqual(['settings.embeddingNoLocalModels', 'settings.embeddingOllamaDown'])
  })

  it('detectLocalEmbeddingModels 异常只记日志', async () => {
    embeddingApi.detect.mockRejectedValue(new Error('boom'))
    const m = setup()
    await m.detectLocalEmbeddingModels()
    expect(m.localEmbeddingModels.value).toEqual([])
    expect(console.error).toHaveBeenCalled()
  })
})

describe('useEmbeddingConfig: 保存配置', () => {
  it('saveEmbeddingConfig stub:只写 provider,其余字段不下发', async () => {
    embeddingApi.set.mockResolvedValue({ success: true })
    const m = setup()
    m.embeddingForm.provider = 'stub'
    m.embeddingForm.baseUrl = 'http://should-not-be-sent'
    m.embeddingForm.apiKey = 'should-not-be-sent'
    m.embeddingForm.model = 'should-not-be-sent'
    await m.saveEmbeddingConfig()
    expect(embeddingApi.set).toHaveBeenCalledWith({ provider: 'stub' })
    expect(m.embeddingForm.apiKey).toBe('')
    expect(m.embeddingRealVectors.value).toBe(false)
  })

  it('saveEmbeddingConfig 非 stub:下发自填字段,成功后更新状态并清空 apiKey', async () => {
    embeddingApi.set.mockResolvedValue({ success: true, data: { config: { apiKeyConfigured: true } } })
    const m = setup()
    m.embeddingForm.provider = 'ollama'
    m.embeddingForm.baseUrl = 'http://127.0.0.1:11434'
    m.embeddingForm.apiKey = 'sk-test'
    m.embeddingForm.model = 'bge-m3'
    await m.saveEmbeddingConfig()
    expect(embeddingApi.set).toHaveBeenCalledWith({ provider: 'ollama', baseUrl: 'http://127.0.0.1:11434', apiKey: 'sk-test', model: 'bge-m3' })
    expect(m.embeddingRealVectors.value).toBe(true)
    expect(m.embeddingApiKeyConfigured.value).toBe(true)
    expect(m.embeddingForm.apiKey).toBe('')
    expect(ui.success).toEqual(['settings.embeddingSaved'])
  })

  it('saveEmbeddingConfig 失败:不更新状态不提示成功', async () => {
    embeddingApi.set.mockResolvedValue({ success: false })
    const m = setup()
    m.embeddingForm.provider = 'ollama'
    await m.saveEmbeddingConfig()
    expect(m.embeddingRealVectors.value).toBe(false)
    expect(ui.success).toEqual([])
  })

  it('saveEmbeddingConfig 异常只记日志', async () => {
    embeddingApi.set.mockRejectedValue(new Error('boom'))
    const m = setup()
    await m.saveEmbeddingConfig()
    expect(console.error).toHaveBeenCalled()
    expect(ui.success).toEqual([])
  })
})

describe('useEmbeddingConfig: 清除密钥', () => {
  it('clearEmbeddingApiKey 确认门取消:不写盘', async () => {
    ui.confirmMode = 'cancel'
    const m = setup()
    await m.clearEmbeddingApiKey()
    expect(embeddingApi.set).not.toHaveBeenCalled()
  })

  it('clearEmbeddingApiKey 成功:下发空密钥,清状态并提示', async () => {
    embeddingApi.set.mockResolvedValue({ success: true })
    const m = setup()
    m.embeddingForm.provider = 'openai'
    m.embeddingForm.baseUrl = 'https://api.example.com'
    m.embeddingForm.model = 'text-embedding-3'
    m.embeddingApiKeyConfigured.value = true
    await m.clearEmbeddingApiKey()
    expect(embeddingApi.set).toHaveBeenCalledWith({ provider: 'openai', apiKey: '', baseUrl: 'https://api.example.com', model: 'text-embedding-3' })
    expect(m.embeddingApiKeyConfigured.value).toBe(false)
    expect(m.embeddingForm.apiKey).toBe('')
    expect(ui.success).toEqual(['settings.embeddingKeyCleared'])
  })
})

describe('useEmbeddingConfig: 连通探针', () => {
  it('testEmbeddingBackend 成功:记录探针结果', async () => {
    embeddingApi.test.mockResolvedValue({ success: true, data: { ok: true, dimension: 1024 } })
    const m = setup()
    await m.testEmbeddingBackend()
    expect(embeddingApi.test).toHaveBeenCalledWith({ provider: 'stub', baseUrl: undefined, apiKey: undefined, modelName: undefined })
    expect(m.embeddingProbe.value).toEqual({ ok: true, dimension: 1024 })
  })

  it('testEmbeddingBackend 失败:探针记录失败原因', async () => {
    embeddingApi.test.mockResolvedValue({ success: false, error: 'connect refused' })
    const m = setup()
    await m.testEmbeddingBackend()
    expect(m.embeddingProbe.value).toEqual({ ok: false, error: 'connect refused' })
  })

  it('testEmbeddingBackend 异常:探针记录字符串化异常', async () => {
    embeddingApi.test.mockRejectedValue(new Error('boom'))
    const m = setup()
    await m.testEmbeddingBackend()
    expect(m.embeddingProbe.value).toEqual({ ok: false, error: 'Error: boom' })
  })
})

describe('useEmbeddingConfig: 探针文案', () => {
  it('embeddingProbeTitle:空/失败/成功三态', () => {
    const m = setup()
    expect(m.embeddingProbeTitle.value).toBe('')
    m.embeddingProbe.value = { ok: false, error: 'x' }
    expect(m.embeddingProbeTitle.value).toBe('settings.embeddingTestFail: x')
    m.embeddingProbe.value = { ok: true }
    expect(m.embeddingProbeTitle.value).toBe('settings.embeddingTestOk')
  })

  it('embeddingProbeDetail:维度、耗时与语义检查拼接', () => {
    const m = setup()
    expect(m.embeddingProbeDetail.value).toBe('')
    m.embeddingProbe.value = { ok: true, dimension: 1024, latencyMs: 42 }
    // 【inc-427】维度/计数文案已迁语言包; 本文件 t 为恒等替身, 断言锁键名与拼接结构
    expect(m.embeddingProbeDetail.value).toBe('settings.embeddingDimension · 42ms')
    m.embeddingProbe.value = {
      ok: true,
      semanticCheck: { meaningful: true, similar: 0.9, unrelated: 0.1 },
    }
    expect(m.embeddingProbeDetail.value).toBe('settings.embeddingSemanticOk · settings.embeddingSemanticCounts')
  })
})