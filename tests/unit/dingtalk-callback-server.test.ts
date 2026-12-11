import { afterEach, describe, expect, it } from 'vitest'
import * as http from 'node:http'
import { createHmac } from 'node:crypto'
import {
  DINGTALK_CALLBACK_PATH,
  DingTalkCallbackServer,
  resolveDingTalkCallbackConfig,
} from '../../electron/channel/vendor/DingTalkCallbackServer'
import type { IMConfig } from '../../electron/channel/IMConfigStore'
import type { ChannelMessage } from '../../electron/contracts/types'

const APP_SECRET = 'ding-secret-abc'

/** 官方签名公式(独立以 node:crypto 计算,不走内核 verify 路径) */
function signForTest(timestamp: string, appSecret: string): string {
  return createHmac('sha256', appSecret)
    .update(timestamp + '\n' + appSecret, 'utf8')
    .digest('base64')
}

/** 文本消息推送体(官方《机器人接收消息》消息体口径) */
function textMessage(overrides: {
  msgId?: string
  staffId?: string
  text?: string
  msgtype?: string
} = {}): Record<string, unknown> {
  const msgtype = overrides.msgtype ?? 'text'
  const body: Record<string, unknown> = {
    msgId: overrides.msgId ?? 'msg-001',
    msgtype,
    conversationId: 'cid-001',
    conversationType: '2',
    conversationTitle: '测试群',
    senderId: '$:LWCP_v1:$sender-enc',
    senderNick: '小钉',
    senderStaffId: overrides.staffId ?? 'staff-001',
    senderCorpId: 'ding-corp-1',
    chatbotCorpId: 'ding-corp-1',
    createAt: 1700000000000,
    isInAtList: true,
    isAdmin: false,
    sessionWebhook: 'https://oapi.dingtalk.com/robot/sendBySession?session=test-session',
    sessionWebhookExpiredTime: 1700003600000,
    robotCode: 'ding-robot-1',
    atUsers: [{ dingtalkId: '$:LWCP_v1:$at' }],
  }
  if (msgtype === 'text') {
    // 官方示例 content 带前导空格(@机器人 残留),按原样注入不修剪
    body.text = { content: overrides.text ?? ' 你好世界' }
  }
  return body
}

interface SignedRequestOptions {
  timestamp?: string
  appSecret?: string
  tamper?: boolean
  omitHeaders?: boolean
}

/** 构造自洽签名请求头(钉钉签名只覆盖 timestamp,与 body 无关) */
function signedRequestHeaders(options: SignedRequestOptions = {}): Record<string, string> {
  if (options.omitHeaders) return { 'content-type': 'application/json' }
  const timestamp = options.timestamp ?? String(Date.now())
  let sign = signForTest(timestamp, options.appSecret ?? APP_SECRET)
  if (options.tamper) {
    const mid = Math.floor(sign.length / 2)
    const flip = sign[mid] === 'a' ? 'b' : 'a'
    sign = sign.slice(0, mid) + flip + sign.slice(mid + 1)
  }
  return {
    'content-type': 'application/json',
    timestamp,
    sign,
  }
}

let activeServer: DingTalkCallbackServer | null = null
let activePort = 0

interface HarnessOptions {
  /** null = getConfig 返回 undefined(未配置/请求时已移除) */
  config?: { appSecret?: string } | null
  push?: (message: ChannelMessage) => void | Promise<void>
  /** true = 不提供注入点(503 路径) */
  noPush?: boolean
  maxBodyBytes?: number
  port?: number
}

interface Harness {
  port: number
  pushed: ChannelMessage[]
  server: DingTalkCallbackServer
}

