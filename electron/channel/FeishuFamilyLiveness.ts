/**
 * New World - electron/channel/FeishuFamilyLiveness (inc-252)
 *
 * 飞书/Lark 族活性原语共享状态机 —— 单实现双域(openclaw 架构等价)。
 *
 * 【对标取证(存档 .tmp-build-logs/inc249-*, inc251-*)】
 *  - openclaw extensions/feishu/src/reactions.ts + typing.ts: 飞书扩展以域参数化客户端
 *    (createConfiguredFeishuClient({cfg, accountId}))承载 reaction/typing —— 状态机单一实现,
 *    Lark 域仅换 SDK domain(resolveSdkDomain: lark → Lark.Domain.Lark, 其余 → Feishu;
 *    inc251-openclaw-client.ts 202-205 取证)。本文件即该"单实现双域"架构在本项目的等价:
 *    FeishuChannel / LarkChannel 各注入 deps 闭包, reaction_id 配对 / keepalive 抑制 /
 *    backoff 熔断 / 孤儿认输状态机只实现一次。
 *  - inc-249 纪律全保留(逐字迁移, 仅 deps 注入点替换):
 *    ① reaction add → POST reactions {reaction_type:{emoji_type}} 记录 reaction_id
 *       (移除须 reaction_id, 未知键 = 防御性边界 → 如实抛错); remove → DELETE reaction_id;
 *    ② typing = 给入站消息加 "Typing" emoji 反应(飞书族无 bot typing API);
 *       reactionId 状态抑制重复附加(keepalive 重复 start 为 no-op —— 同一 emoji 重复附加每次触发新推送);
 *    ③ backoff 码 99991400/99991403/429 + HTTP 429 → FeishuBackoffError(跳闸 TypingController);
 *    ④ 其余错误吞没并记录(瞬态失败不杀指示器, keepalive 重试);
 *    ⑤ stop 瞬态失败亦清状态; stop 时 token 瞬态缺失 → 清状态认输(孤儿反应风险与 openclaw 相同, 如实声明)。
 * 【域差异(唯一参数化点)】
 *  - API base: 飞书 = https://open.feishu.cn; Lark = apiBaseUrl 配置或 https://open.larksuite.com
 *    (openclaw resolveSdkDomain 等价 —— 同协议仅换域)。
 *  - 错误标签: channelLabel 前缀(FeishuChannel / LarkChannel) —— 错误消息子串
 *    ("bot not in chat"、"HTTP 500" 等)原样保留, 既有断言不受影响。
 */
import type { ChannelReactionRef, ChannelReactionSummary, ChannelPinnedMessage } from '../contracts/types'
import type { IMConfig } from './IMConfigStore'
import {
  resolveFeishuEmojiType,
  FEISHU_TYPING_EMOJI_TYPE,
  getBackoffCodeFromResponse,
  isFeishuBackoffError,
  FeishuBackoffError,
} from './FeishuLiveness'

/** 域注入点 —— 各通道绑定自身配置源 / API base / 错误标签; 状态机自身域无关。 */
export interface FeishuFamilyLivenessDeps {
  /** 错误消息前缀(FeishuChannel / LarkChannel) —— 保留既有错误子串断言。 */
  channelLabel: string
  /** API base(无尾斜杠): 飞书 = https://open.feishu.cn; Lark = apiBaseUrl 或 https://open.larksuite.com。 */
  getBaseUrl: () => string
  /** 配置源(im-feishu / im-lark)。 */
  getConfig: () => IMConfig | undefined
  /** 访问令牌(通道实例内缓存)。 */
  getAccessToken: () => Promise<string | null>
  /** 瞬态失败记录(非致命纪律)。 */
  logWarn: (message: string) => void
}

/** inc-299: 飞书反应读取分页行 —— emoji_type 聚合中间形态(openclaw listReactionsFeishu 行形态等价)。 */
interface FeishuReactionRow {
  emojiType: string
  operatorId: string
  operatorKind: 'app' | 'user' | 'unknown'
}

