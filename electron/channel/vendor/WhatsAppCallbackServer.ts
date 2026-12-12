/**
 * New World - Channel / vendor / WhatsAppCallbackServer (inc-34)
 *
 * WhatsApp Business Cloud API 回调端点:Webhook 验证(GET)+ 消息接收(POST)。
 * 协议为 Meta Cloud API 官方 webhook 口径(无加解密层,签名即全部):
 *   GET  ?hub.mode=subscribe&hub.verify_token=<token>&hub.challenge=<challenge>
 *        → verify_token 与配置一致 → 200 原样回显 challenge(URL 验证通过)。
 *   POST  header X-Hub-Signature-256: sha256=<HMAC-SHA256(原始 body, App Secret)>
 *        → 验签(恒定时间比较) → JSON 解析 → metadata.phone_number_id 校验 →
 *          text 消息映射注入标准入站管线 → 200 "EVENT_RECEIVED"。
 *
 * 管线:pushMessage 由 bootstrap 接到已注册 WhatsAppChannel 的 __pushIncoming,
 * 之后经 ChannelRouter → IMMessageRouter(IMInboundGuard 限流/重放 +
 * IMPermissionManager 默认拒绝 + IMSecurityManager)→ im:channel:incoming → InboundBridge。
 * 与签名 webhook 中继、企微/飞书/钉钉/公众号回调同一注入点、同一安全管线。
 *
 * inc-237: provider 时间戳面接线 —— Meta 官方文档本环境不可达, 证据级如实标注: 生产样本
 * 实证(calacot webhook 解析器 zod schema: messages[].timestamp = 数字串秒 ×1000 毫秒)
 * + 双模拟器同构(technext-edge whatsapp-sim / mockpost whatsapp router) + openclaw
 * messageTimestamp 秒转毫秒纪律同构; 缺位/非法回落 ChannelRouter 到达盖印(inc-230 纪律不变)。
 *
 * 边界(诚实声明):
 *   - v1 只映射 messages[].type === 'text';图片/文件/语音/位置等媒体类型
 *     确认 EVENT_RECEIVED 但不注入(媒体下载需 Graph API 调用,尚未接入)。
 *   - statuses[](sent/delivered/read 回执)确认但不注入。
 *   - 不做服务端 msgId 去重(与企微/公众号同口径):Meta 重试推送由下游
 *     IMInboundGuard 10 分钟重放窗口兜底。
 *   - 批量推送中任一 text 消息缺 from / text.body 或超长,整批 400 失败关闭
 *     (Meta 重试整批,重复由下游重放窗口兜底)。
 *   - 无独立 HTTP 层限流:验签失败关闭 + 有界 body + 下游令牌桶 / 重放去重兜底。
 *   - 纯 HTTP 监听;生产暴露应经反向代理 / 隧道做 TLS(默认回环)。
 */
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http'
import { createHmac, timingSafeEqual } from 'node:crypto'
import { LogManager } from '../../core/LogManager'
import {
  BoundedHttpBodyError,
  readBoundedRawBody,
} from '../../core/BoundedHttpBody'
import type { ChannelMessage } from '../../contracts/types'
import { IMConfigStore, type IMConfig } from '../IMConfigStore'
import { normalizeCallbackPort } from './CallbackPort'
import { normalizeProviderTimestamp } from '../InboundEnvelope'

export const WHATSAPP_CALLBACK_PATH = '/whatsapp/callback'

const DEFAULT_MAX_BODY_BYTES = 256 * 1024
const MAX_TEXT_LENGTH = 64 * 1024

export interface WhatsAppCallbackConfig {
  /** Meta App Secret(X-Hub-Signature-256 验签密钥) */
  appSecret?: string
  /** Verify Token(GET Webhook 验证) */
  callbackToken?: string
  /** 可选:metadata.phone_number_id 校验目标(缺省跳过校验) */
  phoneNumberId?: string
}

export interface WhatsAppCallbackServerOptions {
  /** 配置源;默认读 IMConfigStore('im-whatsapp'),未启用或不全返回 undefined */
  getConfig?: () => WhatsAppCallbackConfig | undefined
  /** 入站注入点;一般为已注册 WhatsAppChannel 的 __pushIncoming */
  pushMessage?: (message: ChannelMessage) => void | Promise<void>
  host?: string
  port?: number
  maxBodyBytes?: number
}

