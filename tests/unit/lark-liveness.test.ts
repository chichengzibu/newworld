/**
 * inc-252: Lark 活性原语测试 —— LarkChannel.reaction/typing 经 FeishuFamilyLiveness(openclaw 单实现双域等价)。
 *
 * 锁住红线(与飞书 feishu-liveness.test.ts 同构; Lark 域 = open.larksuite.com / apiBaseUrl 覆盖):
 *  ① reaction add → POST {base}/im/v1/messages/{id}/reactions {reaction_type:{emoji_type}} 记录 reaction_id; remove → DELETE;
 *     未知键如实抛错(add 须先于 remove); 未映射字形如实抛错(封闭枚举);
 *  ② typing start → 给入站消息加 "Typing" 反应; reactionId 状态抑制重复附加(keepalive no-op); stop → 移除并清状态;
 *  ③ backoff 99991400 + HTTP 429 → FeishuBackoffError(跳闸纪律); 瞬态失败 → resolve(吞没记录, keepalive 重试);
 *  ④ 未启用 / 无 msgRef / token 瞬态缺失 → no-op(活性信号永不抛错); apiBaseUrl 覆盖生效(域参数化)。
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

import { LarkChannel } from '../../electron/channel/LarkChannel'
import { IMConfigStore } from '../../electron/channel/IMConfigStore'
import { FeishuBackoffError } from '../../electron/channel/FeishuLiveness'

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

function enabledLark(): LarkChannel {
  IMConfigStore.getInstance().set('im-lark', { enabled: true, appId: 'cli_1', appSecret: 'secret_1' })
  return new LarkChannel('im-lark')
}

describe('inc-252: LarkChannel.reaction (FeishuFamilyLiveness shared, Lark domain)', () => {
  it('add → POST {base}/im/v1/messages/{id}/reactions {reaction_type:{emoji_type:GLANCE}} 并记录 reaction_id', async () => {
    const ch = enabledLark()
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
    expect(String(reactionCall[0])).toBe('https://open.larksuite.com/open-apis/im/v1/messages/om_1/reactions')
    expect(reactionCall[1].method).toBe('POST')
    expect((reactionCall[1].headers as Record<string, string>).Authorization).toBe('Bearer t-abc')
    expect(JSON.parse(String(reactionCall[1].body))).toEqual({ reaction_type: { emoji_type: 'GLANCE' } })
  })

  it('remove → DELETE reactions/{reaction_id}; 记录清除后再移除如实抛错', async () => {
    const ch = enabledLark()
    mockToken()
    mockFetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ code: 0, data: { reaction_id: 'rc_1' } }), text: async () => '' })
    await ch.reaction('add', { chatRef: 'oc_1', messageRef: 'om_1', emoji: '👀' })
    mockFetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ code: 0 }), text: async () => '' })
    await ch.reaction('remove', { chatRef: 'oc_1', messageRef: 'om_1', emoji: '👀' })
    const delCall = mockFetch.mock.calls[2] as [string, RequestInit]
    expect(String(delCall[0])).toBe('https://open.larksuite.com/open-apis/im/v1/messages/om_1/reactions/rc_1')
    expect(delCall[1].method).toBe('DELETE')
    await expect(ch.reaction('remove', { chatRef: 'oc_1', messageRef: 'om_1', emoji: '👀' })).rejects.toThrow()
  })

  it('remove 未经 add → 如实抛错(无记录, 不发请求)', async () => {
    const ch = enabledLark()
    await expect(ch.reaction('remove', { chatRef: 'oc_1', messageRef: 'om_1', emoji: '👀' })).rejects.toThrow()
    expect(mockFetch).not.toHaveBeenCalled()
  })

  it('未映射字形 → 如实抛错(封闭枚举, 不发请求)', async () => {
    const ch = enabledLark()
    await expect(ch.reaction('add', { chatRef: 'oc_1', messageRef: 'om_1', emoji: '✨' })).rejects.toThrow()
    expect(mockFetch).not.toHaveBeenCalled()
  })

  it('envelope code!==0 → 如实抛错(不谎称成功)', async () => {
    const ch = enabledLark()
    mockToken()
    mockFetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ code: 230002, msg: 'bot not in chat' }), text: async () => '' })
    await expect(ch.reaction('add', { chatRef: 'oc_1', messageRef: 'om_1', emoji: '👀' })).rejects.toThrow('bot not in chat')
  })

  it('HTTP 非 2xx → 如实抛错(LarkChannel 标签前缀)', async () => {
    const ch = enabledLark()
    mockToken()
    mockFetch.mockResolvedValueOnce({ ok: false, status: 500, json: async () => ({}), text: async () => 'err' })
    await expect(ch.reaction('add', { chatRef: 'oc_1', messageRef: 'om_1', emoji: '👀' })).rejects.toThrow('HTTP 500')
  })

  it('code 0 但无 reaction_id → 如实抛错(openclaw addReactionFeishu 纪律)', async () => {
    const ch = enabledLark()
    mockToken()
    mockFetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ code: 0, data: {} }), text: async () => '' })
    await expect(ch.reaction('add', { chatRef: 'oc_1', messageRef: 'om_1', emoji: '👀' })).rejects.toThrow('reaction_id')
  })

  it('未启用 → 如实抛错(不发请求)', async () => {
    IMConfigStore.getInstance().set('im-lark', { enabled: false })
    const ch = new LarkChannel('im-lark')
    await expect(ch.reaction('add', { chatRef: 'oc_1', messageRef: 'om_1', emoji: '👀' })).rejects.toThrow()
    expect(mockFetch).not.toHaveBeenCalled()
  })

  it('apiBaseUrl 覆盖 → 反应请求用自定义 base(openclaw resolveSdkDomain 域参数化等价)', async () => {
    IMConfigStore.getInstance().set('im-lark', { enabled: true, appId: 'cli_1', appSecret: 'secret_1', apiBaseUrl: 'https://lark-gateway.example.com/api/' })
    const ch = new LarkChannel('im-lark')
    mockToken()
    mockFetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ code: 0, data: { reaction_id: 'rc_9' } }), text: async () => '' })
    await ch.reaction('add', { chatRef: 'oc_1', messageRef: 'om_1', emoji: '👀' })
    const reactionCall = mockFetch.mock.calls[1] as [string, RequestInit]
    expect(String(reactionCall[0])).toBe('https://lark-gateway.example.com/api/open-apis/im/v1/messages/om_1/reactions')
  })
})

describe('inc-252: LarkChannel.typing (FeishuFamilyLiveness shared, Lark domain)', () => {
  it('start → 给入站消息加 "Typing" 反应; 重复 start(keepalive tick)为 no-op', async () => {
    const ch = enabledLark()
    mockToken()
    mockFetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ code: 0, data: { reaction_id: 'tr_1' } }), text: async () => '' })
    await ch.typing('start', 'ou_sender', 'om_1')
    expect(mockFetch).toHaveBeenCalledTimes(2) // token + Typing 反应
    const addCall = mockFetch.mock.calls[1] as [string, RequestInit]
    expect(String(addCall[0])).toBe('https://open.larksuite.com/open-apis/im/v1/messages/om_1/reactions')
    expect(addCall[1].method).toBe('POST')
    expect(JSON.parse(String(addCall[1].body))).toEqual({ reaction_type: { emoji_type: 'Typing' } })
    // 重复 start(keepalive tick): reactionId 已在 → no-op 不发请求(重复附加每次触发新推送)
    await ch.typing('start', 'ou_sender', 'om_1')
    expect(mockFetch).toHaveBeenCalledTimes(2)
  })

  it('stop → 移除 "Typing" 反应并清状态; 再 stop no-op', async () => {
    const ch = enabledLark()
    mockToken()
    mockFetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ code: 0, data: { reaction_id: 'tr_1' } }), text: async () => '' })
    await ch.typing('start', 'ou_sender', 'om_1')
    mockFetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ code: 0 }), text: async () => '' })
    await ch.typing('stop', 'ou_sender', 'om_1')
    const delCall = mockFetch.mock.calls[2] as [string, RequestInit]
    expect(String(delCall[0])).toBe('https://open.larksuite.com/open-apis/im/v1/messages/om_1/reactions/tr_1')
    expect(delCall[1].method).toBe('DELETE')
    await ch.typing('stop', 'ou_sender', 'om_1')
    expect(mockFetch).toHaveBeenCalledTimes(3) // 状态已清 → no-op
  })

  it('响应 backoff 码 → 抛 FeishuBackoffError(跳闸纪律); 状态未记录, 再 start 重试', async () => {
    const ch = enabledLark()
    mockToken()
    mockFetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ code: 99991400, msg: 'rate limit' }), text: async () => '' })
    await expect(ch.typing('start', 'ou_sender', 'om_1')).rejects.toBeInstanceOf(FeishuBackoffError)
    mockFetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ code: 99991400, msg: 'rate limit' }), text: async () => '' })
    await expect(ch.typing('start', 'ou_sender', 'om_1')).rejects.toBeInstanceOf(FeishuBackoffError)
    expect(mockFetch).toHaveBeenCalledTimes(3)
  })

  it('HTTP 429 → 抛 FeishuBackoffError(429)', async () => {
    const ch = enabledLark()
    mockToken()
    mockFetch.mockResolvedValueOnce({ ok: false, status: 429, json: async () => ({}), text: async () => '' })
    const err = await ch.typing('start', 'ou_sender', 'om_1').catch((e: unknown) => e)
    expect(err).toBeInstanceOf(FeishuBackoffError)
    expect((err as FeishuBackoffError).code).toBe(429)
  })

  it('瞬态失败(非 backoff 码) → resolve 吞没(不杀指示器); 再 start 重试', async () => {
    const ch = enabledLark()
    mockToken()
    mockFetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ code: 230002, msg: 'bot not in chat' }), text: async () => '' })
    await expect(ch.typing('start', 'ou_sender', 'om_1')).resolves.toBeUndefined()
    mockFetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ code: 0, data: { reaction_id: 'tr_2' } }), text: async () => '' })
    await ch.typing('start', 'ou_sender', 'om_1')
    expect(mockFetch).toHaveBeenCalledTimes(3)
  })

  it('无 msgRef / 未启用 → no-op(不发请求)', async () => {
    const ch = enabledLark()
    await ch.typing('start', 'ou_sender')
    expect(mockFetch).not.toHaveBeenCalled()
    IMConfigStore.getInstance().set('im-lark', { enabled: false })
    await ch.typing('start', 'ou_sender', 'om_1')
    expect(mockFetch).not.toHaveBeenCalled()
  })

  it('token 瞬态缺失 → no-op(活性信号永不因 token 问题抛错)', async () => {
    IMConfigStore.getInstance().set('im-lark', { enabled: true, appId: 'cli_1', appSecret: 'secret_1' })
    const ch = new LarkChannel('im-lark')
    mockFetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ code: 1, msg: 'app invalid' }), text: async () => '' })
    await expect(ch.typing('start', 'ou_sender', 'om_1')).resolves.toBeUndefined()
    expect(mockFetch).toHaveBeenCalledTimes(1) // 仅 token 请求
  })
})
