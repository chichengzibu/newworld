/**
 * New World - Channel / vendor / DingTalkCallbackServer (inc-30)
 *
 * 钉钉企业机器人 HTTP 模式回调端点:接收钉钉推送的 @机器人 消息。
 * crypto 内核为 DingTalkCallbackCrypto(官方示例口径 KAT + .NET 跨实现核对)。
 *
 * 协议(官方文档《机器人接收消息》):
 *   创建企业内部应用机器人时消息接收模式选择 HTTP 模式并填写公网可达的
 *   消息接收地址;用户 @群机器人 或单聊发消息后,钉钉 POST 消息 JSON,
 *   请求头携带 timestamp(毫秒时间戳)与 sign(签名值):
 *   sign = Base64(HmacSHA256(timestamp + "\n" + appSecret, appSecret))。
 *   官方两步校验:timestamp 与当前时间相差 1 小时以上、或 sign 不一致,
 *   均为非法请求。HTTP 模式无加密体、无挑战应答:验签通过后解析消息体,
 *   文本消息幂等去重 → 映射 → 注入标准入站管线 → 200 应答;
 *   LLM 回复走既有异步出站路径(DingTalkChannel asyncsend_v2)。
 *
 * 校验矩阵(失败关闭):
 *   · 未启用或 appSecret 缺失 → 端点不启动(resolveDingTalkCallbackConfig 返回 undefined);
 *   · timestamp/sign 请求头缺失 → 401 MISSING_SIGNATURE_HEADERS;
 *   · 时间戳非法 / 时间窗超限 / 签名不一致 → 401(分码见 dingTalkVerifyFailureCode);
 *   · 签名只覆盖 timestamp 不覆盖 body(钉钉口径),故先验签再解析 JSON;
 *     body 解析失败 400 INVALID_BODY。
 *
 * 管线:pushMessage 由 bootstrap 接到已注册 DingTalkChannel 的 __pushIncoming,
 * 之后经 ChannelRouter → IMMessageRouter(IMInboundGuard 限流/重放 +
 * IMPermissionManager 默认拒绝 + IMSecurityManager)→ im:channel:incoming → InboundBridge。
 * 与企业微信/飞书回调端点同一注入点、同一安全管线。
 *
 * 边界(诚实声明):
 *   - v1 只映射 text 文本消息;richText/picture/audio/video/file 等消息类型
 *     200 应答不注入(媒体消息需 downloadCode 换文件,属后续增量)。
 *   - 回复地址依赖 senderStaffId(机器人在企业内部群发布后返回),缺失视为
 *     malformed 拒绝;单聊场景官方未保证返回该字段。
 *   - 幂等去重为内存 10 分钟窗口(msgId);无 msgId 的推送不去重(照常处理)。
 *   - 无独立 HTTP 层限流:验签失败关闭 + 有界 body +
 *     下游 IMInboundGuard 令牌桶 / 重放去重兜底。
 *   - 纯 HTTP 监听;生产暴露应经反向代理 / 隧道做 TLS(默认回环)。
 *   - 钉钉用量超量推送(errorCode 20001,无 text/content)按非文本忽略 200。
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
import { normalizeCallbackPort } from './CallbackPort'
import { normalizeProviderTimestamp } from '../InboundEnvelope'
import {
  verifyDingTalkSignature,
  type DingTalkVerifyFailureReason,
} from './DingTalkCallbackCrypto'

export const DINGTALK_CALLBACK_PATH = '/dingtalk/callback'

const DEFAULT_MAX_BODY_BYTES = 256 * 1024
const MAX_TEXT_LENGTH = 64 * 1024
const MSG_DEDUP_TTL_MS = 10 * 60 * 1000

export interface DingTalkCallbackConfig {
  /** 应用的 Client Secret(验签密钥;与 DingTalkChannel 取 accessToken 同源) */
  appSecret: string
}

export interface DingTalkCallbackServerOptions {
  /** 配置源;默认读 IMConfigStore('im-dingtalk'),未启用或缺 appSecret 返回 undefined */
  getConfig?: () => DingTalkCallbackConfig | undefined
  /** 入站注入点;一般为已注册 DingTalkChannel 的 __pushIncoming */
  pushMessage?: (message: ChannelMessage) => void | Promise<void>
  host?: string
  port?: number
  maxBodyBytes?: number
}

export interface DingTalkCallbackServerStatus {
  running: boolean
  host: string
  port: number
  /** 端口来源 —— configured = 固定监听,ephemeral = 每次启动由 OS 自动分配(inc-26 同口径) */
  portSource: 'configured' | 'ephemeral'
  path: string
  accepted: number
  rejected: number
  lastError?: string
  lastAcceptedAt?: number
}

