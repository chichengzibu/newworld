/**
 * New World - Channel / vendor / WechatWorkCallbackServer (inc-23)
 *
 * 企业微信回调端点:URL 验证(GET)+ 消息接收(POST),
 *  crypto 内核为 WechatWorkCallbackCrypto(官方文档 90968 示例逐字节验证)。
 *
 * 协议(官方文档 90238《接收消息》):
 *   GET  ?msg_signature=&timestamp=&nonce=&echostr=<密文>
 *        → 验签 → 解密 echostr → 明文原样返回(URL 验证通过)。
 *   POST ?msg_signature=&timestamp=&nonce=  body=<xml><Encrypt><![CDATA[密文]]>...
 *        → 验签 → 解密 → receiveid(corpid) 校验 → 解析消息 XML →
 *          文本消息注入标准入站管线 → 返回 "success"。
 *
 * 管线:pushMessage 由 bootstrap 接到已注册 WechatWorkChannel 的 __pushIncoming,
 * 之后经 ChannelRouter → IMMessageRouter(IMInboundGuard 限流/重放 +
 * IMPermissionManager 默认拒绝 + IMSecurityManager)→ im:channel:incoming → InboundBridge。
 * 与签名 webhook 中继同一注入点、同一安全管线。
 *
 * inc-237: provider 时间戳面接线 —— 官方文档 90239《消息格式》明确 CreateTime =
 * 消息创建时间(整型, 示例 1348831860 为 10 位秒); normalizeProviderTimestamp 归一为
 * 毫秒, 缺位/非法回落 ChannelRouter 到达盖印(inc-230 纪律不变)。
 *
 * 边界(诚实声明):
 *   - v1 只映射 MsgType=text 消息;事件等其它类型确认 "success" 但不注入。
 *   - 响应固定明文 "success"(兼容模式官方示例语义);
 *     加密被动回复(内核 encryptWechatWorkPassiveReply)未接入 HTTP 响应 ——
 *     LLM 回复走异步的主动 message/send 出站路径。
 *   - 无独立 HTTP 层限流:验签失败关闭 + 有界 body +
 *     下游 IMInboundGuard 令牌桶 / 10 分钟重放去重兜底。
 *   - 纯 HTTP 监听;生产暴露应经反向代理 / 隧道做 TLS(默认回环)。
 */

import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http'
import { LogManager } from '../../core/LogManager'
import {
  BoundedHttpBodyError,
  readBoundedRawBody,
} from '../../core/BoundedHttpBody'
import type { ChannelMessage } from '../../contracts/types'
import { IMConfigStore, type IMConfig } from '../IMConfigStore'
import {
  decryptWechatWorkCallback,
  type WechatWorkDecryptFailureReason,
} from './WechatWorkCallbackCrypto'
import { normalizeCallbackPort } from './CallbackPort'
import { normalizeProviderTimestamp } from '../InboundEnvelope'

export const WECHAT_WORK_CALLBACK_PATH = '/wecom/callback'

const DEFAULT_MAX_BODY_BYTES = 256 * 1024
const MAX_TEXT_LENGTH = 64 * 1024

/**
 * inc-26:回调监听端口归一化 —— inc-28 移入 ./CallbackPort(企微/飞书回调端点共用),
 * 此处 import + re-export 保持既有导入路径(bootstrap / 测试)不变。
 */
export { normalizeCallbackPort }

export interface WechatWorkCallbackConfig {
  /** 自建应用 corpid,作 receiveid 校验目标 */
  corpId?: string
  /** 回调 URL 验证 / 消息签名 token */
  callbackToken?: string
  /** 43 位 EncodingAESKey */
  callbackEncodingAesKey?: string
}

