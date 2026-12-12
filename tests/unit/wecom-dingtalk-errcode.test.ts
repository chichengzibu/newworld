import { describe, it, expect, beforeEach, vi } from 'vitest'

vi.mock('electron-log', () => ({
  default: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, transports: { file: { resolvePathFn: () => {}, maxSize: 0, format: '' }, console: { level: 'info' } } },
}))

/**
 * inc-241: 企微/钉钉业务错误 errcode 检测 —— 两平台业务失败返回 HTTP 200 + errcode≠0(官方 API 语义),
 * 此前只查 res.ok 被静默当成功发送; 现在进失败路径(冷却/台账/确定性可见)。
 * 沿用 channel-length-chunk-wiring.test.ts 模式:单例重置 + vi.stubGlobal('fetch') 按 URL 分支应答。
 */
import { WechatWorkChannel } from '../../electron/channel/WechatWorkChannel'
import { DingTalkChannel } from '../../electron/channel/DingTalkChannel'
import { IMConfigStore } from '../../electron/channel/IMConfigStore'

function mockRoute(sendBody: unknown): void {
  vi.stubGlobal('fetch', vi.fn(async (url: string | URL) => {
    const u = String(url)
    if (u.includes('gettoken')) {
      return { ok: true, status: 200, json: async () => ({ errcode: 0, errmsg: 'ok', access_token: 'tk', expires_in: 7200 }) } as unknown as Response
    }
    return { ok: true, status: 200, json: async () => sendBody } as unknown as Response
  }))
}

beforeEach(() => {
  ;(IMConfigStore as unknown as { instance: unknown }).instance = null
})

describe('inc-241: 企微 message/send 业务错误检测', () => {
  it('HTTP 200 + errcode 45009 → 抛错(不再静默成功)', async () => {
    IMConfigStore.getInstance().set('im-wechat-work' as never, { enabled: true, corpId: 'corp-1', corpSecret: 'sec-1', agentId: 'agent-1' } as never)
    mockRoute({ errcode: 45009, errmsg: 'api freq out of limit' })
    const ch = new WechatWorkChannel('wecom-errcode-test')
    await expect(ch.send({ id: 'm1', channel: 'wechat-work', from: 'u', to: 't1', text: 'hi', ts: 0 } as never)).rejects.toThrow('errcode 45009')
  })

  it('HTTP 200 + errcode 0 → 正常成功', async () => {
    IMConfigStore.getInstance().set('im-wechat-work' as never, { enabled: true, corpId: 'corp-1', corpSecret: 'sec-1', agentId: 'agent-1' } as never)
    mockRoute({ errcode: 0, errmsg: 'ok' })
    const ch = new WechatWorkChannel('wecom-ok-test')
    await expect(ch.send({ id: 'm1', channel: 'wechat-work', from: 'u', to: 't1', text: 'hi', ts: 0 } as never)).resolves.toBeUndefined()
  })
})

describe('inc-241: 钉钉 asyncsend_v2 业务错误检测', () => {
  it('HTTP 200 + errcode 60011 → 抛错(不再静默成功)', async () => {
    IMConfigStore.getInstance().set('im-dingtalk' as never, { enabled: true, appKey: 'ak', appSecret: 'as' } as never)
    mockRoute({ errcode: 60011, errmsg: 'no permission' })
    const ch = new DingTalkChannel('ding-errcode-test')
    await expect(ch.send({ id: 'm1', channel: 'dingtalk', from: 'u', to: 't1', text: 'hi', ts: 0 } as never)).rejects.toThrow('errcode 60011')
  })

  it('HTTP 200 + errcode 0 → 正常成功(异步任务受理)', async () => {
    IMConfigStore.getInstance().set('im-dingtalk' as never, { enabled: true, appKey: 'ak', appSecret: 'as' } as never)
    mockRoute({ errcode: 0, errmsg: 'ok' })
    const ch = new DingTalkChannel('ding-ok-test')
    await expect(ch.send({ id: 'm1', channel: 'dingtalk', from: 'u', to: 't1', text: 'hi', ts: 0 } as never)).resolves.toBeUndefined()
  })
})
