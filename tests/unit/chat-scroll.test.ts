/**
 * New World - useChatScroll 单测(自 Chat.vue 抽出)
 *
 * 滚动簇此前只有全视图级覆盖, 本文件补 composable 直接单测:
 * virtualizer options 作为响应式源(count 跟随 messages 动态增减 / getItemKey id-or-index /
 * getScrollElement 注入容器 / estimateSize 140 / overscan 8 / 无当前会话空口径)/
 * measureRow 收窄(Element 透传, null/undefined/非 Element 归 null)/ virtualRows 行映射(vi.index → 消息对象, 行字段透传)/
 * scrollToBottom 智能判断(在底部 smooth 跟随末条, 上滑超阈值非 force 阻断, force 突破, instant → behavior auto,
 * 空列表不滚动, 容器未挂载按在底部处理)/ handleScroll 状态抑制与恢复/
 * 三个 watch(会话切换首个滚动为即时强制到底, 消息数量变化仅在底部跟随, 流式增长 >5 节流跟随且 ≤5 不触发,
 * 末条 user 角色不触发, 切到空会话不滚动)。
 * chatStore / @tanstack/vue-virtual 全替身; scrollToIndex/measureElement 经 spy 捕获调用口径。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { reactive, nextTick } from 'vue'

const holder = vi.hoisted(() => ({ chat: null as any }))

vi.mock('@/stores/chat', () => ({
  useChatStore: () => holder.chat,
}))

const virt = vi.hoisted(() => ({
  optionsRef: null as any,
  scrollToIndex: vi.fn(),
  measureElement: vi.fn(),
  items: [] as any[],
}))

vi.mock('@tanstack/vue-virtual', () => ({
  useVirtualizer: (optionsRef: any) => {
    virt.optionsRef = optionsRef
    return {
      value: {
        scrollToIndex: (...args: any[]) => virt.scrollToIndex(...args),
        measureElement: (...args: any[]) => virt.measureElement(...args),
        getVirtualItems: () => virt.items,
        getTotalSize: () => 0,
      },
    }
  },
}))

import { useChatScroll } from '../../src/composables/useChatScroll'

const flush = async (): Promise<void> => {
  await nextTick()
  await new Promise((r) => setTimeout(r, 0))
}

function makeMessage(overrides: any = {}): any {
  return {
    id: `m-${Math.random().toString(36).slice(2)}`,
    role: 'assistant',
    content: 'hello',
    ...overrides,
  }
}

interface SetupOptions {
  messages?: any[]
  conversationId?: string
  /** 距底部像素(0 = 在底部; >= 50 = 上滑超阈值) */
  distance?: number
}

function setup(opts: SetupOptions = {}) {
  const distance = opts.distance ?? 0
  const conv = reactive({
    id: opts.conversationId ?? 'conv-1',
    messages: (opts.messages ?? []) as any[],
  })
  holder.chat = reactive({
    currentConversation: conv,
    currentConversationId: opts.conversationId ?? 'conv-1',
  })
  const container = {
    scrollHeight: 1000,
    scrollTop: 0,
    clientHeight: 1000 - distance,
  }
  const containerRef = { value: container as any }
  const api = useChatScroll({ container: containerRef })
  return { conv, container, containerRef, api }
}

beforeEach(() => {
  holder.chat = null
  virt.optionsRef = null
  virt.items = []
  virt.scrollToIndex.mockReset()
  virt.measureElement.mockReset()
})

describe('useChatScroll - virtualizer options(响应式源口径)', () => {
  it('count 跟随 messages 动态增减(不是初始快照)', async () => {
    const { conv } = setup({ messages: [makeMessage()] })
    expect(virt.optionsRef.value.count).toBe(1)
    conv.messages.push(makeMessage())
    expect(virt.optionsRef.value.count).toBe(2)
  })

  it('getItemKey 有 id 用 id, 越界回退行索引', () => {
    setup({ messages: [makeMessage({ id: 'msg-a' })] })
    expect(virt.optionsRef.value.getItemKey(0)).toBe('msg-a')
    expect(virt.optionsRef.value.getItemKey(9)).toBe(9)
  })

  it('getScrollElement 返回注入容器, estimateSize 140, overscan 8', () => {
    const { container } = setup()
    expect(virt.optionsRef.value.getScrollElement()).toBe(container)
    expect(virt.optionsRef.value.estimateSize()).toBe(140)
    expect(virt.optionsRef.value.overscan).toBe(8)
  })

  it('currentConversation 缺失 → count 0, getItemKey 回退索引', () => {
    setup()
    holder.chat.currentConversation = null
    expect(virt.optionsRef.value.count).toBe(0)
    expect(virt.optionsRef.value.getItemKey(0)).toBe(0)
  })
})

describe('useChatScroll - measureRow / virtualRows', () => {
  it('measureRow 把 Element 原样交给 measureElement', () => {
    const { api } = setup()
    const el = document.createElement('div')
    api.measureRow(el)
    expect(virt.measureElement).toHaveBeenCalledWith(el)
  })

  it('measureRow 对 null/undefined/非 Element 归 null', () => {
    const { api } = setup()
    api.measureRow(null)
    expect(virt.measureElement).toHaveBeenLastCalledWith(null)
    api.measureRow(undefined)
    expect(virt.measureElement).toHaveBeenLastCalledWith(null)
    api.measureRow({})
    expect(virt.measureElement).toHaveBeenLastCalledWith(null)
  })

  it('virtualRows 把虚拟行索引映射为消息对象并透传行字段', () => {
    const { api } = setup({ messages: [makeMessage({ id: 'a' }), makeMessage({ id: 'b' })] })
    virt.items = [
      { index: 0, key: 'k0', start: 0 },
      { index: 1, key: 'k1', start: 140 },
    ]
    const rows = api.virtualRows.value
    expect(rows.length).toBe(2)
    expect(rows[0].key).toBe('k0')
    expect(rows[0].start).toBe(0)
    expect(rows[0].message.id).toBe('a')
    expect(rows[1].message.id).toBe('b')
  })
})

