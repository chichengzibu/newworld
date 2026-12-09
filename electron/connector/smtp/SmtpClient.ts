/**
 * New World - Connector / smtp/SmtpClient（inc-42）
 *
 * SMTP 发件协议客户端（RFC 5321 子集），纯 Node 内置（node:tls），零第三方依赖。
 *
 * 【v1 能力边界（如实）】
 *   · 仅隐式 TLS（默认 465）；不做 STARTTLS、不做明文连接（与 IMAP v1 同边界）
 *   · 只发件：每次发送独立连接（greeting → EHLO → AUTH LOGIN → MAIL/RCPT/DATA → QUIT），
 *     无长连接、无队列、无自动重试
 *   · AUTH LOGIN（base64 挑战应答）；认证失败回固定文案，不回显服务器文本
 *   · 口令只进 AUTH 命令字节，绝不进日志/错误消息/返回值
 *
 * 【可测试性】socket 工厂可注入（默认 tls.connect）；严格串行请求-响应模型，
 * FakeSocket 可确定性回放全流程与故障分支。
 *
 * 【纪律】与 ImapClient 相同：失败关闭、显式抛错、绝不伪造。
 */

import * as tls from 'node:tls'
import { LogManager } from '../../core/LogManager'
import { buildSmtpMessage, type SmtpAttachmentInput } from './SmtpMessage'

/** 连接建立超时 */
export const CONNECT_TIMEOUT_MS = 10_000
/** 单条命令等待超时 */
export const COMMAND_TIMEOUT_MS = 20_000
/** SMTP 服务器响应极小；64KB 已是宽限上限（防失控 server / 内存炸弹） */
export const MAX_RESPONSE_BYTES = 64 * 1024

export interface SmtpLogger {
  info(message: string, details?: unknown): void
  warn(message: string, details?: unknown): void
  error(message: string, details?: unknown): void
}

/** 最小 socket 接口（与 tls.TLSSocket / 测试假实现结构兼容；与 ImapSocket 同型） */
export interface SmtpSocket {
  write(data: string): void
  destroy(): void
  on(event: 'data', cb: (chunk: Buffer) => void): void
  on(event: 'error', cb: (err: Error) => void): void
  on(event: 'close', cb: () => void): void
  off(event: 'data', cb: (chunk: Buffer) => void): void
  off(event: 'error', cb: (err: Error) => void): void
  off(event: 'close', cb: () => void): void
}

export type SmtpSocketFactory = (
  host: string,
  port: number,
  opts: { timeoutMs: number },
) => Promise<SmtpSocket>

export const defaultSmtpSocketFactory: SmtpSocketFactory = (host, port, opts) =>
  new Promise<SmtpSocket>((resolve, reject) => {
    const socket = tls.connect({ host, port, servername: host, rejectUnauthorized: true })
    const timer = setTimeout(() => {
      socket.destroy()
      reject(new Error('连接邮件服务器超时（' + host + ':' + port + '）'))
    }, opts.timeoutMs)
    socket.once('secureConnect', () => {
      clearTimeout(timer)
      resolve(socket as unknown as SmtpSocket)
    })
    socket.once('error', (err: Error) => {
      clearTimeout(timer)
      reject(err)
    })
  })

export interface SmtpClientOptions {
  host: string
  /** 缺省 465（隐式 TLS） */
  port?: number
  username: string
  password: string
  timeoutMs?: number
  socketFactory?: SmtpSocketFactory
  log?: SmtpLogger
  maxResponseBytes?: number
}

export interface SmtpSendMailInput {
  from: string
  to: string[]
  subject: string
  text: string
  /** HTML 正文（inc-62，可选）；非空时消息组装为 multipart/alternative（与附件组合时嵌套） */
  html?: string
  /** 附件列表（inc-59，可选）；非空时消息组装为 multipart/mixed */
  attachments?: SmtpAttachmentInput[]
  date?: Date
  messageId?: string
}

export interface SmtpSendResult {
  accepted: string[]
  messageId: string
}

interface SmtpResponse {
  code: string
  lines: string[]
}

/** 服务器返回了期望之外的状态码 —— 带 code 与原文行（供上层如实转述） */
export class SmtpCommandError extends Error {
  public readonly code: string
  public readonly lines: string[]

