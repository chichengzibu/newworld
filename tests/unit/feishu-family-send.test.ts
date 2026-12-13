/**
 * inc-253: 飞书/Lark 族发送编排测试 —— FeishuFamilySend(openclaw sendReplyOrFallbackDirect 等价)
 * + 引用回复接线 + chat_type 归一。
 *
 * 锁住红线:
 *  ① envelope 诚实纪律: HTTP 200 但 code!==0 → 如实抛错(不谎称成功; openclaw assertFeishuApiSuccess 等价);
 *  ② 引用回复: replyToMessageId → POST {base}/im/v1/messages/{id}/reply(无 receive_id; uuid 去重纪律);
 *  ③ 撤回回落: reply 目标 230011/231003 → 直发回落(openclaw WITHDRAWN_REPLY_ERROR_CODES 等价); 其余错误不回落;
 *  ④ 域参数化: Lark reply URL = apiBaseUrl 或 open.larksuite.com(openclaw resolveSdkDomain 等价);
 *  ⑤ chat_type 归一: topic_group → group(openclaw chat-type.ts normalizeFeishuChatType 等价);
 *  ⑥ InboundBridge 回复目标: 同通道回复携带入站消息 id, 跨通道改道不携带(见 inbound-bridge.test.ts)。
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
import { resolveFeishuConversationType } from '../../electron/channel/FeishuLiveness'
import { isWithdrawnReplyErrorCode, FEISHU_WITHDRAWN_REPLY_ERROR_CODES } from '../../electron/channel/FeishuFamilySend'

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

function enabledLark(): LarkChannel {
  IMConfigStore.getInstance().set('im-lark', { enabled: true, appId: 'cli_1', appSecret: 'secret_1' })
  return new LarkChannel('im-lark')
}

describe('inc-253: envelope 诚实纪律(assertFeishuApiSuccess 等价)', () => {
  it('HTTP 200 但 envelope code!==0 → 如实抛错(不谎称成功)', async () => {
    const ch = enabledFeishu()
    mockToken()
    mockFetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ code: 230002, msg: 'bot not in chat' }), text: async () => '' })
    await expect(ch.send({ to: 'ou_user_1', text: 'hi' })).rejects.toThrow('bot not in chat')
  })

  it('直发成功携带 uuid 去重字段(openclaw message-send.ts 纪律等价)', async () => {
    const ch = enabledFeishu()
    mockToken()
    mockFetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ code: 0 }), text: async () => '' })
    await ch.send({ to: 'oc_group_1', text: 'hi' })
    const sendCall = mockFetch.mock.calls[1] as [string, RequestInit]
    expect(String(sendCall[0])).toContain('/im/v1/messages?receive_id_type=chat_id')
    const body = JSON.parse(String(sendCall[1].body))
    expect(body.receive_id).toBe('oc_group_1')
    expect(body.msg_type).toBe('text')
    expect(JSON.parse(body.content)).toEqual({ text: 'hi' })
    expect(typeof body.uuid).toBe('string')
  })

  it('未启用 → 如实抛错(不发请求)', async () => {
    IMConfigStore.getInstance().set('im-feishu', { enabled: false })
    const ch = new FeishuChannel('im-feishu')
    await expect(ch.send({ to: 'oc_1', text: 'hi' })).rejects.toThrow()
    expect(mockFetch).not.toHaveBeenCalled()
  })
})

describe('inc-253: 引用回复(openclaw sendReplyOrFallbackDirect 等价)', () => {
  it('replyToMessageId → POST {base}/im/v1/messages/{id}/reply(无 receive_id; uuid 去重)', async () => {
    const ch = enabledFeishu()
    mockToken()
    mockFetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ code: 0, data: { message_id: 'om_2' } }), text: async () => '' })
    await ch.send({ to: 'oc_group_1', text: 'hi', replyToMessageId: 'om_1' })
    expect(mockFetch).toHaveBeenCalledTimes(2) // token + reply
    const replyCall = mockFetch.mock.calls[1] as [string, RequestInit]
    expect(String(replyCall[0])).toBe('https://open.feishu.cn/open-apis/im/v1/messages/om_1/reply')
    expect(replyCall[1].method).toBe('POST')
    const body = JSON.parse(String(replyCall[1].body))
    expect(body.msg_type).toBe('text')
    expect(JSON.parse(body.content)).toEqual({ text: 'hi' })
    expect(typeof body.uuid).toBe('string')
    expect(body.receive_id).toBeUndefined()
  })

  it('回复目标已撤回(230011) → 回落直发(openclaw WITHDRAWN_REPLY_ERROR_CODES 等价)', async () => {
    const ch = enabledFeishu()
    mockToken()
    mockFetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ code: 230011, msg: 'message withdrawn' }), text: async () => '' })
    mockFetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ code: 0 }), text: async () => '' })
    await ch.send({ to: 'oc_group_1', text: 'hi', replyToMessageId: 'om_1' })
    expect(mockFetch).toHaveBeenCalledTimes(3) // token + reply + 直发
    const directCall = mockFetch.mock.calls[2] as [string, RequestInit]
    expect(String(directCall[0])).toContain('/im/v1/messages?receive_id_type=chat_id')
  })

  it('231003 同回落直发', async () => {
    const ch = enabledFeishu()
    mockToken()
    mockFetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ code: 231003, msg: 'deleted' }), text: async () => '' })
    mockFetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ code: 0 }), text: async () => '' })
    await ch.send({ to: 'ou_user_1', text: 'hi', replyToMessageId: 'om_1' })
    expect(mockFetch).toHaveBeenCalledTimes(3)
    const directCall = mockFetch.mock.calls[2] as [string, RequestInit]
    expect(String(directCall[0])).toContain('/im/v1/messages?receive_id_type=open_id')
  })

  it('其余错误不回落(如实抛错, 不发直发)', async () => {
    const ch = enabledFeishu()
    mockToken()
    mockFetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ code: 230002, msg: 'bot not in chat' }), text: async () => '' })
    await expect(ch.send({ to: 'oc_group_1', text: 'hi', replyToMessageId: 'om_1' })).rejects.toThrow('bot not in chat')
    expect(mockFetch).toHaveBeenCalledTimes(2) // token + reply(无直发)
  })

  it('回复 HTTP 非 2xx → 如实抛错', async () => {
    const ch = enabledFeishu()
    mockToken()
    mockFetch.mockResolvedValueOnce({ ok: false, status: 500, json: async () => ({}), text: async () => '' })
    await expect(ch.send({ to: 'oc_1', text: 'hi', replyToMessageId: 'om_1' })).rejects.toThrow('reply HTTP 500')
  })

  it('Lark 回复 URL = Lark 域(openclaw resolveSdkDomain 域参数化等价)', async () => {
    const ch = enabledLark()
    mockToken()
    mockFetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ code: 0 }), text: async () => '' })
    await ch.send({ to: 'oc_group_1', text: 'hi', replyToMessageId: 'om_1' })
    const replyCall = mockFetch.mock.calls[1] as [string, RequestInit]
    expect(String(replyCall[0])).toBe('https://open.larksuite.com/open-apis/im/v1/messages/om_1/reply')
  })

  it('apiBaseUrl 覆盖 → 回复用自定义 base(尾斜杠归一)', async () => {
    IMConfigStore.getInstance().set('im-lark', { enabled: true, appId: 'cli_1', appSecret: 'secret_1', apiBaseUrl: 'https://lark-gw.example.com/api/' })
    const ch = new LarkChannel('im-lark')
    mockToken()
    mockFetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ code: 0 }), text: async () => '' })
    await ch.send({ to: 'oc_group_1', text: 'hi', replyToMessageId: 'om_1' })
    const replyCall = mockFetch.mock.calls[1] as [string, RequestInit]
    expect(String(replyCall[0])).toBe('https://lark-gw.example.com/api/open-apis/im/v1/messages/om_1/reply')
  })
})

describe('inc-253: 归一与撤回码(纯函数)', () => {
  it('resolveFeishuConversationType: group/topic_group → group; p2p/undefined/未知 → direct', () => {
    expect(resolveFeishuConversationType('group')).toBe('group')
    expect(resolveFeishuConversationType('topic_group')).toBe('group')
    expect(resolveFeishuConversationType('p2p')).toBe('direct')
    expect(resolveFeishuConversationType(undefined)).toBe('direct')
    expect(resolveFeishuConversationType('unknown')).toBe('direct')
  })

  it('撤回码集合 = {230011, 231003}(openclaw send.ts 原样); 非撤回码/非数字 → false', () => {
    expect(FEISHU_WITHDRAWN_REPLY_ERROR_CODES.has(230011)).toBe(true)
    expect(FEISHU_WITHDRAWN_REPLY_ERROR_CODES.has(231003)).toBe(true)
    expect(FEISHU_WITHDRAWN_REPLY_ERROR_CODES.has(230002)).toBe(false)
    expect(isWithdrawnReplyErrorCode(230011)).toBe(true)
    expect(isWithdrawnReplyErrorCode(231003)).toBe(true)
    expect(isWithdrawnReplyErrorCode(230002)).toBe(false)
    expect(isWithdrawnReplyErrorCode(undefined)).toBe(false)
    expect(isWithdrawnReplyErrorCode('230011')).toBe(false)
  })
})


describe('inc-256: 线程纪律(om_ 锚点 + reply_in_thread + 线程回复不回落顶层)', () => {
  it('非原生锚点(内部 UUID) → 诚实丢弃转直发, 不调用 reply 端点', async () => {
    const ch = enabledFeishu()
    mockToken()
    mockFetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ code: 0 }), text: async () => '' })
    await ch.send({ to: 'oc_1', text: 'hi', replyToMessageId: '550e8400-e29b-41d4-a716-446655440000' })
    expect(mockFetch).toHaveBeenCalledTimes(2) // token + create
    const sendCall = mockFetch.mock.calls[1] as [string, RequestInit]
    expect(String(sendCall[0])).toContain('/im/v1/messages?receive_id_type=')
    expect(String(sendCall[0])).not.toContain('/reply')
  })

  it('原生锚点 + threadId → reply 端点 + reply_in_thread=true(线程钉住)', async () => {
    const ch = enabledFeishu()
    mockToken()
    mockFetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ code: 0, data: { message_id: 'om_2' } }), text: async () => '' })
    await ch.send({ to: 'oc_1', text: 'hi', replyToMessageId: 'om_1', threadId: 'omt_1' })
    const replyCall = mockFetch.mock.calls[1] as [string, RequestInit]
    expect(String(replyCall[0])).toContain('/im/v1/messages/om_1/reply')
    expect(JSON.parse(String(replyCall[1].body)).reply_in_thread).toBe(true)
  })

  it('原生锚点无 threadId → reply 体不含 reply_in_thread 键(既有约定不变)', async () => {
    const ch = enabledFeishu()
    mockToken()
    mockFetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ code: 0 }), text: async () => '' })
    await ch.send({ to: 'oc_1', text: 'hi', replyToMessageId: 'om_1' })
    const replyCall = mockFetch.mock.calls[1] as [string, RequestInit]
    expect(String(replyCall[0])).toContain('/im/v1/messages/om_1/reply')
    expect(JSON.parse(String(replyCall[1].body)).reply_in_thread).toBeUndefined()
  })

  it('线程上下文撤回(230011) → 如实抛错不回落顶层(openclaw send.ts allowTopLevelReplyFallback 等价)', async () => {
    const ch = enabledFeishu()
    mockToken()
    mockFetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ code: 230011, msg: 'message withdrawn' }), text: async () => '' })
    await expect(ch.send({ to: 'oc_1', text: 'hi', replyToMessageId: 'om_1', threadId: 'omt_1' })).rejects.toThrow(/线程回复不回落顶层/)
    expect(mockFetch).toHaveBeenCalledTimes(2) // token + reply; 无直发回落
  })

  it('锚点 trim 纪律: 前后空白 om_x → reply URL 用 om_x', async () => {
    const ch = enabledFeishu()
    mockToken()
    mockFetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ code: 0 }), text: async () => '' })
    await ch.send({ to: 'oc_1', text: 'hi', replyToMessageId: '  om_x  ' })
    expect(String(mockFetch.mock.calls[1][0])).toContain('/im/v1/messages/om_x/reply')
  })
})


describe('inc-257: 话题根锚点(root_id 钉住 + 话题锚定回落)', () => {
  it('无回复锚点 + rootMessageId → create 体携带 root_id(直发话题钉住)', async () => {
    const ch = enabledFeishu()
    mockToken()
    mockFetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ code: 0 }), text: async () => '' })
    await ch.send({ to: 'oc_1', text: 'hi', rootMessageId: 'om_root_1' })
    expect(mockFetch).toHaveBeenCalledTimes(2) // token + create
    const sendCall = mockFetch.mock.calls[1] as [string, RequestInit]
    expect(String(sendCall[0])).toContain('/im/v1/messages?receive_id_type=')
    expect(JSON.parse(String(sendCall[1].body)).root_id).toBe('om_root_1')
  })

  it('rootMessageId 非原生(omt_ 线程 id) → create 体不含 root_id(诚实缺位)', async () => {
    const ch = enabledFeishu()
    mockToken()
    mockFetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ code: 0 }), text: async () => '' })
    await ch.send({ to: 'oc_1', text: 'hi', rootMessageId: 'omt_1' })
    const sendCall = mockFetch.mock.calls[1] as [string, RequestInit]
    expect(JSON.parse(String(sendCall[1].body)).root_id).toBeUndefined()
  })

  it('线程回复撤回 + 话题根不同于锚点 → 回落 root_id 锚定直发(仍在话题内, 不抛错)', async () => {
    const ch = enabledFeishu()
    mockToken()
    mockFetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ code: 230011, msg: 'message withdrawn' }), text: async () => '' })
    mockFetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ code: 0 }), text: async () => '' })
    await ch.send({ to: 'oc_1', text: 'hi', replyToMessageId: 'om_1', threadId: 'omt_1', rootMessageId: 'om_root_9' })
    expect(mockFetch).toHaveBeenCalledTimes(3) // token + reply + create(话题锚定)
    const createCall = mockFetch.mock.calls[2] as [string, RequestInit]
    expect(String(createCall[0])).toContain('/im/v1/messages?receive_id_type=')
    expect(JSON.parse(String(createCall[1].body)).root_id).toBe('om_root_9')
  })

  it('线程回复撤回 + 话题根 === 回复锚点 → 如实抛错不回落(openclaw anchor !== rootId 条件)', async () => {
    const ch = enabledFeishu()
    mockToken()
    mockFetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ code: 230011, msg: 'message withdrawn' }), text: async () => '' })
    await expect(ch.send({ to: 'oc_1', text: 'hi', replyToMessageId: 'om_1', threadId: 'omt_1', rootMessageId: 'om_1' })).rejects.toThrow(/线程回复不回落顶层/)
    expect(mockFetch).toHaveBeenCalledTimes(2) // token + reply; 无回落
  })

  it('非线程撤回回落 + rootMessageId → 回落 create 携带 root_id(openclaw sendDirect 复用 params rootId)', async () => {
    const ch = enabledFeishu()
    mockToken()
    mockFetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ code: 230011, msg: 'message withdrawn' }), text: async () => '' })
    mockFetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ code: 0 }), text: async () => '' })
    await ch.send({ to: 'oc_1', text: 'hi', replyToMessageId: 'om_1', rootMessageId: 'om_root_9' })
    expect(mockFetch).toHaveBeenCalledTimes(3) // token + reply + create
    const createCall = mockFetch.mock.calls[2] as [string, RequestInit]
    expect(JSON.parse(String(createCall[1].body)).root_id).toBe('om_root_9')
  })
})

describe('inc-288: 平台回执面(send 回报单消息回执全集)', () => {
  it('直发成功 → 回报 data.message_id 单消息回执(openclaw platformMessageIds 等价)', async () => {
    const ch = enabledFeishu()
    mockToken()
    mockFetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ code: 0, data: { message_id: 'om_direct_1' } }), text: async () => '' })
    const receipt = await ch.send({ to: 'oc_group_1', text: 'hi' })
    expect(receipt).toEqual({ platformMessageIds: ['om_direct_1'] })
  })

  it('引用回复成功 → 回报 reply 端点 data.message_id', async () => {
    const ch = enabledFeishu()
    mockToken()
    mockFetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ code: 0, data: { message_id: 'om_reply_9' } }), text: async () => '' })
    const receipt = await ch.send({ to: 'oc_group_1', text: 'hi', replyToMessageId: 'om_target_1' })
    expect(receipt).toEqual({ platformMessageIds: ['om_reply_9'] })
  })

  it('响应缺 data.message_id → 如实返回 undefined(无身份不回执)', async () => {
    const ch = enabledFeishu()
    mockToken()
    mockFetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ code: 0 }), text: async () => '' })
    const receipt = await ch.send({ to: 'oc_group_1', text: 'hi' })
    expect(receipt).toBeUndefined()
  })

  it('撤回回落直发 → 回报回落直发 message_id(回执跟随实际投递面)', async () => {
    const ch = enabledFeishu()
    mockToken()
    mockFetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ code: 230011, msg: 'message withdrawn' }), text: async () => '' })
    mockFetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ code: 0, data: { message_id: 'om_fallback_3' } }), text: async () => '' })
    const receipt = await ch.send({ to: 'oc_1', text: 'hi', replyToMessageId: 'om_1' })
    expect(receipt).toEqual({ platformMessageIds: ['om_fallback_3'] })
  })
})
