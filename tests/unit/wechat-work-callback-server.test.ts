import { afterEach, describe, expect, it } from 'vitest'
import * as http from 'node:http'
import {
  WECHAT_WORK_CALLBACK_PATH,
  WechatWorkCallbackServer,
  resolveWechatWorkCallbackConfig,
  normalizeCallbackPort,
} from '../../electron/channel/vendor/WechatWorkCallbackServer'
import { encryptWechatWorkPassiveReply } from '../../electron/channel/vendor/WechatWorkCallbackCrypto'
import type { ChannelMessage } from '../../electron/contracts/types'

/** 官方文档 90968 示例(已知答案测试向量,与 wechat-work-callback-crypto.test.ts 同源) */
const KAT = {
  token: 'QDG6eK',
  encodingAesKey: 'jWmYm7qr5nMoAUwZRjGtBxmz3KA1tkAj3ykkR6q2B2C',
  timestamp: '1409659813',
  nonce: '1372623149',
  msgSignature: '477715d11cdb4164915debcba66cb864d751f3e6',
  encrypt: 'RypEvHKD8QQKFhvQ6QleEB4J58tiPdvo+rtK1I9qca6aM/wvqnLSV5zEPeusUiX5L5X/0lWfrf0QADHHhGd3QczcdCUpj911L3vg3W/sYYvuJTs3TUUkSUXxaccAS0qhxchrRYt66wiSpGLYL42aM6A8dTT+6k4aSknmPj48kzJs8qLjvd4Xgpue06DOdnLxAUHzM6+kDZ+HMZfJYuR+LtwGc2hgf5gsijff0ekUNXZiqATP7PF5mZxZ3Izoun1s4zG4LUMnvw2r+KqCKIw+3IQH03v+BCA9nMELNqbSf6tiWSrXJB3LAVGUcallcrw8V2t9EL4EhzJWrQUax5wLVMNS0+rUPA3k22Ncx4XXZS9o0MBH27Bo6BpNelZpS+/uh9KsNlY6bHCmJU9p8g7m3fVKn28H3KDYA5Pl/T8Z1ptDAVe0lXdQ2YoyyH2uyPIGHBZZIs2pDBS8R07+qN+E7Q==',
  receiveId: 'wx5823bf96d3bd56c7',
}

/** 官方示例解密后的明文(284 字节,含真实 \n 换行) */
const KAT_MSG = '<xml><ToUserName><![CDATA[' + KAT.receiveId + ']]></ToUserName>\n<FromUserName><![CDATA[mycreate]]></FromUserName>\n<CreateTime>1409659813</CreateTime>\n<MsgType><![CDATA[text]]></MsgType>\n<Content><![CDATA[hello]]></Content>\n<MsgId>4561255354251345929</MsgId>\n<AgentID>218</AgentID>\n</xml>'

const CONFIG = {
  corpId: 'ww-test-corpid',
  callbackToken: 'test-token',
  callbackEncodingAesKey: 'jWmYm7qr5nMoAUwZRjGtBxmz3KA1tkAj3ykkR6q2B2C',
}

let activePort = 0
let activeServer: WechatWorkCallbackServer | null = null

interface HarnessOptions {
  /** null = getConfig 返回 undefined(未配置) */
  config?: typeof CONFIG | null
  push?: (message: ChannelMessage) => void | Promise<void>
  /** true = 不提供注入点(503 路径) */
  noPush?: boolean
  maxBodyBytes?: number
}

interface Harness {
  port: number
  pushed: ChannelMessage[]
  server: WechatWorkCallbackServer
}

async function startHarness(options: HarnessOptions = {}): Promise<Harness> {
  const pushed: ChannelMessage[] = []
  const config = options.config === null ? undefined : { ...CONFIG, ...options.config }
  const server = new WechatWorkCallbackServer({
    getConfig: () => config,
    ...(options.noPush
      ? {}
      : { pushMessage: options.push ?? ((message: ChannelMessage) => { pushed.push(message) }) }),
    host: '127.0.0.1',
    port: 0,
    ...(options.maxBodyBytes !== undefined ? { maxBodyBytes: options.maxBodyBytes } : {}),
  })
  const result = await server.start()
  if (!result.ok) throw new Error('harness start failed: ' + result.error)
  activeServer = server
  activePort = server.getStatus().port
  return { port: activePort, pushed, server }
}