export class FeishuFamilyLiveness {
  private readonly deps: FeishuFamilyLivenessDeps
  /** inc-249: ack 反应内存映射 —— messageRef+emojiType → reaction_id(飞书移除须 reaction_id, openclaw removeReactionFeishu 等价) */
  private readonly ackReactionIds = new Map<string, string>()
  /** inc-249: typing 反应状态 —— msgRef → reaction_id("Typing" 反应持久至显式移除, openclaw typingState 等价) */
  private readonly typingReactionIds = new Map<string, string>()

  constructor(deps: FeishuFamilyLivenessDeps) {
    this.deps = deps
  }

  /**
   * 消息反应原语(inc-249, openclaw extensions/feishu/src/reactions.ts 等价; inc-252 双域共享)。
   * add: POST im/v1/messages/{message_id}/reactions {reaction_type:{emoji_type}} → 记录 reaction_id
   *     (飞书移除须 reaction_id, 附加必须记录 —— openclaw removeReactionFeishu 等价);
   * remove: DELETE im/v1/messages/{message_id}/reactions/{reaction_id}。
   * 字形 → emoji_type: 封闭枚举映射(resolveFeishuEmojiType, 未映射字形如实抛错)。
   * 偏离声明: openclaw react 工具面以 listReactions 分页发现自身反应后按 reaction_id 移除;
   * 本项目 ack 流程 add→remove 配对(AckReaction 句柄仅发送成功后移除), 内存映射即可,
   * 未知键 = 防御性边界 → 如实抛错。
   */
  async reaction(action: 'add' | 'remove', ref: ChannelReactionRef): Promise<void> {
    const config = this.deps.getConfig()
    if (!config?.enabled) {
      throw new Error(this.deps.channelLabel + ': 通道未启用或未配置')
    }
    const emojiType = resolveFeishuEmojiType(ref.emoji)
    const memoryKey = ref.messageRef + '\u0000' + emojiType
    if (action === 'remove') {
      const reactionId = this.ackReactionIds.get(memoryKey)
      if (!reactionId) {
        throw new Error(this.deps.channelLabel + ': 未找到反应记录, 无法移除(add 须先于 remove)')
      }
      const token = await this.deps.getAccessToken()
      if (!token) {
        throw new Error(this.deps.channelLabel + ': accessToken 获取失败')
      }
      await this.feishuApi(
        token,
        'DELETE',
        '/open-apis/im/v1/messages/' + encodeURIComponent(ref.messageRef) + '/reactions/' + encodeURIComponent(reactionId),
      )
      this.ackReactionIds.delete(memoryKey)
      return
    }
    const token = await this.deps.getAccessToken()
    if (!token) {
      throw new Error(this.deps.channelLabel + ': accessToken 获取失败')
    }
    const data = await this.feishuApi(
      token,
      'POST',
      '/open-apis/im/v1/messages/' + encodeURIComponent(ref.messageRef) + '/reactions',
      { reaction_type: { emoji_type: emojiType } },
    )
    const reactionId = data.reaction_id
    if (typeof reactionId !== 'string' || !reactionId) {
      // openclaw addReactionFeishu 纪律: code 0 但无 reaction_id → 视为失败(后续无法移除)
      throw new Error(this.deps.channelLabel + ': reaction 附加成功但未返回 reaction_id')
    }
    this.ackReactionIds.set(memoryKey, reactionId)
  }