/**
 * 从 IMConfig 提取回调端点所需的最小配置集;
 * enabled 且 appSecret 非空时返回,否则 undefined(失败关闭)。
 * appSecret 兼容老字段 corpSecret(与 DingTalkChannel 双向兼容同口径)。
 */
export function resolveDingTalkCallbackConfig(
  config: IMConfig | undefined,
): DingTalkCallbackConfig | undefined {
  if (!config?.enabled) return undefined
  const appSecret = (config.appSecret ?? config.corpSecret ?? '').trim()
  if (!appSecret) return undefined
  return { appSecret }
}

function defaultGetConfig(): DingTalkCallbackConfig | undefined {
  return resolveDingTalkCallbackConfig(
    IMConfigStore.getInstance().get('im-dingtalk'),
  )
}

type DingTalkPayload = Record<string, unknown>

function asPlainRecord(value: unknown): DingTalkPayload | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as DingTalkPayload)
    : undefined
}

function headerString(value: string | string[] | undefined): string {
  if (Array.isArray(value)) return value[0] ?? ''
  return value ?? ''
}

/** 验签失败原因 → 响应码(均 401,分码便于 lastError 观测)。 */
function dingTalkVerifyFailureCode(reason: DingTalkVerifyFailureReason): string {
  switch (reason) {
    case 'invalid-timestamp':
      return 'INVALID_TIMESTAMP'
    case 'timestamp-expired':
      return 'TIMESTAMP_EXPIRED'
    case 'signature-mismatch':
      return 'INVALID_SIGNATURE'
    default:
      return 'INVALID_SIGNATURE_INPUT'
  }
}

type DingTalkParseResult =
  | { kind: 'text'; message: ChannelMessage }
  | { kind: 'ignored' }
  | { kind: 'malformed' }

/**
 * 消息体 → ChannelMessage(v1 只映射文本消息)。
 * to = 发送者 staffId:钉钉发送接口用 userid_list=staffId,
 * InboundBridge 按 message.to 回复,两者必须一致(与企微/飞书端点同一约定)。
 */
function parseDingTalkMessagePayload(payload: DingTalkPayload): DingTalkParseResult {
  // 非文本消息(含用量超量推送:无 msgtype/text 字段)200 应答不注入。
  if (payload.msgtype !== 'text') return { kind: 'ignored' }
  const content = asPlainRecord(payload.text)?.content
  if (typeof content !== 'string' || content.length === 0 || content.length > MAX_TEXT_LENGTH) {
    return { kind: 'malformed' }
  }
  // @机器人 但无正文(纯空白):语义为空,不注入(非异常)。
  if (content.trim().length === 0) return { kind: 'ignored' }
  const staffId = payload.senderStaffId
  if (typeof staffId !== 'string' || staffId.length === 0) return { kind: 'malformed' }
  // 【inc-231】provider 原生时间: 钉钉回调 createAt(毫秒); 非法 → undefined, 路由收口盖印到达时刻
  return { kind: 'text', message: { to: staffId, from: staffId, text: content, receivedAt: normalizeProviderTimestamp(payload.createAt) } }
}

/** 幂等键 msgId(加密的消息ID);缺失返回 undefined(不去重)。 */
function extractMsgId(payload: DingTalkPayload): string | undefined {
  const msgId = payload.msgId
  if (typeof msgId === 'string' && msgId.length > 0) return msgId
  return undefined
}

export class DingTalkCallbackServer {
  private readonly getConfig: NonNullable<DingTalkCallbackServerOptions['getConfig']>
  private readonly pushMessage?: DingTalkCallbackServerOptions['pushMessage']
  private readonly host: string
  private readonly port: number
  private readonly maxBodyBytes: number
  private readonly log = LogManager.getInstance()
  private server: Server | null = null
  private accepted = 0
  private rejected = 0
  private lastError: string | undefined
  private lastAcceptedAt: number | undefined
  /** 消息幂等去重:msgId → 过期时间戳(内存 10 分钟窗口)。 */
  private readonly seenMsgIds = new Map<string, number>()

