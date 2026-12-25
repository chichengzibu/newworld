import { describe, it, expect, beforeEach, vi } from 'vitest'

/**
 * 【inc-473】对话页停止/错误语义与重试入口 —— store 层验证。
 *
 * 对照原型(.tmp-build-logs/ui-prototype-2026-12-25/modules.js 的
 * renderChat/runAssistant/streamSegs/finish)补齐的三块语义:
 *  ① 停止语义: 用户点停止后, 主进程对被中止流的终态广播(旧管道 error /
 *     agent 管道 sent)不得覆写本地 stopped; 迟到的流式分块不得复活消息。
 *  ② 错误语义: 失败消息写入会话状态(切会话再切回仍可见), 不与停止混;
 *     用户停止导致的收口失败不标错误、不弹错误提示。
 *  ③ 重试入口: retryFailedMessage 摘除错误消息并以原用户消息就地重发。
 *
 * mock 基建与 tests/unit/stores/chat.test.ts 同源(electronAPI 全形状桩)。
 */

// ElMessage 在 jsdom 下无样式挂载点; store 走深路径导入, 根与深路径都 mock 到同一组 spy
const messageMock = vi.hoisted(() => ({
  error: vi.fn(),
  warning: vi.fn(),
  success: vi.fn(),
  info: vi.fn(),
}))
vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: messageMock }))
vi.mock('element-plus', () => ({ ElMessage: messageMock }))

import { setActivePinia, createPinia } from 'pinia'

const { api } = vi.hoisted(() => {
  const api: any = {}
  api.chat = {
    conversations: vi.fn(),
    getConversation: vi.fn(),
    createConversation: vi.fn(),
    updateConversation: vi.fn(),
    deleteConversation: vi.fn(),
    archiveConversation: vi.fn(),
    pinConversation: vi.fn(),
    searchConversations: vi.fn(),
    sendMessage: vi.fn(),
    sendScreenshotMessage: vi.fn(),
    stopGeneration: vi.fn(),
    continueGeneration: vi.fn(),
    listRecoverableRuns: vi.fn(),
    abandonRecoverableRun: vi.fn(),
    checkpointsList: vi.fn(() => ({ success: true, data: [] })),
    getSettings: vi.fn(),
    updateSettings: vi.fn(),
    getLastModel: vi.fn(),
    onMessage: vi.fn(() => () => {}),
    onConversationUpdate: vi.fn(() => () => {}),
    onStreamUpdate: vi.fn(() => () => {}),
    onUsage: vi.fn(() => () => {}),
    confirmTaskPlan: vi.fn(),
    onTaskPlan: vi.fn(() => () => {}),
    onTaskStep: vi.fn(() => () => {}),
    onAgentEvent: vi.fn(() => () => {}),
    onToolConfirm: vi.fn(() => () => {}),
    confirmToolRequest: vi.fn(),
  }
  api.shortcut = {
    onNewConversation: vi.fn(() => () => {}),
  }
  ;(globalThis as any).window = (globalThis as any).window || {}
  ;(globalThis as any).window.electronAPI = api
  return { api }
})

import { useChatStore, type Conversation, type ChatMessage } from '../../../src/stores/chat'
import { useModelRouterStore } from '../../../src/stores/modelRouter'

const now = 1700000000000

const makeConv = (overrides: Partial<Conversation> = {}): Conversation => ({
  id: 'conv-1',
  title: '测试会话',
  messages: [],
  createdAt: now,
  updatedAt: now,
  status: 'active',
  pinned: false,
  ...overrides,
})

const assistant = (over: Partial<ChatMessage>): ChatMessage => ({
  id: 'a1',
  role: 'assistant',
  content: '',
  timestamp: now,
  status: 'streaming',
  ...over,
})