  constructor(code: string, lines: string[]) {
    super('SMTP 服务器返回非预期响应：' + code + ' ' + lines.join(' / '))
    this.name = 'SmtpCommandError'
    this.code = code
    this.lines = lines
  }
}

/**
 * 从配置推导 SMTP 目标：显式 smtpHost 优先；否则由 imap.* 前缀推导 smtp.*。
 * 推导不出返回 null —— 调用方必须如实报错，绝不猜一个服务器地址。
 */
export function smtpTargetOf(cfg: {
  host?: string
  smtpHost?: string
  smtpPort?: number
}): { host: string; port: number } | null {
  const explicit = cfg.smtpHost && cfg.smtpHost.trim() ? cfg.smtpHost.trim() : ''
  let host = explicit
  if (!host && cfg.host && /^imap\./i.test(cfg.host)) {
    host = cfg.host.replace(/^imap\./i, 'smtp.')
  }
  if (!host) return null
  const port = cfg.smtpPort ?? 465
  return { host, port }
}

export class SmtpClient {
  private socket: SmtpSocket
  private buffer = Buffer.alloc(0)
  private log: SmtpLogger
  private maxResponseBytes: number
  private commandTimeoutMs: number
  private closed = false

  private pending: {
    resolve: (r: SmtpResponse) => void
    reject: (e: Error) => void
    timer: NodeJS.Timeout
  } | null = null
  private onData: ((chunk: Buffer) => void) | null = null
  private onError: ((err: Error) => void) | null = null
  private onClose: (() => void) | null = null

  private constructor(socket: SmtpSocket, opts: SmtpClientOptions) {
    this.socket = socket
    this.log = opts.log ?? LogManager.getInstance()
    this.maxResponseBytes = opts.maxResponseBytes ?? MAX_RESPONSE_BYTES
    this.commandTimeoutMs = opts.timeoutMs ?? COMMAND_TIMEOUT_MS

    this.onData = (chunk: Buffer) => {
      this.buffer = Buffer.concat([this.buffer, chunk])
      if (this.buffer.length > this.maxResponseBytes) {
        this.failPending(new Error('SMTP 响应超过体积上限 ' + this.maxResponseBytes + ' 字节'))
        return
      }
      this.drain()
    }
    this.onError = (err: Error) => this.failPending(err)
    this.onClose = () => this.failPending(new Error('与服务器的连接已关闭'))
    socket.on('data', this.onData)
    socket.on('error', this.onError)
    socket.on('close', this.onClose)
  }

  /** 建立 TLS 连接 → 读 greeting → EHLO → AUTH LOGIN。失败时销毁连接并抛错。 */
  public static async connect(opts: SmtpClientOptions): Promise<SmtpClient> {
    const factory = opts.socketFactory ?? defaultSmtpSocketFactory
    const port = opts.port ?? 465
    const socket = await factory(opts.host, port, { timeoutMs: opts.timeoutMs ?? CONNECT_TIMEOUT_MS })
    const client = new SmtpClient(socket, opts)
    try {
      await client.readResponse()
      await client.command('EHLO newworld', ['250'])
      await client.login(opts.username, opts.password)
      client.log.info('SmtpClient: session ready ' + opts.host + ':' + port)
      return client
    } catch (err) {
      client.close()
      throw err
    }
  }

  /** AUTH LOGIN：334(用户名挑战) → base64(用户名) → 334(口令挑战) → base64(口令) → 235。
   *  认证类拒绝（534/535）回固定文案，不回显服务器文本；其他错误原样上抛。 */
  private async login(username: string, password: string): Promise<void> {
    try {
      await this.command('AUTH LOGIN', ['334'])
      await this.command(Buffer.from(username, 'utf8').toString('base64'), ['334'])
      await this.command(Buffer.from(password, 'utf8').toString('base64'), ['235'])
    } catch (err) {
      if (err instanceof SmtpCommandError && (err.code === '535' || err.code === '534')) {
        throw new Error('SMTP 认证失败：请核对邮箱账号与授权码/密码')
      }
      throw err
    }
  }

