/**
 * New World - useModelSelection 单测(自 Chat.vue 抽出)
 *
 * 模型选择簇此前只有全视图级覆盖, 本文件补 composable 直接单测:
 * provider/model 读写绑定会话与全局回退 / 模型列表派生 / 上下文预算同步
 * (声明窗口边界、ollama 与非 ollama 回退、切换重算) / 可用性自动重置
 * (默认模型、首个模型、空列表、在列不重置) / provider 切换默认选择与无模型提示 /
 * getModelName 派生。chatStore 用 reactive 替身(setCurrentModel 同步会话与全局)
 * 触发 watch; models/orb 用 vi.fn 桩; console.log 静默。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { reactive, nextTick } from 'vue'

const holder = vi.hoisted(() => ({
  chat: null as any,
  models: null as any,
  orb: null as any,
}))

const ui = vi.hoisted(() => ({ warnings: [] as string[] }))

vi.mock('element-plus/es/components/message/index', () => ({
  ElMessage: { warning: (m: string) => { ui.warnings.push(String(m)) } },
}))

vi.mock('@/stores/chat', () => ({ useChatStore: () => holder.chat }))
vi.mock('@/stores/models', () => ({ useModelsStore: () => holder.models }))
vi.mock('@/stores/orb', () => ({ useOrbStore: () => holder.orb }))

import { useModelSelection } from '../../src/composables/useModelSelection'

const flush = async () => {
  await nextTick()
  await new Promise((r) => setTimeout(r, 0))
}

interface ChatSeed {
  currentConversation?: any
  lastProviderId?: string | null
  lastModelId?: string | null
}

function setupChat(seed: ChatSeed = {}) {
  const conv = seed.currentConversation ?? null
  const chat = reactive({
    currentConversation: conv,
    currentConversationId: conv ? conv.id : null,
    lastProviderId: seed.lastProviderId ?? null,
    lastModelId: seed.lastModelId ?? null,
    setCurrentModel: vi.fn(async (providerId: string, modelId: string) => {
      chat.lastProviderId = providerId
      chat.lastModelId = modelId
      if (chat.currentConversation) {
        chat.currentConversation.providerId = providerId
        chat.currentConversation.modelId = modelId
      }
      return true
    }),
    get currentProviderId() {
      return chat.currentConversation?.providerId || chat.lastProviderId
    },
  })
  holder.chat = chat
  return chat
}

function setupModels(byId: Record<string, any> = {}, enabledProviders: any[] = []) {
  holder.models = {
    enabledProviders,
    getProviderById: vi.fn((id: string) => byId[id]),
  }
  return holder.models
}

function setupOrb() {
  holder.orb = { setContextLimit: vi.fn() }
  return holder.orb
}

let logSpy: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  ui.warnings = []
  logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
})

afterEach(() => {
  logSpy.mockRestore()
})

describe('useModelSelection: provider/model 读写绑定', () => {
  it('currentProviderId 会话优先, 无会话回退全局', () => {
    setupChat({ currentConversation: { id: 'c1', providerId: 'p1', modelId: 'm1' }, lastProviderId: 'gp' })
    setupModels()
    setupOrb()
    const m = useModelSelection()
    expect(m.currentProviderId.value).toBe('p1')
    holder.chat.currentConversation = null
    expect(m.currentProviderId.value).toBe('gp')
  })

  it('currentProviderId 写入: 有会话走 setCurrentModel, 无会话写全局', () => {
    const chat = setupChat({ currentConversation: { id: 'c1', providerId: 'p1', modelId: 'm1' } })
    setupModels()
    setupOrb()
    const m = useModelSelection()
    m.currentProviderId.value = 'p2'
    expect(chat.setCurrentModel).toHaveBeenCalledWith('p2', '')
    holder.chat.currentConversation = null
    holder.chat.currentConversationId = null
    m.currentProviderId.value = 'p3'
    expect(chat.lastProviderId).toBe('p3')
    expect(chat.setCurrentModel).toHaveBeenCalledTimes(1)
  })

  it('currentModelId 会话优先, 无会话回退全局', () => {
    setupChat({ currentConversation: { id: 'c1', providerId: 'p1', modelId: 'm1' }, lastModelId: 'gm' })
    setupModels()
    setupOrb()
    const m = useModelSelection()
    expect(m.currentModelId.value).toBe('m1')
    holder.chat.currentConversation = null
    expect(m.currentModelId.value).toBe('gm')
  })

  it('currentModelId 写入: 有会话走 setCurrentModel, 无会话写全局', () => {
    const chat = setupChat({ currentConversation: { id: 'c1', providerId: 'p1', modelId: 'm1' } })
    setupModels()
    setupOrb()
    const m = useModelSelection()
    m.currentModelId.value = 'm2'
    expect(chat.setCurrentModel).toHaveBeenCalledWith('p1', 'm2')
    holder.chat.currentConversation = null
    holder.chat.currentConversationId = null
    m.currentModelId.value = 'm3'
    expect(chat.lastModelId).toBe('m3')
  })
})

describe('useModelSelection: 派生状态', () => {
  it('currentModels 取当前 provider 的模型, 无 provider 为空', () => {
    setupChat({ currentConversation: { id: 'c1', providerId: 'p1', modelId: 'm1' } })
    setupModels({ p1: { id: 'p1', models: [{ id: 'm1' }, { id: 'm2' }] } })
    setupOrb()
    const m = useModelSelection()
    expect(m.currentModels.value).toEqual([{ id: 'm1' }, { id: 'm2' }])
    holder.chat.currentConversation = null
    holder.chat.lastProviderId = null
    expect(m.currentModels.value).toEqual([])
  })

  it('canSelectModel 随 providerId 有无', () => {
    setupChat({ currentConversation: { id: 'c1', providerId: 'p1', modelId: 'm1' } })
    setupModels()
    setupOrb()
    const m = useModelSelection()
    expect(m.canSelectModel.value).toBe(true)
    holder.chat.currentConversation = null
    holder.chat.lastProviderId = null
    expect(m.canSelectModel.value).toBe(false)
  })

  it('enabledProviders 透传 modelsStore', () => {
    setupChat()
    setupModels({}, [{ id: 'p1' }])
    setupOrb()
    const m = useModelSelection()
    expect(m.enabledProviders.value).toEqual([{ id: 'p1' }])
  })
})

describe('useModelSelection: 上下文预算同步', () => {
  it('声明窗口不小于 2048 时用声明值(含 2048 边界)', () => {
    setupChat({ currentConversation: { id: 'c1', providerId: 'p1', modelId: 'm1' } })
    setupModels({ p1: { id: 'p1', type: 'openai', models: [{ id: 'm1', contextWindow: 200000 }] } })
    const orb = setupOrb()
    useModelSelection()
    expect(orb.setContextLimit).toHaveBeenCalledWith(200000)

    setupChat({ currentConversation: { id: 'c1', providerId: 'p1', modelId: 'm1' } })
    setupModels({ p1: { id: 'p1', type: 'openai', models: [{ id: 'm1', contextWindow: 2048 }] } })
    const orb2 = setupOrb()
    useModelSelection()
    expect(orb2.setContextLimit).toHaveBeenCalledWith(2048)
  })

  it('声明窗口小于 2048 时 ollama 回退 8192', () => {
    setupChat({ currentConversation: { id: 'c1', providerId: 'p1', modelId: 'm1' } })
    setupModels({ p1: { id: 'p1', type: 'ollama', models: [{ id: 'm1', contextWindow: 1024 }] } })
    const orb = setupOrb()
    useModelSelection()
    expect(orb.setContextLimit).toHaveBeenCalledWith(8192)
  })

  it('声明窗口缺失或非法时非 ollama 回退 128000', () => {
    setupChat({ currentConversation: { id: 'c1', providerId: 'p1', modelId: 'm1' } })
    setupModels({ p1: { id: 'p1', type: 'openai', models: [{ id: 'm1' }] } })
    const orb = setupOrb()
    useModelSelection()
    expect(orb.setContextLimit).toHaveBeenCalledWith(128000)

    setupChat({ currentConversation: { id: 'c1', providerId: 'p1', modelId: 'm1' } })
    setupModels({ p1: { id: 'p1', type: 'openai', models: [{ id: 'm1', contextWindow: 'abc' }] } })
    const orb2 = setupOrb()
    useModelSelection()
    expect(orb2.setContextLimit).toHaveBeenCalledWith(128000)
  })

  it('切换所选模型后预算重算', async () => {
    setupChat({ currentConversation: { id: 'c1', providerId: 'p1', modelId: 'm1' } })
    setupModels({
      p1: {
        id: 'p1',
        type: 'openai',
        models: [{ id: 'm1', contextWindow: 100000 }, { id: 'm2', contextWindow: 50000 }],
      },
    })
    const orb = setupOrb()
    useModelSelection()
    expect(orb.setContextLimit).toHaveBeenLastCalledWith(100000)
    holder.chat.currentConversation.modelId = 'm2'
    await flush()
    expect(orb.setContextLimit).toHaveBeenLastCalledWith(50000)
  })
})

describe('useModelSelection: 可用性自动重置', () => {
  it('会话路径: 切换 provider 后原模型不在新列表则重置为默认模型并提示', async () => {
    setupChat({ currentConversation: { id: 'c1', providerId: 'p1', modelId: 'm1' } })
    setupModels({
      p1: { id: 'p1', models: [{ id: 'm1' }], defaultModel: 'm1' },
      p2: { id: 'p2', models: [{ id: 'mx' }, { id: 'my' }], defaultModel: 'my' },
    })
    setupOrb()
    const m = useModelSelection()
    holder.chat.currentConversation.providerId = 'p2'
    await flush()
    expect(m.currentModelId.value).toBe('my')
    expect(holder.chat.currentConversation.modelId).toBe('my')
    expect(ui.warnings).toContain('当前选择的模型不再可用，已自动重置')
  })

  it('无会话路径: 重置写入全局 lastModelId', async () => {
    setupChat({ lastProviderId: 'p1', lastModelId: 'm1' })
    setupModels({
      p1: { id: 'p1', models: [{ id: 'm1' }], defaultModel: 'm1' },
      p2: { id: 'p2', models: [{ id: 'mx' }, { id: 'my' }], defaultModel: 'my' },
    })
    setupOrb()
    const m = useModelSelection()
    holder.chat.lastProviderId = 'p2'
    await flush()
    expect(holder.chat.lastModelId).toBe('my')
    expect(m.currentModelId.value).toBe('my')
    expect(ui.warnings).toContain('当前选择的模型不再可用，已自动重置')
  })

  it('默认模型不在列表时回退第一个模型', async () => {
    setupChat({ lastProviderId: 'p1', lastModelId: 'old' })
    setupModels({
      p1: { id: 'p1', models: [{ id: 'a' }], defaultModel: 'old' },
      p2: { id: 'p2', models: [{ id: 'mx' }, { id: 'my' }], defaultModel: 'missing' },
    })
    setupOrb()
    const m = useModelSelection()
    holder.chat.lastProviderId = 'p2'
    await flush()
    expect(m.currentModelId.value).toBe('mx')
    expect(ui.warnings).toHaveLength(1)
  })

  it('模型列表为空时提示重置(setter 忽略 null, 选择保持原值)', async () => {
    setupChat({ lastProviderId: 'p1', lastModelId: 'm1' })
    setupModels({
      p1: { id: 'p1', models: [{ id: 'm1' }], defaultModel: 'm1' },
      p2: { id: 'p2', models: [], defaultModel: '' },
    })
    setupOrb()
    const m = useModelSelection()
    holder.chat.lastProviderId = 'p2'
    await flush()
    expect(ui.warnings).toContain('当前选择的模型不再可用，已自动重置')
    expect(m.currentModels.value).toEqual([])
    // currentModelId 的 setter 对 null 是 no-op(两个分支都要求 val 为真),
    // 因此空列表分支的重置为 null 不会真正清空选择 - 抽取前既有行为, 原样保留。
    expect(m.currentModelId.value).toBe('m1')
  })

  it('模型仍在列表时不重置不提示', async () => {
    setupChat({ lastProviderId: 'p1', lastModelId: 'm1' })
    setupModels({
      p1: { id: 'p1', models: [{ id: 'm1' }], defaultModel: 'm1' },
      p2: { id: 'p2', models: [{ id: 'm1' }, { id: 'my' }], defaultModel: 'my' },
    })
    setupOrb()
    const m = useModelSelection()
    holder.chat.lastProviderId = 'p2'
    await flush()
    expect(m.currentModelId.value).toBe('m1')
    expect(ui.warnings).toHaveLength(0)
  })
})

describe('useModelSelection: provider 切换', () => {
  it('有默认模型时自动选择默认模型', () => {
    const chat = setupChat({ currentConversation: { id: 'c1', providerId: 'p1', modelId: 'm1' } })
    setupModels({ p1: { id: 'p1', models: [{ id: 'm1' }, { id: 'm2' }], defaultModel: 'm2' } })
    setupOrb()
    const m = useModelSelection()
    m.handleProviderChange()
    expect(chat.setCurrentModel).toHaveBeenCalledWith('p1', 'm2')
  })

  it('无默认模型时选择第一个模型', () => {
    const chat = setupChat({ currentConversation: { id: 'c1', providerId: 'p1', modelId: 'm1' } })
    setupModels({ p1: { id: 'p1', models: [{ id: 'm1' }, { id: 'm2' }] } })
    setupOrb()
    const m = useModelSelection()
    m.handleProviderChange()
    expect(chat.setCurrentModel).toHaveBeenCalledWith('p1', 'm1')
  })

  it('provider 无模型时提示且不改选择', () => {
    const chat = setupChat({ currentConversation: { id: 'c1', providerId: 'p1', modelId: 'm1' } })
    setupModels({ p1: { id: 'p1', name: 'P1', models: [] } })
    setupOrb()
    const m = useModelSelection()
    m.handleProviderChange()
    expect(ui.warnings).toEqual(['P1 暂无可用模型，请先配置模型'])
    expect(chat.setCurrentModel).not.toHaveBeenCalled()
  })

  it('无 providerId 时仅尝试清空, 不提示不选择', () => {
    const chat = setupChat()
    setupModels()
    setupOrb()
    const m = useModelSelection()
    m.handleProviderChange()
    expect(chat.setCurrentModel).not.toHaveBeenCalled()
    expect(ui.warnings).toHaveLength(0)
  })
})

describe('useModelSelection: getModelName', () => {
  it('缺 providerId 或 modelId 返回未知模型', () => {
    setupChat()
    setupModels()
    setupOrb()
    const m = useModelSelection()
    expect(m.getModelName()).toBe('未知模型')
    expect(m.getModelName('p1')).toBe('未知模型')
    expect(m.getModelName(undefined, 'm1')).toBe('未知模型')
  })

  it('provider 不存在时返回 modelId', () => {
    setupChat()
    setupModels({})
    setupOrb()
    const m = useModelSelection()
    expect(m.getModelName('p1', 'm1')).toBe('m1')
  })

  it('找到模型返回名称, 未找到返回 modelId', () => {
    setupChat()
    setupModels({ p1: { id: 'p1', models: [{ id: 'm1', name: 'GPT-4o' }] } })
    setupOrb()
    const m = useModelSelection()
    expect(m.getModelName('p1', 'm1')).toBe('GPT-4o')
    expect(m.getModelName('p1', 'm2')).toBe('m2')
  })
})