describe('useChatStore — inc-473 停止/错误语义与重试', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.clearAllMocks()
    // 手动模型模式: 关闭故障转移, 让失败收口走单attempt路径(语义可判定)
    useModelRouterStore().isAutoMode = false
    api.chat.onMessage.mockImplementation(() => () => {})
    api.chat.onStreamUpdate.mockImplementation(() => () => {})
  })

  /**
   * 抓取 initialize 注册的 onMessage / onStreamUpdate 回调。
   * initialize 内的 fetchConversations 是异步的(mock 返回 undefined 时会以
   * 空数组落盘 conversations), 必须等它落定后再由测试种入会话数据, 否则被覆盖。
   */
  async function captureCallbacks(store: ReturnType<typeof useChatStore>) {
    let onMessageCb: any = null
    let onStreamCb: any = null
    api.chat.onMessage.mockImplementation((cb: any) => { onMessageCb = cb; return () => {} })
    api.chat.onStreamUpdate.mockImplementation((cb: any) => { onStreamCb = cb; return () => {} })
    store.initialize()
    await new Promise(resolve => setTimeout(resolve, 0))
    return {
      emitMessage: (conversationId: string, message: ChatMessage) => onMessageCb({ conversationId, message }),
      emitStream: (data: { conversationId: string; messageId: string; delta: string; type: 'content' | 'thinking' }) => onStreamCb(data),
    }
  }

  it('stopGeneration 收口最后一条 streaming 助手消息并登记停止标记', async () => {
    const store = useChatStore()
    store.conversations = [{
      ...makeConv(),
      messages: [
        { id: 'u1', role: 'user', content: 'hi', timestamp: now, status: 'sent' },
        assistant({ id: 'a1', content: 'partial...' }),
      ],
    }]
    store.currentConversationId = 'conv-1'
    api.chat.stopGeneration.mockResolvedValue({ success: true })

    await store.stopGeneration()

    expect(store.conversations[0].messages[1].status).toBe('stopped')
    expect(store.isGenerating).toBe(false)
    expect(store.sending).toBe(false)
  })

  it('旧管道 error 终态广播被停止标记改写为 stopped: 内容保留、error 字段清除', async () => {
    const store = useChatStore()
    const { emitMessage } = await captureCallbacks(store)
    store.conversations = [{
      ...makeConv(),
      messages: [
        { id: 'u1', role: 'user', content: 'hi', timestamp: now, status: 'sent' },
        assistant({ id: 'a1', content: 'partial...' }),
      ],
    }]
    store.currentConversationId = 'conv-1'
    api.chat.stopGeneration.mockResolvedValue({ success: true })
    await store.stopGeneration()

    // 旧管道: AbortError 也按 error 落盘广播(handleStreamError) —— 不得覆写 stopped
    emitMessage('conv-1', assistant({
      id: 'a1',
      content: 'partial...',
      status: 'error',
      error: '用户停止了生成或请求超时',
    }))

    const m = store.conversations[0].messages[1]
    expect(m.status).toBe('stopped')
    expect(m.error).toBeUndefined()
    expect(m.content).toBe('partial...')
  })

  it('agent 管道 sent 终态广播被停止标记改写为 stopped(部分内容保留)', async () => {
    const store = useChatStore()
    const { emitMessage } = await captureCallbacks(store)
    store.conversations = [{
      ...makeConv(),
      messages: [
        { id: 'u1', role: 'user', content: 'hi', timestamp: now, status: 'sent' },
        assistant({ id: 'a1', content: 'partial...' }),
      ],
    }]
    store.currentConversationId = 'conv-1'
    api.chat.stopGeneration.mockResolvedValue({ success: true })
    await store.stopGeneration()

    // agent 管道: abort 后 think() 以部分内容正常 resolve, 终态广播是 sent
    emitMessage('conv-1', assistant({ id: 'a1', content: 'partial...', status: 'sent' }))

    const m = store.conversations[0].messages[1]
    expect(m.status).toBe('stopped')
    expect(m.content).toBe('partial...')
  })

  it('停止标记登记在临时消息上时, 真实消息接管后标记 ID 同步(终态广播仍命中)', async () => {
    const store = useChatStore()
    const { emitMessage } = await captureCallbacks(store)
    store.conversations = [{
      ...makeConv(),
      messages: [
        { id: 'u1', role: 'user', content: 'hi', timestamp: now, status: 'sent' },
        // 临时占位(首条广播尚未到达, 用户已点停止)
        assistant({ id: 'msg_1_assistant', content: '' }),
      ],
    }]
    store.currentConversationId = 'conv-1'
    api.chat.stopGeneration.mockResolvedValue({ success: true })
    await store.stopGeneration()

    // 首条真实占位广播到达(role+content 匹配替换临时消息)
    emitMessage('conv-1', assistant({ id: 'assistant_agent_9', content: '', status: 'streaming' }))
    expect(store.conversations[0].messages[1].id).toBe('assistant_agent_9')

    // 终态广播(error)仍应命中改写
    emitMessage('conv-1', assistant({ id: 'assistant_agent_9', content: 'half', status: 'error', error: 'x' }))
    expect(store.conversations[0].messages[1].status).toBe('stopped')
    expect(store.conversations[0].messages[1].error).toBeUndefined()
  })

  it('迟到流式分块不复活 stopped 消息(状态与内容都冻结)', async () => {
    const store = useChatStore()
    const { emitMessage, emitStream } = await captureCallbacks(store)
    store.conversations = [{
      ...makeConv(),
      messages: [
        { id: 'u1', role: 'user', content: 'hi', timestamp: now, status: 'sent' },
        assistant({ id: 'a1', content: 'partial...' }),
      ],
    }]
    store.currentConversationId = 'conv-1'
    api.chat.stopGeneration.mockResolvedValue({ success: true })
    await store.stopGeneration()

    emitStream({ conversationId: 'conv-1', messageId: 'a1', delta: 'late chunk', type: 'content' })

    const m = store.conversations[0].messages[1]
    expect(m.status).toBe('stopped')
    expect(m.content).toBe('partial...')
    // 停止标记仍在: 终态广播照常被改写
    emitMessage('conv-1', assistant({ id: 'a1', content: 'partial...', status: 'error', error: '用户停止了生成或请求超时' }))
    expect(store.conversations[0].messages[1].status).toBe('stopped')
  })

  it('停止窗口内其他消息的真实错误广播不被改写(错误语义独立)', async () => {
    const store = useChatStore()
    const { emitMessage } = await captureCallbacks(store)
    store.conversations = [{
      ...makeConv(),
      messages: [
        { id: 'u1', role: 'user', content: 'hi', timestamp: now, status: 'sent' },
        assistant({ id: 'a1', content: 'partial...', status: 'stopped' }),
      ],
    }]
    store.currentConversationId = 'conv-1'
    api.chat.stopGeneration.mockResolvedValue({ success: true })
    await store.stopGeneration()

    // 另一条消息(非停止目标)的真实失败 —— 必须保持 error
    emitMessage('conv-1', assistant({ id: 'a2', content: '', status: 'error', error: '上游 529' }))

    const m = store.conversations[0].messages.find(x => x.id === 'a2')!
    expect(m.status).toBe('error')
    expect(m.error).toBe('上游 529')
  })

  it('用户停止导致的收口失败: 助手消息保持 stopped, 不弹错误提示', async () => {
    const store = useChatStore()
    store.conversations = [{ ...makeConv(), messages: [] }]
    store.currentConversationId = 'conv-1'

    let resolveSend: (v: unknown) => void = () => {}
    api.chat.sendMessage.mockImplementation(
      () => new Promise(resolve => { resolveSend = resolve }),
    )
    const sendPromise = store.sendMessage('hello')
    // 占位已在途(用户消息 + streaming 助手占位)
    expect(store.conversations[0].messages.length).toBe(2)

    api.chat.stopGeneration.mockResolvedValue({ success: true })
    await store.stopGeneration()
    expect(store.conversations[0].messages[1].status).toBe('stopped')

    // 旧管道中止后 sendMessage 以失败收口(用户停止文案)
    resolveSend({ success: false, error: 'Error: 用户停止了生成或请求超时' })
    await sendPromise

    const m = store.conversations[0].messages[1]
    expect(m.status).toBe('stopped')
    expect(m.error).toBeUndefined()
    expect(messageMock.error).not.toHaveBeenCalled()
  })

  it('失败消息写入会话状态, 切换会话再切回仍可见(错误卡数据源)', async () => {
    const store = useChatStore()
    api.chat.sendMessage.mockResolvedValue({ success: false, error: '上游模型返回 529 overloaded，本次回复未完成。' })
    store.conversations = [makeConv({ id: 'conv-1' }), makeConv({ id: 'conv-2' })]
    store.currentConversationId = 'conv-1'

    const ok = await store.sendMessage('hello')
    expect(ok).toBe(false)

    const failed = store.conversations.find(c => c.id === 'conv-1')!.messages
      .find(m => m.role === 'assistant')!
    expect(failed.status).toBe('error')
    expect(failed.error).toBe('上游模型返回 529 overloaded，本次回复未完成。')
    // 真实失败仍给错误提示(与停止收口的抑制相对)
    expect(messageMock.error).toHaveBeenCalled()

    // 切换会话再切回: 失败消息仍在会话状态里
    store.selectConversation('conv-2')
    store.selectConversation('conv-1')
    const again = store.conversations.find(c => c.id === 'conv-1')!.messages
    expect(again.some(m => m.role === 'assistant' && m.status === 'error')).toBe(true)
  })

  it('retryFailedMessage 摘除错误消息并以原用户消息就地重发(用户气泡不重复)', async () => {
    const store = useChatStore()
    api.chat.sendMessage.mockResolvedValue({ success: true, data: { status: 'sent' } })
    store.conversations = [{
      ...makeConv(),
      messages: [
        { id: 'u1', role: 'user', content: 'hello', timestamp: now, status: 'sent' },
        assistant({ id: 'a1', content: '', status: 'error', error: '上游 529' }),
      ],
    }]
    store.currentConversationId = 'conv-1'

    const ok = await store.retryFailedMessage('a1')
    expect(ok).toBe(true)

    const msgs = store.conversations[0].messages
    expect(msgs.length).toBe(2)
    expect(msgs[0].id).toBe('u1')
    expect(msgs[0].content).toBe('hello')
    expect(msgs[0].status).toBe('sending')
    expect(msgs[1].role).toBe('assistant')
    expect(msgs[1].status).toBe('streaming')
    expect(msgs.some(m => m.id === 'a1')).toBe(false)
    // provider/model 缺省回落 lastProviderId/lastModelId(初始为 null)
    expect(api.chat.sendMessage).toHaveBeenCalledWith('conv-1', 'hello', null, null)
  })

  it('retryFailedMessage 拒绝: 错误消息非末条或非错误态(历史记录不误删后续轮次)', async () => {
    const store = useChatStore()
    store.conversations = [{
      ...makeConv(),
      messages: [
        { id: 'u1', role: 'user', content: 'hello', timestamp: now, status: 'sent' },
        assistant({ id: 'a1', content: '', status: 'error', error: '上游 529' }),
        { id: 'u2', role: 'user', content: '继续', timestamp: now + 1, status: 'sent' },
        assistant({ id: 'a2', content: 'ok', timestamp: now + 2, status: 'sent' }),
      ],
    }]
    store.currentConversationId = 'conv-1'

    expect(await store.retryFailedMessage('a1')).toBe(false)
    // 非错误态同样拒绝
    expect(await store.retryFailedMessage('a2')).toBe(false)
    expect(await store.retryFailedMessage('missing')).toBe(false)
    expect(api.chat.sendMessage).not.toHaveBeenCalled()
    expect(store.conversations[0].messages.length).toBe(4)
  })

  it('新一轮发送清除旧停止标记, 后续真实失败不被抑制', async () => {
    const store = useChatStore()
    store.conversations = [{
      ...makeConv(),
      messages: [
        { id: 'u1', role: 'user', content: 'hi', timestamp: now, status: 'sent' },
        assistant({ id: 'a1', content: 'partial' }),
      ],
    }]
    store.currentConversationId = 'conv-1'
    api.chat.stopGeneration.mockResolvedValue({ success: true })

    // 先制造一次用户停止(登记标记)
    await store.stopGeneration()
    expect(store.conversations[0].messages[1].status).toBe('stopped')

    // 新一轮发送清除标记 → 本轮真实失败照常标 error + 弹提示(不被停止语义抑制)
    api.chat.sendMessage.mockResolvedValue({ success: false, error: '上游 529' })
    const ok = await store.sendMessage('second')
    expect(ok).toBe(false)
    const lastAssistant = [...store.conversations[0].messages].reverse().find(m => m.role === 'assistant')!
    expect(lastAssistant.status).toBe('error')
    expect(lastAssistant.error).toBe('上游 529')
    expect(messageMock.error).toHaveBeenCalled()
  })
})