async function startHarness(options: HarnessOptions = {}): Promise<Harness> {
  const pushed: ChannelMessage[] = []
  const config = options.config === null
    ? undefined
    : { appSecret: options.config?.appSecret ?? APP_SECRET }
  const server = new DingTalkCallbackServer({
    getConfig: () => config,
    ...(options.noPush
      ? {}
      : { pushMessage: options.push ?? ((message: ChannelMessage) => { pushed.push(message) }) }),
    host: '127.0.0.1',
    port: options.port ?? 0,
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

function request(options: {
  method: string
  path: string
  body?: string
  headers?: Record<string, string>
}): Promise<{ status: number; text: string; contentType?: string; allow?: string }> {
  return new Promise((resolve, reject) => {
    const { method, path, body, headers = {} } = options
    const req = http.request({
      hostname: '127.0.0.1',
      port: activePort,
      path,
      method,
      agent: false,
      headers: body !== undefined
        ? { 'content-length': Buffer.byteLength(body), ...headers }
        : headers,
    }, (res) => {
      const chunks: Buffer[] = []
      res.on('data', (chunk) => chunks.push(Buffer.from(chunk)))
      res.on('end', () => resolve({
        status: res.statusCode ?? 0,
        text: Buffer.concat(chunks).toString('utf8'),
        ...(res.headers['content-type']
          ? { contentType: String(res.headers['content-type']) }
          : {}),
        ...(res.headers.allow ? { allow: String(res.headers.allow) } : {}),
      }))
    })
    req.on('error', reject)
    if (body !== undefined) req.write(body)
    req.end()
  })
}

function imDingtalkConfig(patch: Partial<IMConfig>): IMConfig {
  return {
    channelKind: 'im-dingtalk',
    enabled: true,
    updatedAt: Date.now(),
    ...patch,
  }
}

describe('resolveDingTalkCallbackConfig —— 启动门槛', () => {
  it('未启用返回 undefined', () => {
    expect(resolveDingTalkCallbackConfig(imDingtalkConfig({
      enabled: false,
      appSecret: APP_SECRET,
    }))).toBeUndefined()
  })

  it('enabled 但 appSecret 缺失返回 undefined(失败关闭)', () => {
    expect(resolveDingTalkCallbackConfig(imDingtalkConfig({}))).toBeUndefined()
  })

  it('appSecret 全空白视为未配置', () => {
    expect(resolveDingTalkCallbackConfig(imDingtalkConfig({
      appSecret: '   ',
      corpSecret: '\t',
    }))).toBeUndefined()
  })

  it('正常配置返回 appSecret', () => {
    expect(resolveDingTalkCallbackConfig(imDingtalkConfig({
      appSecret: APP_SECRET,
    }))).toEqual({ appSecret: APP_SECRET })
  })

  it('appSecret 去首尾空白', () => {
    expect(resolveDingTalkCallbackConfig(imDingtalkConfig({
      appSecret: '  ' + APP_SECRET + ' ',
    }))).toEqual({ appSecret: APP_SECRET })
  })

  it('corpSecret 老字段回退,appSecret 优先', () => {
    expect(resolveDingTalkCallbackConfig(imDingtalkConfig({
      corpSecret: 'legacy-secret',
    }))).toEqual({ appSecret: 'legacy-secret' })
    expect(resolveDingTalkCallbackConfig(imDingtalkConfig({
      appSecret: APP_SECRET,
      corpSecret: 'legacy-secret',
    }))).toEqual({ appSecret: APP_SECRET })
  })
})

describe('端点可达性 —— 路径 / 方法 / 配置门槛', () => {
  it('未知路径 404 NOT_FOUND', async () => {
    await startHarness()
    const res = await request({
      method: 'POST',
      path: '/other',
      body: '{}',
      headers: signedRequestHeaders(),
    })
    expect(res.status).toBe(404)
    expect(JSON.parse(res.text)).toEqual({ error: 'NOT_FOUND' })
  })

  it('GET 405 且带 Allow: POST', async () => {
    await startHarness()
    const res = await request({
      method: 'GET',
      path: DINGTALK_CALLBACK_PATH,
      headers: signedRequestHeaders(),
    })
    expect(res.status).toBe(405)
    expect(res.allow).toBe('POST')
    expect(JSON.parse(res.text)).toEqual({ error: 'METHOD_NOT_ALLOWED' })
  })

  it('未配置(getConfig undefined)403 CALLBACK_DISABLED', async () => {
    await startHarness({ config: null })
    const res = await request({
      method: 'POST',
      path: DINGTALK_CALLBACK_PATH,
      body: JSON.stringify(textMessage()),
      headers: signedRequestHeaders(),
    })
    expect(res.status).toBe(403)
    expect(JSON.parse(res.text)).toEqual({ error: 'CALLBACK_DISABLED' })
  })

  it('空 body 400 EMPTY_BODY(有界读取先于验签)', async () => {
    await startHarness()
    const res = await request({
      method: 'POST',
      path: DINGTALK_CALLBACK_PATH,
      body: '',
      headers: signedRequestHeaders(),
    })
    expect(res.status).toBe(400)
    expect(JSON.parse(res.text)).toEqual({ error: 'EMPTY_BODY' })
  })
})

describe('验签 —— 钉钉 timestamp/sign 口径', () => {
  it('合法签名 + 文本消息 → 200 且注入 staffId 消息', async () => {
    const { pushed } = await startHarness()
    const res = await request({
      method: 'POST',
      path: DINGTALK_CALLBACK_PATH,
      body: JSON.stringify(textMessage()),
      headers: signedRequestHeaders(),
    })
    expect(res.status).toBe(200)
    expect(res.text).toBe('{}')
    // 【inc-231】provider 原生时间: 钉钉回调 createAt(毫秒)进 receivedAt
    expect(pushed).toEqual([
      { to: 'staff-001', from: 'staff-001', text: ' 你好世界', receivedAt: 1700000000000 },
    ])
  })

  it('timestamp/sign 均缺失 → 401 MISSING_SIGNATURE_HEADERS', async () => {
    await startHarness()
    const res = await request({
      method: 'POST',
      path: DINGTALK_CALLBACK_PATH,
      body: JSON.stringify(textMessage()),
      headers: { 'content-type': 'application/json' },
    })
    expect(res.status).toBe(401)
    expect(JSON.parse(res.text)).toEqual({ error: 'MISSING_SIGNATURE_HEADERS' })
  })

  it('仅缺 sign → 401 MISSING_SIGNATURE_HEADERS', async () => {
    await startHarness()
    const res = await request({
      method: 'POST',
      path: DINGTALK_CALLBACK_PATH,
      body: JSON.stringify(textMessage()),
      headers: { 'content-type': 'application/json', timestamp: String(Date.now()) },
    })
    expect(res.status).toBe(401)
    expect(JSON.parse(res.text)).toEqual({ error: 'MISSING_SIGNATURE_HEADERS' })
  })

  it('签名被篡改 → 401 INVALID_SIGNATURE', async () => {
    await startHarness()
    const res = await request({
      method: 'POST',
      path: DINGTALK_CALLBACK_PATH,
      body: JSON.stringify(textMessage()),
      headers: signedRequestHeaders({ tamper: true }),
    })
    expect(res.status).toBe(401)
    expect(JSON.parse(res.text)).toEqual({ error: 'INVALID_SIGNATURE' })
  })

  it('签名用错误密钥计算 → 401 INVALID_SIGNATURE', async () => {
    await startHarness()
    const res = await request({
      method: 'POST',
      path: DINGTALK_CALLBACK_PATH,
      body: JSON.stringify(textMessage()),
      headers: signedRequestHeaders({ appSecret: 'wrong-secret' }),
    })
    expect(res.status).toBe(401)
    expect(JSON.parse(res.text)).toEqual({ error: 'INVALID_SIGNATURE' })
  })

  it('timestamp 过期(2 小时前)→ 401 TIMESTAMP_EXPIRED', async () => {
    await startHarness()
    const res = await request({
      method: 'POST',
      path: DINGTALK_CALLBACK_PATH,
      body: JSON.stringify(textMessage()),
      headers: signedRequestHeaders({ timestamp: String(Date.now() - 2 * 60 * 60 * 1000) }),
    })
    expect(res.status).toBe(401)
    expect(JSON.parse(res.text)).toEqual({ error: 'TIMESTAMP_EXPIRED' })
  })

  it('timestamp 非数字 → 401 INVALID_TIMESTAMP', async () => {
    await startHarness()
    const res = await request({
      method: 'POST',
      path: DINGTALK_CALLBACK_PATH,
      body: JSON.stringify(textMessage()),
      headers: signedRequestHeaders({ timestamp: 'not-a-number' }),
    })
    expect(res.status).toBe(401)
    expect(JSON.parse(res.text)).toEqual({ error: 'INVALID_TIMESTAMP' })
  })
})

describe('消息路由 —— v1 只映射文本', () => {
  it('richText 消息 200 不注入', async () => {
    const { pushed } = await startHarness()
    const res = await request({
      method: 'POST',
      path: DINGTALK_CALLBACK_PATH,
      body: JSON.stringify(textMessage({ msgtype: 'richText' })),
      headers: signedRequestHeaders(),
    })
    expect(res.status).toBe(200)
    expect(res.text).toBe('{}')
    expect(pushed).toHaveLength(0)
  })

  it('picture 消息 200 不注入', async () => {
    const { pushed } = await startHarness()
    const res = await request({
      method: 'POST',
      path: DINGTALK_CALLBACK_PATH,
      body: JSON.stringify(textMessage({ msgtype: 'picture' })),
      headers: signedRequestHeaders(),
    })
    expect(res.status).toBe(200)
    expect(pushed).toHaveLength(0)
  })

  it('无 msgtype(用量超量推送形态)200 不注入', async () => {
    const { pushed } = await startHarness()
    const res = await request({
      method: 'POST',
      path: DINGTALK_CALLBACK_PATH,
      body: JSON.stringify({
        msgId: 'msg-overload',
        errorCode: 20001,
        errorMessage: '受调用量超量影响,当前我的消息服务已经暂停。',
      }),
      headers: signedRequestHeaders(),
    })
    expect(res.status).toBe(200)
    expect(pushed).toHaveLength(0)
  })

  it('纯空白 content(@机器人 无正文)200 不注入', async () => {
    const { pushed } = await startHarness()
    const res = await request({
      method: 'POST',
      path: DINGTALK_CALLBACK_PATH,
      body: JSON.stringify(textMessage({ text: '   ' })),
      headers: signedRequestHeaders(),
    })
    expect(res.status).toBe(200)
    expect(pushed).toHaveLength(0)
  })

  it('text.content 缺失 → 400 INVALID_EVENT', async () => {
    await startHarness()
    const body = textMessage()
    delete body.text
    const res = await request({
      method: 'POST',
      path: DINGTALK_CALLBACK_PATH,
      body: JSON.stringify(body),
      headers: signedRequestHeaders(),
    })
    expect(res.status).toBe(400)
    expect(JSON.parse(res.text)).toEqual({ error: 'INVALID_EVENT' })
  })

  it('content 超 64KB 上限 → 400 INVALID_EVENT', async () => {
    await startHarness()
    const res = await request({
      method: 'POST',
      path: DINGTALK_CALLBACK_PATH,
      body: JSON.stringify(textMessage({ text: 'x'.repeat(64 * 1024 + 1) })),
      headers: signedRequestHeaders(),
    })
    expect(res.status).toBe(400)
    expect(JSON.parse(res.text)).toEqual({ error: 'INVALID_EVENT' })
  })

  it('senderStaffId 缺失 → 400 INVALID_EVENT', async () => {
    await startHarness()
    const body = textMessage()
    delete body.senderStaffId
    const res = await request({
      method: 'POST',
      path: DINGTALK_CALLBACK_PATH,
      body: JSON.stringify(body),
      headers: signedRequestHeaders(),
    })
    expect(res.status).toBe(400)
    expect(JSON.parse(res.text)).toEqual({ error: 'INVALID_EVENT' })
  })

  it('非法 JSON → 400 INVALID_BODY', async () => {
    await startHarness()
    const res = await request({
      method: 'POST',
      path: DINGTALK_CALLBACK_PATH,
      body: '{not-json',
      headers: signedRequestHeaders(),
    })
    expect(res.status).toBe(400)
    expect(JSON.parse(res.text)).toEqual({ error: 'INVALID_BODY' })
  })
})

describe('幂等去重 —— msgId 10 分钟窗口', () => {
  it('同 msgId 两次推送 → 只注入一次,均 200', async () => {
    const { pushed } = await startHarness()
    const body = JSON.stringify(textMessage({ msgId: 'msg-dup' }))
    const headers = signedRequestHeaders()
    const first = await request({ method: 'POST', path: DINGTALK_CALLBACK_PATH, body, headers })
    const second = await request({ method: 'POST', path: DINGTALK_CALLBACK_PATH, body, headers })
    expect(first.status).toBe(200)
    expect(second.status).toBe(200)
    expect(pushed).toHaveLength(1)
  })

  it('首投 push 抛错 500,同 msgId 重试注入成功(不吞重试)', async () => {
    let attempts = 0
    const { pushed } = await startHarness({
      push: (message) => {
        attempts += 1
        if (attempts === 1) throw new Error('transient failure')
        pushed.push(message)
      },
    })
    const body = JSON.stringify(textMessage({ msgId: 'msg-retry' }))
    const headers = signedRequestHeaders()
    const first = await request({ method: 'POST', path: DINGTALK_CALLBACK_PATH, body, headers })
    expect(first.status).toBe(500)
    expect(JSON.parse(first.text)).toEqual({ error: 'DELIVERY_FAILED' })
    const second = await request({ method: 'POST', path: DINGTALK_CALLBACK_PATH, body, headers })
    expect(second.status).toBe(200)
    expect(pushed).toHaveLength(1)
  })

  it('无 msgId → 不去重,两次都注入', async () => {
    const { pushed } = await startHarness()
    const bodyObj = textMessage()
    delete bodyObj.msgId
    const body = JSON.stringify(bodyObj)
    const headers = signedRequestHeaders()
    const first = await request({ method: 'POST', path: DINGTALK_CALLBACK_PATH, body, headers })
    const second = await request({ method: 'POST', path: DINGTALK_CALLBACK_PATH, body, headers })
    expect(first.status).toBe(200)
    expect(second.status).toBe(200)
    expect(pushed).toHaveLength(2)
  })

  it('不同 msgId → 都注入', async () => {
    const { pushed } = await startHarness()
    const first = await request({
      method: 'POST',
      path: DINGTALK_CALLBACK_PATH,
      body: JSON.stringify(textMessage({ msgId: 'msg-a' })),
      headers: signedRequestHeaders(),
    })
    const second = await request({
      method: 'POST',
      path: DINGTALK_CALLBACK_PATH,
      body: JSON.stringify(textMessage({ msgId: 'msg-b' })),
      headers: signedRequestHeaders(),
    })
    expect(first.status).toBe(200)
    expect(second.status).toBe(200)
    expect(pushed).toHaveLength(2)
  })
})

describe('投递与状态', () => {
  it('无注入点 → 503 DELIVERY_UNAVAILABLE', async () => {
    await startHarness({ noPush: true })
    const res = await request({
      method: 'POST',
      path: DINGTALK_CALLBACK_PATH,
      body: JSON.stringify(textMessage()),
      headers: signedRequestHeaders(),
    })
    expect(res.status).toBe(503)
    expect(JSON.parse(res.text)).toEqual({ error: 'DELIVERY_UNAVAILABLE' })
  })

  it('启动后状态:running / 临时端口 / 路径 / 计数', async () => {
    const { server } = await startHarness()
    const status = server.getStatus()
    expect(status.running).toBe(true)
    expect(status.host).toBe('127.0.0.1')
    expect(status.port).toBeGreaterThan(0)
    expect(status.portSource).toBe('ephemeral')
    expect(status.path).toBe(DINGTALK_CALLBACK_PATH)
    expect(status.accepted).toBe(0)
    expect(status.rejected).toBe(0)
    expect(status.lastError).toBeUndefined()
    expect(status.lastAcceptedAt).toBeUndefined()
  })

  it('拒绝后状态:rejected 计数与 lastError', async () => {
    const { server } = await startHarness()
    await request({
      method: 'POST',
      path: DINGTALK_CALLBACK_PATH,
      body: JSON.stringify(textMessage()),
      headers: signedRequestHeaders({ tamper: true }),
    })
    const status = server.getStatus()
    expect(status.rejected).toBe(1)
    expect(status.lastError).toBe('INVALID_SIGNATURE')
    expect(status.accepted).toBe(0)
  })

  it('接受后状态:accepted 计数 / lastAcceptedAt / lastError 清除', async () => {
    const { server } = await startHarness()
    await request({
      method: 'POST',
      path: DINGTALK_CALLBACK_PATH,
      body: JSON.stringify(textMessage()),
      headers: signedRequestHeaders({ tamper: true }),
    })
    await request({
      method: 'POST',
      path: DINGTALK_CALLBACK_PATH,
      body: JSON.stringify(textMessage({ msgId: 'msg-ok' })),
      headers: signedRequestHeaders(),
    })
    const status = server.getStatus()
    expect(status.accepted).toBe(1)
    expect(typeof status.lastAcceptedAt).toBe('number')
    expect(status.lastError).toBeUndefined()
  })

  it('未启动的固定端口实例 → portSource configured(不绑定资源)', () => {
    const server = new DingTalkCallbackServer({ port: 39223 })
    const status = server.getStatus()
    expect(status.running).toBe(false)
    expect(status.port).toBe(39223)
    expect(status.portSource).toBe('configured')
  })

  it('停止后状态:running false', async () => {
    const { server } = await startHarness()
    await server.stop()
    activeServer = null
    expect(server.getStatus().running).toBe(false)
  })

  it('body 超上限 → 413 PAYLOAD_TOO_LARGE', async () => {
    await startHarness({ maxBodyBytes: 1024 })
    const res = await request({
      method: 'POST',
      path: DINGTALK_CALLBACK_PATH,
      body: 'x'.repeat(2048),
      headers: signedRequestHeaders(),
    })
    expect(res.status).toBe(413)
    expect(JSON.parse(res.text)).toEqual({ error: 'PAYLOAD_TOO_LARGE' })
  })
})
