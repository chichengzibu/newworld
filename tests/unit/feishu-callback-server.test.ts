import { afterEach, describe, expect, it } from 'vitest'
import * as http from 'node:http'
import { createCipheriv, createHash, randomBytes } from 'node:crypto'
import {
  FEISHU_CALLBACK_PATH,
  FeishuCallbackServer,
  resolveFeishuCallbackConfig,
} from '../../electron/channel/vendor/FeishuCallbackServer'
import { FEISHU_POST_FALLBACK_TEXT } from '../../electron/channel/FeishuPostContent'
import type { IMConfig } from '../../electron/channel/IMConfigStore'
import type { ChannelMessage, InboundMediaInfo } from '../../electron/contracts/types'

const ENCRYPT_KEY = 'test key'
const VERIFICATION_TOKEN = 'vtoken-abc'

/** 按官方加密原理五步的测试侧加密(自动 PKCS#7 填充;与内核手动严格去填充机制不同,属独立验证) */
function encryptForTest(plaintext: string, encryptKey: string): string {
  const key = createHash('sha256').update(encryptKey, 'utf8').digest()
  const iv = randomBytes(16)
  const cipher = createCipheriv('aes-256-cbc', key, iv)
  const encrypted = Buffer.concat([iv, cipher.update(plaintext, 'utf8'), cipher.final()])
  return encrypted.toString('base64')
}

/** 官方签名公式(独立以 node:crypto 计算,不走内核 verify 路径) */
function signForTest(timestamp: string, nonce: string, encryptKey: string, rawBody: string): string {
  return createHash('sha256').update(timestamp + nonce + encryptKey + rawBody, 'utf8').digest('hex')
}

interface SignedRequestOptions {
  encryptKey?: string
  tamper?: boolean
  omitHeaders?: boolean
}

/** 构造自洽加密请求体 + 签名请求头(与端点验签口径一致) */
function signedEncryptedRequest(
  payload: object,
  overrides: SignedRequestOptions = {},
): { body: string; headers: Record<string, string> } {
  const encryptKey = overrides.encryptKey ?? ENCRYPT_KEY
  const rawBody = JSON.stringify({ encrypt: encryptForTest(JSON.stringify(payload), encryptKey) })
  const timestamp = '1700000000'
  const nonce = 'nonce-abc'
  if (overrides.omitHeaders) return { body: rawBody, headers: {} }
  let signature = signForTest(timestamp, nonce, encryptKey, rawBody)
  if (overrides.tamper) {
    signature = signature.slice(0, -1) + (signature.endsWith('a') ? 'b' : 'a')
  }
  return {
    body: rawBody,
    headers: {
      'content-type': 'application/json',
      'x-lark-request-timestamp': timestamp,
      'x-lark-request-nonce': nonce,
      'x-lark-signature': signature,
    },
  }
}

/** v2.0 文本事件(schema/header/event;token 在 header) */
function v2TextEvent(overrides: {
  eventId?: string
  token?: string
  openId?: string
  text?: string
  messageType?: string
  content?: string
  chatType?: string
  mentions?: unknown[]
  /** null = 消息体不含 message_id 键(inc-249 事实测试) */
  messageId?: string | null
  /** null = 消息体不含 chat_id 键(inc-250 防御测试) */
  chatId?: string | null
  /** root_id / thread_id(inc-256 线程锚点捕获) */
  rootId?: string
  threadId?: string
} = {}): Record<string, unknown> {
  return {
    schema: '2.0',
    header: {
      event_id: overrides.eventId ?? 'evt-001',
      token: overrides.token ?? VERIFICATION_TOKEN,
      create_time: '1700000000000',
      event_type: 'im.message.receive_v1',
      tenant_key: 'tenant-1',
      app_id: 'cli_1',
    },
    event: {
      sender: { sender_id: { open_id: overrides.openId ?? 'ou_sender_1', union_id: 'on_1' }, sender_type: 'user' },
      message: {
        message_id: overrides.messageId === null ? undefined : (overrides.messageId ?? 'om_1'),
        chat_id: overrides.chatId === null ? undefined : (overrides.chatId ?? 'oc_1'),
        chat_type: overrides.chatType ?? 'p2p',
        message_type: overrides.messageType ?? 'text',
        content: overrides.content ?? JSON.stringify({ text: overrides.text ?? 'hello feishu' }),
        ...(overrides.mentions !== undefined ? { mentions: overrides.mentions } : {}),
        ...(overrides.rootId !== undefined ? { root_id: overrides.rootId } : {}),
        ...(overrides.threadId !== undefined ? { thread_id: overrides.threadId } : {}),
      },
    },
  }
}

/** v1.0 文本事件(ts/uuid/token/type/event;token 在顶层) */
function v1TextEvent(overrides: {
  uuid?: string
  token?: string
  openId?: string
  text?: string
} = {}): Record<string, unknown> {
  return {
    ts: '1700000000.000123',
    uuid: overrides.uuid ?? 'uuid-001',
    token: overrides.token ?? VERIFICATION_TOKEN,
    type: 'event_callback',
    event: {
      sender: { sender_id: { open_id: overrides.openId ?? 'ou_sender_1' } },
      message: {
        message_id: 'om_1',
        chat_id: 'oc_1',
        message_type: 'text',
        content: JSON.stringify({ text: overrides.text ?? 'hello v1' }),
      },
    },
  }
}

function urlVerificationBody(token?: string, challenge = 'chal-123'): Record<string, unknown> {
  const body: Record<string, unknown> = { challenge, type: 'url_verification' }
  if (token !== undefined) body.token = token
  return body
}
let activeServer: FeishuCallbackServer | null = null
let activePort = 0

interface HarnessOptions {
  /** null = getConfig 返回 undefined(未配置/请求时已移除) */
  config?: { encryptKey?: string; verificationToken?: string } | null
  push?: (message: ChannelMessage) => void | Promise<void>
  /** 【inc-314】bot open_id 身份提供者(精确核对用例); 缺位 = 存在性启发回落 */
  botOpenId?: string
  /** true = 不提供注入点(503 路径) */
  noPush?: boolean
  maxBodyBytes?: number
  /** 【inc-322】入站媒体异步下载钩子(异步触发用例) */
  resolveMedia?: (args: { message: ChannelMessage; media: InboundMediaInfo[] }) => Promise<void> | void
  port?: number
}

interface Harness {
  port: number
  pushed: ChannelMessage[]
  server: FeishuCallbackServer
}

