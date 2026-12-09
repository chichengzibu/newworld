import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

vi.mock('electron-log', () => ({
  default: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, transports: { file: { resolvePathFn: () => {}, maxSize: 0, format: '' }, console: { level: 'info' } } },
}))

/**
 * inc-36:QQChannel.send 群聊路由
 *
 * 'group:' 前缀 → /v2/groups/{openid}/messages;无前缀 → /v2/users/{openid}/messages(回归不变)。
 * 前缀由 QQGatewayReceiver 入站映射产生,本文件只验证 send 侧路由语义。
 */

import { QQChannel } from '../../electron/channel/QQChannel'
import { IMConfigStore } from '../../electron/channel/IMConfigStore'

let mockFetch: any

beforeEach(() => {
  ;(IMConfigStore as unknown as { instance: unknown }).instance = null
  mockFetch = vi.fn()
  vi.stubGlobal('fetch', mockFetch)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

function mockJsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: vi.fn().mockResolvedValue(body),
    text: vi.fn().mockResolvedValue(JSON.stringify(body)),
  } as unknown as Response
}

function configQQ(enabled = true): void {
  IMConfigStore.getInstance().set('im-qq' as never, { enabled, appId: '1000001', appSecret: 'sec' } as never)
}

describe('inc-36: QQChannel.send 路由', () => {
  it('group: 前缀 → 群聊端点 + msg_type 0 + QQBot 鉴权头', async () => {
    configQQ()
    const ch = new QQChannel()
    mockFetch
      .mockResolvedValueOnce(mockJsonResponse({ access_token: 'tok', expires_in: 7200 }))
      .mockResolvedValueOnce(mockJsonResponse({ msg_id: '1' }))
    await ch.send({ to: 'group:G1', text: '你好' } as any)
    const [url, init] = mockFetch.mock.calls[1]
    expect(url).toBe('https://api.sgroup.qq.com/v2/groups/G1/messages')
    expect(init.method).toBe('POST')
    expect(init.headers.Authorization).toBe('QQBot tok')
    const body = JSON.parse(init.body)
    expect(body.content).toBe('你好')
    expect(body.msg_type).toBe(0)
  })

  it('无前缀 → 单聊端点(回归不变)', async () => {
    configQQ()
    const ch = new QQChannel()
    mockFetch
      .mockResolvedValueOnce(mockJsonResponse({ access_token: 'tok', expires_in: 7200 }))
      .mockResolvedValueOnce(mockJsonResponse({ msg_id: '2' }))
    await ch.send({ to: 'U2', text: '在吗' } as any)
    const [url] = mockFetch.mock.calls[1]
    expect(url).toBe('https://api.sgroup.qq.com/v2/users/U2/messages')
  })

  it('token 业务错误(HTTP 200 + code) → send 抛错', async () => {
    configQQ()
    const ch = new QQChannel()
    mockFetch.mockResolvedValueOnce(mockJsonResponse({ code: 100016, message: 'invalid appid or secret' }))
    await expect(ch.send({ to: 'U2', text: 'x' } as any)).rejects.toThrow(/access_token 获取失败/)
  })
});
