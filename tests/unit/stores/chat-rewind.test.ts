/**
 * 【inc-430】chat store 回退/分叉中介面契约。
 *
 * 钉死:
 *   - requestRewind 确认门(rewindConfirm 缺省 = 确认;false = 直接执行);
 *   - confirmPendingRewind 落 rewindTo 标记 + lastRewindInfo(折叠计数/撤销窗);
 *   - 锚点缺失拒回退(fail-closed,不写标记);
 *   - undoRewind 清标记;
 *   - forkFromCheckpoint 复制锚点(含)前消息 + forkInfo(含 iteration);
 *   - checkpointsByAnchor 分组过滤无锚摘要。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'

vi.mock('element-plus', () => ({
  ElMessage: {
    error: vi.fn(),
    warning: vi.fn(),
    success: vi.fn(),
    info: vi.fn(),
  },
}))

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
    listRecoverableRuns: vi.fn(() => ({ success: true, data: [] })),
    abandonRecoverableRun: vi.fn(),
    checkpointsList: vi.fn(() => ({ success: true, data: [] })),
    getSettings: vi.fn(),
    updateSettings: vi.fn(),
    getLastModel: vi.fn(),
    onMessage: vi.fn(() => () => {}),
    onConversationUpdate: vi.fn(() => () => {}),
    onStreamUpdate: vi.fn(() => () => {}),
    confirmTaskPlan: vi.fn(),
    onTaskPlan: vi.fn(() => () => {}),
    onTaskStep: vi.fn(() => () => {}),
    onAgentEvent: vi.fn(() => () => {}),
    onToolConfirm: vi.fn(() => () => {}),
    confirmToolRequest: vi.fn(),
  }
  api.models = { list: vi.fn(() => ({ success: true, data: [] })), get: vi.fn() }
  api.shortcut = { onNewConversation: vi.fn(() => () => {}) }
  ;(globalThis as any).window = (globalThis as any).window || {}
  ;(globalThis as any).window.electronAPI = api
  return { api }
})

import { useChatStore, type Conversation, type ChatMessage } from '../../../src/stores/chat'
import type { CheckpointSummary } from '../../../src/types/electron-api'

const now = 1700000000000

const msg = (id: string, role: 'user' | 'assistant', ts: number, content = id): ChatMessage => ({
  id,
  role,
  content,
  timestamp: ts,
  status: 'sent',
})

const cp: CheckpointSummary = {
  id: 'run1#1',
  runId: 'run1',
  conversationId: 'conv-1',
  ts: 2500,
  iteration: 1,
  pendingTools: ['file_write'],
  guardsSideEffect: true,
  status: 'finalized',
  anchorMessageId: 'm2',
}

function makeStoreWithConv(): ReturnType<typeof useChatStore> {
  const store = useChatStore()
  const conv: Conversation = {
    id: 'conv-1',
    title: '测试会话',
    providerId: 'p1',
    modelId: 'gpt-x',
    messages: [
      msg('m1', 'user', 1000),
      msg('m2', 'assistant', 2000),
      msg('m3', 'user', 3000),
      msg('m4', 'assistant', 4000),
    ],
    createdAt: now,
    updatedAt: now,
    status: 'active',
    pinned: false,
  }
  store.conversations = [conv]
  store.currentConversationId = 'conv-1'
  return store
}

describe('chat store 回退/分叉中介面(inc-430)', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.clearAllMocks()
    localStorage.clear()
    api.chat.updateConversation.mockImplementation((id: string, updates: any) => {
      const conv = { id, title: 't', messages: [], createdAt: now, updatedAt: now, status: 'active', pinned: false, ...updates }
      return { success: true, data: conv }
    })
  })

  it('checkpointsByAnchor: 按锚点分组,无锚摘要不进分组', () => {
    const store = useChatStore()
    store.checkpoints = [
      cp,
      { ...cp, id: 'run1#2', anchorMessageId: '' },
    ]
    const map = store.checkpointsByAnchor
    expect(map.get('m2')?.map((c) => c.id)).toEqual(['run1#1'])
    expect(map.has('')).toBe(false)
  })

  it('requestRewind: 确认缺省开启 → 只置 pendingRewind,不写标记', () => {
    const store = makeStoreWithConv()
    store.requestRewind(cp)
    expect(store.pendingRewind?.id).toBe('run1#1')
    expect(api.chat.updateConversation).not.toHaveBeenCalled()
  })

  it('confirmPendingRewind: 落 rewindTo 标记 + lastRewindInfo(折叠计数/默认撤销窗 10s)', async () => {
    const store = makeStoreWithConv()
    store.requestRewind(cp)
    await store.confirmPendingRewind()
    expect(store.pendingRewind).toBeNull()
    const call = api.chat.updateConversation.mock.calls[0]
    expect(call[0]).toBe('conv-1')
    expect(call[1].rewindTo.checkpointId).toBe('run1#1')
    expect(call[1].rewindTo.runId).toBe('run1')
    expect(call[1].rewindTo.anchorMessageId).toBe('m2')
    expect(typeof call[1].rewindTo.at).toBe('number')
    // 折叠计数 = 回退时刻锚点之后的消息数(m3/m4 = 2);撤销窗缺省 10s
    expect(store.lastRewindInfo?.foldedCount).toBe(2)
    expect(store.lastRewindInfo?.undoSeconds).toBe(10)
    expect(store.lastRewindInfo?.checkpointId).toBe('run1#1')
  })

  it('rewindConfirm=false: requestRewind 直接执行,不经确认门', async () => {
    const store = makeStoreWithConv()
    store.settings.rewindConfirm = false
    store.requestRewind(cp)
    await vi.waitFor(() => {
      expect(api.chat.updateConversation).toHaveBeenCalled()
    })
    expect(store.pendingRewind).toBeNull()
    expect(api.chat.updateConversation.mock.calls[0][1].rewindTo.anchorMessageId).toBe('m2')
  })

  it('锚点消息缺失: 拒回退(fail-closed),不写标记', async () => {
    const store = makeStoreWithConv()
    const orphan = { ...cp, anchorMessageId: 'gone' }
    store.settings.rewindConfirm = false
    store.requestRewind(orphan)
    await new Promise((r) => setTimeout(r, 0))
    expect(api.chat.updateConversation).not.toHaveBeenCalled()
    expect(store.lastRewindInfo).toBeNull()
  })

  it('无锚摘要: requestRewind 直接执行路径也拒绝(锚点为空)', async () => {
    const store = makeStoreWithConv()
    store.settings.rewindConfirm = false
    store.requestRewind({ ...cp, anchorMessageId: '' })
    await new Promise((r) => setTimeout(r, 0))
    expect(api.chat.updateConversation).not.toHaveBeenCalled()
  })

  it('undoRewind: 清标记(rewindTo = undefined)', async () => {
    const store = makeStoreWithConv()
    await store.rewindToCheckpoint(cp)
    api.chat.updateConversation.mockClear()
    const ok = await store.undoRewind()
    expect(ok).toBe(true)
    const call = api.chat.updateConversation.mock.calls[0]
    expect(call[0]).toBe('conv-1')
    expect(call[1].rewindTo).toBeUndefined()
    expect('rewindTo' in call[1]).toBe(true)
  })

  it('forkFromCheckpoint: 复制锚点(含)前消息 + forkInfo(含 iteration),原会话不动', async () => {
    const store = makeStoreWithConv()
    api.chat.createConversation.mockResolvedValue({
      success: true,
      data: { id: 'conv-2', title: 'x', messages: [], providerId: 'p1', modelId: 'gpt-x', createdAt: now, updatedAt: now, status: 'active', pinned: false },
    })
    api.chat.updateConversation.mockImplementation((id: string, updates: any) => ({
      success: true,
      data: { id, title: 't', messages: updates.messages ?? [], forkInfo: updates.forkInfo, createdAt: now, updatedAt: now, status: 'active', pinned: false },
    }))
    const created = await store.forkFromCheckpoint(cp)
    expect(created).not.toBeNull()
    expect(api.chat.createConversation).toHaveBeenCalled()
    const forkCall = api.chat.updateConversation.mock.calls.find((c) => c[0] === 'conv-2')
    expect(forkCall).toBeTruthy()
    expect(forkCall![1].messages.map((m: ChatMessage) => m.id)).toEqual(['m1', 'm2'])
    expect(forkCall![1].forkInfo.parentId).toBe('conv-1')
    expect(forkCall![1].forkInfo.checkpointId).toBe('run1#1')
    expect(forkCall![1].forkInfo.iteration).toBe(1)
    // 原会话消息未被改动
    const origin = store.conversations.find((c) => c.id === 'conv-1')
    expect(origin?.messages.map((m) => m.id)).toEqual(['m1', 'm2', 'm3', 'm4'])
  })

  it('forkFromCheckpoint: 锚点缺失时拒绝分叉', async () => {
    const store = makeStoreWithConv()
    const created = await store.forkFromCheckpoint({ ...cp, anchorMessageId: 'gone' })
    expect(created).toBeNull()
    expect(api.chat.createConversation).not.toHaveBeenCalled()
  })
})