export interface WechatWorkCallbackServerOptions {
  /** 配置源;默认读 IMConfigStore('im-wechat-work'),未启用或不全返回 undefined */
  getConfig?: () => WechatWorkCallbackConfig | undefined
  /** 入站注入点;一般为已注册 WechatWorkChannel 的 __pushIncoming */
  pushMessage?: (message: ChannelMessage) => void | Promise<void>
  host?: string
  port?: number
  maxBodyBytes?: number
}

export interface WechatWorkCallbackServerStatus {
  running: boolean
  host: string
  port: number
  /** inc-26:端口来源 —— configured = 固定监听,ephemeral = 每次启动由 OS 自动分配 */
  portSource: 'configured' | 'ephemeral'
  path: string
  accepted: number
  rejected: number
  lastError?: string
  lastAcceptedAt?: number
}

/**
 * 从 IMConfig 提取回调端点所需的最小配置集;
 * enabled + corpid + token + EncodingAESKey 不全时返回 undefined(失败关闭)。
 */
export function resolveWechatWorkCallbackConfig(
  config: IMConfig | undefined,
): WechatWorkCallbackConfig | undefined {
  if (!config?.enabled) return undefined
  const corpId = (config.corpId ?? config.appId ?? '').trim()
  const callbackToken = (config.callbackToken ?? '').trim()
  const callbackEncodingAesKey = (config.callbackEncodingAesKey ?? '').trim()
  if (!corpId || !callbackToken || !callbackEncodingAesKey) return undefined
  return { corpId, callbackToken, callbackEncodingAesKey }
}

function defaultGetConfig(): WechatWorkCallbackConfig | undefined {
  return resolveWechatWorkCallbackConfig(
    IMConfigStore.getInstance().get('im-wechat-work'),
  )
}

/**
 * 提取 XML 文本字段:<Tag>value</Tag> 或 <Tag><![CDATA[value]]></Tag>。
 * 纯正则解析、不建 DOM —— 天然免疫 XXE / billion laughs。
 */
function xmlTextField(xml: string, tag: string): string | undefined {
  const pattern = new RegExp(
    `<${tag}(?:\\s[^>]*)?>(?:<!\\[CDATA\\[([\\s\\S]*?)\\]\\]>|([\\s\\S]*?))</${tag}>`,
  )
  const match = pattern.exec(xml)
  if (!match) return undefined
  return (match[1] ?? match[2] ?? '').trim()
}

type WechatWorkMessageParseResult =
  | { kind: 'text'; message: ChannelMessage }
  | { kind: 'ignored' }
  | { kind: 'malformed' }

/**
 * 解密后的消息明文 → ChannelMessage。
 * to = FromUserName:企微主动发送接口 message/send 的 touser 是发送者,
 * InboundBridge 按 message.to 回复,两者必须一致。
 * receivedAt = normalizeProviderTimestamp(CreateTime)(inc-237, 官方 90239 消息创建时间整型秒);
 * 缺位/非法 → undefined 由 ChannelRouter 到达盖印兜底。
 */
function parseWechatWorkMessage(xml: string): WechatWorkMessageParseResult {
  if (xmlTextField(xml, 'MsgType') !== 'text') return { kind: 'ignored' }
  const from = xmlTextField(xml, 'FromUserName')
  const content = xmlTextField(xml, 'Content')
  if (!from || !content) return { kind: 'malformed' }
  if (content.length > MAX_TEXT_LENGTH) return { kind: 'malformed' }
  return { kind: 'text', message: { to: from, from, text: content, receivedAt: normalizeProviderTimestamp(xmlTextField(xml, 'CreateTime')) } }
}

function decryptFailureStatus(reason: WechatWorkDecryptFailureReason): number {
  if (reason === 'invalid-signature') return 401
  if (reason === 'receiveid-mismatch') return 403
  if (reason === 'invalid-aes-key') return 500
  return 400
}

