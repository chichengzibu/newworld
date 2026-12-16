/**
 * inc-408: Chat 深链会话切换 composable 测试
 * 覆盖: ?c 消费契约 / 空列表先拉取 / 拉取失败 fail-open / 参数清理保留其余 query / 非法值忽略
 */
import { describe, it, expect, vi } from 'vitest'
import { createChatDeepLinkHandler } from '../../src/composables/useChatDeepLink'

function makeDeps(over: {
  query?: Record<string, unknown>
  conversationsLength?: number
  fetchImpl?: () => Promise<void>
} = {}) {
  const selectConversation = vi.fn()
  const fetchConversations = vi.fn(over.fetchImpl ?? (async () => {}))
  const replace = vi.fn(() => Promise.resolve())
  const deps = {
    chatStore: {
      conversations: { length: over.conversationsLength ?? 5 },
      selectConversation,
      fetchConversations,
    },
    route: { path: '/chat', query: over.query ?? {} },
    router: { replace },
  }
  return { ...deps, selectConversation, fetchConversations, replace }
}

describe('createChatDeepLinkHandler (inc-408)', () => {
  it('无 c 参数 → 返回 null, 不做任何事', async () => {
    const d = makeDeps({ query: { prompt: 'hi' } })
    const h = createChatDeepLinkHandler(d)
    expect(await h.consumeConversationDeepLink()).toBeNull()
    expect(d.selectConversation).not.toHaveBeenCalled()
    expect(d.replace).not.toHaveBeenCalled()
  })

  it('非法 c(非字符串/空串/纯空白) → 忽略', async () => {
    for (const bad of [123, '', '   ', null, ['a']]) {
      const d = makeDeps({ query: { c: bad as unknown } })
      const h = createChatDeepLinkHandler(d)
      expect(await h.consumeConversationDeepLink()).toBeNull()
      expect(d.selectConversation).not.toHaveBeenCalled()
    }
  })

  it('正常深链 → selectConversation(id) + replace 清掉 c 保留其余 query', async () => {
    const d = makeDeps({ query: { c: 'conv-9', prompt: 'x' } })
    const h = createChatDeepLinkHandler(d)
    expect(await h.consumeConversationDeepLink()).toBe('conv-9')
    expect(d.selectConversation).toHaveBeenCalledWith('conv-9')
    expect(d.replace).toHaveBeenCalledWith({ path: '/chat', query: { prompt: 'x' } })
    // 列表非空时不应重复拉取
    expect(d.fetchConversations).not.toHaveBeenCalled()
  })

  it('会话列表为空 → 先 fetchConversations 再切换', async () => {
    const d = makeDeps({ query: { c: 'conv-1' }, conversationsLength: 0 })
    const h = createChatDeepLinkHandler(d)
    expect(await h.consumeConversationDeepLink()).toBe('conv-1')
    expect(d.fetchConversations).toHaveBeenCalledTimes(1)
    expect(d.selectConversation).toHaveBeenCalledWith('conv-1')
  })

  it('fetch 抛错 → fail-open 仍尝试切换并清参数', async () => {
    const d = makeDeps({
      query: { c: 'conv-2' },
      conversationsLength: 0,
      fetchImpl: async () => { throw new Error('ipc down') },
    })
    const log = vi.fn()
    const h = createChatDeepLinkHandler({ ...d, log })
    expect(await h.consumeConversationDeepLink()).toBe('conv-2')
    expect(d.selectConversation).toHaveBeenCalledWith('conv-2')
    expect(d.replace).toHaveBeenCalledWith({ path: '/chat', query: {} })
    expect(log).toHaveBeenCalled()
  })

  it('c 两侧空白 → trim 后使用', async () => {
    const d = makeDeps({ query: { c: '  conv-7  ' } })
    const h = createChatDeepLinkHandler(d)
    expect(await h.consumeConversationDeepLink()).toBe('conv-7')
    expect(d.selectConversation).toHaveBeenCalledWith('conv-7')
  })
})