  /**
   * 消息反应读取原语(inc-299, openclaw listReactionsFeishu 融合等价; inc-252 双域共享):
   * GET im/v1/messages/{message_id}/reactions 分页枚举 → 按 emoji_type 聚合(count = 实例数, operators = 逐实例操作者)。
   * 分页纪律(openclaw 等价): has_more → page_token 必备缺位抛错; 重复 token 抛错(环守卫)。
   * operator_type 非 app/user → unknown(openclaw 纪律); 空 emoji_type 行跳过(无标识无呈现价值 —— 偏离声明)。
   * 未配置 / 无 token 抛错(与 reaction 同纪律); 平台错误抛错(调用方诚实透传)。
   */
  async listMessageReactions(messageRef: string): Promise<readonly ChannelReactionSummary[]> {
    const config = this.deps.getConfig()
    if (!config?.enabled) {
      throw new Error(this.deps.channelLabel + ': 通道未启用或未配置')
    }
    const token = await this.deps.getAccessToken()
    if (!token) {
      throw new Error(this.deps.channelLabel + ': accessToken 获取失败')
    }
    const rows: FeishuReactionRow[] = []
    const seenPageTokens = new Set<string>()
    let pageToken: string | undefined
    for (;;) {
      const query = pageToken ? '?page_token=' + encodeURIComponent(pageToken) : ''
      const data = await this.feishuApi(
        token,
        'GET',
        '/open-apis/im/v1/messages/' + encodeURIComponent(messageRef) + '/reactions' + query,
      )
      if (Array.isArray(data.items)) {
        for (const item of data.items) {
          if (item === null || typeof item !== 'object') continue
          const it = item as { reaction_type?: unknown; operator?: unknown }
          const reactionType = it.reaction_type as { emoji_type?: unknown } | undefined
          const emojiType = typeof reactionType?.emoji_type === 'string' ? reactionType.emoji_type : ''
          if (!emojiType) continue // 空标识跳过(openclaw 保留空形态 —— 偏离声明)
          const operator = it.operator as { operator_type?: unknown; operator_id?: unknown } | undefined
          const operatorKind = operator?.operator_type === 'app' ? 'app' : operator?.operator_type === 'user' ? 'user' : 'unknown'
          const operatorId = typeof operator?.operator_id === 'string' ? operator.operator_id : ''
          rows.push({ emojiType, operatorId, operatorKind })
        }
      }
      if (data.has_more !== true) break
      const next = typeof data.page_token === 'string' ? data.page_token.trim() : ''
      if (!next) {
        throw new Error(this.deps.channelLabel + ': reaction 分页缺 next page token')
      }
      if (seenPageTokens.has(next)) {
        throw new Error(this.deps.channelLabel + ': reaction 分页返回重复 page token')
      }
      seenPageTokens.add(next)
      pageToken = next
    }
    // 按 emoji_type 聚合: 首现序保序(稳定可解释), count = 实例数, operators = 逐实例明细。
    const order: string[] = []
    const byType = new Map<string, { count: number; operators: Array<{ id: string; kind: 'app' | 'user' | 'unknown' }> }>()
    for (const row of rows) {
      let entry = byType.get(row.emojiType)
      if (!entry) {
        entry = { count: 0, operators: [] }
        byType.set(row.emojiType, entry)
        order.push(row.emojiType)
      }
      entry.count += 1
      entry.operators.push({ id: row.operatorId, kind: row.operatorKind })
    }
    return order.map((emojiType) => {
      const entry = byType.get(emojiType)
      return { emoji: emojiType, count: entry?.count ?? 0, operators: entry?.operators ?? [] }
    })
  }