export class WechatWorkCallbackServer {
  private readonly getConfig: NonNullable<WechatWorkCallbackServerOptions['getConfig']>
  private readonly pushMessage?: WechatWorkCallbackServerOptions['pushMessage']
  private readonly host: string
  private readonly port: number
  private readonly maxBodyBytes: number
  private readonly log = LogManager.getInstance()
  private server: Server | null = null
  private accepted = 0
  private rejected = 0
  private lastError: string | undefined
  private lastAcceptedAt: number | undefined

  constructor(options: WechatWorkCallbackServerOptions = {}) {
    this.getConfig = options.getConfig ?? defaultGetConfig
    this.pushMessage = options.pushMessage
    this.host = options.host ?? '127.0.0.1'
    this.port = normalizeCallbackPort(options.port)
    this.maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES
  }

  async start(): Promise<{ ok: true } | { ok: false; error: string }> {
    if (this.server) return { ok: true }
    const server = createServer((req, res) => {
      void this.handleRequest(req, res)
    })
    try {
      await new Promise<void>((resolve, reject) => {
        const onError = (error: Error): void => reject(error)
        server.once('error', onError)
        server.listen(this.port, this.host, () => {
          server.off('error', onError)
          resolve()
        })
      })
    } catch (error) {
      server.close()
      this.log.warn('[WechatWorkCallbackServer] start failed', error)
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
    this.server = server
    this.log.info(
      `[WechatWorkCallbackServer] listening on http://${this.host}:${this.boundPort()}${WECHAT_WORK_CALLBACK_PATH}`,
    )
    return { ok: true }
  }

  async stop(): Promise<void> {
    const server = this.server
    this.server = null
    if (!server) return
    await new Promise<void>((resolve) => {
      server.close(() => resolve())
      // Node >= 18.2:强制断开 keep-alive 连接,避免 stop 挂在空闲连接上。
      server.closeAllConnections()
    })
  }

  isRunning(): boolean {
    return this.server !== null
  }

  getStatus(): WechatWorkCallbackServerStatus {
    return {
      running: this.isRunning(),
      host: this.host,
      port: this.boundPort(),
      portSource: this.port === 0 ? 'ephemeral' : 'configured',
      path: WECHAT_WORK_CALLBACK_PATH,
      accepted: this.accepted,
      rejected: this.rejected,
      ...(this.lastError !== undefined ? { lastError: this.lastError } : {}),
      ...(this.lastAcceptedAt !== undefined
        ? { lastAcceptedAt: this.lastAcceptedAt }
        : {}),
    }
  }

  private boundPort(): number {
    const address = this.server?.address()
    if (address && typeof address === 'object') return address.port
    return this.port
  }

  private async handleRequest(
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    try {
      const url = new URL(req.url ?? '/', 'http://localhost')
      if (url.pathname !== WECHAT_WORK_CALLBACK_PATH) {
        this.reject(res, 404, 'NOT_FOUND')
        return
      }
      const config = this.getConfig()
      if (!config) {
        this.reject(res, 403, 'CALLBACK_DISABLED')
        return
      }
      if (req.method !== 'GET' && req.method !== 'POST') {
        res.setHeader('Allow', 'GET, POST')
        this.reject(res, 405, 'METHOD_NOT_ALLOWED')
        return
      }
      const msgSignature = url.searchParams.get('msg_signature') ?? ''
      const timestamp = url.searchParams.get('timestamp') ?? ''
      const nonce = url.searchParams.get('nonce') ?? ''
      if (!msgSignature || !timestamp || !nonce) {
        this.reject(res, 400, 'MISSING_PARAMS')
        return
      }
      if (req.method === 'GET') {
        this.handleVerifyUrl(res, config, { msgSignature, timestamp, nonce },
          url.searchParams.get('echostr') ?? '')
        return
      }
      await this.handleMessagePush(req, res, config, { msgSignature, timestamp, nonce })
    } catch (error) {
      this.log.warn('[WechatWorkCallbackServer] unhandled request failure', error)
      this.reject(res, 500, 'INTERNAL_ERROR')
    }
  }

  /** URL 验证:解密 echostr 并原样返回明文(官方要求)。 */
  private handleVerifyUrl(
    res: ServerResponse,
    config: WechatWorkCallbackConfig,
    query: { msgSignature: string; timestamp: string; nonce: string },
    echostr: string,
  ): void {
    if (!echostr) {
      this.reject(res, 400, 'MISSING_PARAMS')
      return
    }
    const result = decryptWechatWorkCallback({
      encodingAesKey: config.callbackEncodingAesKey ?? '',
      token: config.callbackToken ?? '',
      timestamp: query.timestamp,
      nonce: query.nonce,
      msgSignature: query.msgSignature,
      encrypt: echostr,
      expectedReceiveId: config.corpId ?? '',
    })
    if (!result.ok) {
      this.decryptFailure(res, result.reason)
      return
    }
    this.accept()
    this.sendText(res, 200, result.msg)
  }

  /** 消息接收:有界读体 → 提取 Encrypt → 解密 → 字段映射 → 注入管线 → "success"。 */
  private async handleMessagePush(
    req: IncomingMessage,
    res: ServerResponse,
    config: WechatWorkCallbackConfig,
    query: { msgSignature: string; timestamp: string; nonce: string },
  ): Promise<void> {
    let rawBody: Buffer
    try {
      rawBody = await readBoundedRawBody(req, this.maxBodyBytes)
    } catch (error) {
      if (error instanceof BoundedHttpBodyError) {
        if (error.statusCode === 413) res.setHeader('Connection', 'close')
        this.reject(res, error.statusCode, error.errorCode)
        return
      }
      this.log.warn('[WechatWorkCallbackServer] body read failed', error)
      this.reject(res, 400, 'REQUEST_BODY_ERROR')
      return
    }
    const encrypt = xmlTextField(rawBody.toString('utf8'), 'Encrypt')
    if (!encrypt) {
      this.reject(res, 400, 'INVALID_BODY')
      return
    }
    const result = decryptWechatWorkCallback({
      encodingAesKey: config.callbackEncodingAesKey ?? '',
      token: config.callbackToken ?? '',
      timestamp: query.timestamp,
      nonce: query.nonce,
      msgSignature: query.msgSignature,
      encrypt,
      expectedReceiveId: config.corpId ?? '',
    })
    if (!result.ok) {
      this.decryptFailure(res, result.reason)
      return
    }
    const parsed = parseWechatWorkMessage(result.msg)
    if (parsed.kind === 'malformed') {
      this.reject(res, 400, 'INVALID_MESSAGE')
      return
    }
    if (parsed.kind === 'ignored') {
      // 事件等非文本消息:确认但不注入(v1 只映射 text)。
      this.accept()
      this.sendText(res, 200, 'success')
      return
    }
    if (!this.pushMessage) {
      this.reject(res, 503, 'DELIVERY_UNAVAILABLE')
      return
    }
    try {
      await this.pushMessage(parsed.message)
    } catch (error) {
      this.log.warn('[WechatWorkCallbackServer] push failed', error)
      this.reject(res, 500, 'DELIVERY_FAILED')
      return
    }
    this.accept()
    this.sendText(res, 200, 'success')
  }

  private decryptFailure(res: ServerResponse, reason: WechatWorkDecryptFailureReason): void {
    this.reject(
      res,
      decryptFailureStatus(reason),
      `DECRYPT_${reason.replace(/-/g, '_').toUpperCase()}`,
    )
  }

  private reject(res: ServerResponse, status: number, code: string): void {
    this.rejected += 1
    this.lastError = code
    this.sendText(res, status, code)
  }

  private accept(): void {
    this.accepted += 1
    this.lastAcceptedAt = Date.now()
    this.lastError = undefined
  }

  private sendText(res: ServerResponse, status: number, body: string): void {
    if (res.headersSent || res.writableEnded || res.destroyed) return
    res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' })
    res.end(body)
  }
}
