/**
 * New World - Chat 深链会话切换 composable (inc-408)
 *
 * 修复真实断链: 命令面板「继续对话」一直 push `/chat?c=<id>`,但 Chat.vue 只消费
 * `?prompt`,从未读取 `?c` —— 点击最近对话只是打开 Chat 页,用户以为面板坏了
 * (这正是「命令面板没什么用」反馈的一部分根因)。
 *
 * 契约:
 *   - query.c 为非空字符串才处理;非字符串/空串原样忽略(fail-open);
 *   - 会话列表为空时先 fetchConversations,拉取失败不阻断切换尝试
 *     (selectConversation 对不存在的 id 自身有兜底口径);
 *   - 处理完成后 router.replace 去掉 c 参数(保留其余 query,如 prompt),
 *     防止刷新/回退时重复触发同一深链。
 *
 * 依赖以窄接口注入(结构兼容 chatStore/route/router),便于纯单测。
 */

export interface ChatDeepLinkStoreLike {
  conversations: { length: number }
  selectConversation(id: string): void
  fetchConversations(): Promise<void>
}

export interface ChatDeepLinkRouteLike {
  path: string
  query: Record<string, unknown>
}

export interface ChatDeepLinkRouterLike {
  replace(to: { path: string; query: Record<string, unknown> }): unknown
}

export function createChatDeepLinkHandler(deps: {
  chatStore: ChatDeepLinkStoreLike
  route: ChatDeepLinkRouteLike
  router: ChatDeepLinkRouterLike
  log?: (msg: string, err?: unknown) => void
}) {
  const { chatStore, route, router, log } = deps

  /** 消费一次 ?c= 深链;返回实际切换的会话 id,无深链时返回 null。 */
  async function consumeConversationDeepLink(): Promise<string | null> {
    const id = route.query.c
    if (typeof id !== 'string' || !id.trim()) return null
    const convId = id.trim()

    if (chatStore.conversations.length === 0) {
      try {
        await chatStore.fetchConversations()
      } catch (err) {
        // 拉取失败不阻断: selectConversation 内部对未知 id 有自己的兜底
        log?.('[ChatDeepLink] 会话列表拉取失败,仍尝试切换', err)
      }
    }

    chatStore.selectConversation(convId)

    // 清掉 c 参数但保留其余 query(如 prompt),避免重复触发
    const rest: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(route.query)) {
      if (k !== 'c') rest[k] = v
    }
    void router.replace({ path: route.path, query: rest })
    return convId
  }

  return { consumeConversationDeepLink }
}