describe('useChatScroll - scrollToBottom 智能判断', () => {
  it('在底部: smooth 滚动到最后一条', async () => {
    const { api } = setup({ messages: [makeMessage(), makeMessage()] })
    api.scrollToBottom()
    await flush()
    expect(virt.scrollToIndex).toHaveBeenCalledTimes(1)
    expect(virt.scrollToIndex).toHaveBeenCalledWith(1, { align: 'end', behavior: 'smooth' })
  })

  it('上滑超阈值: 非 force 不跟随', async () => {
    const { api } = setup({ messages: [makeMessage()], distance: 500 })
    api.scrollToBottom()
    await flush()
    expect(virt.scrollToIndex).not.toHaveBeenCalled()
  })

  it('force: 上滑也滚动', async () => {
    const { api } = setup({ messages: [makeMessage()], distance: 500 })
    api.scrollToBottom(true)
    await flush()
    expect(virt.scrollToIndex).toHaveBeenCalledWith(0, { align: 'end', behavior: 'smooth' })
  })

  it('instant: behavior 为 auto', async () => {
    const { api } = setup({ messages: [makeMessage()] })
    api.scrollToBottom(true, true)
    await flush()
    expect(virt.scrollToIndex).toHaveBeenCalledWith(0, { align: 'end', behavior: 'auto' })
  })

  it('空消息列表: 不滚动', async () => {
    const { api } = setup()
    api.scrollToBottom(true)
    await flush()
    expect(virt.scrollToIndex).not.toHaveBeenCalled()
  })

  it('容器未挂载(null): 按在底部处理, 可滚动', async () => {
    const { containerRef, api } = setup({ messages: [makeMessage()] })
    containerRef.value = null
    api.scrollToBottom()
    await flush()
    expect(virt.scrollToIndex).toHaveBeenCalledTimes(1)
  })
})

describe('useChatScroll - handleScroll 状态', () => {
  it('上滑后抑制跟随, 回到底部后恢复', async () => {
    const { container, api } = setup({ messages: [makeMessage()] })
    container.scrollTop = 0
    container.clientHeight = 500
    api.handleScroll()
    api.scrollToBottom()
    await flush()
    expect(virt.scrollToIndex).not.toHaveBeenCalled()
    container.scrollTop = 500
    api.handleScroll()
    api.scrollToBottom()
    await flush()
    expect(virt.scrollToIndex).toHaveBeenCalledTimes(1)
  })
})

describe('useChatScroll - 跟随 watch', () => {
  it('消息数量变化: 在底部跟随滚动到新末条', async () => {
    const { conv } = setup({ messages: [makeMessage()] })
    conv.messages.push(makeMessage())
    await flush()
    expect(virt.scrollToIndex).toHaveBeenCalledWith(1, { align: 'end', behavior: 'smooth' })
  })

  it('消息数量变化: 上滑时不跟随', async () => {
    const { conv } = setup({ messages: [makeMessage()], distance: 500 })
    conv.messages.push(makeMessage())
    await flush()
    expect(virt.scrollToIndex).not.toHaveBeenCalled()
  })

  it('流式增长 >5: 在底部跟随', async () => {
    const { conv } = setup({ messages: [makeMessage({ content: 'abc' })] })
    conv.messages[0].content += 'x'.repeat(10)
    await flush()
    expect(virt.scrollToIndex).toHaveBeenCalledTimes(1)
    expect(virt.scrollToIndex).toHaveBeenCalledWith(0, { align: 'end', behavior: 'smooth' })
  })

  it('流式增长 ≤5: 节流不滚动', async () => {
    const { conv } = setup({ messages: [makeMessage({ content: 'abc' })] })
    conv.messages[0].content += 'x'.repeat(5)
    await flush()
    expect(virt.scrollToIndex).not.toHaveBeenCalled()
  })

  it('末条为 user 角色: 内容增长不触发跟随', async () => {
    const { conv } = setup({ messages: [makeMessage({ role: 'user', content: 'abc' })] })
    conv.messages[0].content += 'x'.repeat(10)
    await flush()
    expect(virt.scrollToIndex).not.toHaveBeenCalled()
  })

  it('会话切换: 以即时强制滚动落到新会话底部(数量 watch 的平滑跟随先落)', async () => {
    setup({ messages: [makeMessage(), makeMessage()] })
    holder.chat.currentConversation = reactive({ id: 'conv-2', messages: [makeMessage()] })
    holder.chat.currentConversationId = 'conv-2'
    await flush()
    const calls = virt.scrollToIndex.mock.calls
    expect(calls.length).toBeGreaterThanOrEqual(1)
    // 会话切换 watch 内层还有一层 nextTick, 强制滚动最后落点 —— 与抽出源 Chat.vue 的
    // 双层 nextTick 时序一致, 最终保证停在新会话底部(instant)。
    expect(calls[calls.length - 1]).toEqual([0, { align: 'end', behavior: 'auto' }])
  })

  it('切换到空会话: 强制滚动安全跳过', async () => {
    setup({ messages: [makeMessage()] })
    holder.chat.currentConversation = reactive({ id: 'conv-3', messages: [] })
    holder.chat.currentConversationId = 'conv-3'
    await flush()
    expect(virt.scrollToIndex).not.toHaveBeenCalled()
  })
})
