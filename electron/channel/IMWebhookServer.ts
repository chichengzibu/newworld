import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http'
import {
  createServer as createHttpsServer,
  type Server as HttpsServer,
} from 'node:https'
import { readFileSync, statSync } from 'node:fs'
import { URL } from 'node:url'
import type { AddressInfo } from 'node:net'
import type { Socket } from 'node:net'
import type { ChannelMessage } from '../contracts/types'
import type { ChannelKind } from './ChannelTypes'
import {
  BoundedHttpBodyError,
  readBoundedJsonRawBody,
} from '../core/BoundedHttpBody'
import { LogManager } from '../core/LogManager'
import { IMWebhookConfigStore } from './IMWebhookConfigStore'
import {
  IMWebhookReplayStore,
  IMWebhookReplayUnavailableError,
} from './IMWebhookReplayStore'
import {
  verifyIMWebhookRequest,
  type IMWebhookVerifyReason,
} from './IMWebhookSecurity'

const ALLOWED_CHANNEL_KINDS = new Set<ChannelKind>([
  'im-feishu',
  'im-dingtalk',
  'im-wechat-work',
  'im-wechat',
  'im-qq',
  'im-telegram',
  'im-slack',
  'im-discord',
  'im-whatsapp',
  'im-lark',
  'im-rocket',
])

const TLS_MATERIAL_MAX_BYTES = 1024 * 1024
type WebhookProtocol = 'http' | 'https'
type WebhookServer = Server | HttpsServer

export interface IMWebhookServerOptions {
  configStore?: IMWebhookConfigStore
  replayStore?: IMWebhookReplayStore
  now?: () => number
  maxConcurrentRequests?: number
  maxRequestsPerMinute?: number
  stopTimeoutMs?: number
  pushMessage?: (channelKind: ChannelKind, message: ChannelMessage) => void | Promise<void>
}

export interface IMWebhookServerStatus {
  running: boolean
  host: string
  port: number
  basePath: string
  protocol: WebhookProtocol
  accepted: number
  rejected: number
  lastAcceptedAt?: number
  lastRejectedAt?: number
  lastErrorCode?: string
}

interface WebhookEventPayload {
  eventId: string
  message: ChannelMessage
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function boundedString(
  value: unknown,
  field: string,
  maxLength: number,
  required = true,
): string | undefined {
  if (value === undefined && !required) return undefined
  if (typeof value !== 'string') throw new Error(`${field} must be a string`)
  const normalized = value.trim()
  if (!normalized || normalized.length > maxLength) {
    throw new Error(`${field} length is invalid`)
  }
  return normalized
}

function parseWebhookEvent(body: Record<string, unknown>): WebhookEventPayload {
  const eventId = boundedString(body.eventId, 'eventId', 256)!
  if (!isPlainRecord(body.message)) {
    throw new Error('message must be an object')
  }
  const from = boundedString(body.message.from, 'message.from', 256)!
  const to = boundedString(body.message.to, 'message.to', 256)!
  const text = boundedString(body.message.text, 'message.text', 64 * 1024)!
  const subject = boundedString(
    body.message.subject,
    'message.subject',
    512,
    false,
  ) ?? eventId
  const attachments = body.message.attachments
  if (attachments !== undefined && !Array.isArray(attachments)) {
    throw new Error('message.attachments must be an array')
  }
  if (Array.isArray(attachments) && attachments.length > 20) {
    throw new Error('message.attachments has too many entries')
  }
  return {
    eventId,
    message: {
      from,
      to,
      text,
      subject,
      ...(attachments !== undefined ? { attachments } : {}),
    },
  }
}

function authStatus(reason: IMWebhookVerifyReason): number {
  return reason === 'channel-disabled' ? 403 : 401
}

function boundedInteger(
  value: number | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  return Number.isSafeInteger(value) && value! >= min && value! <= max
    ? value!
    : fallback
}

function readTlsMaterial(filePath: string, label: string): Buffer {
  if (!filePath) throw new Error(`${label} path is missing`)
  const stat = statSync(filePath)
  if (!stat.isFile()) throw new Error(`${label} is not a file`)
  if (stat.size <= 0 || stat.size > TLS_MATERIAL_MAX_BYTES) {
    throw new Error(`${label} size is invalid`)
  }
  return readFileSync(filePath)
}

export class IMWebhookServer {
  private readonly configStore: IMWebhookConfigStore
  private readonly replayStore: IMWebhookReplayStore
  private readonly now: () => number
  private readonly pushMessage?: IMWebhookServerOptions['pushMessage']
  private readonly maxConcurrentRequests: number
  private readonly maxRequestsPerMinute: number
  private readonly stopTimeoutMs: number
  private readonly log = LogManager.getInstance()
  private readonly sockets = new Set<Socket>()
  private readonly requestWindows = new Map<string, { startedAt: number; count: number }>()
  private server: WebhookServer | null = null
  private protocol: WebhookProtocol = 'http'
  private running = false
  private actualPort = 0
  private activeRequests = 0
  private accepted = 0
  private rejected = 0
  private lastAcceptedAt?: number
  private lastRejectedAt?: number
  private lastErrorCode?: string

