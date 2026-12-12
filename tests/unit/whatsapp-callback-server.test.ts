import { afterEach, describe, expect, it } from 'vitest'
import * as http from 'node:http'
import { createHmac } from 'node:crypto'
import {
  WHATSAPP_CALLBACK_PATH,
  WhatsAppCallbackServer,
  resolveWhatsAppCallbackConfig,
  verifyWhatsAppSignature,
} from '../../electron/channel/vendor/WhatsAppCallbackServer'
import { normalizeCallbackPort } from '../../electron/channel/vendor/CallbackPort'
import type { ChannelMessage } from '../../electron/contracts/types'

/**
 * 固定已知答案向量:body 与签名由 node:crypto 独立计算后硬编码,
 * 与实现路径(HMAC-SHA256 hex + 恒定时间比较)跨实现核对。
 */
const KAT_SECRET = 'whatsapp-test-app-secret'
const KAT_SIGNATURE = '9ba3c362b78ea713f114a4e61bd91596daf7fe56d8db0e4f58af3698739c75bf'
const KAT_BODY = '{"object":"whatsapp_business_account","entry":[{"id":"102290129302442","changes":[{"value":{"messaging_product":"whatsapp","metadata":{"display_phone_number":"15551234567","phone_number_id":"102290129302442"},"contacts":[{"profile":{"name":"Zhang San"},"wa_id":"8613800138000"}],"messages":[{"from":"8613800138000","id":"wamid.KAT0001","timestamp":"1700000000","type":"text","text":{"body":"hello world"}}]},"field":"messages"}]}]}'

const CONFIG = {
  appSecret: KAT_SECRET,
  callbackToken: 'test-verify-token',
  phoneNumberId: '102290129302442',
}

let activePort = 0
let activeServer: WhatsAppCallbackServer | null = null

interface HarnessOptions {
  /** null = getConfig 返回 undefined(未配置) */
  config?: Partial<typeof CONFIG> | null
  push?: (message: ChannelMessage) => void | Promise<void>
  /** true = 不提供注入点(503 路径) */
  noPush?: boolean
  maxBodyBytes?: number
}

interface Harness {
  port: number
  pushed: ChannelMessage[]
  server: WhatsAppCallbackServer
}

