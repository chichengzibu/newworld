/**
 * New World — 记忆联动接线验证：「有功能但没被用」回归守卫
 * ═══════════════════════════════════════════════════════════════
 * 【本测试存在的理由】
 * 项目多次出现「能力写好了但没接进消费链」：dispatchToAgent 曾零生产调用、
 * ChatManager 曾硬关关键词路导致记忆召回恒空。单测只验组件本身能跑，
 * 不验数据在真实路径上流到了模型。
 *
 * 本文件锁死记忆链路的两段：
 *   ① ChatManager.dispatchToAgent → think({ memoryContext }) 带上了召回内容
 *   ② LlmAgentBrain.run → system prompt 真的包含那段 memoryContext
 * 任一段断开（召回结果没往下传 / brain 没拼进 prompt），本测试必须红。
 *
 * 【不联网】agent 用本地 fake，LLM 用 mock。
 */
import { describe, it, expect, vi, afterEach } from 'vitest'

vi.mock('electron', () => ({
  app: {
    getPath: vi.fn((key: string) => `/tmp/newworld-memreach-${key}`),
    getAppPath: () => '/tmp',
    getVersion: () => '0.0.0',
    getName: () => 'newworld',
    on: vi.fn(), off: vi.fn(),
  },
  ipcMain: { handle: vi.fn(), on: vi.fn(), removeHandler: vi.fn() },
  BrowserWindow: { getAllWindows: () => [] },
  dialog: { showMessageBox: () => {}, showOpenDialog: () => {} },
  shell: { openExternal: () => {}, openPath: () => {} },
  safeStorage: { isEncryptionAvailable: () => false, encryptString: (s: string) => s, decryptString: (b: Buffer) => b.toString() },
}))
vi.mock('electron-log', () => ({
  default: {
    info: () => {}, warn: () => {}, error: () => {}, debug: () => {},
    transports: { file: { resolvePathFn: () => {}, maxSize: 0, format: '' }, console: { level: 'info' } },
  },
}))

const MEMORY_PROBE = 'MEM-REACH-PROBE 用户要求所有回复都用中文'
vi.mock('../../electron/hermes/HermesAdapter', () => ({
  RECALL_CHAT_MIN_SCORE: 0.1,
  HermesAdapter: {
    getInstance: () => ({
      recall: async () => [{ id: 'm1', content: MEMORY_PROBE, score: 80, createdAt: Date.now() }],
      store: async () => {},
    }),
  },
}))
vi.mock('../../electron/models/ModelManager', () => ({
  ModelManager: {
    getInstance: () => ({
      getAllProviders: () => [{ id: 'mock-prov', name: 'Mock', type: 'openai', enabled: true, apiKey: 'k' }],
      getProvider: () => ({ id: 'mock-prov', name: 'Mock', type: 'openai', baseUrl: 'http://localhost:18789' }),
      getActiveModel: () => ({ id: 'mock-model' }),
      listModels: () => [], getEnabledProviders: () => [],
    }),
  },
}))
vi.mock('../../electron/learning/SelfLearner', () => ({
  SelfLearner: { getInstance: () => ({ checkAndTrigger: async () => null, getPendingProposal: () => null, saveSkillFromProposal: () => true, observeExecution: () => {} }) },
}))
vi.mock('../../electron/learning/SkillEffectivenessTracker', () => ({
  SkillEffectivenessTracker: { getInstance: () => ({ record: () => {} }) },
}))
vi.mock('../../electron/insight/CostTracker', () => ({
  CostTracker: { getInstance: () => ({ recordUsage: () => {} }) },
}))

import { ChatManager } from '../../electron/chat/ChatManager'
import { LlmClient } from '../../electron/llm/LlmClient'

describe('记忆联动：召回结果必须流到模型', () => {
  afterEach(() => { ChatManager.destroy() })

  it('① ChatManager.dispatchToAgent 把召回的记忆放进 think 的 memoryContext', async () => {
    let capturedCtx: any = null
    const fakeAgent = {
      think: vi.fn(async (ctx: any) => {
        capturedCtx = ctx
        return { payload: { text: 'ok', totalTokens: 1, iterations: 1 } }
      }),
    }
    const cm = ChatManager.getInstance() as any
    const conv = cm.createConversation({ title: 'mem-reach' })
    cm.registerAgent(fakeAgent)

    await cm.dispatchToAgent(conv.id, '你好', 'ui')

    expect(capturedCtx).not.toBeNull()
    expect(typeof capturedCtx.memoryContext).toBe('string')
    expect(capturedCtx.memoryContext).toContain(MEMORY_PROBE)
  })

  it('② LlmAgentBrain.run 把 memoryContext 拼进 system prompt（模型真的看得到）', async () => {
    let systemPrompt = ''
    const origStream = LlmClient.prototype.streamChat
    LlmClient.prototype.streamChat = (async function* (req: any) {
      systemPrompt = String(req.messages?.[0]?.content ?? '')
      yield { type: 'content', delta: 'ok', accumulated: 'ok' }
      yield { type: 'done' }
    }) as never

    try {
      const { LlmAgentBrain } = await import('../../electron/agent/LlmAgentBrain')
      await LlmAgentBrain.getInstance().run('你好', {
        memoryContext: `- ${MEMORY_PROBE}`,
        maxIterations: 1,
      })
      expect(systemPrompt).toContain('相关记忆')
      expect(systemPrompt).toContain(MEMORY_PROBE)
    } finally {
      LlmClient.prototype.streamChat = origStream
    }
  })
})