async function startHarness(options: HarnessOptions = {}): Promise<Harness> {
  const pushed: ChannelMessage[] = []
  const config = options.config === null ? undefined : options.config
  const server = new FeishuCallbackServer({
    getConfig: () => config,
    ...(options.noPush
      ? {}
      : { pushMessage: options.push ?? ((message: ChannelMessage) => { pushed.push(message) }) }),
    ...(options.botOpenId !== undefined ? { getBotOpenId: () => options.botOpenId } : {}),
    host: '127.0.0.1',
    port: options.port ?? 0,
    ...(options.maxBodyBytes !== undefined ? { maxBodyBytes: options.maxBodyBytes } : {}),
    ...(options.resolveMedia !== undefined ? { resolveMedia: options.resolveMedia } : {}),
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

function imFeishuConfig(patch: Partial<IMConfig>): IMConfig {
  return {
    channelKind: 'im-feishu',
    enabled: true,
    updatedAt: Date.now(),
    ...patch,
  }
}

/** inc-251: im-lark 配置形态 —— 回调端点按 channelKind 读各自配置, Lark 族复用同一解析器 */
function imLarkConfig(patch: Partial<IMConfig>): IMConfig {
  return {
    channelKind: 'im-lark',
    enabled: true,
    updatedAt: Date.now(),
    ...patch,
  }
}

describe('resolveFeishuCallbackConfig —— 启动门槛', () => {
  it('未启用返回 undefined', () => {
    expect(resolveFeishuCallbackConfig(imFeishuConfig({
      enabled: false,
      callbackToken: VERIFICATION_TOKEN,
    }))).toBeUndefined()
  })

  it('两凭证均缺失返回 undefined(失败关闭)', () => {
    expect(resolveFeishuCallbackConfig(imFeishuConfig({}))).toBeUndefined()
  })

  it('仅 Verification Token 可用(明文模式)', () => {
    expect(resolveFeishuCallbackConfig(imFeishuConfig({
      callbackToken: VERIFICATION_TOKEN,
    }))).toEqual({ verificationToken: VERIFICATION_TOKEN })
  })

  it('仅 Encrypt Key 可用(加密模式)', () => {
    expect(resolveFeishuCallbackConfig(imFeishuConfig({
      callbackEncryptKey: ENCRYPT_KEY,
    }))).toEqual({ encryptKey: ENCRYPT_KEY })
  })

  it('双凭证齐全并去空白', () => {
    expect(resolveFeishuCallbackConfig(imFeishuConfig({
      callbackToken: '  ' + VERIFICATION_TOKEN + ' ',
      callbackEncryptKey: ' ' + ENCRYPT_KEY,
    }))).toEqual({ encryptKey: ENCRYPT_KEY, verificationToken: VERIFICATION_TOKEN })
  })

  it('全空白凭证视为未配置', () => {
    expect(resolveFeishuCallbackConfig(imFeishuConfig({
      callbackToken: '   ',
      callbackEncryptKey: '\t',
    }))).toBeUndefined()
  })
})
describe('URL 验证 —— 明文与加密双模式', () => {
  it('明文挑战:token 一致时 1 秒内明文 challenge 应答', async () => {
    await startHarness({ config: { verificationToken: VERIFICATION_TOKEN } })
    const res = await request({
      method: 'POST',
      path: FEISHU_CALLBACK_PATH,
      body: JSON.stringify(urlVerificationBody(VERIFICATION_TOKEN, 'chal-plain')),
      headers: { 'content-type': 'application/json' },
    })
    expect(res.status).toBe(200)
    expect(res.contentType).toContain('application/json')
    expect(JSON.parse(res.text)).toEqual({ challenge: 'chal-plain' })
  })

  it('明文挑战:token 不一致拒绝', async () => {
    await startHarness({ config: { verificationToken: VERIFICATION_TOKEN } })
    const res = await request({
      method: 'POST',
      path: FEISHU_CALLBACK_PATH,
      body: JSON.stringify(urlVerificationBody('wrong-token')),
      headers: { 'content-type': 'application/json' },
    })
    expect(res.status).toBe(403)
    expect(JSON.parse(res.text)).toEqual({ error: 'TOKEN_MISMATCH' })
  })

  it('明文挑战:缺 token 字段拒绝', async () => {
    await startHarness({ config: { verificationToken: VERIFICATION_TOKEN } })
    const res = await request({
      method: 'POST',
      path: FEISHU_CALLBACK_PATH,
      body: JSON.stringify(urlVerificationBody(undefined)),
      headers: { 'content-type': 'application/json' },
    })
    expect(res.status).toBe(403)
  })

  it('加密挑战:验签 + 解密后明文 challenge 应答(两种模式响应均为明文)', async () => {
    await startHarness({
      config: { encryptKey: ENCRYPT_KEY, verificationToken: VERIFICATION_TOKEN },
    })
    const signed = signedEncryptedRequest(urlVerificationBody(VERIFICATION_TOKEN, 'chal-enc'))
    const res = await request({
      method: 'POST',
      path: FEISHU_CALLBACK_PATH,
      body: signed.body,
      headers: signed.headers,
    })
    expect(res.status).toBe(200)
    expect(JSON.parse(res.text)).toEqual({ challenge: 'chal-enc' })
  })

  it('加密挑战:仅配置 Encrypt Key(无 token)时签名即保证来源,challenge 正常应答', async () => {
    await startHarness({ config: { encryptKey: ENCRYPT_KEY } })
    const signed = signedEncryptedRequest(urlVerificationBody(undefined, 'chal-no-token'))
    const res = await request({
      method: 'POST',
      path: FEISHU_CALLBACK_PATH,
      body: signed.body,
      headers: signed.headers,
    })
    expect(res.status).toBe(200)
    expect(JSON.parse(res.text)).toEqual({ challenge: 'chal-no-token' })
  })

  it('加密挑战:配置 token 时解密后 token 不一致拒绝', async () => {
    await startHarness({
      config: { encryptKey: ENCRYPT_KEY, verificationToken: VERIFICATION_TOKEN },
    })
    const signed = signedEncryptedRequest(urlVerificationBody('wrong-token'))
    const res = await request({
      method: 'POST',
      path: FEISHU_CALLBACK_PATH,
      body: signed.body,
      headers: signed.headers,
    })
    expect(res.status).toBe(403)
    expect(JSON.parse(res.text)).toEqual({ error: 'TOKEN_MISMATCH' })
  })

  it('加密请求:签名被篡改拒绝', async () => {
    await startHarness({
      config: { encryptKey: ENCRYPT_KEY, verificationToken: VERIFICATION_TOKEN },
    })
    const signed = signedEncryptedRequest(urlVerificationBody(VERIFICATION_TOKEN), { tamper: true })
    const res = await request({
      method: 'POST',
      path: FEISHU_CALLBACK_PATH,
      body: signed.body,
      headers: signed.headers,
    })
    expect(res.status).toBe(401)
    expect(JSON.parse(res.text)).toEqual({ error: 'INVALID_SIGNATURE' })
  })

  it('加密请求:缺签名请求头拒绝', async () => {
    await startHarness({
      config: { encryptKey: ENCRYPT_KEY, verificationToken: VERIFICATION_TOKEN },
    })
    const signed = signedEncryptedRequest(urlVerificationBody(VERIFICATION_TOKEN), {
      omitHeaders: true,
    })
    const res = await request({
      method: 'POST',
      path: FEISHU_CALLBACK_PATH,
      body: signed.body,
      headers: { 'content-type': 'application/json' },
    })
    expect(res.status).toBe(401)
    expect(JSON.parse(res.text)).toEqual({ error: 'MISSING_SIGNATURE_HEADERS' })
  })

  it('加密体但仅配置 token:ENCRYPT_KEY_NOT_CONFIGURED 拒绝', async () => {
    await startHarness({ config: { verificationToken: VERIFICATION_TOKEN } })
    const signed = signedEncryptedRequest(urlVerificationBody(VERIFICATION_TOKEN))
    const res = await request({
      method: 'POST',
      path: FEISHU_CALLBACK_PATH,
      body: signed.body,
      headers: signed.headers,
    })
    expect(res.status).toBe(403)
    expect(JSON.parse(res.text)).toEqual({ error: 'ENCRYPT_KEY_NOT_CONFIGURED' })
  })

  it('明文体但仅配置 Encrypt Key:VERIFICATION_TOKEN_NOT_CONFIGURED 拒绝', async () => {
    await startHarness({ config: { encryptKey: ENCRYPT_KEY } })
    const res = await request({
      method: 'POST',
      path: FEISHU_CALLBACK_PATH,
      body: JSON.stringify(urlVerificationBody(VERIFICATION_TOKEN)),
      headers: { 'content-type': 'application/json' },
    })
    expect(res.status).toBe(403)
    expect(JSON.parse(res.text)).toEqual({ error: 'VERIFICATION_TOKEN_NOT_CONFIGURED' })
  })
})
describe('事件接收 —— 映射、幂等与注入', () => {
  it('v2.0 明文文本事件:200 应答并注入标准消息', async () => {
    const harness = await startHarness({ config: { verificationToken: VERIFICATION_TOKEN } })
    const res = await request({
      method: 'POST',
      path: FEISHU_CALLBACK_PATH,
      body: JSON.stringify(v2TextEvent()),
      headers: { 'content-type': 'application/json' },
    })
    expect(res.status).toBe(200)
    expect(res.text).toBe('{}')
    // 【inc-231】provider 原生时间: v2 header.create_time(毫秒字符串)进 receivedAt
    expect(harness.pushed).toEqual([
      {
        to: 'ou_sender_1',
        from: 'ou_sender_1',
        text: 'hello feishu',
        receivedAt: 1700000000000,
        // 【inc-249】活性事实: message_id → providerMessageId; p2p → direct + canDetectMention false
        providerMessageId: 'om_1',
        conversationType: 'direct',
        canDetectMention: false,
        wasMentioned: false,
      },
    ])
    expect(harness.server.getStatus().accepted).toBe(1)
  })

  it('v1.0 明文文本事件:顶层 token 校验并注入', async () => {
    const harness = await startHarness({ config: { verificationToken: VERIFICATION_TOKEN } })
    const res = await request({
      method: 'POST',
      path: FEISHU_CALLBACK_PATH,
      body: JSON.stringify(v1TextEvent({ text: 'hello v1 event' })),
      headers: { 'content-type': 'application/json' },
    })
    expect(res.status).toBe(200)
    // 【inc-231】provider 原生时间: v1 顶层 ts(秒级字符串, 含小数点视为秒)进 receivedAt
    expect(harness.pushed).toEqual([
      {
        to: 'ou_sender_1',
        from: 'ou_sender_1',
        text: 'hello v1 event',
        receivedAt: 1700000000000,
        // 【inc-249】v1 schema 无 chat_type → direct + canDetectMention false(如实收口)
        providerMessageId: 'om_1',
        conversationType: 'direct',
        canDetectMention: false,
        wasMentioned: false,
      },
    ])
  })

  it('v2.0 加密文本事件:验签 + 解密 + 注入全链路', async () => {
    const harness = await startHarness({
      config: { encryptKey: ENCRYPT_KEY, verificationToken: VERIFICATION_TOKEN },
    })
    const signed = signedEncryptedRequest(v2TextEvent({ text: 'encrypted hello' }))
    const res = await request({
      method: 'POST',
      path: FEISHU_CALLBACK_PATH,
      body: signed.body,
      headers: signed.headers,
    })
    expect(res.status).toBe(200)
    expect(harness.pushed).toEqual([
      {
        to: 'ou_sender_1',
        from: 'ou_sender_1',
        text: 'encrypted hello',
        receivedAt: 1700000000000,
        providerMessageId: 'om_1',
        conversationType: 'direct',
        canDetectMention: false,
        wasMentioned: false,
      },
    ])
  })

  it('幂等:同 event_id 重复推送只注入一次,均 200 止重试', async () => {
    const harness = await startHarness({ config: { verificationToken: VERIFICATION_TOKEN } })
    const body = JSON.stringify(v2TextEvent({ eventId: 'evt-dup' }))
    const first = await request({
      method: 'POST',
      path: FEISHU_CALLBACK_PATH,
      body,
      headers: { 'content-type': 'application/json' },
    })
    const second = await request({
      method: 'POST',
      path: FEISHU_CALLBACK_PATH,
      body,
      headers: { 'content-type': 'application/json' },
    })
    expect(first.status).toBe(200)
    expect(second.status).toBe(200)
    expect(harness.pushed).toHaveLength(1)
    expect(harness.server.getStatus().accepted).toBe(2)
  })

  it('幂等:v1.0 uuid 同样去重', async () => {
    const harness = await startHarness({ config: { verificationToken: VERIFICATION_TOKEN } })
    const body = JSON.stringify(v1TextEvent({ uuid: 'uuid-dup' }))
    await request({ method: 'POST', path: FEISHU_CALLBACK_PATH, body, headers: { 'content-type': 'application/json' } })
    await request({ method: 'POST', path: FEISHU_CALLBACK_PATH, body, headers: { 'content-type': 'application/json' } })
    expect(harness.pushed).toHaveLength(1)
  })

  it('首投失败(500)的重试不被误判为重复,再次注入成功', async () => {
    const delivered: ChannelMessage[] = []
    let calls = 0
    const harness = await startHarness({
      config: { verificationToken: VERIFICATION_TOKEN },
      push: (message) => {
        calls += 1
        if (calls === 1) throw new Error('transient downstream failure')
        delivered.push(message)
      },
    })
    const body = JSON.stringify(v2TextEvent({ eventId: 'evt-retry' }))
    const first = await request({
      method: 'POST',
      path: FEISHU_CALLBACK_PATH,
      body,
      headers: { 'content-type': 'application/json' },
    })
    expect(first.status).toBe(500)
    const retry = await request({
      method: 'POST',
      path: FEISHU_CALLBACK_PATH,
      body,
      headers: { 'content-type': 'application/json' },
    })
    expect(retry.status).toBe(200)
    expect(delivered).toHaveLength(1)
  })

  it('非文本非媒体消息(system)200 应答不注入 —— inc-321 后 image 等直连媒体类型走媒体事实入站(见 inc-321 describe)', async () => {
    const harness = await startHarness({ config: { verificationToken: VERIFICATION_TOKEN } })
    const res = await request({
      method: 'POST',
      path: FEISHU_CALLBACK_PATH,
      body: JSON.stringify(v2TextEvent({
        messageType: 'system',
        content: JSON.stringify({ text: 'sys_1' }),
      })),
      headers: { 'content-type': 'application/json' },
    })
    expect(res.status).toBe(200)
    expect(harness.pushed).toHaveLength(0)
  })

  it('无 event 字段的事件 200 应答不注入', async () => {
    const harness = await startHarness({ config: { verificationToken: VERIFICATION_TOKEN } })
    const res = await request({
      method: 'POST',
      path: FEISHU_CALLBACK_PATH,
      body: JSON.stringify({
        schema: '2.0',
        header: { event_id: 'evt-other', token: VERIFICATION_TOKEN, event_type: 'application.bot.created' },
      }),
      headers: { 'content-type': 'application/json' },
    })
    expect(res.status).toBe(200)
    expect(harness.pushed).toHaveLength(0)
  })

  it('v2.0 header.token 不一致拒绝', async () => {
    await startHarness({ config: { verificationToken: VERIFICATION_TOKEN } })
    const res = await request({
      method: 'POST',
      path: FEISHU_CALLBACK_PATH,
      body: JSON.stringify(v2TextEvent({ token: 'wrong' })),
      headers: { 'content-type': 'application/json' },
    })
    expect(res.status).toBe(403)
    expect(JSON.parse(res.text)).toEqual({ error: 'TOKEN_MISMATCH' })
  })

  it('v1.0 顶层 token 不一致拒绝', async () => {
    await startHarness({ config: { verificationToken: VERIFICATION_TOKEN } })
    const res = await request({
      method: 'POST',
      path: FEISHU_CALLBACK_PATH,
      body: JSON.stringify(v1TextEvent({ token: 'wrong' })),
      headers: { 'content-type': 'application/json' },
    })
    expect(res.status).toBe(403)
  })

  it('文本消息缺 open_id 判 malformed 拒绝', async () => {
    await startHarness({ config: { verificationToken: VERIFICATION_TOKEN } })
    const event = v2TextEvent() as { event: Record<string, unknown> }
    const innerEvent = event.event as Record<string, unknown>
    innerEvent.sender = { sender_id: {} }
    const res = await request({
      method: 'POST',
      path: FEISHU_CALLBACK_PATH,
      body: JSON.stringify(event),
      headers: { 'content-type': 'application/json' },
    })
    expect(res.status).toBe(400)
    expect(JSON.parse(res.text)).toEqual({ error: 'INVALID_EVENT' })
  })

  it('content 非法 JSON 判 malformed 拒绝', async () => {
    await startHarness({ config: { verificationToken: VERIFICATION_TOKEN } })
    const res = await request({
      method: 'POST',
      path: FEISHU_CALLBACK_PATH,
      body: JSON.stringify(v2TextEvent({ content: 'not-json' })),
      headers: { 'content-type': 'application/json' },
    })
    expect(res.status).toBe(400)
  })

  it('文本超 64KiB 上限判 malformed 拒绝', async () => {
    await startHarness({ config: { verificationToken: VERIFICATION_TOKEN } })
    const res = await request({
      method: 'POST',
      path: FEISHU_CALLBACK_PATH,
      body: JSON.stringify(v2TextEvent({ text: 'x'.repeat(64 * 1024 + 1) })),
      headers: { 'content-type': 'application/json' },
    })
    expect(res.status).toBe(400)
  })

  it('无注入点时文本事件 503(如实失败,不吞消息)', async () => {
    await startHarness({ config: { verificationToken: VERIFICATION_TOKEN }, noPush: true })
    const res = await request({
      method: 'POST',
      path: FEISHU_CALLBACK_PATH,
      body: JSON.stringify(v2TextEvent()),
      headers: { 'content-type': 'application/json' },
    })
    expect(res.status).toBe(503)
    expect(JSON.parse(res.text)).toEqual({ error: 'DELIVERY_UNAVAILABLE' })
  })

  it('注入抛错 500 且记 rejected', async () => {
    const harness = await startHarness({
      config: { verificationToken: VERIFICATION_TOKEN },
      push: () => { throw new Error('downstream down') },
    })
    const res = await request({
      method: 'POST',
      path: FEISHU_CALLBACK_PATH,
      body: JSON.stringify(v2TextEvent()),
      headers: { 'content-type': 'application/json' },
    })
    expect(res.status).toBe(500)
    expect(JSON.parse(res.text)).toEqual({ error: 'DELIVERY_FAILED' })
    expect(harness.server.getStatus().rejected).toBe(1)
  })

  it('加密体密文非法(签名正确)报 DECRYPT_* 400', async () => {
    await startHarness({
      config: { encryptKey: ENCRYPT_KEY, verificationToken: VERIFICATION_TOKEN },
    })
    // 确定性无效填充:随机 IV 对 0x00 结尾的 32 字节「明文」做 AES-CBC 加密(关自动填充),
    // 服务端严格 pkcs7Unpad 必判 invalid-ciphertext;旧版用随机密文依赖填充「几乎必然」非法,
    // 约 1/256 概率意外合法填充会走 INVALID_PLAINTEXT 路径,造成概率性测试失败(inc-188 全量复跑暴露)。
    const decryptKey = createHash('sha256').update(ENCRYPT_KEY, 'utf8').digest()
    const iv = randomBytes(16)
    const badPlain = Buffer.concat([randomBytes(31), Buffer.from([0x00])])
    const padOffCipher = createCipheriv('aes-256-cbc', decryptKey, iv)
    padOffCipher.setAutoPadding(false)
    const garbage = Buffer.concat([iv, padOffCipher.update(badPlain), padOffCipher.final()]).toString('base64')
    const rawBody = JSON.stringify({ encrypt: garbage })
    const signature = signForTest('1700000000', 'nonce-abc', ENCRYPT_KEY, rawBody)
    const res = await request({
      method: 'POST',
      path: FEISHU_CALLBACK_PATH,
      body: rawBody,
      headers: {
        'content-type': 'application/json',
        'x-lark-request-timestamp': '1700000000',
        'x-lark-request-nonce': 'nonce-abc',
        'x-lark-signature': signature,
      },
    })
    expect(res.status).toBe(400)
    expect(JSON.parse(res.text).error).toMatch(/^DECRYPT_/)
  })
})
describe('请求边界与状态', () => {
  it('非法 JSON 体拒绝', async () => {
    await startHarness({ config: { verificationToken: VERIFICATION_TOKEN } })
    const res = await request({
      method: 'POST',
      path: FEISHU_CALLBACK_PATH,
      body: '{not json',
      headers: { 'content-type': 'application/json' },
    })
    expect(res.status).toBe(400)
    expect(JSON.parse(res.text)).toEqual({ error: 'INVALID_BODY' })
  })

  it('空 body 拒绝', async () => {
    await startHarness({ config: { verificationToken: VERIFICATION_TOKEN } })
    const res = await request({ method: 'POST', path: FEISHU_CALLBACK_PATH, body: '' })
    expect(res.status).toBe(400)
  })

  it('路径不匹配 404', async () => {
    await startHarness({ config: { verificationToken: VERIFICATION_TOKEN } })
    const res = await request({
      method: 'POST',
      path: '/wrong/path',
      body: '{}',
      headers: { 'content-type': 'application/json' },
    })
    expect(res.status).toBe(404)
  })

  it('非 POST 方法 405 并携带 Allow', async () => {
    await startHarness({ config: { verificationToken: VERIFICATION_TOKEN } })
    const res = await request({ method: 'GET', path: FEISHU_CALLBACK_PATH })
    expect(res.status).toBe(405)
    expect(res.allow).toBe('POST')
  })

  it('请求时配置已移除 403 CALLBACK_DISABLED', async () => {
    let config: { verificationToken?: string } | undefined = { verificationToken: VERIFICATION_TOKEN }
    const server = new FeishuCallbackServer({
      getConfig: () => config,
      host: '127.0.0.1',
      port: 0,
    })
    const result = await server.start()
    if (!result.ok) throw new Error('start failed: ' + result.error)
    activeServer = server
    activePort = server.getStatus().port
    config = undefined
    const res = await request({
      method: 'POST',
      path: FEISHU_CALLBACK_PATH,
      body: JSON.stringify(urlVerificationBody(VERIFICATION_TOKEN)),
      headers: { 'content-type': 'application/json' },
    })
    expect(res.status).toBe(403)
    expect(JSON.parse(res.text)).toEqual({ error: 'CALLBACK_DISABLED' })
  })

  it('超过 body 上限 413', async () => {
    await startHarness({
      config: { verificationToken: VERIFICATION_TOKEN },
      maxBodyBytes: 128,
    })
    const res = await request({
      method: 'POST',
      path: FEISHU_CALLBACK_PATH,
      body: JSON.stringify(urlVerificationBody(VERIFICATION_TOKEN, 'x'.repeat(200))),
      headers: { 'content-type': 'application/json' },
    })
    expect(res.status).toBe(413)
  })

  it('状态形状:running/host/port/path/portSource 与计数如实', async () => {
    const harness = await startHarness({ config: { verificationToken: VERIFICATION_TOKEN } })
    await request({
      method: 'POST',
      path: FEISHU_CALLBACK_PATH,
      body: JSON.stringify(urlVerificationBody(VERIFICATION_TOKEN)),
      headers: { 'content-type': 'application/json' },
    })
    await request({ method: 'POST', path: FEISHU_CALLBACK_PATH, body: '{bad' })
    const status = harness.server.getStatus()
    expect(status.running).toBe(true)
    expect(status.host).toBe('127.0.0.1')
    expect(status.port).toBe(harness.port)
    expect(status.path).toBe(FEISHU_CALLBACK_PATH)
    expect(status.portSource).toBe('ephemeral')
    expect(status.accepted).toBe(1)
    expect(status.rejected).toBe(1)
    expect(status.lastError).toBe('INVALID_BODY')
    expect(typeof status.lastAcceptedAt).toBe('number')
  })

  it('固定端口:释放临时端口后按固定端口重启,portSource=configured', async () => {
    const probe = await startHarness({ config: { verificationToken: VERIFICATION_TOKEN } })
    const fixedPort = probe.port
    await probe.server.stop()
    activeServer = null
    const rebound = await startHarness({
      config: { verificationToken: VERIFICATION_TOKEN },
      port: fixedPort,
    })
    expect(rebound.port).toBe(fixedPort)
    expect(rebound.server.getStatus().portSource).toBe('configured')
  })
})

describe('inc-249: 飞书活性事实映射', () => {
  it('v2 p2p 文本事件: providerMessageId + conversationType direct + canDetectMention false', async () => {
    const harness = await startHarness({ config: { verificationToken: VERIFICATION_TOKEN } })
    const res = await request({
      method: 'POST',
      path: FEISHU_CALLBACK_PATH,
      body: JSON.stringify(v2TextEvent()),
      headers: { 'content-type': 'application/json' },
    })
    expect(res.status).toBe(200)
    expect(harness.pushed[0]).toMatchObject({
      providerMessageId: 'om_1',
      conversationType: 'direct',
      canDetectMention: false,
      wasMentioned: false,
    })
  })

  it('v2 群事件含 mentions: conversationType group + canDetectMention true + wasMentioned true', async () => {
    const harness = await startHarness({ config: { verificationToken: VERIFICATION_TOKEN } })
    const res = await request({
      method: 'POST',
      path: FEISHU_CALLBACK_PATH,
      body: JSON.stringify(v2TextEvent({
        chatType: 'group',
        mentions: [{ key: '@_user_1', id: { open_id: 'ou_user_x' }, name: 'x' }],
      })),
      headers: { 'content-type': 'application/json' },
    })
    expect(res.status).toBe(200)
    expect(harness.pushed[0]).toMatchObject({
      conversationType: 'group',
      canDetectMention: true,
      wasMentioned: true,
      providerMessageId: 'om_1',
    })
  })

  it('v2 群事件无 mentions: canDetectMention true + wasMentioned false', async () => {
    const harness = await startHarness({ config: { verificationToken: VERIFICATION_TOKEN } })
    const res = await request({
      method: 'POST',
      path: FEISHU_CALLBACK_PATH,
      body: JSON.stringify(v2TextEvent({ chatType: 'group' })),
      headers: { 'content-type': 'application/json' },
    })
    expect(res.status).toBe(200)
    expect(harness.pushed[0]).toMatchObject({
      conversationType: 'group',
      canDetectMention: true,
      wasMentioned: false,
    })
  })

  it('@all 提及计入 wasMentioned true(ack 语义: @all 包含机器人)', async () => {
    const harness = await startHarness({ config: { verificationToken: VERIFICATION_TOKEN } })
    const res = await request({
      method: 'POST',
      path: FEISHU_CALLBACK_PATH,
      body: JSON.stringify(v2TextEvent({
        chatType: 'group',
        mentions: [{ key: '@_all', id: { open_id: 'all' }, name: '@all' }],
      })),
      headers: { 'content-type': 'application/json' },
    })
    expect(res.status).toBe(200)
    expect(harness.pushed[0]).toMatchObject({
      conversationType: 'group',
      wasMentioned: true,
    })
  })

  it('v1 事件(无 chat_type): 收口 direct + canDetectMention false(如实声明)', async () => {
    const harness = await startHarness({ config: { verificationToken: VERIFICATION_TOKEN } })
    const res = await request({
      method: 'POST',
      path: FEISHU_CALLBACK_PATH,
      body: JSON.stringify(v1TextEvent()),
      headers: { 'content-type': 'application/json' },
    })
    expect(res.status).toBe(200)
    expect(harness.pushed[0]).toMatchObject({
      providerMessageId: 'om_1',
      conversationType: 'direct',
      canDetectMention: false,
      wasMentioned: false,
    })
  })

  it('message_id 缺失: providerMessageId 缺位(ack 不具备资格)', async () => {
    const harness = await startHarness({ config: { verificationToken: VERIFICATION_TOKEN } })
    const res = await request({
      method: 'POST',
      path: FEISHU_CALLBACK_PATH,
      body: JSON.stringify(v2TextEvent({ messageId: null })),
      headers: { 'content-type': 'application/json' },
    })
    expect(res.status).toBe(200)
    expect(harness.pushed[0].providerMessageId).toBeUndefined()
  })
})

describe('inc-250: 飞书群会话回复目标', () => {
  it('v2 群事件: to = chat_id(回复落群, 非 DM 式发给发送者 open_id)', async () => {
    const harness = await startHarness({ config: { verificationToken: VERIFICATION_TOKEN } })
    const res = await request({
      method: 'POST',
      path: FEISHU_CALLBACK_PATH,
      body: JSON.stringify(v2TextEvent({ chatType: 'group' })),
      headers: { 'content-type': 'application/json' },
    })
    expect(res.status).toBe(200)
    expect(harness.pushed[0]).toMatchObject({
      to: 'oc_1',
      conversationType: 'group',
    })
  })

  it('v2 p2p 事件: to = 发送者 open_id(单聊语义不变)', async () => {
    const harness = await startHarness({ config: { verificationToken: VERIFICATION_TOKEN } })
    const res = await request({
      method: 'POST',
      path: FEISHU_CALLBACK_PATH,
      body: JSON.stringify(v2TextEvent()),
      headers: { 'content-type': 'application/json' },
    })
    expect(res.status).toBe(200)
    expect(harness.pushed[0]).toMatchObject({
      to: 'ou_sender_1',
      conversationType: 'direct',
    })
  })

  it('v2 群事件但 chat_id 缺失: 防御回落 to = 发送者 open_id', async () => {
    const harness = await startHarness({ config: { verificationToken: VERIFICATION_TOKEN } })
    const res = await request({
      method: 'POST',
      path: FEISHU_CALLBACK_PATH,
      body: JSON.stringify(v2TextEvent({ chatType: 'group', chatId: null })),
      headers: { 'content-type': 'application/json' },
    })
    expect(res.status).toBe(200)
    expect(harness.pushed[0]).toMatchObject({
      to: 'ou_sender_1',
      conversationType: 'group',
    })
  })
})

describe('inc-251: Lark 族入站(同类端点, im-lark 配置源)', () => {
  it('resolveFeishuCallbackConfig 对 im-lark 配置同样成立(解析器不按 channelKind 门控)', () => {
    expect(resolveFeishuCallbackConfig(imLarkConfig({
      callbackToken: VERIFICATION_TOKEN,
    }))).toEqual({ verificationToken: VERIFICATION_TOKEN })
    expect(resolveFeishuCallbackConfig(imLarkConfig({}))).toBeUndefined()
    expect(resolveFeishuCallbackConfig(imLarkConfig({
      enabled: false,
      callbackToken: VERIFICATION_TOKEN,
    }))).toBeUndefined()
  })

  it('im-lark IMConfig 经解析器喂给端点实例: v2 群事件照常映射推送(to = chat_id)', async () => {
    const pushed: ChannelMessage[] = []
    const server = new FeishuCallbackServer({
      getConfig: () => resolveFeishuCallbackConfig(imLarkConfig({ callbackToken: VERIFICATION_TOKEN })),
      pushMessage: (message) => { pushed.push(message) },
      host: '127.0.0.1',
      port: 0,
    })
    const result = await server.start()
    if (!result.ok) throw new Error('harness start failed: ' + result.error)
    activeServer = server
    activePort = server.getStatus().port
    const res = await request({
      method: 'POST',
      path: FEISHU_CALLBACK_PATH,
      body: JSON.stringify(v2TextEvent({ chatType: 'group' })),
      headers: { 'content-type': 'application/json' },
    })
    expect(res.status).toBe(200)
    expect(pushed[0]).toMatchObject({
      to: 'oc_1',
      conversationType: 'group',
    })
  })
})

describe('inc-253: chat_type 归一(topic_group 群语义)', () => {
  it('v2 topic_group 事件: conversationType group + to = chat_id(openclaw chat-type.ts 归一等价)', async () => {
    const harness = await startHarness({ config: { verificationToken: VERIFICATION_TOKEN } })
    const res = await request({
      method: 'POST',
      path: FEISHU_CALLBACK_PATH,
      body: JSON.stringify(v2TextEvent({ chatType: 'topic_group' })),
      headers: { 'content-type': 'application/json' },
    })
    expect(res.status).toBe(200)
    expect(harness.pushed[0]).toMatchObject({
      to: 'oc_1',
      conversationType: 'group',
      canDetectMention: true,
      providerMessageId: 'om_1',
    })
  })

  it('v2 p2p 事件回归: to = 发送者 open_id + conversationType direct(inc-253 归一不改既有约定)', async () => {
    const harness = await startHarness({ config: { verificationToken: VERIFICATION_TOKEN } })
    const res = await request({
      method: 'POST',
      path: FEISHU_CALLBACK_PATH,
      body: JSON.stringify(v2TextEvent()),
      headers: { 'content-type': 'application/json' },
    })
    expect(res.status).toBe(200)
    expect(harness.pushed[0]).toMatchObject({
      to: 'ou_sender_1',
      conversationType: 'direct',
      canDetectMention: false,
    })
  })
})


describe('inc-256: 线程锚点捕获(root_id 优先)', () => {
  it('root_id + thread_id 同在 → threadId = root_id(root_id 优先, openclaw monitor.message-handler 等价)', async () => {
    const harness = await startHarness({ config: { verificationToken: VERIFICATION_TOKEN } })
    const res = await request({
      method: 'POST',
      path: FEISHU_CALLBACK_PATH,
      body: JSON.stringify(v2TextEvent({ rootId: 'om_root_1', threadId: 'omt_1' })),
      headers: { 'content-type': 'application/json' },
    })
    expect(res.status).toBe(200)
    expect(harness.pushed[0].threadId).toBe('om_root_1')
  })

  it('仅 thread_id → threadId = thread_id', async () => {
    const harness = await startHarness({ config: { verificationToken: VERIFICATION_TOKEN } })
    const res = await request({
      method: 'POST',
      path: FEISHU_CALLBACK_PATH,
      body: JSON.stringify(v2TextEvent({ threadId: 'omt_2' })),
      headers: { 'content-type': 'application/json' },
    })
    expect(res.status).toBe(200)
    expect(harness.pushed[0].threadId).toBe('omt_2')
  })

  it('两者皆无 → threadId 缺位(非话题消息诚实缺位, 出站线程纪律不触发)', async () => {
    const harness = await startHarness({ config: { verificationToken: VERIFICATION_TOKEN } })
    const res = await request({
      method: 'POST',
      path: FEISHU_CALLBACK_PATH,
      body: JSON.stringify(v2TextEvent()),
      headers: { 'content-type': 'application/json' },
    })
    expect(res.status).toBe(200)
    expect(harness.pushed[0].threadId).toBeUndefined()
  })
})


describe('inc-257: 话题根锚点独立捕获(rootMessageId)', () => {
  it('root_id 在 → rootMessageId = root_id(与 threadId 并存, threadId 仍 root_id 优先)', async () => {
    const harness = await startHarness({ config: { verificationToken: VERIFICATION_TOKEN } })
    const res = await request({
      method: 'POST',
      path: FEISHU_CALLBACK_PATH,
      body: JSON.stringify(v2TextEvent({ rootId: 'om_root_1', threadId: 'omt_1' })),
      headers: { 'content-type': 'application/json' },
    })
    expect(res.status).toBe(200)
    expect(harness.pushed[0].rootMessageId).toBe('om_root_1')
    expect(harness.pushed[0].threadId).toBe('om_root_1')
  })

  it('仅 thread_id → rootMessageId 缺位(thread_id 不是话题根)', async () => {
    const harness = await startHarness({ config: { verificationToken: VERIFICATION_TOKEN } })
    const res = await request({
      method: 'POST',
      path: FEISHU_CALLBACK_PATH,
      body: JSON.stringify(v2TextEvent({ threadId: 'omt_2' })),
      headers: { 'content-type': 'application/json' },
    })
    expect(res.status).toBe(200)
    expect(harness.pushed[0].rootMessageId).toBeUndefined()
    expect(harness.pushed[0].threadId).toBe('omt_2')
  })

  it('两者皆无 → rootMessageId 缺位(非话题消息诚实缺位)', async () => {
    const harness = await startHarness({ config: { verificationToken: VERIFICATION_TOKEN } })
    const res = await request({
      method: 'POST',
      path: FEISHU_CALLBACK_PATH,
      body: JSON.stringify(v2TextEvent()),
      headers: { 'content-type': 'application/json' },
    })
    expect(res.status).toBe(200)
    expect(harness.pushed[0].rootMessageId).toBeUndefined()
  })
})

describe('inc-314: wasMentioned 精确核对(getBotOpenId 注入; openclaw mention.ts 校验等价)', () => {
  it('身份已知: mentions 含 bot open_id → wasMentioned true', async () => {
    const harness = await startHarness({ config: { verificationToken: VERIFICATION_TOKEN }, botOpenId: 'ou_bot_1' })
    const res = await request({
      method: 'POST',
      path: FEISHU_CALLBACK_PATH,
      body: JSON.stringify(v2TextEvent({ chatType: 'group', mentions: [{ key: '@_user_1', id: { open_id: 'ou_bot_1' }, name: 'bot' }] })),
      headers: { 'content-type': 'application/json' },
    })
    expect(res.status).toBe(200)
    expect(harness.pushed[0].wasMentioned).toBe(true)
  })

  it('身份已知: mentions 仅他人 → wasMentioned false(精确核对排除, 存在性启发不再误判)', async () => {
    const harness = await startHarness({ config: { verificationToken: VERIFICATION_TOKEN }, botOpenId: 'ou_bot_1' })
    const res = await request({
      method: 'POST',
      path: FEISHU_CALLBACK_PATH,
      body: JSON.stringify(v2TextEvent({ chatType: 'group', mentions: [{ key: '@_user_1', id: { open_id: 'ou_other' }, name: 'x' }] })),
      headers: { 'content-type': 'application/json' },
    })
    expect(res.status).toBe(200)
    expect(harness.pushed[0].wasMentioned).toBe(false)
  })

  it('身份已知: 广播提及(@all key 与 id all 两形态)→ wasMentioned true(ack 语义)', async () => {
    const harness = await startHarness({ config: { verificationToken: VERIFICATION_TOKEN }, botOpenId: 'ou_bot_1' })
    expect(await request({
      method: 'POST',
      path: FEISHU_CALLBACK_PATH,
      body: JSON.stringify(v2TextEvent({ chatType: 'group', mentions: [{ key: '@_all', id: { open_id: 'ou_x' }, name: '@all' }] })),
      headers: { 'content-type': 'application/json' },
    })).toMatchObject({ status: 200 })
    expect(harness.pushed[0].wasMentioned).toBe(true)
    expect(await request({
      method: 'POST',
      path: FEISHU_CALLBACK_PATH,
      body: JSON.stringify(v2TextEvent({ eventId: 'evt-bc-2', chatType: 'group', mentions: [{ key: '@_user_9', id: { open_id: 'all' }, name: '@all' }] })),
      headers: { 'content-type': 'application/json' },
    })).toMatchObject({ status: 200 })
    expect(harness.pushed[1].wasMentioned).toBe(true)
  })

  it('身份已知: 无 mentions → wasMentioned false(精确核对不放行)', async () => {
    const harness = await startHarness({ config: { verificationToken: VERIFICATION_TOKEN }, botOpenId: 'ou_bot_1' })
    const res = await request({
      method: 'POST',
      path: FEISHU_CALLBACK_PATH,
      body: JSON.stringify(v2TextEvent({ chatType: 'group' })),
      headers: { 'content-type': 'application/json' },
    })
    expect(res.status).toBe(200)
    expect(harness.pushed[0].wasMentioned).toBe(false)
  })

  it('身份未知: 存在性启发回落(inc-249 原语义, 不倒退)', async () => {
    const harness = await startHarness({ config: { verificationToken: VERIFICATION_TOKEN } })
    const res = await request({
      method: 'POST',
      path: FEISHU_CALLBACK_PATH,
      body: JSON.stringify(v2TextEvent({ chatType: 'group', mentions: [{ key: '@_user_1', id: { open_id: 'ou_other' }, name: 'x' }] })),
      headers: { 'content-type': 'application/json' },
    })
    expect(res.status).toBe(200)
    expect(harness.pushed[0].wasMentioned).toBe(true)
  })
})

describe('inc-310: FeishuCallbackServer 入站反应事件(reaction.created/deleted_v1 融合等价)', () => {
  function rxPayload(opts: {
    eventType?: string | null
    messageId?: string | null
    chatId?: string | null
    operatorType?: string
    openId?: string | null
    userId?: string | null
    emojiType?: string | null
    eventId?: string
    /** 【inc-312】action_time 原样注入(毫秒字符串取证用例) */
    actionTime?: string
  } = {}): Record<string, unknown> {
    const header: Record<string, unknown> = {
      event_id: opts.eventId ?? 'evt-rx-1',
      token: VERIFICATION_TOKEN,
      create_time: '1700000000000',
      tenant_key: 'tenant-1',
      app_id: 'cli_1',
    }
    if (opts.eventType !== null) header.event_type = opts.eventType ?? 'im.message.reaction.created_v1'
    const event: Record<string, unknown> = {}
    if (opts.messageId !== null) event.message_id = opts.messageId ?? 'om_rx_1'
    if (opts.chatId !== null) event.chat_id = opts.chatId ?? 'oc_rx_1'
    if (opts.operatorType !== undefined) event.operator_type = opts.operatorType
    const uid: Record<string, unknown> = {}
    if (opts.openId !== null) uid.open_id = opts.openId ?? 'ou_actor_1'
    if (opts.userId !== null) uid.user_id = opts.userId ?? 'uid_actor_1'
    event.user_id = uid
    if (opts.emojiType !== null) event.reaction_type = { emoji_type: opts.emojiType ?? 'THUMBSUP' }
    if (opts.actionTime !== undefined) event.action_time = opts.actionTime
    return { schema: '2.0', header, event }
  }

  /** 【inc-312】1.0 event_callback 形态反应事件(顶层 type/token/uuid/ts + event.type; corsair eventTypeOf 取证等价) */
  function rxV1Payload(opts: {
    eventType?: string | null
    topType?: string
  } = {}): Record<string, unknown> {
    const event: Record<string, unknown> = {
      message_id: 'om_rx_1',
      chat_id: 'oc_rx_1',
      reaction_type: { emoji_type: 'THUMBSUP' },
      user_id: { open_id: 'ou_actor_1', user_id: 'uid_actor_1' },
    }
    if (opts.eventType !== null) event.type = opts.eventType ?? 'im.message.reaction.created_v1'
    return {
      type: opts.topType ?? 'event_callback',
      uuid: 'uuid-rx-v1',
      ts: '1700000000.000001',
      token: VERIFICATION_TOKEN,
      event,
    }
  }

  async function startRxHarness(opts: { noSink?: boolean; sinkThrows?: boolean } = {}): Promise<{ pushed: unknown[] }> {
    const pushed: unknown[] = []
    const server = new FeishuCallbackServer({
      getConfig: () => ({ verificationToken: VERIFICATION_TOKEN }),
      ...(opts.noSink ? {} : { pushReactionEvent: (ev: unknown) => { if (opts.sinkThrows) throw new Error('rx boom'); pushed.push(ev) } }),
      host: '127.0.0.1',
      port: 0,
    })
    const result = await server.start()
    if (!result.ok) throw new Error('harness start failed')
    activeServer = server
    activePort = server.getStatus().port
    return { pushed }
  }

  async function postRx(payload: unknown): Promise<number> {
    const res = await request({
      method: 'POST',
      path: FEISHU_CALLBACK_PATH,
      body: JSON.stringify(payload),
      headers: { 'content-type': 'application/json' },
    })
    return res.status
  }

  it('created → sink 收到映射事件(emoji_type 原样键 + operatorId open_id 优先; 无 atMs 不编造)', async () => {
    const { pushed } = await startRxHarness()
    const status = await postRx(rxPayload())
    expect(status).toBe(200)
    expect(pushed).toEqual([
      { chatRef: 'oc_rx_1', messageRef: 'om_rx_1', operatorId: 'ou_actor_1', added: ['THUMBSUP'], removed: [] },
    ])
    expect('atMs' in (pushed[0] as object)).toBe(false)
  })

  it('deleted → removed 方向(added 空)', async () => {
    const { pushed } = await startRxHarness()
    const status = await postRx(rxPayload({ eventType: 'im.message.reaction.deleted_v1' }))
    expect(status).toBe(200)
    expect((pushed[0] as { added: string[]; removed: string[] }).added).toEqual([])
    expect((pushed[0] as { removed: string[] }).removed).toEqual(['THUMBSUP'])
  })

  it('open_id 缺位 → 回落 user_id', async () => {
    const { pushed } = await startRxHarness()
    await postRx(rxPayload({ openId: null }))
    expect((pushed[0] as { operatorId: string }).operatorId).toBe('uid_actor_1')
  })

  it('operator_type app 跳过 + Typing 伪表情跳过(openclaw 守卫等价); 200 应答不注入', async () => {
    const { pushed } = await startRxHarness()
    expect(await postRx(rxPayload({ operatorType: 'app' }))).toBe(200)
    expect(await postRx(rxPayload({ emojiType: 'Typing' }))).toBe(200)
    expect(pushed).toHaveLength(0)
  })

  it('无任何方向信息(无 header.event_type 且非 event_callback 形态) → ignored(不编造)', async () => {
    const { pushed } = await startRxHarness()
    expect(await postRx(rxPayload({ eventType: null }))).toBe(200)
    expect(pushed).toHaveLength(0)
  })

  it('【inc-312】1.0 event_callback created → event.type 方向判定(added)', async () => {
    const { pushed } = await startRxHarness()
    expect(await postRx(rxV1Payload())).toBe(200)
    expect(pushed).toEqual([
      { chatRef: 'oc_rx_1', messageRef: 'om_rx_1', operatorId: 'ou_actor_1', added: ['THUMBSUP'], removed: [] },
    ])
  })

  it('【inc-312】1.0 event_callback deleted → removed 方向', async () => {
    const { pushed } = await startRxHarness()
    expect(await postRx(rxV1Payload({ eventType: 'im.message.reaction.deleted_v1' }))).toBe(200)
    expect((pushed[0] as { added: string[]; removed: string[] }).added).toEqual([])
    expect((pushed[0] as { removed: string[] }).removed).toEqual(['THUMBSUP'])
  })

  it('【inc-312】1.0 顶层 type 非 event_callback → event.type 不消费 ignored(形态守卫)', async () => {
    const { pushed } = await startRxHarness()
    expect(await postRx(rxV1Payload({ topType: 'other' }))).toBe(200)
    expect(pushed).toHaveLength(0)
  })

  it('【inc-312】action_time 毫秒字符串 → atMs 消费; 非法值缺位不编造', async () => {
    const { pushed } = await startRxHarness()
    expect(await postRx(rxPayload({ actionTime: '1700000000123', eventId: 'evt-at-1' }))).toBe(200)
    expect((pushed[0] as { atMs?: number }).atMs).toBe(1700000000123)
    expect(await postRx(rxPayload({ actionTime: 'abc', eventId: 'evt-at-2' }))).toBe(200)
    expect('atMs' in (pushed[1] as object)).toBe(false)
    expect(await postRx(rxPayload({ actionTime: '1.5', eventId: 'evt-at-3' }))).toBe(200)
    expect('atMs' in (pushed[2] as object)).toBe(false)
    expect(await postRx(rxPayload({ actionTime: '', eventId: 'evt-at-4' }))).toBe(200)
    expect('atMs' in (pushed[3] as object)).toBe(false)
    expect(pushed).toHaveLength(4)
  })

  it('参照/操作者缺位 → ignored(message_id/chat_id/operator 三态)', async () => {
    const { pushed } = await startRxHarness()
    expect(await postRx(rxPayload({ messageId: null }))).toBe(200)
    expect(await postRx(rxPayload({ chatId: null }))).toBe(200)
    expect(await postRx(rxPayload({ openId: null, userId: null }))).toBe(200)
    expect(pushed).toHaveLength(0)
  })

  it('同 event_id 重复投递 → 去重只注入一次(与消息路径同窗口)', async () => {
    const { pushed } = await startRxHarness()
    expect(await postRx(rxPayload({ eventId: 'evt-rx-dup' }))).toBe(200)
    expect(await postRx(rxPayload({ eventId: 'evt-rx-dup' }))).toBe(200)
    expect(pushed).toHaveLength(1)
  })

  it('sink 抛错非致命 → 仍 200 应答(审计留痕不适用重试语义); 无 sink 亦 200', async () => {
    const { pushed } = await startRxHarness({ sinkThrows: true })
    expect(await postRx(rxPayload())).toBe(200)
    expect(pushed).toHaveLength(0)
    await activeServer!.stop()
    await startRxHarness({ noSink: true })
    expect(await postRx(rxPayload())).toBe(200)
  })
})

describe('inc-318: 入站提及渲染归一(normalizeFeishuMentionSource 融合等价)', () => {
  it('文本含占位键 + mentions → at 渲染文本入站', async () => {
    const harness = await startHarness({ config: { verificationToken: VERIFICATION_TOKEN } })
    const res = await request({
      method: 'POST',
      path: FEISHU_CALLBACK_PATH,
      body: JSON.stringify(v2TextEvent({ chatType: 'group', text: '@_user_1 请审查', mentions: [{ key: '@_user_1', id: { open_id: 'ou_reviewer' }, name: '审查员' }] })),
      headers: { 'content-type': 'application/json' },
    })
    expect(res.status).toBe(200)
    expect(harness.pushed[0].text).toBe('<at user_id="ou_reviewer">审查员</at> 请审查')
  })

  it('文本无占位键 → 原样(归一不改写无键文本)', async () => {
    const harness = await startHarness({ config: { verificationToken: VERIFICATION_TOKEN } })
    const res = await request({
      method: 'POST',
      path: FEISHU_CALLBACK_PATH,
      body: JSON.stringify(v2TextEvent({ chatType: 'group', text: '大家好', mentions: [{ key: '@_user_1', id: { open_id: 'ou_x' }, name: 'A' }] })),
      headers: { 'content-type': 'application/json' },
    })
    expect(res.status).toBe(200)
    expect(harness.pushed[0].text).toBe('大家好')
  })

  it('无 mentions → 原样(占位键不猜不编造)', async () => {
    const harness = await startHarness({ config: { verificationToken: VERIFICATION_TOKEN } })
    const res = await request({
      method: 'POST',
      path: FEISHU_CALLBACK_PATH,
      body: JSON.stringify(v2TextEvent({ chatType: 'group', text: '@_user_1 在吗' })),
      headers: { 'content-type': 'application/json' },
    })
    expect(res.status).toBe(200)
    expect(harness.pushed[0].text).toBe('@_user_1 在吗')
  })
})

describe('inc-320: post 富文本入站(parseFeishuPostContent 融合等价)', () => {
  it('post 富文本(title + 段落 + 行内元素) → 渲染文本入站(群回复目标 = chat_id)', async () => {
    const harness = await startHarness({ config: { verificationToken: VERIFICATION_TOKEN } })
    const post = {
      title: '周报',
      content: [
        [{ tag: 'text', text: '已完成' }, { tag: 'br' }, { tag: 'text', text: '评审', style: ['bold'] }],
        [{ tag: 'at', user_name: '张三' }],
      ],
    }
    const res = await request({
      method: 'POST',
      path: FEISHU_CALLBACK_PATH,
      body: JSON.stringify(v2TextEvent({
        chatType: 'group',
        messageType: 'post',
        content: JSON.stringify(post),
      })),
      headers: { 'content-type': 'application/json' },
    })
    expect(res.status).toBe(200)
    expect(harness.pushed[0].text).toBe('周报\n\n已完成\n**评审**\n@张三')
    expect(harness.pushed[0].to).toBe('oc_1')
    expect(harness.pushed[0].from).toBe('ou_sender_1')
  })

  it('post JSON 解析失败 → 回落字面量入站(非 malformed; openclaw 等价)', async () => {
    const harness = await startHarness({ config: { verificationToken: VERIFICATION_TOKEN } })
    const res = await request({
      method: 'POST',
      path: FEISHU_CALLBACK_PATH,
      body: JSON.stringify(v2TextEvent({ messageType: 'post', content: '{broken' })),
      headers: { 'content-type': 'application/json' },
    })
    expect(res.status).toBe(200)
    expect(harness.pushed[0].text).toBe(FEISHU_POST_FALLBACK_TEXT)
  })

  it('post 空渲染 → 回落字面量入站', async () => {
    const harness = await startHarness({ config: { verificationToken: VERIFICATION_TOKEN } })
    const res = await request({
      method: 'POST',
      path: FEISHU_CALLBACK_PATH,
      body: JSON.stringify(v2TextEvent({ messageType: 'post', content: JSON.stringify({ title: '', content: [[]] }) })),
      headers: { 'content-type': 'application/json' },
    })
    expect(res.status).toBe(200)
    expect(harness.pushed[0].text).toBe(FEISHU_POST_FALLBACK_TEXT)
  })

  it('sticker 类型仍 ignored(inc-321 不扩面 —— 媒体白名单外, 诚实缺位)', async () => {
    const harness = await startHarness({ config: { verificationToken: VERIFICATION_TOKEN } })
    const res = await request({
      method: 'POST',
      path: FEISHU_CALLBACK_PATH,
      body: JSON.stringify(v2TextEvent({ messageType: 'sticker', content: JSON.stringify({ file_key: 'stk_1' }) })),
      headers: { 'content-type': 'application/json' },
    })
    expect(res.status).toBe(200)
    expect(harness.pushed).toHaveLength(0)
  })
})

describe('inc-321: 直连媒体类型媒体事实入站(resolveFeishuMediaKeyFacts 融合等价)', () => {
  it('image 消息 → 媒体事实入站(text 诚实缺位; 群回复目标 = chat_id)', async () => {
    const harness = await startHarness({ config: { verificationToken: VERIFICATION_TOKEN } })
    const res = await request({
      method: 'POST',
      path: FEISHU_CALLBACK_PATH,
      body: JSON.stringify(v2TextEvent({
        chatType: 'group',
        messageType: 'image',
        content: JSON.stringify({ image_key: 'img_1' }),
      })),
      headers: { 'content-type': 'application/json' },
    })
    expect(res.status).toBe(200)
    expect(harness.pushed).toHaveLength(1)
    expect(harness.pushed[0].text).toBeUndefined()
    expect(harness.pushed[0].media).toEqual([{ kind: 'image', key: 'img_1' }])
    expect(harness.pushed[0].to).toBe('oc_1')
    expect(harness.pushed[0].from).toBe('ou_sender_1')
  })

  it('file 消息 → document 事实(file_name 捕获)', async () => {
    const harness = await startHarness({ config: { verificationToken: VERIFICATION_TOKEN } })
    const res = await request({
      method: 'POST',
      path: FEISHU_CALLBACK_PATH,
      body: JSON.stringify(v2TextEvent({
        messageType: 'file',
        content: JSON.stringify({ file_key: 'file_1', file_name: 'a.pdf' }),
      })),
      headers: { 'content-type': 'application/json' },
    })
    expect(res.status).toBe(200)
    expect(harness.pushed[0].media).toEqual([{ kind: 'document', key: 'file_1', fileName: 'a.pdf' }])
  })

  it('audio/video/media 类型映射(audio→audio; video/media→file_key||image_key→video)', async () => {
    const harness = await startHarness({ config: { verificationToken: VERIFICATION_TOKEN } })
    const r1 = await request({
      method: 'POST',
      path: FEISHU_CALLBACK_PATH,
      body: JSON.stringify(v2TextEvent({ messageType: 'audio', content: JSON.stringify({ file_key: 'au_1' }) })),
      headers: { 'content-type': 'application/json' },
    })
    expect(r1.status).toBe(200)
    expect(harness.pushed[0].media).toEqual([{ kind: 'audio', key: 'au_1' }])
    const r2 = await request({
      method: 'POST',
      path: FEISHU_CALLBACK_PATH,
      body: JSON.stringify(v2TextEvent({ messageType: 'video', content: JSON.stringify({ image_key: 'v_img' }), eventId: 'evt-v' })),
      headers: { 'content-type': 'application/json' },
    })
    expect(r2.status).toBe(200)
    expect(harness.pushed[1].media).toEqual([{ kind: 'video', key: 'v_img' }])
    const r3 = await request({
      method: 'POST',
      path: FEISHU_CALLBACK_PATH,
      body: JSON.stringify(v2TextEvent({ messageType: 'media', content: JSON.stringify({ file_key: 'md_1' }), eventId: 'evt-m' })),
      headers: { 'content-type': 'application/json' },
    })
    expect(r3.status).toBe(200)
    expect(harness.pushed[2].media).toEqual([{ kind: 'video', key: 'md_1' }])
  })

  it('image 坏 content → [{kind}] 诚实降级(无键, 仍入站)', async () => {
    const harness = await startHarness({ config: { verificationToken: VERIFICATION_TOKEN } })
    const res = await request({
      method: 'POST',
      path: FEISHU_CALLBACK_PATH,
      body: JSON.stringify(v2TextEvent({ messageType: 'image', content: '{broken', eventId: 'evt-b' })),
      headers: { 'content-type': 'application/json' },
    })
    expect(res.status).toBe(200)
    expect(harness.pushed[0].media).toEqual([{ kind: 'image' }])
  })

  it('post 含内嵌 img → text + 媒体事实双产出', async () => {
    const harness = await startHarness({ config: { verificationToken: VERIFICATION_TOKEN } })
    const post = { title: 'T', content: [[{ tag: 'img', image_key: 'img_1' }]] }
    const res = await request({
      method: 'POST',
      path: FEISHU_CALLBACK_PATH,
      body: JSON.stringify(v2TextEvent({
        messageType: 'post',
        content: JSON.stringify(post),
        eventId: 'evt-post-img',
      })),
      headers: { 'content-type': 'application/json' },
    })
    expect(res.status).toBe(200)
    expect(harness.pushed[0].text).toBe('T\n\n![image]')
    expect(harness.pushed[0].media).toEqual([{ kind: 'image', key: 'img_1' }])
  })

  it('post 无附件 → 无 media 字段(诚实缺位)', async () => {
    const harness = await startHarness({ config: { verificationToken: VERIFICATION_TOKEN } })
    const post = { title: 'T', content: [[{ tag: 'text', text: 'x' }]] }
    const res = await request({
      method: 'POST',
      path: FEISHU_CALLBACK_PATH,
      body: JSON.stringify(v2TextEvent({
        messageType: 'post',
        content: JSON.stringify(post),
        eventId: 'evt-post-tex',
      })),
      headers: { 'content-type': 'application/json' },
    })
    expect(res.status).toBe(200)
    expect(harness.pushed[0].text).toBe('T\n\nx')
    expect('media' in harness.pushed[0]).toBe(false)
  })
})

describe('inc-322: resolveMedia 钩子 —— 入站媒体异步下载(3 秒纪律 fire-and-forget)', () => {
  it('媒体消息 → 推送后异步触发钩子(message + 媒体事实); 应答仍 200', async () => {
    const calls: Array<{ message: ChannelMessage; media: InboundMediaInfo[] }> = []
    await startHarness({
      config: { verificationToken: VERIFICATION_TOKEN },
      resolveMedia: (args) => {
        calls.push({ message: args.message, media: args.media })
      },
    })
    const res = await request({
      method: 'POST',
      path: FEISHU_CALLBACK_PATH,
      body: JSON.stringify(v2TextEvent({
        messageType: 'image',
        content: JSON.stringify({ image_key: 'img_1' }),
        eventId: 'evt-media-hook',
      })),
      headers: { 'content-type': 'application/json' },
    })
    expect(res.status).toBe(200)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(calls).toHaveLength(1)
    expect(calls[0].message.providerMessageId).toBe('om_1')
    expect(calls[0].media).toEqual([{ kind: 'image', key: 'img_1' }])
  })

  it('钩子同步抛错 → 应答仍 200, 推送不受影响', async () => {
    const harness = await startHarness({
      config: { verificationToken: VERIFICATION_TOKEN },
      resolveMedia: () => {
        throw new Error('download exploded')
      },
    })
    const res = await request({
      method: 'POST',
      path: FEISHU_CALLBACK_PATH,
      body: JSON.stringify(v2TextEvent({
        messageType: 'file',
        content: JSON.stringify({ file_key: 'file_1' }),
        eventId: 'evt-hook-throw',
      })),
      headers: { 'content-type': 'application/json' },
    })
    expect(res.status).toBe(200)
    expect(harness.pushed).toHaveLength(1)
  })

  it('钩子异步拒绝 → 应答不受影响', async () => {
    const harness = await startHarness({
      config: { verificationToken: VERIFICATION_TOKEN },
      resolveMedia: () => Promise.reject(new Error('async fail')),
    })
    const res = await request({
      method: 'POST',
      path: FEISHU_CALLBACK_PATH,
      body: JSON.stringify(v2TextEvent({
        messageType: 'image',
        content: JSON.stringify({ image_key: 'img_2' }),
        eventId: 'evt-hook-reject',
      })),
      headers: { 'content-type': 'application/json' },
    })
    expect(res.status).toBe(200)
    expect(harness.pushed).toHaveLength(1)
  })

  it('text 消息 → 钩子不触发', async () => {
    let hookCalls = 0
    const harness = await startHarness({
      config: { verificationToken: VERIFICATION_TOKEN },
      resolveMedia: () => {
        hookCalls += 1
      },
    })
    const res = await request({
      method: 'POST',
      path: FEISHU_CALLBACK_PATH,
      body: JSON.stringify(v2TextEvent({ eventId: 'evt-text-nohook' })),
      headers: { 'content-type': 'application/json' },
    })
    expect(res.status).toBe(200)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(hookCalls).toBe(0)
    expect(harness.pushed).toHaveLength(1)
  })

  it('无钩子媒体消息 → 行为不变(inc-321 键事实语义)', async () => {
    const harness = await startHarness({
      config: { verificationToken: VERIFICATION_TOKEN },
    })
    const res = await request({
      method: 'POST',
      path: FEISHU_CALLBACK_PATH,
      body: JSON.stringify(v2TextEvent({
        messageType: 'image',
        content: JSON.stringify({ image_key: 'img_3' }),
        eventId: 'evt-nohook',
      })),
      headers: { 'content-type': 'application/json' },
    })
    expect(res.status).toBe(200)
    expect(harness.pushed).toHaveLength(1)
    expect(harness.pushed[0].media).toEqual([{ kind: 'image', key: 'img_3' }])
  })
})