afterEach(async () => {
  if (activeServer) {
    await activeServer.stop()
    activeServer = null
  }
  activePort = 0
})

/** 自洽加密请求体 + query(测试构造;签名算法与内核一致) */
function encryptRequest(msg: string, overrides: {
  token?: string
  receiveId?: string
  timestamp?: string
  nonce?: string
} = {}): { body: string; query: string } {
  const token = overrides.token ?? CONFIG.callbackToken
  const timestamp = overrides.timestamp ?? '1700000000'
  const nonce = overrides.nonce ?? '42'
  const receiveId = overrides.receiveId ?? CONFIG.corpId
  const encrypted = encryptWechatWorkPassiveReply({
    encodingAesKey: CONFIG.callbackEncodingAesKey,
    token,
    timestamp,
    nonce,
    receiveId,
    msg,
  })
  if (!encrypted) throw new Error('encrypt failed')
  return {
    body: '<xml><Encrypt><![CDATA[' + encrypted.encrypt + ']]></Encrypt></xml>',
    query: 'msg_signature=' + encrypted.signature + '&timestamp=' + timestamp + '&nonce=' + nonce,
  }
}

function textMessageXml(from: string, content: string): string {
  return '<xml><ToUserName><![CDATA[' + CONFIG.corpId + ']]></ToUserName>' +
    '<FromUserName><![CDATA[' + from + ']]></FromUserName>' +
    '<CreateTime>1700000000</CreateTime>' +
    '<MsgType><![CDATA[text]]></MsgType>' +
    '<Content><![CDATA[' + content + ']]></Content>' +
    '<MsgId>1234567890</MsgId>' +
    '<AgentID>218</AgentID></xml>'
}

function request(options: {
  method: string
  path: string
  body?: string
  headers?: Record<string, string>
}): Promise<{ status: number; text: string; allow?: string }> {
  return new Promise((resolve, reject) => {
    const payload = options.body === undefined ? undefined : Buffer.from(options.body, 'utf8')
    const headers: Record<string, string> = { ...options.headers }
    if (payload) headers['content-length'] = String(payload.length)
    const req = http.request({
      host: '127.0.0.1',
      port: activePort,
      path: options.path,
      method: options.method,
      agent: false,
      headers,
    }, (res) => {
      const chunks: Buffer[] = []
      res.on('data', (chunk) => chunks.push(Buffer.from(chunk)))
      res.on('end', () => resolve({
        status: res.statusCode ?? 0,
        text: Buffer.concat(chunks).toString('utf8'),
        ...(res.headers.allow ? { allow: String(res.headers.allow) } : {}),
      }))
    })
    req.on('error', reject)
    if (payload) req.write(payload)
    req.end()
  })
}

describe('WechatWorkCallbackServer —— 官方 KAT 端到端', () => {
  it('GET URL 验证:官方密文 echostr 解出官方明文并原样返回', async () => {
    await startHarness({
      config: {
        corpId: KAT.receiveId,
        callbackToken: KAT.token,
        callbackEncodingAesKey: KAT.encodingAesKey,
      },
    })
    const query = 'msg_signature=' + KAT.msgSignature +
      '&timestamp=' + KAT.timestamp +
      '&nonce=' + KAT.nonce +
      '&echostr=' + encodeURIComponent(KAT.encrypt)
    const res = await request({ method: 'GET', path: WECHAT_WORK_CALLBACK_PATH + '?' + query })
    expect(res.status).toBe(200)
    expect(res.text).toBe(KAT_MSG)
  })

  it('POST 消息接收:官方密文端到端解密、字段映射与注入正确', async () => {
    const harness = await startHarness({
      config: {
        corpId: KAT.receiveId,
        callbackToken: KAT.token,
        callbackEncodingAesKey: KAT.encodingAesKey,
      },
    })
    const body = '<xml><Encrypt><![CDATA[' + KAT.encrypt + ']]></Encrypt></xml>'
    const query = 'msg_signature=' + KAT.msgSignature +
      '&timestamp=' + KAT.timestamp +
      '&nonce=' + KAT.nonce
    const res = await request({
      method: 'POST',
      path: WECHAT_WORK_CALLBACK_PATH + '?' + query,
      body,
      headers: { 'content-type': 'text/xml' },
    })
    expect(res.status).toBe(200)
    expect(res.text).toBe('success')
    expect(harness.pushed).toEqual([{ to: 'mycreate', from: 'mycreate', text: 'hello', receivedAt: 1409659813000 }])
    expect(harness.server.getStatus().accepted).toBe(1)
  })
})