export interface WhatsAppCallbackServerStatus {
  running: boolean
  host: string
  port: number
  /** configured = 固定端口,ephemeral = 每次启动自动分配 */
  portSource: 'configured' | 'ephemeral'
  path: string
  accepted: number
  rejected: number
  lastError?: string
  lastAcceptedAt?: number
}

/**
 * 从 IMConfig 提取回调端点所需的最小配置集;
 * enabled + appSecret + verify token 不全时返回 undefined(失败关闭)。
 */
export function resolveWhatsAppCallbackConfig(
  config: IMConfig | undefined,
): WhatsAppCallbackConfig | undefined {
  if (!config?.enabled) return undefined
  const appSecret = (config.appSecret ?? '').trim()
  const callbackToken = (config.callbackToken ?? '').trim()
  if (!appSecret || !callbackToken) return undefined
  return {
    appSecret,
    callbackToken,
    phoneNumberId: (config.phoneNumberId ?? config.appId ?? '').trim() || undefined,
  }
}

function defaultGetConfig(): WhatsAppCallbackConfig | undefined {
  return resolveWhatsAppCallbackConfig(
    IMConfigStore.getInstance().get('im-whatsapp'),
  )
}

/**
 * X-Hub-Signature-256 验签:sha256=<64 位 hex> 格式 + HMAC-SHA256(原始 body,
 * App Secret),恒定时间比较。格式不符或摘要不等一律 false。
 */
export function verifyWhatsAppSignature(
  rawBody: Buffer,
  appSecret: string,
  headerValue: string,
): boolean {
  const match = /^sha256=([0-9a-fA-F]{64})$/.exec(headerValue.trim())
  if (!match) return false
  const expected = createHmac('sha256', appSecret).update(rawBody).digest()
  const provided = Buffer.from(match[1], 'hex')
  return provided.length === expected.length && timingSafeEqual(provided, expected)
}

type WhatsAppParseResult =
  | { kind: 'text'; messages: ChannelMessage[] }
  | { kind: 'ignored' }
  | { kind: 'malformed' }
  | { kind: 'receiver-mismatch' }

/**
 * Webhook JSON → ChannelMessage 列表。
 * to = from = 发送者 wa_id:Cloud API 发消息接口的 to 即接收方(wa_id),
 * InboundBridge 按 message.to 回复,与公众号同口径。
 * entry 缺失/非数组 → malformed;phone_number_id 与配置不符 → receiver-mismatch;
 * 全部为非 text(含 statuses)→ ignored;任一 text 缺 from / text.body 或超长 → malformed。
 */
function parseWhatsAppPayload(payload: unknown, phoneNumberId?: string): WhatsAppParseResult {
  if (!payload || typeof payload !== 'object' || !Array.isArray((payload as any).entry)) {
    return { kind: 'malformed' }
  }
  const messages: ChannelMessage[] = []
  let sawText = false
  for (const entry of (payload as any).entry) {
    const changes = entry && Array.isArray(entry.changes) ? entry.changes : []
    for (const change of changes) {
      const value = change && typeof change.value === 'object' ? change.value : undefined
      if (!value) continue
      const receiver =
        value.metadata && typeof value.metadata === 'object'
          ? value.metadata.phone_number_id
          : undefined
      if (phoneNumberId && typeof receiver === 'string' && receiver !== phoneNumberId) {
        return { kind: 'receiver-mismatch' }
      }
      if (!Array.isArray(value.messages)) continue
      for (const msg of value.messages) {
        if (!msg || typeof msg !== 'object') continue
        if (msg.type !== 'text') continue
        sawText = true
        const from = typeof msg.from === 'string' ? msg.from.trim() : ''
        const body =
          msg.text && typeof msg.text === 'object' && typeof msg.text.body === 'string'
            ? msg.text.body
            : ''
        if (!from || !body) return { kind: 'malformed' }
        if (body.length > MAX_TEXT_LENGTH) return { kind: 'malformed' }
        messages.push({ to: from, from, text: body, receivedAt: normalizeProviderTimestamp(msg.timestamp) })
      }
    }
  }
  if (!sawText) return { kind: 'ignored' }
  return { kind: 'text', messages }
}