  /**
   * typing 指示器原语(inc-249, openclaw extensions/feishu/src/typing.ts 等价; inc-252 双域共享)。
   * 飞书族无 bot typing API —— typing = 给入站消息加 "Typing" emoji 反应(emoji.go EmojiTypeTyping);
   * stop = 移除该反应(飞书反应持久至显式移除, 与 Telegram/Discord 自然过期不同)。
   * 纪律(openclaw requestTypingReaction + reply-dispatcher typing 接线等价):
   *  - 未配置 / 无 msgRef / token 瞬态缺失 → no-op(死通道无诚实指示器可示);
   *  - reactionId 状态抑制重复附加: keepalive 重复 start 为 no-op(同一 emoji 重复附加每次触发新推送);
   *  - 限流/配额(backoff 码 + HTTP 429) → 抛 FeishuBackoffError 触发 TypingController 跳闸;
   *  - 其余错误吞没并记录(瞬态失败不杀指示器, keepalive 重试);
   *  - stop 瞬态失败亦清状态(控制器 stop 一次性; 孤儿反应风险与 openclaw 相同, 如实声明)。
   * ref(会话参照)本平台不使用: typing 反应作用于 msgRef(入站消息), 非会话。
   */
  async typing(action: 'start' | 'stop', ref: string, msgRef?: string): Promise<void> {
    void ref
    const config = this.deps.getConfig()
    if (!config?.enabled) return
    if (!msgRef) return
    if (action === 'start') {
      if (this.typingReactionIds.has(msgRef)) return
      const token = await this.resolveTypingToken()
      if (!token) return
      const data = await this.typingRequest(
        'add',
        '/open-apis/im/v1/messages/' + encodeURIComponent(msgRef) + '/reactions',
        {
          method: 'POST',
          headers: {
            Authorization: 'Bearer ' + token,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ reaction_type: { emoji_type: FEISHU_TYPING_EMOJI_TYPE } }),
        },
      )
      const reactionId = data?.reaction_id
      if (typeof reactionId === 'string' && reactionId) {
        this.typingReactionIds.set(msgRef, reactionId)
      }
      return
    }
    const reactionId = this.typingReactionIds.get(msgRef)
    if (!reactionId) return
    const token = await this.resolveTypingToken()
    if (!token) {
      // token 瞬态缺失: 无法移除 → 清状态认输(孤儿 "Typing" 反应留存至手动移除, openclaw no-op 等价)
      this.typingReactionIds.delete(msgRef)
      return
    }
    await this.typingRequest(
      'remove',
      '/open-apis/im/v1/messages/' + encodeURIComponent(msgRef) + '/reactions/' + encodeURIComponent(reactionId),
      { method: 'DELETE', headers: { Authorization: 'Bearer ' + token } },
    )
    // 瞬态失败亦清状态(openclaw reply-dispatcher stop: await 后 typingState = null);
    // backoff 错误经 typingRequest 上抛 → 状态保留(等价: typingState 未清)。
    this.typingReactionIds.delete(msgRef)
  }

  /** typing token 解析: 获取失败/瞬态拒绝 → null(no-op 纪律); 活性信号永不因 token 问题抛错。 */
  private async resolveTypingToken(): Promise<string | null> {
    try {
      return await this.deps.getAccessToken()
    } catch {
      return null
    }
  }

  /**
   * typing 请求治理(openclaw typing.ts requestTypingReaction 等价):
   * 限流/配额错误 re-throw(熔断跳闸停 keepalive); 其余错误吞没并记录(瞬态失败不杀指示器)。
   * 返回响应 data; null = 瞬态失败。
   */
  private async typingRequest(
    operation: 'add' | 'remove',
    path: string,
    init: RequestInit,
  ): Promise<{ reaction_id?: string } | null> {
    try {
      const res = await fetch(this.deps.getBaseUrl() + path, init)
      if (res.status === 429) throw new FeishuBackoffError(429)
      const payload = (await res.json().catch(() => ({}))) as {
        code?: unknown
        msg?: string
        data?: { reaction_id?: string }
      }
      const backoffCode = getBackoffCodeFromResponse(payload)
      if (backoffCode !== undefined) throw new FeishuBackoffError(backoffCode)
      if (!res.ok || payload.code !== 0) {
        // 瞬态失败: 吞没并记录(openclaw requestTypingReaction 非 backoff 错误纪律), keepalive 重试
        this.deps.logWarn(
          this.deps.channelLabel + ': typing ' + operation + ' 瞬态失败(非致命): HTTP ' + res.status +
            ' code ' + String(payload.code) + ' ' + (payload.msg ?? ''),
        )
        return null
      }
      return payload.data ?? {}
    } catch (err) {
      // 限流/配额 → 跳闸(openclaw 熔断纪律); 其余错误 → 吞没记录
      if (isFeishuBackoffError(err)) throw err
      this.deps.logWarn(
        this.deps.channelLabel + ': typing ' + operation + ' 失败(非致命): ' +
          (err instanceof Error ? err.message : String(err)),
      )
      return null
    }
  }

  /** 飞书 open API 调用 —— HTTP 非 2xx 抛错; envelope code!==0 抛错(openclaw assertFeishuApiSuccess 等价); 返回 data。 */
  /**
   * 消息置顶/取消置顶(inc-303, openclaw extensions/feishu/src/pins.ts 融合等价; inc-252 双域共享):
   * pin → POST im/v1/pins {message_id}(openclaw im.pin.create 等价);
   * unpin → DELETE im/v1/pins/{message_id}(openclaw im.pin.delete 等价)。
   * 未配置 / 无 token 抛错(与 reaction/listMessageReactions 同纪律); 平台错误 code !== 0 抛错透传。
   * 偏离声明: openclaw listPinsFeishu 分页枚举面未融合(backlog 挂账, 置顶存量盘点非本轮范围)。
   */
  async setPinned(messageRef: string, pinned: boolean): Promise<void> {
    const config = this.deps.getConfig()
    if (!config?.enabled) {
      throw new Error(this.deps.channelLabel + ': 通道未启用或未配置')
    }
    const token = await this.deps.getAccessToken()
    if (!token) {
      throw new Error(this.deps.channelLabel + ': accessToken 获取失败')
    }
    if (pinned) {
      await this.feishuApi(token, 'POST', '/open-apis/im/v1/pins', { message_id: messageRef })
      return
    }
    await this.feishuApi(token, 'DELETE', '/open-apis/im/v1/pins/' + encodeURIComponent(messageRef))
  }

  /**
   * 置顶存量盘点(inc-306, openclaw listPinsFeishu 融合等价, pins.ts 取证; inc-252 双域共享):
   * GET /open-apis/im/v1/pins?chat_id&page_size=100 分页枚举(分页纪律与 reactions 同构: 缺 token 抛错 / 重复 token 抛错环守卫)。
   * 映射: messageRef = message_id, pinnedBy = operator_id, pinnedAtMs = create_time 秒 × 1000(缺位如实不编造)。
   * items 非数组跳过行; 无 message_id 条目跳过; 未配置 / 无 token 抛错(setPinned 同纪律); 平台 code !== 0 抛错透传。
   */
  async listPinnedMessages(chatRef: string): Promise<readonly ChannelPinnedMessage[]> {
    const config = this.deps.getConfig()
    if (!config?.enabled) {
      throw new Error(this.deps.channelLabel + ': 通道未启用或未配置')
    }
    const token = await this.deps.getAccessToken()
    if (!token) {
      throw new Error(this.deps.channelLabel + ': accessToken 获取失败')
    }
    const out: ChannelPinnedMessage[] = []
    const seenPageTokens = new Set<string>()
    let pageToken: string | undefined
    for (;;) {
      const query = '?chat_id=' + encodeURIComponent(chatRef) + '&page_size=100' + (pageToken ? '&page_token=' + encodeURIComponent(pageToken) : '')
      const data = await this.feishuApi(token, 'GET', '/open-apis/im/v1/pins' + query)
      if (Array.isArray(data.items)) {
        for (const item of data.items) {
          if (item === null || typeof item !== 'object') continue
          const it = item as { message_id?: unknown; operator_id?: unknown; create_time?: unknown }
          const messageRef = typeof it.message_id === 'string' ? it.message_id : ''
          if (!messageRef) continue
          const entry: ChannelPinnedMessage = { messageRef }
          if (typeof it.operator_id === 'string' && it.operator_id) entry.pinnedBy = it.operator_id
          const createTime = typeof it.create_time === 'string' && /^\d+$/.test(it.create_time) ? Number(it.create_time) : Number.NaN
          if (Number.isFinite(createTime)) entry.pinnedAtMs = createTime * 1000
          out.push(entry)
        }
      }
      if (data.has_more !== true) break
      const next = typeof data.page_token === 'string' ? data.page_token.trim() : ''
      if (!next) {
        throw new Error(this.deps.channelLabel + ': pin 分页缺 next page token')
      }
      if (seenPageTokens.has(next)) {
        throw new Error(this.deps.channelLabel + ': pin 分页返回重复 page token')
      }
      seenPageTokens.add(next)
      pageToken = next
    }
    return out
  }

  /**
   * 消息编辑(inc-305, openclaw extensions/feishu/src/send.ts im.message.update 融合等价; inc-252 双域共享):
   * PATCH /open-apis/im/v1/messages/{message_id} body {msg_type:'text', content:JSON.stringify({text})}。
   * openclaw 卡片走 im.message.patch(content 卡 JSON), 文本走 im.message.update(msg_type post + content) ——
   * 我们编辑面为纯文本契约, 以 msg_type text 口径落地(端点同 PATCH, 偏离声明)。
   * 空/全空白 text 抛; 未配置 / 无 token 抛错(与 setPinned 同纪律); 平台 code !== 0 抛错透传。
   */
  async editMessage(messageRef: string, text: string): Promise<void> {
    if (!text || !text.trim()) {
      throw new Error(this.deps.channelLabel + ': editMessage 需要非空 text')
    }
    const config = this.deps.getConfig()
    if (!config?.enabled) {
      throw new Error(this.deps.channelLabel + ': 通道未启用或未配置')
    }
    const token = await this.deps.getAccessToken()
    if (!token) {
      throw new Error(this.deps.channelLabel + ': accessToken 获取失败')
    }
    await this.feishuApi(
      token,
      'PATCH',
      '/open-apis/im/v1/messages/' + encodeURIComponent(messageRef),
      { msg_type: 'text', content: JSON.stringify({ text }) },
    )
  }

  /**
   * 消息删除(inc-305, openclaw extensions/feishu/src/streaming-card.ts im.message.delete 融合等价; inc-252 双域共享):
   * DELETE /open-apis/im/v1/messages/{message_id}。不可逆(消费面确认门禁);
   * 未配置 / 无 token 抛错(与 setPinned 同纪律); 平台 code !== 0 抛错透传。
   */
  async deleteMessage(messageRef: string): Promise<void> {
    const config = this.deps.getConfig()
    if (!config?.enabled) {
      throw new Error(this.deps.channelLabel + ': 通道未启用或未配置')
    }
    const token = await this.deps.getAccessToken()
    if (!token) {
      throw new Error(this.deps.channelLabel + ': accessToken 获取失败')
    }
    await this.feishuApi(token, 'DELETE', '/open-apis/im/v1/messages/' + encodeURIComponent(messageRef))
  }

  private async feishuApi(
    token: string,
    // inc-299: GET 扩展 —— 反应读取原语分页枚举(查询串由调用方拼 path, 无 body 无 Content-Type)
    method: 'POST' | 'DELETE' | 'GET' | 'PATCH',
    path: string,
    body?: unknown,
  ): Promise<Record<string, unknown>> {
    const headers: Record<string, string> = { Authorization: 'Bearer ' + token }
    if (body !== undefined) headers['Content-Type'] = 'application/json'
    const res = await fetch(this.deps.getBaseUrl() + path, {
      method,
      headers,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    })
    if (!res.ok) throw new Error(this.deps.channelLabel + ': HTTP ' + res.status)
    const payload = (await res.json().catch(() => ({}))) as { code?: number; msg?: string; data?: Record<string, unknown> }
    if (payload.code !== 0) {
      throw new Error(this.deps.channelLabel + ': ' + (payload.msg ?? 'unknown error') + ' (code ' + String(payload.code) + ')')
    }
    return payload.data ?? {}
  }
}