describe('消息接收与字段映射', () => {
  it('中文文本消息:解密 → 映射 → 注入 → "success"', async () => {
    const harness = await startHarness()
    const { body, query } = encryptRequest(textMessageXml('zhangsan', '你好，世界'))
    const res = await request({
      method: 'POST',
      path: WECHAT_WORK_CALLBACK_PATH + '?' + query,
      body,
      headers: { 'content-type': 'text/xml' },
    })
    expect(res.status).toBe(200)
    expect(res.text).toBe('success')
    expect(harness.pushed).toEqual([{ to: 'zhangsan', from: 'zhangsan', text: '你好，世界', receivedAt: 1700000000000 }])
    expect(harness.server.getStatus().accepted).toBe(1)
  })

  it('inc-237: CreateTime 缺位 → receivedAt undefined(路由到达盖印兜底)', async () => {
    const harness = await startHarness()
    const xml = '<xml><ToUserName><![CDATA[' + CONFIG.corpId + ']]></ToUserName>' +
      '<FromUserName><![CDATA[noTime]]></FromUserName>' +
      '<MsgType><![CDATA[text]]></MsgType>' +
      '<Content><![CDATA[hi]]></Content>' +
      '<MsgId>999</MsgId></xml>'
    const { body, query } = encryptRequest(xml)
    const res = await request({
      method: 'POST',
      path: WECHAT_WORK_CALLBACK_PATH + '?' + query,
      body,
      headers: { 'content-type': 'text/xml' },
    })
    expect(res.status).toBe(200)
    expect(harness.pushed).toHaveLength(1)
    expect(harness.pushed[0].receivedAt).toBeUndefined()
  })
  it('事件等非文本消息:确认但不注入', async () => {
    const harness = await startHarness()
    const xml = '<xml><ToUserName><![CDATA[' + CONFIG.corpId + ']]></ToUserName>' +
      '<FromUserName><![CDATA[zhangsan]]></FromUserName>' +
      '<CreateTime>1700000000</CreateTime>' +
      '<MsgType><![CDATA[event]]></MsgType>' +
      '<Event><![CDATA[subscribe]]></Event></xml>'
    const { body, query } = encryptRequest(xml)
    const res = await request({
      method: 'POST',
      path: WECHAT_WORK_CALLBACK_PATH + '?' + query,
      body,
    })
    expect(res.status).toBe(200)
    expect(res.text).toBe('success')
    expect(harness.pushed).toHaveLength(0)
    expect(harness.server.getStatus().accepted).toBe(1)
  })

  it('缺 FromUserName → 400 INVALID_MESSAGE 且不注入', async () => {
    const harness = await startHarness()
    const xml = '<xml><ToUserName><![CDATA[' + CONFIG.corpId + ']]></ToUserName>' +
      '<MsgType><![CDATA[text]]></MsgType><Content><![CDATA[hello]]></Content></xml>'
    const { body, query } = encryptRequest(xml)
    const res = await request({
      method: 'POST',
      path: WECHAT_WORK_CALLBACK_PATH + '?' + query,
      body,
    })
    expect(res.status).toBe(400)
    expect(res.text).toBe('INVALID_MESSAGE')
    expect(harness.pushed).toHaveLength(0)
  })

  it('Content 超 64K → 400 失败关闭(不截断注入)', async () => {
    const harness = await startHarness()
    const { body, query } = encryptRequest(textMessageXml('zhangsan', 'x'.repeat(64 * 1024 + 1)))
    const res = await request({
      method: 'POST',
      path: WECHAT_WORK_CALLBACK_PATH + '?' + query,
      body,
    })
    expect(res.status).toBe(400)
    expect(harness.pushed).toHaveLength(0)
  })

  it('篡改密文(保留原签名)→ 401 DECRYPT_INVALID_SIGNATURE 且不注入', async () => {
    const harness = await startHarness()
    const { body, query } = encryptRequest(textMessageXml('zhangsan', 'hello'))
    const marker = '<![CDATA['
    const idx = body.indexOf(marker)
    const first = body[idx + marker.length]
    const flipped = first === 'A' ? 'B' : 'A'
    const tampered = body.slice(0, idx + marker.length) + flipped + body.slice(idx + marker.length + 1)
    const res = await request({
      method: 'POST',
      path: WECHAT_WORK_CALLBACK_PATH + '?' + query,
      body: tampered,
    })
    expect(res.status).toBe(401)
    expect(res.text).toBe('DECRYPT_INVALID_SIGNATURE')
    expect(harness.pushed).toHaveLength(0)
  })

  it('receiveid 不符 → 403 DECRYPT_RECEIVEID_MISMATCH 且不注入', async () => {
    const harness = await startHarness()
    const { body, query } = encryptRequest(textMessageXml('zhangsan', 'hello'), {
      receiveId: 'ww-other-corpid',
    })
    const res = await request({
      method: 'POST',
      path: WECHAT_WORK_CALLBACK_PATH + '?' + query,
      body,
    })
    expect(res.status).toBe(403)
    expect(res.text).toBe('DECRYPT_RECEIVEID_MISMATCH')
    expect(harness.pushed).toHaveLength(0)
  })
})