  constructor(options: DingTalkCallbackServerOptions = {}) {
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
      this.log.warn('[DingTalkCallbackServer] start failed', error)
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
    this.server = server
    this.log.info(
      '[DingTalkCallbackServer] listening on http://' +
        this.host + ':' + this.boundPort() + DINGTALK_CALLBACK_PATH,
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

  getStatus(): DingTalkCallbackServerStatus {
    return {
      running: this.isRunning(),
      host: this.host,
      port: this.boundPort(),
      portSource: this.port === 0 ? 'ephemeral' : 'configured',
      path: DINGTALK_CALLBACK_PATH,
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
      if (url.pathname !== DINGTALK_CALLBACK_PATH) {
        this.reject(res, 404, 'NOT_FOUND')
        return
      }
      const config = this.getConfig()
      if (!config) {
        this.reject(res, 403, 'CALLBACK_DISABLED')
        return
      }
      if (req.method !== 'POST') {
        res.setHeader('Allow', 'POST')
        this.reject(res, 405, 'METHOD_NOT_ALLOWED')
        return
      }
      let rawBody: Buffer
      try {
        rawBody = await readBoundedRawBody(req, this.maxBodyBytes)
      } catch (error) {
        if (error instanceof BoundedHttpBodyError) {
          if (error.statusCode === 413) res.setHeader('Connection', 'close')
          this.reject(res, error.statusCode, error.errorCode)
          return
        }
        this.log.warn('[DingTalkCallbackServer] body read failed', error)
        this.reject(res, 400, 'REQUEST_BODY_ERROR')
        return
      }
      await this.handleSignedPush(req, res, config, rawBody)
    } catch (error) {
      this.log.warn('[DingTalkCallbackServer] unhandled request failure', error)
      this.reject(res, 500, 'INTERNAL_ERROR')
    }
  }

  /** 验签(timestamp/sign 请求头)→ 解析 → 路由。任一失败即拒绝,不抛异常。 */
  private async handleSignedPush(
    req: IncomingMessage,
    res: ServerResponse,
    config: DingTalkCallbackConfig,
    rawBody: Buffer,
  ): Promise<void> {
    const timestamp = headerString(req.headers['timestamp'])
    const signature = headerString(req.headers['sign'])
    if (!timestamp || !signature) {
      this.reject(res, 401, 'MISSING_SIGNATURE_HEADERS')
      return
    }
    // 钉钉签名只覆盖 timestamp(不覆盖 body):先验签,未通过的请求体不进入 JSON 解析。
    const result = verifyDingTalkSignature({
      timestamp,
      sign: signature,
      appSecret: config.appSecret,
    })
    if (!result.ok) {
      this.reject(res, 401, dingTalkVerifyFailureCode(result.reason))
      return
    }
    let payload: DingTalkPayload | undefined
    try {
      payload = asPlainRecord(JSON.parse(rawBody.toString('utf8')))
    } catch {
      payload = undefined
    }
    if (!payload) {
      this.reject(res, 400, 'INVALID_BODY')
      return
    }
    await this.routePayload(res, payload)
  }

  private async routePayload(
    res: ServerResponse,
    payload: DingTalkPayload,
  ): Promise<void> {
    const parsed = parseDingTalkMessagePayload(payload)
    if (parsed.kind === 'malformed') {
      this.reject(res, 400, 'INVALID_EVENT')
      return
    }
    if (parsed.kind === 'ignored') {
      // 非文本消息 / 超量推送:200 应答止住钉钉重试,但不注入(v1 只映射文本)。
      this.accept()
      this.sendJson(res, 200, {})
      return
    }
    if (!this.pushMessage) {
      this.reject(res, 503, 'DELIVERY_UNAVAILABLE')
      return
    }
    const msgId = extractMsgId(payload)
    if (this.isDuplicateMessage(msgId)) {
      // 重复推送:应答 200,不重复注入。
      this.accept()
      this.sendJson(res, 200, {})
      return
    }
    try {
      await this.pushMessage(parsed.message)
    } catch (error) {
      this.log.warn('[DingTalkCallbackServer] push failed', error)
      this.reject(res, 500, 'DELIVERY_FAILED')
      return
    }
    // 注入成功后才记 id:首投失败(500)的重试不会被误判为重复而吞掉。
    this.rememberMsgId(msgId)
    this.accept()
    this.sendJson(res, 200, {})
  }

  /**
   * 消息幂等去重(只查不记):命中返回 true。惰性清理过期项;无 msgId 不去重。
   * 记录在注入成功后(rememberMsgId)—— 首投失败的重试不会被误判为重复而吞掉。
   */
  private isDuplicateMessage(msgId: string | undefined): boolean {
    if (!msgId) return false
    const now = Date.now()
    for (const [key, expiresAt] of this.seenMsgIds) {
      if (expiresAt <= now) this.seenMsgIds.delete(key)
    }
    return this.seenMsgIds.has(msgId)
  }

  /** 注入成功后记录 msgId(10 分钟过期窗口)。 */
  private rememberMsgId(msgId: string | undefined): void {
    if (!msgId) return
    this.seenMsgIds.set(msgId, Date.now() + MSG_DEDUP_TTL_MS)
  }

  private reject(res: ServerResponse, status: number, code: string): void {
    this.rejected += 1
    this.lastError = code
    this.sendJson(res, status, { error: code })
  }

  private accept(): void {
    this.accepted += 1
    this.lastAcceptedAt = Date.now()
    this.lastError = undefined
  }

  private sendJson(res: ServerResponse, status: number, body: unknown): void {
    if (res.headersSent || res.writableEnded || res.destroyed) return
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify(body))
  }
}