  constructor(options: IMWebhookServerOptions = {}) {
    this.configStore = options.configStore ?? IMWebhookConfigStore.getInstance()
    this.replayStore = options.replayStore ?? new IMWebhookReplayStore()
    this.now = options.now ?? Date.now
    this.pushMessage = options.pushMessage
    this.maxConcurrentRequests = boundedInteger(
      options.maxConcurrentRequests,
      16,
      1,
      128,
    )
    this.maxRequestsPerMinute = boundedInteger(
      options.maxRequestsPerMinute,
      120,
      1,
      10_000,
    )
    this.stopTimeoutMs = boundedInteger(options.stopTimeoutMs, 5_000, 100, 30_000)
  }

  async start(portOverride?: number): Promise<{
    ok: boolean
    host: string
    port: number
    protocol: WebhookProtocol
    error?: string
  }> {
    if (this.running) {
      return {
        ok: true,
        host: this.configStore.getRuntimeConfig().host,
        port: this.actualPort,
        protocol: this.protocol,
      }
    }

    this.configStore.reloadFromDisk()
    const config = this.configStore.getRuntimeConfig()
    if (!config.enabled) {
      return {
        ok: false,
        host: config.host,
        port: config.port,
        protocol: config.tlsEnabled ? 'https' : 'http',
        error: 'disabled',
      }
    }

    let server: WebhookServer
    let protocol: WebhookProtocol
    if (config.tlsEnabled) {
      try {
        const cert = readTlsMaterial(config.tlsCertificatePath, 'TLS certificate')
        const key = readTlsMaterial(config.tlsPrivateKeyPath, 'TLS private key')
        server = createHttpsServer(
          { cert, key, minVersion: 'TLSv1.2' },
          (req, res) => {
            void this.handleRequest(req, res)
          },
        )
        protocol = 'https'
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        this.log.warn('[IMWebhookServer] TLS configuration rejected', message)
        return {
          ok: false,
          host: config.host,
          port: config.port,
          protocol: 'https',
          error: `TLS_CONFIGURATION_INVALID: ${message}`,
        }
      }
    } else {
      server = createServer((req, res) => {
        void this.handleRequest(req, res)
      })
      protocol = 'http'
    }
    this.server = server
    server.requestTimeout = 15_000
    server.headersTimeout = 10_000
    server.keepAliveTimeout = 5_000
    server.timeout = 20_000
    server.on('connection', (socket) => {
      this.sockets.add(socket)
      socket.once('close', () => this.sockets.delete(socket))
    })
    const port = portOverride ?? config.port

    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject)
        server.listen(port, config.host, () => {
          server.off('error', reject)
          server.on('error', (error) => {
            this.log.warn('[IMWebhookServer] listener error', error)
          })
          resolve()
        })
      })
      this.running = true
      this.protocol = protocol
      this.actualPort = (server.address() as AddressInfo).port
      this.log.info('[IMWebhookServer] started', {
        host: config.host,
        port: this.actualPort,
        basePath: config.basePath,
        protocol,
      })
      return {
        ok: true,
        host: config.host,
        port: this.actualPort,
        protocol,
      }
    } catch (error) {
      this.server = null
      this.running = false
      for (const socket of this.sockets) socket.destroy()
      this.sockets.clear()
      this.log.warn('[IMWebhookServer] failed to start', error)
      return {
        ok: false,
        host: config.host,
        port,
        protocol,
        error: error instanceof Error ? error.message : String(error),
      }
    }
  }

  async stop(): Promise<void> {
    const server = this.server
    this.server = null
    this.running = false
    if (!server) return
    await new Promise<void>((resolve) => {
      let settled = false
      const finish = (): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve()
      }
      const timer = setTimeout(() => {
        for (const socket of this.sockets) socket.destroy()
        this.sockets.clear()
        finish()
      }, this.stopTimeoutMs)
      server.close(finish)
      const closeIdle = (server as Server & { closeIdleConnections?: () => void })
        .closeIdleConnections
      closeIdle?.call(server)
    })
  }

  isRunning(): boolean {
    return this.running
  }

  getStatus(): IMWebhookServerStatus {
    const config = this.configStore.getRuntimeConfig()
    return {
      running: this.running,
      host: config.host,
      port: this.actualPort || config.port,
      basePath: config.basePath,
      protocol: this.running ? this.protocol : config.tlsEnabled ? 'https' : 'http',
      accepted: this.accepted,
      rejected: this.rejected,
      ...(this.lastAcceptedAt !== undefined ? { lastAcceptedAt: this.lastAcceptedAt } : {}),
      ...(this.lastRejectedAt !== undefined ? { lastRejectedAt: this.lastRejectedAt } : {}),
      ...(this.lastErrorCode ? { lastErrorCode: this.lastErrorCode } : {}),
    }
  }

  private reject(res: ServerResponse, status: number, code: string): void {
    this.rejected += 1
    this.lastRejectedAt = this.now()
    this.lastErrorCode = code
    this.sendJson(res, status, { ok: false, errorCode: code })
  }

  private consumeRateLimit(remoteAddress: string): boolean {
    const now = this.now()
    const current = this.requestWindows.get(remoteAddress)
    if (!current || now - current.startedAt >= 60_000) {
      this.requestWindows.set(remoteAddress, { startedAt: now, count: 1 })
      return true
    }
    if (current.count >= this.maxRequestsPerMinute) return false
    current.count += 1
    return true
  }

  private async handleRequest(
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    const remoteAddress = req.socket.remoteAddress ?? 'unknown'
    if (this.activeRequests >= this.maxConcurrentRequests) {
      res.setHeader('Retry-After', '1')
      this.reject(res, 503, 'SERVER_BUSY')
      return
    }
    if (!this.consumeRateLimit(remoteAddress)) {
      res.setHeader('Retry-After', '60')
      this.reject(res, 429, 'RATE_LIMITED')
      return
    }

    this.activeRequests += 1
    try {
      await this.processRequest(req, res)
    } catch (error) {
      this.log.warn('[IMWebhookServer] unhandled request failure', error)
      this.reject(res, 500, 'INTERNAL_ERROR')
    } finally {
      this.activeRequests = Math.max(0, this.activeRequests - 1)
      if (this.requestWindows.size > 1_024) {
        const cutoff = this.now() - 60_000
        for (const [address, window] of this.requestWindows) {
          if (window.startedAt < cutoff) this.requestWindows.delete(address)
        }
      }
    }
  }

  private async processRequest(
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')

    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST')
      this.reject(res, 405, 'METHOD_NOT_ALLOWED')
      return
    }

    this.configStore.reloadFromDisk()
    const config = this.configStore.getRuntimeConfig()
    const parsedUrl = new URL(req.url || '/', 'http://localhost')
    const prefix = `${config.basePath}/`
    if (!parsedUrl.pathname.startsWith(prefix)) {
      this.reject(res, 404, 'NOT_FOUND')
      return
    }
    const rawKind = parsedUrl.pathname.slice(prefix.length)
    if (!ALLOWED_CHANNEL_KINDS.has(rawKind as ChannelKind) || rawKind.includes('/')) {
      this.reject(res, 404, 'UNKNOWN_CHANNEL')
      return
    }
    const channelKind = rawKind as ChannelKind
    const channel = this.configStore.getRuntimeChannel(channelKind)
    if (!channel?.enabled) {
      this.reject(res, 403, 'CHANNEL_DISABLED')
      return
    }

    let rawBody: Buffer
    try {
      rawBody = await readBoundedJsonRawBody(req, config.maxBodyBytes)
    } catch (error) {
      if (error instanceof BoundedHttpBodyError) {
        res.setHeader('Connection', 'close')
        this.reject(res, error.statusCode, error.errorCode)
        return
      }
      this.log.warn('[IMWebhookServer] body read failed', error)
      this.reject(res, 400, 'REQUEST_BODY_ERROR')
      return
    }

    const verified = verifyIMWebhookRequest({
      channel,
      headers: req.headers,
      rawBody,
      now: this.now(),
      clockSkewMs: config.clockSkewMs,
    })
    if (!verified.ok) {
      this.reject(
        res,
        authStatus(verified.reason),
        verified.reason === 'invalid-signature'
          ? 'INVALID_SIGNATURE'
          : `AUTH_${verified.reason.replace(/-/g, '_').toUpperCase()}`,
      )
      return
    }

    try {
      const replay = await this.replayStore.consume(
        channelKind,
        verified.keyId,
        verified.nonce,
        Math.max(this.now(), verified.timestamp) + config.replayWindowMs,
      )
      if (replay === 'replay') {
        this.reject(res, 409, 'REPLAY_DETECTED')
        return
      }
    } catch (error) {
      if (error instanceof IMWebhookReplayUnavailableError) {
        this.log.warn('[IMWebhookServer] replay store unavailable', error.message)
        this.reject(res, 503, 'REPLAY_STORE_UNAVAILABLE')
        return
      }
      this.log.warn('[IMWebhookServer] replay lock failed', error)
      this.reject(res, 503, 'REPLAY_STORE_UNAVAILABLE')
      return
    }

    let payload: WebhookEventPayload
    try {
      const body = JSON.parse(rawBody.toString('utf8')) as unknown
      if (!isPlainRecord(body)) throw new Error('body must be a JSON object')
      payload = parseWebhookEvent(body)
    } catch {
      this.reject(res, 400, 'INVALID_EVENT')
      return
    }

    if (!this.pushMessage) {
      this.reject(res, 503, 'DELIVERY_UNAVAILABLE')
      return
    }

    try {
      await this.pushMessage(channelKind, payload.message)
      this.accepted += 1
      this.lastAcceptedAt = this.now()
      this.lastErrorCode = undefined
      this.sendJson(res, 202, {
        ok: true,
        accepted: true,
        eventId: payload.eventId,
      })
    } catch (error) {
      this.log.warn('[IMWebhookServer] delivery failed', error)
      this.reject(res, 500, 'DELIVERY_FAILED')
    }
  }

  private sendJson(res: ServerResponse, status: number, body: unknown): void {
    if (res.headersSent || res.writableEnded || res.destroyed) return
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify(body))
  }
}