describe('URL 验证失败路径', () => {
  it('篡改 echostr(保留官方签名)→ 401', async () => {
    await startHarness({
      config: {
        corpId: KAT.receiveId,
        callbackToken: KAT.token,
        callbackEncodingAesKey: KAT.encodingAesKey,
      },
    })
    const flipped = (KAT.encrypt[0] === 'A' ? 'B' : 'A') + KAT.encrypt.slice(1)
    const query = 'msg_signature=' + KAT.msgSignature +
      '&timestamp=' + KAT.timestamp +
      '&nonce=' + KAT.nonce +
      '&echostr=' + encodeURIComponent(flipped)
    const res = await request({ method: 'GET', path: WECHAT_WORK_CALLBACK_PATH + '?' + query })
    expect(res.status).toBe(401)
    expect(res.text).toBe('DECRYPT_INVALID_SIGNATURE')
  })

  it('缺 echostr → 400 MISSING_PARAMS', async () => {
    await startHarness()
    const query = 'msg_signature=abc&timestamp=1&nonce=2'
    const res = await request({ method: 'GET', path: WECHAT_WORK_CALLBACK_PATH + '?' + query })
    expect(res.status).toBe(400)
    expect(res.text).toBe('MISSING_PARAMS')
  })

  it('缺 msg_signature → 400 MISSING_PARAMS', async () => {
    await startHarness()
    const res = await request({
      method: 'GET',
      path: WECHAT_WORK_CALLBACK_PATH + '?timestamp=1&nonce=2&echostr=x',
    })
    expect(res.status).toBe(400)
    expect(res.text).toBe('MISSING_PARAMS')
  })
})

