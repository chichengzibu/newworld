/**
 * inc-249: 飞书活性原语测试 —— FeishuLiveness 纯治理层 + FeishuChannel.reaction/typing 原生原语。
 *
 * 锁住红线:
 *  ① 字形 → emoji_type 封闭枚举: 👀 → GLANCE; 空/未映射字形如实抛错(透传必失败, 早失败诚实);
 *  ② backoff 分类: 99991400/99991403/429 + HTTP 429 → FeishuBackoffError(跳闸); 其余 → 吞没(瞬态);
 *  ③ reaction add → POST reactions {reaction_type:{emoji_type}} 记录 reaction_id; remove → DELETE reaction_id;
 *     未知键如实抛错(add 须先于 remove, openclaw removeReactionFeishu 等价);
 *  ④ typing start → 给入站消息加 "Typing" 反应; reactionId 状态抑制重复附加(keepalive no-op,
 *     同一 emoji 重复附加每次触发新推送 —— openclaw reply-dispatcher 纪律); stop → 移除该反应;
 *  ⑤ typing backoff → 抛错(TypingController 跳闸纪律); 瞬态失败 → resolve(吞没记录, keepalive 重试);
 *  ⑥ 【inc-250】发送目标纪律: receive_id_type 自目标推断 —— oc_ → chat_id(群回复落群), ou_/未识别 → open_id(既有约定)。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

vi.mock('electron-log', () => ({
  default: {
    info: () => {},
    warn: () => {},
    error: () => {},
    debug: () => {},
    transports: { file: { resolvePathFn: () => {}, maxSize: 0, format: '' }, console: { level: 'info' } },
  },
}))

import { FeishuChannel } from '../../electron/channel/FeishuChannel'
import { LarkChannel } from '../../electron/channel/LarkChannel'
import { IMConfigStore } from '../../electron/channel/IMConfigStore'
import {
  FEISHU_EMOJI_TYPE_BY_GLYPH,
  FEISHU_TYPING_EMOJI_TYPE,
  FEISHU_BACKOFF_CODES,
  FeishuBackoffError,
  resolveFeishuEmojiType,
  resolveFeishuReceiveIdType,
  getBackoffCodeFromResponse,
  isFeishuBackoffError,
  isFeishuNativeMessageId,
} from '../../electron/channel/FeishuLiveness'

let mockFetch: any

function resetSingletons(): void {
  ;(IMConfigStore as unknown as { instance: unknown }).instance = null
}

beforeEach(() => {
  resetSingletons()
  mockFetch = vi.fn()
  vi.stubGlobal('fetch', mockFetch);
})

afterEach(() => {
  vi.unstubAllGlobals()
})

function mockToken(): void {
  // getAccessToken 解析 tenant_access_token; 通道实例内缓存, 每测试新建通道互不串扰
  mockFetch.mockResolvedValueOnce({
    ok: true,
    status: 200,
    json: async () => ({ code: 0, tenant_access_token: 't-abc', expire: 7200 }),
    text: async () => '',
  })
}

function enabledFeishu(): FeishuChannel {
  IMConfigStore.getInstance().set('im-feishu', { enabled: true, appId: 'cli_1', appSecret: 'secret_1' })
  return new FeishuChannel('im-feishu')
}

describe('inc-249: FeishuLiveness 纯治理层', () => {
  it('字形映射: 👀 → GLANCE; trim 与变化选择符剥离', () => {
    expect(FEISHU_EMOJI_TYPE_BY_GLYPH.get('👀')).toBe('GLANCE')
    expect(resolveFeishuEmojiType('👀')).toBe('GLANCE')
    expect(resolveFeishuEmojiType(' 👀 ')).toBe('GLANCE')
    expect(resolveFeishuEmojiType('👀\uFE0F')).toBe('GLANCE')
  })

  it('空字形与未映射字形如实抛错(封闭枚举, 透传必失败)', () => {
    expect(() => resolveFeishuEmojiType('')).toThrow()
    expect(() => resolveFeishuEmojiType('   ')).toThrow()
    expect(() => resolveFeishuEmojiType('✨')).toThrow()
  })

  it('typing emoji_type = "Typing"(emoji.go EmojiTypeTyping)', () => {
    expect(FEISHU_TYPING_EMOJI_TYPE).toBe('Typing')
  })

  it('backoff 码集合 = {99991400, 99991403, 429}(typing-backoff.ts 原样)', () => {
    expect(FEISHU_BACKOFF_CODES.has(99991400)).toBe(true)
    expect(FEISHU_BACKOFF_CODES.has(99991403)).toBe(true)
    expect(FEISHU_BACKOFF_CODES.has(429)).toBe(true)
    expect(FEISHU_BACKOFF_CODES.has(99991401)).toBe(false)
  })

  it('getBackoffCodeFromResponse: code 在集合 → code; 其余 → undefined', () => {
    expect(getBackoffCodeFromResponse({ code: 99991400 })).toBe(99991400)
    expect(getBackoffCodeFromResponse({ code: 429 })).toBe(429)
    expect(getBackoffCodeFromResponse({ code: 99991401 })).toBeUndefined()
    expect(getBackoffCodeFromResponse({ code: '429' })).toBeUndefined()
    expect(getBackoffCodeFromResponse({})).toBeUndefined()
    expect(getBackoffCodeFromResponse(null)).toBeUndefined()
  })

  it('isFeishuBackoffError: backoff 错误/响应形态 429/嵌套 data.code → true; 其余 → false', () => {
    expect(isFeishuBackoffError(new FeishuBackoffError(99991400))).toBe(true)
    expect(isFeishuBackoffError({ response: { status: 429 } })).toBe(true)
    expect(isFeishuBackoffError({ response: { data: { code: 99991403 } } })).toBe(true)
    expect(isFeishuBackoffError({ code: 99991400 })).toBe(true)
    expect(isFeishuBackoffError({ code: 99991401 })).toBe(false)
    expect(isFeishuBackoffError(new Error('plain'))).toBe(false)
    expect(isFeishuBackoffError(null)).toBe(false)
  })

  it('FeishuBackoffError 携带 code 与 name', () => {
    const err = new FeishuBackoffError(429)
    expect(err.name).toBe('FeishuBackoffError')
    expect(err.code).toBe(429)
    expect(err.message).toContain('429')
  })
})

describe('inc-249: FeishuChannel.reaction 原生原语', () => {
  it('add → POST im/v1/messages/{id}/reactions {reaction_type:{emoji_type}} 并记录 reaction_id', async () => {
    const ch = enabledFeishu()
    mockToken()
    mockFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ code: 0, msg: 'success', data: { reaction_id: 'rc_1' } }),
      text: async () => '',
    })
    await ch.reaction('add', { chatRef: 'oc_1', messageRef: 'om_1', emoji: '👀' })
    expect(mockFetch).toHaveBeenCalledTimes(2) // token + reaction
    const reactionCall = mockFetch.mock.calls[1] as [string, RequestInit]
    expect(String(reactionCall[0])).toBe('https://open.feishu.cn/open-apis/im/v1/messages/om_1/reactions')
    expect(reactionCall[1].method).toBe('POST')
    expect((reactionCall[1].headers as Record<string, string>).Authorization).toBe('Bearer t-abc')
    expect(JSON.parse(String(reactionCall[1].body))).toEqual({ reaction_type: { emoji_type: 'GLANCE' } })
  })

  it('remove → DELETE reactions/{reaction_id}; 记录清除后再移除如实抛错', async () => {
    const ch = enabledFeishu()
    mockToken()
    mockFetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ code: 0, data: { reaction_id: 'rc_1' } }), text: async () => '' })
    await ch.reaction('add', { chatRef: 'oc_1', messageRef: 'om_1', emoji: '👀' })
    mockFetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ code: 0 }), text: async () => '' })
    await ch.reaction('remove', { chatRef: 'oc_1', messageRef: 'om_1', emoji: '👀' })
    const delCall = mockFetch.mock.calls[2] as [string, RequestInit]
    expect(String(delCall[0])).toBe('https://open.feishu.cn/open-apis/im/v1/messages/om_1/reactions/rc_1')
    expect(delCall[1].method).toBe('DELETE')
    await expect(ch.reaction('remove', { chatRef: 'oc_1', messageRef: 'om_1', emoji: '👀' })).rejects.toThrow()
  })

  it('remove 未经 add → 如实抛错(无记录, 不发请求)', async () => {
    const ch = enabledFeishu()
    await expect(ch.reaction('remove', { chatRef: 'oc_1', messageRef: 'om_1', emoji: '👀' })).rejects.toThrow()
    expect(mockFetch).not.toHaveBeenCalled()
  })

  it('未映射字形 → 如实抛错(封闭枚举, 不发请求)', async () => {
    const ch = enabledFeishu()
    await expect(ch.reaction('add', { chatRef: 'oc_1', messageRef: 'om_1', emoji: '✨' })).rejects.toThrow()
    expect(mockFetch).not.toHaveBeenCalled()
  })

  it('envelope code!==0 → 如实抛错(不谎称成功)', async () => {
    const ch = enabledFeishu()
    mockToken()
    mockFetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ code: 230002, msg: 'bot not in chat' }), text: async () => '' })
    await expect(ch.reaction('add', { chatRef: 'oc_1', messageRef: 'om_1', emoji: '👀' })).rejects.toThrow('bot not in chat')
  })

  it('HTTP 非 2xx → 如实抛错', async () => {
    const ch = enabledFeishu()
    mockToken()
    mockFetch.mockResolvedValueOnce({ ok: false, status: 500, json: async () => ({}), text: async () => '' })
    await expect(ch.reaction('add', { chatRef: 'oc_1', messageRef: 'om_1', emoji: '👀' })).rejects.toThrow('HTTP 500')
  })

  it('code 0 但无 reaction_id → 视为失败(openclaw addReactionFeishu 纪律)', async () => {
    const ch = enabledFeishu()
    mockToken()
    mockFetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ code: 0 }), text: async () => '' })
    await expect(ch.reaction('add', { chatRef: 'oc_1', messageRef: 'om_1', emoji: '👀' })).rejects.toThrow()
  })

  it('未启用 → 如实抛错, 不发请求', async () => {
    IMConfigStore.getInstance().set('im-feishu', { enabled: false })
    const ch = new FeishuChannel('im-feishu')
    await expect(ch.reaction('add', { chatRef: 'oc_1', messageRef: 'om_1', emoji: '👀' })).rejects.toThrow()
    expect(mockFetch).not.toHaveBeenCalled()
  })
})

describe('inc-249: FeishuChannel.typing "Typing" 反应原语', () => {
  it('start → 给入站消息加 "Typing" 反应并记录; 重复 start 被抑制(keepalive no-op)', async () => {
    const ch = enabledFeishu()
    mockToken()
    mockFetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ code: 0, data: { reaction_id: 'tr_1' } }), text: async () => '' })
    await ch.typing('start', 'ou_sender', 'om_1')
    expect(mockFetch).toHaveBeenCalledTimes(2) // token + Typing 反应
    const addCall = mockFetch.mock.calls[1] as [string, RequestInit]
    expect(String(addCall[0])).toBe('https://open.feishu.cn/open-apis/im/v1/messages/om_1/reactions')
    expect(addCall[1].method).toBe('POST')
    expect(JSON.parse(String(addCall[1].body))).toEqual({ reaction_type: { emoji_type: 'Typing' } })
    // 重复 start(keepalive tick): reactionId 已在 → no-op 不发请求(重复附加每次触发新推送)
    await ch.typing('start', 'ou_sender', 'om_1')
    expect(mockFetch).toHaveBeenCalledTimes(2)
  })

  it('不同 msgRef 各自记录(多消息并发不串扰)', async () => {
    const ch = enabledFeishu()
    mockToken()
    mockFetch.mockResolvedValue({ ok: true, status: 200, json: async () => ({ code: 0, data: { reaction_id: 'tr_x' } }), text: async () => '' })
    await ch.typing('start', 'ou_sender', 'om_1')
    await ch.typing('start', 'ou_sender', 'om_2')
    expect(mockFetch).toHaveBeenCalledTimes(3) // token + 2 反应
  })

  it('响应 backoff 码 → 抛 FeishuBackoffError(跳闸纪律); 状态未记录, 再 start 重试', async () => {
    const ch = enabledFeishu()
    mockToken()
    mockFetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ code: 99991400, msg: 'rate limit' }), text: async () => '' })
    await expect(ch.typing('start', 'ou_sender', 'om_1')).rejects.toBeInstanceOf(FeishuBackoffError)
    // backoff → 状态未记录: 下次 start 重试(跳闸由 TypingController 治理)
    mockFetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ code: 99991400, msg: 'rate limit' }), text: async () => '' })
    await expect(ch.typing('start', 'ou_sender', 'om_1')).rejects.toBeInstanceOf(FeishuBackoffError)
    expect(mockFetch).toHaveBeenCalledTimes(3)
  })

  it('瞬态失败(非 backoff 码) → resolve 吞没(不杀指示器); 下次 start 重试', async () => {
    const ch = enabledFeishu()
    mockToken()
    mockFetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ code: 230002, msg: 'bot not in chat' }), text: async () => '' })
    await expect(ch.typing('start', 'ou_sender', 'om_1')).resolves.toBeUndefined()
    mockFetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ code: 0, data: { reaction_id: 'tr_2' } }), text: async () => '' })
    await ch.typing('start', 'ou_sender', 'om_1')
    expect(mockFetch).toHaveBeenCalledTimes(3)
  })

  it('HTTP 429 → 抛 FeishuBackoffError(429)', async () => {
    const ch = enabledFeishu()
    mockToken()
    mockFetch.mockResolvedValueOnce({ ok: false, status: 429, json: async () => ({}), text: async () => '' })
    const err = await ch.typing('start', 'ou_sender', 'om_1').catch((e: unknown) => e)
    expect(err).toBeInstanceOf(FeishuBackoffError)
    expect((err as FeishuBackoffError).code).toBe(429)
  })

  it('stop → 移除 "Typing" 反应并清状态; 再 stop no-op', async () => {
    const ch = enabledFeishu()
    mockToken()
    mockFetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ code: 0, data: { reaction_id: 'tr_1' } }), text: async () => '' })
    await ch.typing('start', 'ou_sender', 'om_1')
    mockFetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ code: 0 }), text: async () => '' })
    await ch.typing('stop', 'ou_sender', 'om_1')
    const delCall = mockFetch.mock.calls[2] as [string, RequestInit]
    expect(String(delCall[0])).toBe('https://open.feishu.cn/open-apis/im/v1/messages/om_1/reactions/tr_1')
    expect(delCall[1].method).toBe('DELETE')
    await ch.typing('stop', 'ou_sender', 'om_1')
    expect(mockFetch).toHaveBeenCalledTimes(3) // 状态已清 → no-op
  })

  it('无 msgRef / 未启用 → no-op(不发请求)', async () => {
    const ch = enabledFeishu()
    await ch.typing('start', 'ou_sender')
    expect(mockFetch).not.toHaveBeenCalled()
    IMConfigStore.getInstance().set('im-feishu', { enabled: false })
    await ch.typing('start', 'ou_sender', 'om_1')
    expect(mockFetch).not.toHaveBeenCalled()
  })

  it('token 瞬态缺失 → no-op(活性信号永不因 token 问题抛错)', async () => {
    IMConfigStore.getInstance().set('im-feishu', { enabled: true, appId: 'cli_1', appSecret: 'secret_1' })
    const ch = new FeishuChannel('im-feishu')
    mockFetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ code: 1, msg: 'app invalid' }), text: async () => '' })
    await expect(ch.typing('start', 'ou_sender', 'om_1')).resolves.toBeUndefined()
    expect(mockFetch).toHaveBeenCalledTimes(1) // 仅 token 请求
  })
})

describe('inc-250: 飞书/Lark 发送目标纪律', () => {
  it('resolveFeishuReceiveIdType: oc_ → chat_id; ou_ 与未识别 → open_id; trim', () => {
    expect(resolveFeishuReceiveIdType('oc_chat_1')).toBe('chat_id')
    expect(resolveFeishuReceiveIdType('ou_user_1')).toBe('open_id')
    // 未识别 → open_id 回落(既有约定; 非法目标平台侧如实拒绝, 不猜)
    expect(resolveFeishuReceiveIdType(' chat-777 ')).toBe('open_id')
    expect(resolveFeishuReceiveIdType('')).toBe('open_id')
  })

  it('FeishuChannel.send 群目标 → receive_id_type=chat_id, receive_id=oc_ 目标(回复落群)', async () => {
    IMConfigStore.getInstance().set('im-feishu', { enabled: true, appId: 'cli_1', appSecret: 'secret_1' })
    const ch = new FeishuChannel('im-feishu')
    mockToken()
    mockFetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ code: 0 }), text: async () => '' })
    await ch.send({ to: 'oc_group_1', from: 'user-1', text: '回复在群里' })
    expect(mockFetch).toHaveBeenCalledTimes(2) // token + send
    const sendCall = mockFetch.mock.calls[1] as [string, RequestInit]
    expect(String(sendCall[0])).toContain('/im/v1/messages?receive_id_type=chat_id')
    expect(JSON.parse(String(sendCall[1].body)).receive_id).toBe('oc_group_1')
  })

  it('FeishuChannel.send 单聊目标 → receive_id_type=open_id(既有约定不变)', async () => {
    IMConfigStore.getInstance().set('im-feishu', { enabled: true, appId: 'cli_1', appSecret: 'secret_1' })
    const ch = new FeishuChannel('im-feishu')
    mockToken()
    mockFetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ code: 0 }), text: async () => '' })
    await ch.send({ to: 'ou_user_1', from: 'user-1', text: 'hi' })
    const sendCall = mockFetch.mock.calls[1] as [string, RequestInit]
    expect(String(sendCall[0])).toContain('/im/v1/messages?receive_id_type=open_id')
    expect(JSON.parse(String(sendCall[1].body)).receive_id).toBe('ou_user_1')
  })

  it('LarkChannel.send 族纪律: oc_ → larksuite receive_id_type=chat_id', async () => {
    IMConfigStore.getInstance().set('im-lark', { enabled: true, appId: 'cli_1', appSecret: 'secret_1' })
    const ch = new LarkChannel('im-lark')
    mockToken()
    mockFetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ code: 0 }), text: async () => '' })
    await ch.send({ to: 'oc_group_1', from: 'user-1', text: 'hi' })
    const sendCall = mockFetch.mock.calls[1] as [string, RequestInit]
    expect(String(sendCall[0])).toContain('https://open.larksuite.com/open-apis/im/v1/messages?receive_id_type=chat_id')
  })
})


describe('inc-256: om_ 原生锚点纪律(isFeishuNativeMessageId)', () => {
  it('om_ 前缀 → 原样保留(仅 trim)', () => {
    expect(isFeishuNativeMessageId('om_abc123')).toBe('om_abc123')
    expect(isFeishuNativeMessageId('  om_x  ')).toBe('om_x')
  })

  it('非原生 id → undefined(内部 UUID 不是合法回复锚点, reply 端点会以 99992354 拒绝; openclaw normalizeFeishuNativeMessageId 等价)', () => {
    expect(isFeishuNativeMessageId('550e8400-e29b-41d4-a716-446655440000')).toBeUndefined()
    expect(isFeishuNativeMessageId('om')).toBeUndefined()
    expect(isFeishuNativeMessageId('')).toBeUndefined()
    expect(isFeishuNativeMessageId(undefined)).toBeUndefined()
    expect(isFeishuNativeMessageId(123)).toBeUndefined()
  })
})

describe('inc-299: FeishuChannel.listMessageReactions 反应读取原语', () => {
  it('单页 → 按 emoji_type 聚合(count = 实例数, operators = 逐实例明细)', async () => {
    const ch = enabledFeishu()
    mockToken()
    mockFetch.mockResolvedValueOnce({
      ok: true, status: 200,
      json: async () => ({ code: 0, data: { items: [
        { reaction_id: 'rc_1', reaction_type: { emoji_type: 'THUMBSUP' }, operator: { operator_type: 'user', operator_id: 'ou_1' } },
        { reaction_id: 'rc_2', reaction_type: { emoji_type: 'THUMBSUP' }, operator: { operator_type: 'app', operator_id: 'cli_1' } },
        { reaction_id: 'rc_3', reaction_type: { emoji_type: 'OK' }, operator: { operator_type: 'user', operator_id: 'ou_2' } },
      ], has_more: false } }),
      text: async () => '',
    })
    const rows = await ch.listMessageReactions({ chatRef: 'oc_1', messageRef: 'om_1' })
    expect(mockFetch).toHaveBeenCalledTimes(2) // token + list
    const listCall = mockFetch.mock.calls[1] as [string, RequestInit]
    expect(String(listCall[0])).toBe('https://open.feishu.cn/open-apis/im/v1/messages/om_1/reactions')
    expect(listCall[1].method).toBe('GET')
    expect((listCall[1].headers as Record<string, string>).Authorization).toBe('Bearer t-abc')
    expect(rows).toEqual([
      { emoji: 'THUMBSUP', count: 2, operators: [{ id: 'ou_1', kind: 'user' }, { id: 'cli_1', kind: 'app' }] },
      { emoji: 'OK', count: 1, operators: [{ id: 'ou_2', kind: 'user' }] },
    ])
  })

  it('分页聚合 + 环守卫: 重复 page_token 抛错(openclaw 等价)', async () => {
    const ch = enabledFeishu()
    mockToken()
    mockFetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ code: 0, data: { items: [{ reaction_id: 'rc_1', reaction_type: { emoji_type: 'THUMBSUP' }, operator: { operator_type: 'user', operator_id: 'ou_1' } }], has_more: true, page_token: 'pt_1' } }), text: async () => '' })
    mockFetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ code: 0, data: { items: [{ reaction_id: 'rc_2', reaction_type: { emoji_type: 'THUMBSUP' }, operator: { operator_type: 'unknown' } }], has_more: true, page_token: 'pt_1' } }), text: async () => '' })
    await expect(ch.listMessageReactions({ chatRef: 'oc_1', messageRef: 'om_1' })).rejects.toThrow(/重复 page token/)
    expect(mockFetch).toHaveBeenCalledTimes(3) // token + 两页
    const page2 = mockFetch.mock.calls[2] as [string, RequestInit]
    expect(String(page2[0])).toContain('page_token=pt_1')
  })

  it('has_more 而 page_token 缺位 → 抛错(openclaw 分页纪律)', async () => {
    const ch = enabledFeishu()
    mockToken()
    mockFetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ code: 0, data: { items: [], has_more: true } }), text: async () => '' })
    await expect(ch.listMessageReactions({ chatRef: 'oc_1', messageRef: 'om_1' })).rejects.toThrow(/缺 next page token/)
  })

  it('operator 缺位 → unknown/空 id(不编造); 空 emoji_type 行跳过', async () => {
    const ch = enabledFeishu()
    mockToken()
    mockFetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ code: 0, data: { items: [{ reaction_id: 'rc_1', reaction_type: { emoji_type: 'OK' } }, { reaction_id: 'rc_2', reaction_type: {} }], has_more: false } }), text: async () => '' })
    const rows = await ch.listMessageReactions({ chatRef: 'oc_1', messageRef: 'om_1' })
    expect(rows).toEqual([{ emoji: 'OK', count: 1, operators: [{ id: '', kind: 'unknown' }] }])
  })

  it('未配置 → 抛错(与 reaction 同纪律)', async () => {
    IMConfigStore.getInstance().set('im-feishu', { enabled: false, appId: '', appSecret: '' })
    const ch = new FeishuChannel('im-feishu')
    await expect(ch.listMessageReactions({ chatRef: 'oc_1', messageRef: 'om_1' })).rejects.toThrow()
    expect(mockFetch).not.toHaveBeenCalled()
  })
})

describe('inc-303: 飞书族 setPinned 置顶原语(openclaw pins.ts 融合等价)', () => {
  it('pin → POST im/v1/pins {message_id}(Bearer 鉴权)', async () => {
    const ch = enabledFeishu()
    mockToken()
    mockFetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ code: 0, data: { pin: { message_id: 'om_1' } } }), text: async () => '' })
    await ch.setPinned({ chatRef: 'oc_1', messageRef: 'om_1', pinned: true })
    expect(mockFetch).toHaveBeenCalledTimes(2)
    const call = mockFetch.mock.calls[1] as [string, RequestInit]
    expect(String(call[0])).toBe('https://open.feishu.cn/open-apis/im/v1/pins')
    expect(call[1].method).toBe('POST')
    expect((call[1].headers as Record<string, string>).Authorization).toBe('Bearer t-abc')
    expect(JSON.parse(String(call[1].body))).toEqual({ message_id: 'om_1' })
  })

  it('unpin → DELETE im/v1/pins/{message_id}(无 body)', async () => {
    const ch = enabledFeishu()
    mockToken()
    mockFetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ code: 0, data: {} }), text: async () => '' })
    await ch.setPinned({ chatRef: 'oc_1', messageRef: 'om_1', pinned: false })
    const call = mockFetch.mock.calls[1] as [string, RequestInit]
    expect(String(call[0])).toBe('https://open.feishu.cn/open-apis/im/v1/pins/om_1')
    expect(call[1].method).toBe('DELETE')
    expect(call[1].body).toBeUndefined()
  })

  it('Lark 域委托同口径(域注入点差异唯一)', async () => {
    IMConfigStore.getInstance().set('im-lark', { enabled: true, appId: 'cli_1', appSecret: 'secret_1' })
    const ch = new LarkChannel('im-lark')
    mockToken()
    mockFetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ code: 0, data: { pin: { message_id: 'om_1' } } }), text: async () => '' })
    await ch.setPinned({ chatRef: 'oc_1', messageRef: 'om_1', pinned: true })
    const call = mockFetch.mock.calls[1] as [string, RequestInit]
    expect(String(call[0])).toContain('/open-apis/im/v1/pins')
    expect(call[1].method).toBe('POST')
  })

  it('平台 code !== 0 → 抛错透传; 未配置 → 抛错不发请求', async () => {
    const ch = enabledFeishu()
    mockToken()
    mockFetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ code: 234001, msg: 'pin failed', data: {} }), text: async () => '' })
    await expect(ch.setPinned({ chatRef: 'oc_1', messageRef: 'om_1', pinned: true })).rejects.toThrow(/pin failed/)
    IMConfigStore.getInstance().set('im-feishu', { enabled: false, appId: '', appSecret: '' })
    const ch2 = new FeishuChannel('im-feishu')
    await expect(ch2.setPinned({ chatRef: 'oc_1', messageRef: 'om_1', pinned: true })).rejects.toThrow()
  })
})

describe('inc-305: 飞书族消息编辑/删除原语(openclaw send.ts/streaming-card.ts 融合等价)', () => {
  it('editMessage → PATCH im/v1/messages/{id} {msg_type:text, content:{text}}(Bearer 鉴权)', async () => {
    const ch = enabledFeishu()
    mockToken()
    mockFetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ code: 0, data: {} }), text: async () => '' })
    await ch.editMessage({ chatRef: 'oc_1', messageRef: 'om_1', text: '新内容' })
    expect(mockFetch).toHaveBeenCalledTimes(2)
    const call = mockFetch.mock.calls[1] as [string, RequestInit]
    expect(String(call[0])).toBe('https://open.feishu.cn/open-apis/im/v1/messages/om_1')
    expect(call[1].method).toBe('PATCH')
    expect((call[1].headers as Record<string, string>).Authorization).toBe('Bearer t-abc')
    expect(JSON.parse(String(call[1].body))).toEqual({ msg_type: 'text', content: JSON.stringify({ text: '新内容' }) })
  })

  it('editMessage 空/全空白 text → 抛错不发请求', async () => {
    const ch = enabledFeishu()
    await expect(ch.editMessage({ chatRef: 'oc_1', messageRef: 'om_1', text: '   ' })).rejects.toThrow(/非空 text/)
    expect(mockFetch).not.toHaveBeenCalled()
  })

  it('deleteMessage → DELETE im/v1/messages/{id}(无 body)', async () => {
    const ch = enabledFeishu()
    mockToken()
    mockFetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ code: 0, data: {} }), text: async () => '' })
    await ch.deleteMessage({ chatRef: 'oc_1', messageRef: 'om_1' })
    const call = mockFetch.mock.calls[1] as [string, RequestInit]
    expect(String(call[0])).toBe('https://open.feishu.cn/open-apis/im/v1/messages/om_1')
    expect(call[1].method).toBe('DELETE')
    expect(call[1].body).toBeUndefined()
  })

  it('Lark 域委托同口径(域注入点差异唯一)', async () => {
    IMConfigStore.getInstance().set('im-lark', { enabled: true, appId: 'cli_1', appSecret: 'secret_1' })
    const ch = new LarkChannel('im-lark')
    mockToken()
    mockFetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ code: 0, data: {} }), text: async () => '' })
    await ch.deleteMessage({ chatRef: 'oc_1', messageRef: 'om_1' })
    const call = mockFetch.mock.calls[1] as [string, RequestInit]
    expect(String(call[0])).toContain('/open-apis/im/v1/messages/om_1')
    expect(call[1].method).toBe('DELETE')
  })

  it('平台 code !== 0 → 抛错透传; 未配置 → 抛错不发请求', async () => {
    const ch = enabledFeishu()
    mockToken()
    mockFetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ code: 234005, msg: 'message not found', data: {} }), text: async () => '' })
    await expect(ch.deleteMessage({ chatRef: 'oc_1', messageRef: 'om_x' })).rejects.toThrow(/message not found/)
    expect(mockFetch).toHaveBeenCalledTimes(2) // token + 消息删除
    IMConfigStore.getInstance().set('im-feishu', { enabled: false, appId: '', appSecret: '' })
    const ch2 = new FeishuChannel('im-feishu')
    await expect(ch2.editMessage({ chatRef: 'oc_1', messageRef: 'om_1', text: 'x' })).rejects.toThrow()
    expect(mockFetch).toHaveBeenCalledTimes(2) // 未配置通道零请求
  })
})

describe('inc-306: 飞书族置顶存量盘点(openclaw listPinsFeishu 融合等价)', () => {
  it('单页映射: message_id/operator_id/create_time(缺位不造键; 无 message_id 跳过)', async () => {
    const ch = enabledFeishu()
    mockToken()
    mockFetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ code: 0, data: { items: [
      { message_id: 'om_1', operator_id: 'ou_1', create_time: '1733999999' },
      { message_id: 'om_2' },
      { operator_id: 'ou_9' },
    ], has_more: false } }), text: async () => '' })
    const rows = await ch.listPinnedMessages({ chatRef: 'oc_1' })
    expect(rows).toEqual([
      { messageRef: 'om_1', pinnedBy: 'ou_1', pinnedAtMs: 1733999999000 },
      { messageRef: 'om_2' },
    ])
    const call = mockFetch.mock.calls[1] as [string, RequestInit]
    expect(String(call[0])).toContain('/open-apis/im/v1/pins?chat_id=oc_1&page_size=100')
    expect(call[1].method).toBe('GET')
  })

  it('分页环守卫: 重复 page_token 抛错; has_more 缺 token 抛错(openclaw 分页纪律)', async () => {
    const ch = enabledFeishu()
    mockToken()
    mockFetch
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ code: 0, data: { items: [{ message_id: 'om_1' }], has_more: true, page_token: 'pt_1' } }), text: async () => '' })
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ code: 0, data: { items: [], has_more: true, page_token: 'pt_1' } }), text: async () => '' })
    await expect(ch.listPinnedMessages({ chatRef: 'oc_1' })).rejects.toThrow(/重复 page token/)
    expect(mockFetch).toHaveBeenCalledTimes(3) // token + 两页
    mockFetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ code: 0, data: { items: [], has_more: true } }), text: async () => '' })
    await expect(ch.listPinnedMessages({ chatRef: 'oc_1' })).rejects.toThrow(/缺 next page token/)
  })

  it('未配置 → 抛错不发请求', async () => {
    IMConfigStore.getInstance().set('im-feishu', { enabled: false, appId: '', appSecret: '' })
    const ch = new FeishuChannel('im-feishu')
    await expect(ch.listPinnedMessages({ chatRef: 'oc_1' })).rejects.toThrow()
    expect(mockFetch).not.toHaveBeenCalled()
  })
})

describe('inc-310: 飞书族入站反应事件订阅面 + 有界留痕(共享 InboundReactionLedger)', () => {
  it('FeishuChannel onInboundReaction 订阅 → __pushReactionEvent 派发 + 留痕; dispose 退订', () => {
    const ch = new FeishuChannel('fs-rx')
    const seen1: unknown[] = []
    const seen2: unknown[] = []
    const d1 = ch.onInboundReaction((ev) => { seen1.push(ev) })
    ch.onInboundReaction((ev) => { seen2.push(ev) })
    ch.__pushReactionEvent({ chatRef: 'oc_1', messageRef: 'om_1', operatorId: 'ou_1', added: ['THUMBSUP'], removed: [] })
    expect(seen1).toHaveLength(1)
    expect(seen2).toHaveLength(1)
    d1.dispose()
    ch.__pushReactionEvent({ chatRef: 'oc_1', messageRef: 'om_2', added: [], removed: ['THUMBSUP'] })
    expect(seen1).toHaveLength(1)
    expect(seen2).toHaveLength(2)
    expect(ch.recentReactionEvents()).toHaveLength(2)
    expect(ch.recentReactionEvents(1)[0].messageRef).toBe('om_2')
  })

  it('LarkChannel 委托同口径(域注入点差异唯一, inc-252 纪律)', () => {
    const ch = new LarkChannel('lark-rx')
    const seen: unknown[] = []
    ch.onInboundReaction((ev) => { seen.push(ev) })
    ch.__pushReactionEvent({ chatRef: 'oc_1', messageRef: 'om_1', added: ['THUMBSUP'], removed: [] })
    expect(seen).toHaveLength(1)
    expect(ch.recentReactionEvents()).toHaveLength(1)
    expect('operatorId' in (seen[0] as object)).toBe(false)
  })
})