  /** 发送邮件：MAIL FROM → RCPT TO（逐个）→ DATA → 消息字节 + 终止符 → 250 */
  public async sendMail(input: SmtpSendMailInput): Promise<SmtpSendResult> {
    const to = input.to.filter((addr) => typeof addr === 'string' && addr.trim())
    if (to.length === 0) throw new Error('sendMail 需要至少一个收件人')
    await this.command('MAIL FROM:<' + input.from + '>', ['250'])
    for (const addr of to) {
      await this.command('RCPT TO:<' + addr + '>', ['250'])
    }
    await this.command('DATA', ['354'])
    const msg = buildSmtpMessage({
      from: input.from,
      to,
      subject: input.subject,
      text: input.text,
      html: input.html,
      attachments: input.attachments,
      date: input.date,
      messageId: input.messageId,
    })
    // 消息整体纯 ASCII（见 SmtpMessage 头注释），字符串写入与字节写入等价。
    // writeLine 自带末尾 CRLF：msg.text + CRLF + '.' + CRLF —— 恰好 DATA 终止符，无多余字节
    this.writeLine(msg.text + '\r\n.')
    const done = await this.readResponse()
    if (done.code !== '250') {
      throw new SmtpCommandError(done.code, done.lines)
    }
    return { accepted: to, messageId: msg.messageId }
  }

  /** 尽力而为的 QUIT + 断开（不等待响应，与 ImapClient.close 同款幂等） */
  public close(): void {
    if (this.closed) return
    this.closed = true
    if (this.pending) {
      clearTimeout(this.pending.timer)
      this.pending = null
    }
    try {
      this.socket.write('QUIT\r\n')
    } catch {
      /* best effort */
    }
    this.detach()
    this.socket.destroy()
  }

  private async command(line: string, expectedCodes: string[]): Promise<SmtpResponse> {
    this.writeLine(line)
    const resp = await this.readResponse()
    if (!expectedCodes.includes(resp.code)) {
      throw new SmtpCommandError(resp.code, resp.lines)
    }
    return resp
  }

  private writeLine(line: string): void {
    if (this.closed) throw new Error('SMTP 会话已关闭')
    this.socket.write(line + '\r\n')
  }

  private readResponse(): Promise<SmtpResponse> {
    const ready = this.tryParse()
    if (ready) return Promise.resolve(ready)
    if (this.closed) return Promise.reject(new Error('与服务器的连接已关闭'))
    return new Promise<SmtpResponse>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending = null
        reject(new Error('等待 SMTP 服务器响应超时'))
      }, this.commandTimeoutMs)
      this.pending = {
        resolve: (r: SmtpResponse) => {
          clearTimeout(timer)
          this.pending = null
          resolve(r)
        },
        reject: (e: Error) => {
          clearTimeout(timer)
          this.pending = null
          reject(e)
        },
        timer,
      }
    })
  }

  private drain(): void {
    while (this.pending) {
      const parsed = this.tryParse()
      if (!parsed) return
      this.pending.resolve(parsed)
    }
  }

  /**
   * 从缓冲扫描完整响应：多行续行（NNN-）直到末行（NNN 空格）。
   * 不完整返回 null（等待更多数据）。非续行即视为末行（对畸形 server 宽容，
   * 由 command() 的期望码校验兜底）。
   */
  private tryParse(): SmtpResponse | null {
    const text = this.buffer.toString('latin1')
    let rest = text
    let consumed = 0
    const lines: string[] = []
    let finalLine: string | null = null
    for (;;) {
      const idx = rest.indexOf('\r\n')
      if (idx === -1) break
      const line = rest.slice(0, idx)
      rest = rest.slice(idx + 2)
      consumed += idx + 2
      lines.push(line)
      if (/^\d{3} /.test(line) || !/^\d{3}-/.test(line)) {
        finalLine = line
        break
      }
    }
    if (finalLine === null) return null
    const code = finalLine.slice(0, 3)
    this.buffer = this.buffer.subarray(consumed)
    return { code, lines }
  }

  private failPending(err: Error): void {
    if (!this.pending) return
    const p = this.pending
    this.pending = null
    clearTimeout(p.timer)
    p.reject(err)
  }

  private detach(): void {
    if (!this.socket) return
    if (this.onData) this.socket.off('data', this.onData)
    if (this.onError) this.socket.off('error', this.onError)
    if (this.onClose) this.socket.off('close', this.onClose)
    this.onData = null
    this.onError = null
    this.onClose = null
  }
}