describe('端点与配置守卫', () => {
  it('错误路径 → 404 NOT_FOUND', async () => {
    await startHarness()
    const res = await request({ method: 'GET', path: '/wecom/wrong?msg_signature=a&timestamp=1&nonce=2&echostr=x' })
    expect(res.status).toBe(404)
    expect(res.text).toBe('NOT_FOUND')
  })

  it('DELETE → 405 + Allow: GET, POST', async () => {
    await startHarness()
    const res = await request({ method: 'DELETE', path: WECHAT_WORK_CALLBACK_PATH })
    expect(res.status).toBe(405)
    expect(res.allow).toBe('GET, POST')
  })

  it('未配置 → 403 CALLBACK_DISABLED', async () => {
    await startHarness({ config: null })
    const res = await request({
      method: 'GET',
      path: WECHAT_WORK_CALLBACK_PATH + '?msg_signature=a&timestamp=1&nonce=2&echostr=x',
    })
    expect(res.status).toBe(403)
    expect(res.text).toBe('CALLBACK_DISABLED')
  })

  it('无注入点 → 503 DELIVERY_UNAVAILABLE(文本消息也不吞)', async () => {
    const harness = await startHarness({ noPush: true })
    const { body, query } = encryptRequest(textMessageXml('zhangsan', 'hello'))
    const res = await request({
      method: 'POST',
      path: WECHAT_WORK_CALLBACK_PATH + '?' + query,
      body,
    })
    expect(res.status).toBe(503)
    expect(res.text).toBe('DELIVERY_UNAVAILABLE')
    expect(harness.pushed).toHaveLength(0)
  })

  it('注入点抛错 → 500 DELIVERY_FAILED', async () => {
    await startHarness({
      push: () => {
        throw new Error('pipeline boom')
      },
    })
    const { body, query } = encryptRequest(textMessageXml('zhangsan', 'hello'))
    const res = await request({
      method: 'POST',
      path: WECHAT_WORK_CALLBACK_PATH + '?' + query,
      body,
    })
    expect(res.status).toBe(500)
    expect(res.text).toBe('DELIVERY_FAILED')
  })

  it('body 超 maxBodyBytes → 413 PAYLOAD_TOO_LARGE', async () => {
    await startHarness({ maxBodyBytes: 64 })
    const { body, query } = encryptRequest(textMessageXml('zhangsan', 'hello'))
    const res = await request({
      method: 'POST',
      path: WECHAT_WORK_CALLBACK_PATH + '?' + query,
      body,
    })
    expect(res.status).toBe(413)
    expect(res.text).toBe('PAYLOAD_TOO_LARGE')
  })

  it('body 无 Encrypt 字段 → 400 INVALID_BODY', async () => {
    await startHarness()
    const res = await request({
      method: 'POST',
      path: WECHAT_WORK_CALLBACK_PATH + '?msg_signature=a&timestamp=1&nonce=2',
      body: '<xml><Foo>bar</Foo></xml>',
    })
    expect(res.status).toBe(400)
    expect(res.text).toBe('INVALID_BODY')
  })
})