export class WhatsAppCallbackServer {
  private readonly getConfig: NonNullable<WhatsAppCallbackServerOptions['getConfig']>
  private readonly pushMessage?: WhatsAppCallbackServerOptions['pushMessage']
  private readonly host: string
  private readonly port: number
  private readonly maxBodyBytes: number
  private readonly log = LogManager.getInstance()
  private server: Server | null = null
  private accepted = 0
  private rejected = 0
  private lastError: string | undefined
  private lastAcceptedAt: number | undefined

  constructor(options: WhatsAppCallbackServerOptions = {}) {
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
      this.log.warn('[WhatsAppCallbackServer] start failed', error)
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
    this.server = server
    this.log.info(
      '[WhatsAppCallbackServer] listening on http://' + this.host + ':' + this.boundPort() + WHATSAPP_CALLBACK_PATH,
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

  getStatus(): WhatsAppCallbackServerStatus {
    return {
      running: this.isRunning(),
      host: this.host,
      port: this.boundPort(),
      portSource: this.port === 0 ? 'ephemeral' : 'configured',
      path: WHATSAPP_CALLBACK_PATH,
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
      if (url.pathname !== WHATSAPP_CALLBACK_PATH) {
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
      if (req.method === 'GET') {
        this.handleVerifyUrl(res, config, url)
        return
      }
      await this.handleMessagePush(req, res, config)
    } catch (error) {
      this.log.warn('[WhatsAppCallbackServer] unhandled request failure', error)
      this.reject(res, 500, 'INTERNAL_ERROR')
    }
  }

  /** Webhook 验证:verify_token 一致 → 原样回显 hub.challenge(Meta 官方要求)。 */
  private handleVerifyUrl(res: ServerResponse, config: WhatsAppCallbackConfig, url: URL): void {
    const hubMode = url.searchParams.get('hub.mode') ?? ''
    const verifyToken = url.searchParams.get('hub.verify_token') ?? ''
    const challenge = url.searchParams.get('hub.challenge') ?? ''
    if (!verifyToken || !challenge) {
      this.reject(res, 400, 'MISSING_PARAMS')
      return
    }
    if (hubMode !== 'subscribe' || verifyToken !== config.callbackToken) {
      this.reject(res, 403, 'VERIFY_FAILED')
      return
    }
    this.accept()
    this.sendText(res, 200, challenge)
  }

  /** 消息接收:有界读体 → 验签 → JSON 解析 → 字段映射 → 注入管线 → "EVENT_RECEIVED"。 */
  private async handleMessagePush(
    req: IncomingMessage,
    res: ServerResponse,
    config: WhatsAppCallbackConfig,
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
      this.log.warn('[WhatsAppCallbackServer] body read failed', error)
      this.reject(res, 400, 'REQUEST_BODY_ERROR')
      return
    }
    const signatureHeader = req.headers['x-hub-signature-256']
    const signature = Array.isArray(signatureHeader) ? signatureHeader[0] : signatureHeader
    if (!signature) {
      this.reject(res, 401, 'MISSING_SIGNATURE')
      return
    }
    if (!verifyWhatsAppSignature(rawBody, config.appSecret ?? '', signature)) {
      this.reject(res, 401, 'INVALID_SIGNATURE')
      return
    }
    let payload: unknown
    try {
      payload = JSON.parse(rawBody.toString('utf8'))
    } catch {
      this.reject(res, 400, 'INVALID_BODY')
      return
    }
    const parsed = parseWhatsAppPayload(payload, config.phoneNumberId)
    if (parsed.kind === 'receiver-mismatch') {
      this.reject(res, 403, 'RECEIVER_MISMATCH')
      return
    }
    if (parsed.kind === 'malformed') {
      this.reject(res, 400, 'INVALID_MESSAGE')
      return
    }
    if (parsed.kind === 'ignored') {
      // 非 text(图片/文件/状态回执等)确认但不注入(v1 只映射 text)。
      this.accept()
      this.sendText(res, 200, 'EVENT_RECEIVED')
      return
    }
    if (!this.pushMessage) {
      this.reject(res, 503, 'DELIVERY_UNAVAILABLE')
      return
    }
    try {
      for (const message of parsed.messages) {
        await this.pushMessage(message)
      }
    } catch (error) {
      this.log.warn('[WhatsAppCallbackServer] push failed', error)
      this.reject(res, 500, 'DELIVERY_FAILED')
      return
    }
    this.accept()
    this.sendText(res, 200, 'EVENT_RECEIVED')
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