async function startHarness(options: HarnessOptions = {}): Promise<Harness> {
  const pushed: ChannelMessage[] = []
  const config = options.config === null ? undefined : { ...CONFIG, ...options.config }
  const server = new WhatsAppCallbackServer({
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

/** 自洽签名请求头(测试构造;签名算法与内核一致) */
function signBody(body: string, secret: string = CONFIG.appSecret): string {
  return 'sha256=' + createHmac('sha256', secret).update(body, 'utf8').digest('hex')
}

/** 自洽 Webhook JSON 体(可按需改 from / body / type / phone_number_id / 附 statuses) */
function textPayload(opts: {
  from?: string
  body?: string
  type?: string
  phoneNumberId?: string
  includeStatuses?: boolean
} = {}): string {
  const from = opts.from ?? '8613800138000'
  const type = opts.type ?? 'text'
  const phoneNumberId = opts.phoneNumberId ?? CONFIG.phoneNumberId
  const value: Record<string, unknown> = {
    messaging_product: 'whatsapp',
    metadata: { display_phone_number: '15551234567', phone_number_id: phoneNumberId },
    messages: [
      type === 'text'
        ? {
            from,
            id: 'wamid.TEST0001',
            timestamp: '1700000000',
            type: 'text',
            text: { body: opts.body ?? 'hello' },
          }
        : { from, id: 'wamid.TEST0002', timestamp: '1700000000', type },
    ],
  }
  if (opts.includeStatuses) {
    value.statuses = [
      { id: 'wamid.TEST0003', status: 'delivered', timestamp: '1700000001', recipient_id: from },
    ]
  }
  return JSON.stringify({
    object: 'whatsapp_business_account',
    entry: [{ id: phoneNumberId, changes: [{ value, field: 'messages' }] }],
  })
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

describe('WhatsAppCallbackServer —— 固定向量 KAT', () => {
  it('verifyWhatsAppSignature:固定向量独立核对(跨实现 HMAC-SHA256 口径)', () => {
    const body = Buffer.from(KAT_BODY, 'utf8')
    expect(verifyWhatsAppSignature(body, KAT_SECRET, 'sha256=' + KAT_SIGNATURE)).toBe(true)
    // 十六进制大小写兼容
    expect(verifyWhatsAppSignature(body, KAT_SECRET, 'sha256=' + KAT_SIGNATURE.toUpperCase())).toBe(true)
    // 篡改 body → false
    expect(verifyWhatsAppSignature(Buffer.from(KAT_BODY + ' ', 'utf8'), KAT_SECRET, 'sha256=' + KAT_SIGNATURE)).toBe(false)
    // 错误密钥 → false
    expect(verifyWhatsAppSignature(body, 'other-secret', 'sha256=' + KAT_SIGNATURE)).toBe(false)
    // 格式非法(无前缀 / 错误算法名 / 短摘要)→ false
    expect(verifyWhatsAppSignature(body, KAT_SECRET, KAT_SIGNATURE)).toBe(false)
    expect(verifyWhatsAppSignature(body, KAT_SECRET, 'md5=' + KAT_SIGNATURE)).toBe(false)
    expect(verifyWhatsAppSignature(body, KAT_SECRET, 'sha256=deadbeef')).toBe(false)
  })

  it('POST 固定向量端到端:签名验证 → 解析 → 字段映射 → 注入正确', async () => {
    const harness = await startHarness()
    const res = await request({
      method: 'POST',
      path: WHATSAPP_CALLBACK_PATH,
      body: KAT_BODY,
      headers: { 'x-hub-signature-256': 'sha256=' + KAT_SIGNATURE, 'content-type': 'application/json' },
    })
    expect(res.status).toBe(200)
    expect(res.text).toBe('EVENT_RECEIVED')
    expect(harness.pushed).toEqual([{ to: '8613800138000', from: '8613800138000', text: 'hello world', receivedAt: 1700000000000 }])
    expect(harness.server.getStatus().accepted).toBe(1)
  })
})

describe('Webhook 验证（GET）', () => {
  it('subscribe + 正确 verify_token → 200 原样回显 challenge', async () => {
    await startHarness()
    const res = await request({
      method: 'GET',
      path: WHATSAPP_CALLBACK_PATH + '?hub.mode=subscribe&hub.verify_token=' +
        encodeURIComponent(CONFIG.callbackToken) + '&hub.challenge=1158201444',
    })
    expect(res.status).toBe(200)
    expect(res.text).toBe('1158201444')
  })

  it('verify_token 不符 → 403 VERIFY_FAILED', async () => {
    await startHarness()
    const res = await request({
      method: 'GET',
      path: WHATSAPP_CALLBACK_PATH + '?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=1',
    })
    expect(res.status).toBe(403)
    expect(res.text).toBe('VERIFY_FAILED')
  })

  it('hub.mode 非 subscribe → 403 VERIFY_FAILED', async () => {
    await startHarness()
    const res = await request({
      method: 'GET',
      path: WHATSAPP_CALLBACK_PATH + '?hub.mode=unsubscribe&hub.verify_token=' +
        encodeURIComponent(CONFIG.callbackToken) + '&hub.challenge=1',
    })
    expect(res.status).toBe(403)
    expect(res.text).toBe('VERIFY_FAILED')
  })

  it('缺 hub.challenge → 400 MISSING_PARAMS', async () => {
    await startHarness()
    const res = await request({
      method: 'GET',
      path: WHATSAPP_CALLBACK_PATH + '?hub.mode=subscribe&hub.verify_token=' +
        encodeURIComponent(CONFIG.callbackToken),
    })
    expect(res.status).toBe(400)
    expect(res.text).toBe('MISSING_PARAMS')
  })

  it('缺 hub.verify_token → 400 MISSING_PARAMS', async () => {
    await startHarness()
    const res = await request({
      method: 'GET',
      path: WHATSAPP_CALLBACK_PATH + '?hub.mode=subscribe&hub.challenge=1',
    })
    expect(res.status).toBe(400)
    expect(res.text).toBe('MISSING_PARAMS')
  })
})

describe('消息接收与字段映射（POST）', () => {
  it('中文文本消息:验签 → 映射 → 注入 → EVENT_RECEIVED', async () => {
    const harness = await startHarness()
    const body = textPayload({ from: '8613900139000', body: '你好，世界' })
    const res = await request({
      method: 'POST',
      path: WHATSAPP_CALLBACK_PATH,
      body,
      headers: { 'x-hub-signature-256': signBody(body) },
    })
    expect(res.status).toBe(200)
    expect(res.text).toBe('EVENT_RECEIVED')
    expect(harness.pushed).toEqual([{ to: '8613900139000', from: '8613900139000', text: '你好，世界', receivedAt: 1700000000000 }])
    expect(harness.server.getStatus().accepted).toBe(1)
  })

  it('批量两条 text 消息:逐条注入', async () => {
    const harness = await startHarness()
    const payload = {
      object: 'whatsapp_business_account',
      entry: [{
        id: CONFIG.phoneNumberId,
        changes: [{
          value: {
            messaging_product: 'whatsapp',
            metadata: { display_phone_number: '15551234567', phone_number_id: CONFIG.phoneNumberId },
            messages: [
              { from: '8613800138000', id: 'wamid.B1', timestamp: '1700000000', type: 'text', text: { body: 'first' } },
              { from: '8613900139000', id: 'wamid.B2', timestamp: '1700000001', type: 'text', text: { body: 'second' } },
            ],
          },
          field: 'messages',
        }],
      }],
    }
    const body = JSON.stringify(payload)
    const res = await request({
      method: 'POST',
      path: WHATSAPP_CALLBACK_PATH,
      body,
      headers: { 'x-hub-signature-256': signBody(body) },
    })
    expect(res.status).toBe(200)
    expect(harness.pushed).toEqual([
      { to: '8613800138000', from: '8613800138000', text: 'first', receivedAt: 1700000000000 },
      { to: '8613900139000', from: '8613900139000', text: 'second', receivedAt: 1700000001000 },
    ])
  })

  it('inc-237: timestamp 缺位 → receivedAt undefined(路由到达盖印兜底)', async () => {
    const harness = await startHarness()
    const payload = {
      object: 'whatsapp_business_account',
      entry: [{
        id: CONFIG.phoneNumberId,
        changes: [{
          value: {
            messaging_product: 'whatsapp',
            metadata: { display_phone_number: '15551234567', phone_number_id: CONFIG.phoneNumberId },
            messages: [
              { from: '8613800138000', id: 'wamid.NOTS', type: 'text', text: { body: 'no time' } },
            ],
          },
          field: 'messages',
        }],
      }],
    }
    const body = JSON.stringify(payload)
    const res = await request({
      method: 'POST',
      path: WHATSAPP_CALLBACK_PATH,
      body,
      headers: { 'x-hub-signature-256': signBody(body) },
    })
    expect(res.status).toBe(200)
    expect(harness.pushed).toHaveLength(1)
    expect(harness.pushed[0].receivedAt).toBeUndefined()
  })

  it('inc-237: timestamp 非法(非数字串)→ receivedAt undefined(到达盖印兜底)', async () => {
    const harness = await startHarness()
    const payload = {
      object: 'whatsapp_business_account',
      entry: [{
        id: CONFIG.phoneNumberId,
        changes: [{
          value: {
            messaging_product: 'whatsapp',
            metadata: { display_phone_number: '15551234567', phone_number_id: CONFIG.phoneNumberId },
            messages: [
              { from: '8613800138000', id: 'wamid.BADT', timestamp: 'not-a-time', type: 'text', text: { body: 'bad time' } },
            ],
          },
          field: 'messages',
        }],
      }],
    }
    const body = JSON.stringify(payload)
    const res = await request({
      method: 'POST',
      path: WHATSAPP_CALLBACK_PATH,
      body,
      headers: { 'x-hub-signature-256': signBody(body) },
    })
    expect(res.status).toBe(200)
    expect(harness.pushed).toHaveLength(1)
    expect(harness.pushed[0].receivedAt).toBeUndefined()
  })

  it('篡改 body(保留原签名)→ 401 INVALID_SIGNATURE 且不注入', async () => {
    const harness = await startHarness()
    const body = textPayload()
    const tampered = body.replace('hello', 'hEllO')
    const res = await request({
      method: 'POST',
      path: WHATSAPP_CALLBACK_PATH,
      body: tampered,
      headers: { 'x-hub-signature-256': signBody(body) },
    })
    expect(res.status).toBe(401)
    expect(res.text).toBe('INVALID_SIGNATURE')
    expect(harness.pushed).toHaveLength(0)
  })

  it('缺签名头 → 401 MISSING_SIGNATURE', async () => {
    const harness = await startHarness()
    const res = await request({
      method: 'POST',
      path: WHATSAPP_CALLBACK_PATH,
      body: textPayload(),
    })
    expect(res.status).toBe(401)
    expect(res.text).toBe('MISSING_SIGNATURE')
    expect(harness.pushed).toHaveLength(0)
  })

  it('签名格式非法(无 sha256= 前缀)→ 401 INVALID_SIGNATURE', async () => {
    const harness = await startHarness()
    const body = textPayload()
    const res = await request({
      method: 'POST',
      path: WHATSAPP_CALLBACK_PATH,
      body,
      headers: { 'x-hub-signature-256': KAT_SIGNATURE },
    })
    expect(res.status).toBe(401)
    expect(res.text).toBe('INVALID_SIGNATURE')
  })

  it('非 text(image)消息:确认但不注入', async () => {
    const harness = await startHarness()
    const body = textPayload({ type: 'image' })
    const res = await request({
      method: 'POST',
      path: WHATSAPP_CALLBACK_PATH,
      body,
      headers: { 'x-hub-signature-256': signBody(body) },
    })
    expect(res.status).toBe(200)
    expect(res.text).toBe('EVENT_RECEIVED')
    expect(harness.pushed).toHaveLength(0)
    expect(harness.server.getStatus().accepted).toBe(1)
  })

  it('仅 statuses 回执:确认但不注入', async () => {
    const harness = await startHarness()
    const body = textPayload({ includeStatuses: true, type: 'image' })
    const res = await request({
      method: 'POST',
      path: WHATSAPP_CALLBACK_PATH,
      body,
      headers: { 'x-hub-signature-256': signBody(body) },
    })
    expect(res.status).toBe(200)
    expect(harness.pushed).toHaveLength(0)
  })

  it('text 缺 from → 400 INVALID_MESSAGE 且不注入', async () => {
    const harness = await startHarness()
    const body = JSON.stringify({
      object: 'whatsapp_business_account',
      entry: [{
        id: CONFIG.phoneNumberId,
        changes: [{
          value: {
            messaging_product: 'whatsapp',
            metadata: { display_phone_number: '15551234567', phone_number_id: CONFIG.phoneNumberId },
            messages: [{ id: 'wamid.X1', timestamp: '1700000000', type: 'text', text: { body: 'hello' } }],
          },
          field: 'messages',
        }],
      }],
    })
    const res = await request({
      method: 'POST',
      path: WHATSAPP_CALLBACK_PATH,
      body,
      headers: { 'x-hub-signature-256': signBody(body) },
    })
    expect(res.status).toBe(400)
    expect(res.text).toBe('INVALID_MESSAGE')
    expect(harness.pushed).toHaveLength(0)
  })

  it('text 缺 text.body → 400 INVALID_MESSAGE', async () => {
    const harness = await startHarness()
    const body = JSON.stringify({
      object: 'whatsapp_business_account',
      entry: [{
        id: CONFIG.phoneNumberId,
        changes: [{
          value: {
            messaging_product: 'whatsapp',
            metadata: { display_phone_number: '15551234567', phone_number_id: CONFIG.phoneNumberId },
            messages: [{ from: '8613800138000', id: 'wamid.X2', timestamp: '1700000000', type: 'text' }],
          },
          field: 'messages',
        }],
      }],
    })
    const res = await request({
      method: 'POST',
      path: WHATSAPP_CALLBACK_PATH,
      body,
      headers: { 'x-hub-signature-256': signBody(body) },
    })
    expect(res.status).toBe(400)
    expect(res.text).toBe('INVALID_MESSAGE')
    expect(harness.pushed).toHaveLength(0)
  })

  it('text 超 64K → 400 失败关闭(不截断注入)', async () => {
    const harness = await startHarness()
    const body = textPayload({ body: 'x'.repeat(64 * 1024 + 1) })
    const res = await request({
      method: 'POST',
      path: WHATSAPP_CALLBACK_PATH,
      body,
      headers: { 'x-hub-signature-256': signBody(body) },
    })
    expect(res.status).toBe(400)
    expect(harness.pushed).toHaveLength(0)
  })

  it('非法 JSON → 400 INVALID_BODY', async () => {
    const harness = await startHarness()
    const res = await request({
      method: 'POST',
      path: WHATSAPP_CALLBACK_PATH,
      body: 'not-json',
      headers: { 'x-hub-signature-256': signBody('not-json') },
    })
    expect(res.status).toBe(400)
    expect(res.text).toBe('INVALID_BODY')
  })

  it('entry 非数组 → 400 INVALID_MESSAGE', async () => {
    const harness = await startHarness()
    const body = JSON.stringify({ object: 'whatsapp_business_account', entry: 'not-an-array' })
    const res = await request({
      method: 'POST',
      path: WHATSAPP_CALLBACK_PATH,
      body,
      headers: { 'x-hub-signature-256': signBody(body) },
    })
    expect(res.status).toBe(400)
    expect(res.text).toBe('INVALID_MESSAGE')
  })

  it('phone_number_id 与配置不符 → 403 RECEIVER_MISMATCH 且不注入', async () => {
    const harness = await startHarness()
    const body = textPayload({ phoneNumberId: '999999999999999' })
    const res = await request({
      method: 'POST',
      path: WHATSAPP_CALLBACK_PATH,
      body,
      headers: { 'x-hub-signature-256': signBody(body) },
    })
    expect(res.status).toBe(403)
    expect(res.text).toBe('RECEIVER_MISMATCH')
    expect(harness.pushed).toHaveLength(0)
  })
})

describe('端点与配置守卫', () => {
  it('错误路径 → 404 NOT_FOUND', async () => {
    await startHarness()
    const res = await request({ method: 'GET', path: '/whatsapp/wrong?hub.mode=subscribe' })
    expect(res.status).toBe(404)
    expect(res.text).toBe('NOT_FOUND')
  })

  it('DELETE → 405 + Allow: GET, POST', async () => {
    await startHarness()
    const res = await request({ method: 'DELETE', path: WHATSAPP_CALLBACK_PATH })
    expect(res.status).toBe(405)
    expect(res.allow).toBe('GET, POST')
  })

  it('未配置 → 403 CALLBACK_DISABLED', async () => {
    await startHarness({ config: null })
    const res = await request({
      method: 'GET',
      path: WHATSAPP_CALLBACK_PATH + '?hub.mode=subscribe&hub.verify_token=t&hub.challenge=1',
    })
    expect(res.status).toBe(403)
    expect(res.text).toBe('CALLBACK_DISABLED')
  })

  it('无注入点 → 503 DELIVERY_UNAVAILABLE(文本消息也不吞)', async () => {
    const harness = await startHarness({ noPush: true })
    const body = textPayload()
    const res = await request({
      method: 'POST',
      path: WHATSAPP_CALLBACK_PATH,
      body,
      headers: { 'x-hub-signature-256': signBody(body) },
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
    const body = textPayload()
    const res = await request({
      method: 'POST',
      path: WHATSAPP_CALLBACK_PATH,
      body,
      headers: { 'x-hub-signature-256': signBody(body) },
    })
    expect(res.status).toBe(500)
    expect(res.text).toBe('DELIVERY_FAILED')
  })

  it('body 超 maxBodyBytes → 413 PAYLOAD_TOO_LARGE', async () => {
    await startHarness({ maxBodyBytes: 64 })
    const body = textPayload()
    const res = await request({
      method: 'POST',
      path: WHATSAPP_CALLBACK_PATH,
      body,
      headers: { 'x-hub-signature-256': signBody(body) },
    })
    expect(res.status).toBe(413)
    expect(res.text).toBe('PAYLOAD_TOO_LARGE')
  })
})

describe('生命周期与状态', () => {
  it('start/stop/isRunning/getStatus 基本契约', async () => {
    const server = new WhatsAppCallbackServer({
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
    expect(status.path).toBe(WHATSAPP_CALLBACK_PATH)
    expect(status.accepted).toBe(0)
    expect(status.rejected).toBe(0)
    await server.stop()
    expect(server.isRunning()).toBe(false)
  })

  it('端口被占用 → 第二次 start 优雅失败', async () => {
    const first = new WhatsAppCallbackServer({ getConfig: () => CONFIG, port: 0 })
    activeServer = first
    const firstResult = await first.start()
    expect(firstResult.ok).toBe(true)
    const port = first.getStatus().port
    const second = new WhatsAppCallbackServer({ getConfig: () => CONFIG, port })
    const secondResult = await second.start()
    expect(secondResult.ok).toBe(false)
    if (!secondResult.ok) {
      expect(secondResult.error).toMatch(/EADDRINUSE|listen/i)
    }
  })

  it('resolveWhatsAppCallbackConfig:enabled + 两凭证齐全才放行,并 trim;phoneNumberId 回落 appId', () => {
    const base = {
      channelKind: 'im-whatsapp' as const,
      updatedAt: 0,
      appSecret: 's',
      callbackToken: 't',
    }
    expect(resolveWhatsAppCallbackConfig(undefined)).toBeUndefined()
    expect(resolveWhatsAppCallbackConfig({ ...base, enabled: false })).toBeUndefined()
    expect(resolveWhatsAppCallbackConfig({ ...base, enabled: true, appSecret: '  ' })).toBeUndefined()
    expect(resolveWhatsAppCallbackConfig({ ...base, enabled: true, callbackToken: undefined })).toBeUndefined()
    expect(resolveWhatsAppCallbackConfig({ ...base, enabled: true, appSecret: ' s ', callbackToken: ' t ' })).toEqual({
      appSecret: 's',
      callbackToken: 't',
    })
    expect(resolveWhatsAppCallbackConfig({ ...base, enabled: true, phoneNumberId: ' p ', appId: 'a' })).toEqual({
      appSecret: 's',
      callbackToken: 't',
      phoneNumberId: 'p',
    })
    expect(resolveWhatsAppCallbackConfig({ ...base, enabled: true, appId: ' a ' })).toEqual({
      appSecret: 's',
      callbackToken: 't',
      phoneNumberId: 'a',
    })
  })
})

/**
 * inc-26：回调端口归一化与固定监听(共享 CallbackPort 纯函数已在 MP 测试覆盖,
 * 此处只验服务器侧接线)。
 */
describe('inc-26: 回调端口', () => {
  it('构造器把非法端口归一为临时端口（不抛错、状态如实）', () => {
    const server = new WhatsAppCallbackServer({ getConfig: () => CONFIG, port: 99999 })
    const status = server.getStatus()
    expect(status.port).toBe(0)
    expect(status.portSource).toBe('ephemeral')
  })

  it('固定端口：绑定指定端口且 portSource=configured', async () => {
    // 先用临时端口探得一个当前空闲端口，释放后按固定端口复用
    const probe = new WhatsAppCallbackServer({ getConfig: () => CONFIG, port: 0 })
    activeServer = probe
    expect((await probe.start()).ok).toBe(true)
    const freePort = probe.getStatus().port
    expect(freePort).toBeGreaterThan(0)
    await probe.stop()
    activeServer = null

    const server = new WhatsAppCallbackServer({ getConfig: () => CONFIG, port: freePort })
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

  it('normalizeCallbackPort：纯函数归一化(共享模块口径不变)', () => {
    expect(normalizeCallbackPort(undefined)).toBe(0)
    expect(normalizeCallbackPort(0)).toBe(0)
    expect(normalizeCallbackPort(39221)).toBe(39221)
    expect(normalizeCallbackPort(-1)).toBe(0)
    expect(normalizeCallbackPort(65536)).toBe(0)
    expect(normalizeCallbackPort(NaN)).toBe(0)
    expect(normalizeCallbackPort('39221')).toBe(0)
  })
})