describe('生命周期与状态', () => {
  it('start/stop/isRunning/getStatus 基本契约', async () => {
    const server = new WechatWorkCallbackServer({
      getConfig: () => CONFIG,
      host: '127.0.0.1',
      port: 0,
    })
    activeServer = server
    expect(server.isRunning()).toBe(false)
    const result = await server.start()
    expect(result.ok).toBe(true)
    expect(server.isRunning()).toBe(true)
    const status = server.getStatus()
    expect(status.running).toBe(true)
    expect(status.host).toBe('127.0.0.1')
    expect(status.port).toBeGreaterThan(0)
    expect(status.path).toBe(WECHAT_WORK_CALLBACK_PATH)
    expect(status.accepted).toBe(0)
    expect(status.rejected).toBe(0)
    await server.stop()
    expect(server.isRunning()).toBe(false)
  })

  it('端口被占用 → 第二次 start 优雅失败', async () => {
    const first = new WechatWorkCallbackServer({ getConfig: () => CONFIG, port: 0 })
    activeServer = first
    const firstResult = await first.start()
    expect(firstResult.ok).toBe(true)
    const port = first.getStatus().port
    const second = new WechatWorkCallbackServer({ getConfig: () => CONFIG, port })
    const secondResult = await second.start()
    expect(secondResult.ok).toBe(false)
    if (!secondResult.ok) {
      expect(secondResult.error).toMatch(/EADDRINUSE|listen/i)
    }
  })

  it('resolveWechatWorkCallbackConfig:enabled + 三字段齐全才放行,并 trim', () => {
    const base = {
      channelKind: 'im-wechat-work' as const,
      updatedAt: 0,
      corpId: 'c',
      callbackToken: 't',
      callbackEncodingAesKey: 'k',
    }
    expect(resolveWechatWorkCallbackConfig(undefined)).toBeUndefined()
    expect(resolveWechatWorkCallbackConfig({ ...base, enabled: false })).toBeUndefined()
    expect(resolveWechatWorkCallbackConfig({ ...base, enabled: true, corpId: '  ' })).toBeUndefined()
    expect(resolveWechatWorkCallbackConfig({ ...base, enabled: true, callbackToken: undefined })).toBeUndefined()
    expect(resolveWechatWorkCallbackConfig({ ...base, enabled: true, callbackEncodingAesKey: '' })).toBeUndefined()
    expect(resolveWechatWorkCallbackConfig({ ...base, enabled: true, corpId: ' c ', callbackToken: ' t ', callbackEncodingAesKey: ' k ' })).toEqual({
      corpId: 'c',
      callbackToken: 't',
      callbackEncodingAesKey: 'k',
    })
  })
})

/**
 * inc-26：回调端口归一化与固定监听。
 * 0/缺省 = 每次启动由 OS 自动分配；1-65535 整数 = 固定监听（URL 跨重启稳定）；
 * 非法值一律回落自动分配。
 */
describe('inc-26: 回调端口', () => {
  it('normalizeCallbackPort：纯函数归一化', () => {
    expect(normalizeCallbackPort(undefined)).toBe(0)
    expect(normalizeCallbackPort(null)).toBe(0)
    expect(normalizeCallbackPort(0)).toBe(0)
    expect(normalizeCallbackPort(1)).toBe(1)
    expect(normalizeCallbackPort(39221)).toBe(39221)
    expect(normalizeCallbackPort(65535)).toBe(65535)
    expect(normalizeCallbackPort(-1)).toBe(0)
    expect(normalizeCallbackPort(65536)).toBe(0)
    expect(normalizeCallbackPort(39221.5)).toBe(0)
    expect(normalizeCallbackPort(NaN)).toBe(0)
    expect(normalizeCallbackPort(Infinity)).toBe(0)
    expect(normalizeCallbackPort('39221')).toBe(0)
    expect(normalizeCallbackPort({})).toBe(0)
  })

  it('构造器把非法端口归一为临时端口（不抛错、状态如实）', () => {
    const server = new WechatWorkCallbackServer({ getConfig: () => CONFIG, port: 99999 })
    const status = server.getStatus()
    expect(status.port).toBe(0)
    expect(status.portSource).toBe('ephemeral')
  })

  it('固定端口：绑定指定端口且 portSource=configured', async () => {
    // 先用临时端口探得一个当前空闲端口，释放后按固定端口复用
    const probe = new WechatWorkCallbackServer({ getConfig: () => CONFIG, port: 0 })
    activeServer = probe
    expect((await probe.start()).ok).toBe(true)
    const freePort = probe.getStatus().port
    expect(freePort).toBeGreaterThan(0)
    await probe.stop()
    activeServer = null

    const server = new WechatWorkCallbackServer({ getConfig: () => CONFIG, port: freePort })
    activeServer = server
    const result = await server.start()
    expect(result.ok).toBe(true)
    const status = server.getStatus()
    expect(status.port).toBe(freePort)
    expect(status.portSource).toBe('configured')
  })

  it('默认临时端口：portSource=ephemeral', async () => {
    const harness = await startHarness()
    expect(harness.server.getStatus().portSource).toBe('ephemeral')
  })
})
