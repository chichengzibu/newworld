/**
 * New World - Connector / imap/ImapClient（inc-39）
 *
 * IMAP 只读协议客户端（RFC 3501 子集），纯 Node 内置（node:tls），零第三方依赖。
 *
 * 【v1 能力边界（如实）】
 *   · 仅隐式 TLS（默认 993）；不做 STARTTLS、不做明文连接
 *   · 只读：BODY.PEEK 不置 \Seen；无 STORE/COPY/MOVE/APPEND/删除
 *   · 搜索（inc-53）：UID SEARCH 只读检索（from/subject/unseen/since），
 *     检索词按 UTF-8 原样发送、由服务器缺省字符集解释（不做 CHARSET 协商，如实边界）
 *   · 每次操作独立连接（无长连接状态），LOGIN → SELECT → 命令 → LOGOUT
 *   · 口令只进 LOGIN 命令字节，绝不进日志/错误消息/返回值
 *
 * 【可测试性】socket 工厂可注入（默认 tls.connect）；响应扫描器 parseResponseUnits
 *   为纯函数（字面量感知），可确定性单测。
 *
 * 【与 IcsFeed/ImapMessage 同一纪律】失败关闭、显式抛错、绝不伪造。
 */

import * as tls from 'node:tls'
import { LogManager } from '../../core/LogManager'
import { decodeRfc2047Words, normalizeEmailDate } from './ImapMessage'

/** 连接建立超时 */
export const CONNECT_TIMEOUT_MS = 10_000
/** 单条命令等待超时 */
export const COMMAND_TIMEOUT_MS = 20_000
/** 单次响应累计体积上限（防失控 server / 防内存炸弹） */
export const MAX_RESPONSE_BYTES = 8 * 1024 * 1024
/** 列表摘要 FETCH 的节标记（HEADER.FIELDS 头块字面量） */
const HEADER_SECTION_MARKER = 'BODY[HEADER.FIELDS (SUBJECT FROM DATE)] {'
/** 整条消息 FETCH 的节标记（BODY[] 字面量） */
const FULL_BODY_MARKER = 'BODY[] {'

export interface ImapLogger {
  info(message: string, details?: unknown): void
  warn(message: string, details?: unknown): void
  error(message: string, details?: unknown): void
}

/** 最小 socket 接口（与 tls.TLSSocket / 测试假实现结构兼容） */
export interface ImapSocket {
  write(data: string): void
  destroy(): void
  on(event: 'data', cb: (chunk: Buffer) => void): void
  on(event: 'error', cb: (err: Error) => void): void
  on(event: 'close', cb: () => void): void
  off(event: 'data', cb: (chunk: Buffer) => void): void
  off(event: 'error', cb: (err: Error) => void): void
  off(event: 'close', cb: () => void): void
}

export type SocketFactory = (
  host: string,
  port: number,
  opts: { timeoutMs: number },
) => Promise<ImapSocket>

export const defaultSocketFactory: SocketFactory = (host, port, opts) =>
  new Promise<ImapSocket>((resolve, reject) => {
    const socket = tls.connect({ host, port, servername: host, rejectUnauthorized: true })
    const timer = setTimeout(() => {
      socket.destroy()
      reject(new Error('连接邮件服务器超时（' + host + ':' + port + '）'))
    }, opts.timeoutMs)
    socket.once('secureConnect', () => {
      clearTimeout(timer)
      resolve(socket as unknown as ImapSocket)
    })
    socket.once('error', (err: Error) => {
      clearTimeout(timer)
      reject(err)
    })
  })

export interface ImapClientOptions {
  host: string
  port?: number
  username: string
  password: string
  mailbox?: string
  timeoutMs?: number
  maxResponseBytes?: number
  socketFactory?: SocketFactory
  log?: ImapLogger
}

export interface ImapMessageSummary {
  uid: string
  subject: string
  from: string
  date: string
}

/** 搜索条件（inc-53）：UID SEARCH 只读检索的子集语义 */
export interface ImapSearchCriteria {
  /** 发件人（RFC 3501 FROM 子串匹配） */
  from?: string
  /** 主题（SUBJECT 子串匹配） */
  subject?: string
  /** 仅未读（UNSEEN；false/undefined 不参与条件） */
  unseen?: boolean
  /** 该日期及以后（YYYY-MM-DD，转换为 IMAP 日期 dd-Mmm-yyyy） */
  since?: string
}

/** IMAP 日期月份缩写表（RFC 3501 固定三字母月份，不透传用户字符串） */
const IMAP_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** 检索词校验：必须是非空且不含控制字符的字符串（CRLF 注入协议行失败关闭） */
function assertSearchTerm(raw: unknown, field: string): string {
  if (typeof raw !== 'string') throw new Error('搜索条件 ' + field + ' 必须是字符串')
  const value = raw.trim()
  if (value === '') throw new Error('搜索条件 ' + field + ' 不能为空')
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    if (code < 32 || code === 127) throw new Error('搜索条件 ' + field + ' 含非法字符')
  }
  return value
}

/** YYYY-MM-DD → IMAP 日期 'dd-Mmm-yyyy'（回读校验拒绝 2026-02-30 这类溢出日期） */
function toImapDate(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso)
  if (!m) throw new Error('since 日期无效（需要 YYYY-MM-DD）')
  const y = Number(m[1])
  const mo = Number(m[2])
  const d = Number(m[3])
  const dt = new Date(y, mo - 1, d)
  if (dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d) {
    throw new Error('since 日期无效（需要 YYYY-MM-DD）')
  }
  return String(d).padStart(2, '0') + '-' + IMAP_MONTHS[mo - 1] + '-' + y
}

/**
 * 条件 → 'UID SEARCH ...' 命令字节（inc-53）。
 * 固定顺序 FROM/SUBJECT/UNSEEN/SINCE（确定性字节便于单测）；
 * 类型非法、空条件、控制字符与溢出日期全部失败关闭。
 * 空串/纯空白条件视作缺省；全部缺省时抛错（至少需要一个条件）。
 */
export function buildImapSearchCommand(criteria: ImapSearchCriteria): string {
  for (const field of ['from', 'subject', 'since'] as const) {
    const value = criteria[field]
    if (typeof value !== 'undefined' && typeof value !== 'string') {
      throw new Error('搜索条件 ' + field + ' 必须是字符串')
    }
  }
  if (typeof criteria.unseen !== 'undefined' && typeof criteria.unseen !== 'boolean') {
    throw new Error('搜索条件 unseen 必须是布尔值')
  }
  const parts: string[] = []
  if (typeof criteria.from === 'string' && criteria.from.trim() !== '') {
    parts.push('FROM ' + quoteIMapString(assertSearchTerm(criteria.from, 'from')))
  }
  if (typeof criteria.subject === 'string' && criteria.subject.trim() !== '') {
    parts.push('SUBJECT ' + quoteIMapString(assertSearchTerm(criteria.subject, 'subject')))
  }
  if (criteria.unseen === true) parts.push('UNSEEN')
  if (typeof criteria.since === 'string' && criteria.since.trim() !== '') {
    parts.push('SINCE ' + toImapDate(criteria.since.trim()))
  }
  if (parts.length === 0) {
    throw new Error('搜索条件为空：至少需要 from / subject / unseen / since 之一')
  }
  return 'UID SEARCH ' + parts.join(' ')
}


export interface ImapCommandResult {
  units: ImapResponseUnit[]
  status: 'OK' | 'NO' | 'BAD' | undefined
  text: string
}

export interface ImapResponseUnit {
  /** 带标签响应的 tag；untagged/续行为 null */
  tag: string | null
  /** 带标签响应的状态字 */
  status?: 'OK' | 'NO' | 'BAD'
  /** 行文本（untagged 已去掉 "* " 前缀；不含字面量字节） */
  line: string
  /** 行尾 {N} 附着的字面量字节 */
  literal?: Buffer
}

// ========== 纯函数：响应扫描 ==========

/**
 * 从累积缓冲解析 IMAP 响应单元（行 + 可选字面量），直到遇到带标签完成行。
 * 字面量按 {N} 精确消费 N 字节，故字面量内部即便含 CRLF/类 tag 文本也不会误判。
 * 返回 { units, consumed, complete }；complete=false 表示需要更多数据。
 */
export function parseResponseUnits(buf: Buffer): {
  units: ImapResponseUnit[]
  consumed: number
  complete: boolean
} {
  const units: ImapResponseUnit[] = []
  let i = 0
  let sawTagged = false
  while (i < buf.length) {
    const nl = buf.indexOf('\r\n', i, 'latin1')
    if (nl < 0) break // 行不完整，等更多数据
    const line = buf.subarray(i, nl).toString('latin1')
    let nextI = nl + 2
    let literal: Buffer | undefined
    const lm = line.match(/\{(\d+)\}$/)
    if (lm) {
      const n = parseInt(lm[1], 10)
      if (buf.length < nextI + n) break // 字面量不完整，等更多数据
      literal = buf.subarray(nextI, nextI + n)
      nextI += n
      // 字面量后同一响应行的剩余部分（通常是 ')' + CRLF）：跳过，绝不按新行解析
      const nl2 = buf.indexOf('\r\n', nextI, 'latin1')
      if (nl2 < 0) break
      nextI = nl2 + 2
    }
    if (line.startsWith('+ ')) {
      units.push({ tag: null, line }) // 续行提示（v1 不处理 APPEND 续行）
    } else if (line.startsWith('* ')) {
      units.push({ tag: null, line: line.slice(2), literal })
    } else {
      const parts = line.split(' ')
      const status = parts[1] === 'OK' || parts[1] === 'NO' || parts[1] === 'BAD' ? (parts[1] as 'OK' | 'NO' | 'BAD') : undefined
      units.push({ tag: parts[0], status, line })
      sawTagged = true
    }
    i = nextI
    if (sawTagged) break
  }
  return { units, consumed: i, complete: sawTagged }
}

/** IMAP quoted-string 转义（反斜杠与双引号） */
export function quoteIMapString(s: string): string {
  return '"' + s.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"'
}

// ========== 客户端 ==========

export class ImapClient {
  private socket: ImapSocket
  private buffer = Buffer.alloc(0)
  private tagNum = 0
  private closed = false
  private log: ImapLogger
  private maxResponseBytes: number
  private commandTimeoutMs: number
  private mailbox: string

  private currentTag: string | null = null
  private currentUnits: ImapResponseUnit[] = []
  private currentResolve: ((r: ImapCommandResult) => void) | null = null
  private currentReject: ((e: Error) => void) | null = null
  private currentTimer: NodeJS.Timeout | null = null
  private greetingResolve: (() => void) | null = null
  private greetingReject: ((e: Error) => void) | null = null
  private onData: ((chunk: Buffer) => void) | null = null
  private onError: ((err: Error) => void) | null = null
  private onClose: (() => void) | null = null

  private constructor(socket: ImapSocket, opts: ImapClientOptions) {
    this.socket = socket
    this.log = opts.log ?? LogManager.getInstance()
    this.maxResponseBytes = opts.maxResponseBytes ?? MAX_RESPONSE_BYTES
    this.commandTimeoutMs = opts.timeoutMs ?? COMMAND_TIMEOUT_MS
    this.mailbox = opts.mailbox && opts.mailbox.trim() ? opts.mailbox.trim() : 'INBOX'

    this.onData = (chunk: Buffer) => {
      this.buffer = Buffer.concat([this.buffer, chunk])
      if (this.buffer.length > this.maxResponseBytes) {
        const err = new Error('IMAP 响应超过体积上限 ' + this.maxResponseBytes + ' 字节')
        this.failGreeting(err)
        this.failCurrent(err)
        return
      }
      this.drain()
    }
    this.onError = (err: Error) => {
      this.failGreeting(err)
      this.failCurrent(err)
    }
    this.onClose = () => {
      const err = new Error('与服务器的连接已关闭')
      this.failGreeting(err)
      this.failCurrent(err)
    }
    socket.on('data', this.onData)
    socket.on('error', this.onError)
    socket.on('close', this.onClose)
  }

  /** 建立 TLS 连接 → 读 greeting → LOGIN。失败时销毁连接并抛错。 */
  public static async connect(opts: ImapClientOptions): Promise<ImapClient> {
    const factory = opts.socketFactory ?? defaultSocketFactory
    const port = opts.port ?? 993
    const socket = await factory(opts.host, port, { timeoutMs: opts.timeoutMs ?? CONNECT_TIMEOUT_MS })
    const client = new ImapClient(socket, opts)
    try {
      await client.readGreeting()
      await client.login(opts.username, opts.password)
      return client
    } catch (err) {
      client.close()
      throw err
    }
  }

  /** 等待服务器 greeting（首个 untagged 单元） */
  private readGreeting(): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.greetingResolve = null
        this.greetingReject = null
        reject(new Error('等待服务器 greeting 超时'))
      }, this.commandTimeoutMs)
      this.greetingResolve = () => {
        clearTimeout(timer)
        this.greetingResolve = null
        this.greetingReject = null
        resolve()
      }
      this.greetingReject = (err: Error) => {
        clearTimeout(timer)
        reject(err)
      }
      this.drain()
    })
  }

  private login(username: string, password: string): Promise<void> {
    // 口令只进命令字节；日志只记用户名，绝不记口令
    this.logSafe('LOGIN', username)
    return this.sendCommand('LOGIN ' + quoteIMapString(username) + ' ' + quoteIMapString(password)).then((r) => {
      if (r.status !== 'OK') {
        // 不回显服务器 NO 文本（可能含账户提示），也不含口令
        throw new Error('IMAP 登录失败：请核对邮箱账号与授权码/密码')
      }
    })
  }

  /** SELECT 邮箱，返回消息总数（EXISTS） */
  public async selectMailbox(name?: string): Promise<{ exists: number }> {
    const target = name && name.trim() ? name.trim() : this.mailbox
    const r = await this.sendCommand('SELECT ' + quoteIMapString(target))
    if (r.status !== 'OK') {
      throw new Error('无法打开邮箱 ' + target + '：' + (r.text || '服务器拒绝'))
    }
    let exists = 0
    for (const u of r.units) {
      const m = u.line.match(/^(\d+) EXISTS$/)
      if (m) exists = parseInt(m[1], 10)
    }
    return { exists }
  }

  /** 列出最近 limit 封邮件的摘要（UID SEARCH ALL 取尾部，再批量 FETCH 头） */
  public async listRecent(limit: number): Promise<ImapMessageSummary[]> {
    const capped = Math.max(1, Math.min(50, Math.floor(limit) || 10))
    const search = await this.sendCommand('UID SEARCH ALL')
    if (search.status !== 'OK') {
      throw new Error('检索收件箱失败：' + (search.text || '服务器拒绝'))
    }
    const uids = parseSearchUids(search.units)
    return this.fetchSummaries(uids.slice(-capped))
  }

  /**
   * UID SEARCH 只读检索（inc-53）：条件经 buildImapSearchCommand 失败关闭后发出，
   * 按 UID 顺序取最近 limit 封拉头块摘要。无状态变更（HEADER.FIELDS + BODY.PEEK 不置 \Seen）。
   * 服务器不支持搜索/回 BAD → 显式失败，绝不伪造空结果。
   */
  public async searchMessages(criteria: ImapSearchCriteria, limit: number): Promise<ImapMessageSummary[]> {
    const command = buildImapSearchCommand(criteria)
    const r = await this.sendCommand(command)
    if (r.status !== 'OK') {
      throw new Error('搜索邮件失败：' + (r.text || '服务器拒绝'))
    }
    const uids = parseSearchUids(r.units)
    if (uids.length === 0) return []
    const capped = Math.max(1, Math.min(50, Math.floor(limit) || 10))
    return this.fetchSummaries(uids.slice(-capped))
  }

  /** 批量拉头块摘要（保持入参 UID 顺序）；listRecent / searchMessages 共用（inc-53 抽取，行为与原 inline 实现一致） */
  private async fetchSummaries(uids: string[]): Promise<ImapMessageSummary[]> {
    if (uids.length === 0) return []
    const fetch = await this.sendCommand(
      'UID FETCH ' + uids.join(',') + ' (UID BODY.PEEK[HEADER.FIELDS (SUBJECT FROM DATE)])',
    )
    if (fetch.status !== 'OK') {
      throw new Error('读取邮件头失败：' + (fetch.text || '服务器拒绝'))
    }
    // 逐 untagged 单元提取头块：uid 取自行文本，避免在字面量内部误匹配
    const summaries: ImapMessageSummary[] = []
    for (const u of fetch.units) {
      if (!u.literal || !u.line.includes(HEADER_SECTION_MARKER)) continue
      const headers = parseHeaderBlock(u.literal)
      const m = u.line.match(/UID (\d+)/)
      summaries.push({
        uid: m ? m[1] : '',
        subject: decodeRfc2047Words(headers.get('subject') || ''),
        from: decodeRfc2047Words(headers.get('from') || ''),
        date: normalizeEmailDate(headers.get('date')),
      })
    }
    return summaries
  }

  /** 读取整条原始消息字节（BODY.PEEK[]，不置 \Seen） */
  public async fetchRaw(uid: string): Promise<Buffer> {
    const r = await this.sendCommand('UID FETCH ' + quoteIMapString(uid) + ' (UID BODY.PEEK[])')
    if (r.status !== 'OK') {
      throw new Error('读取邮件失败：' + (r.text || '服务器拒绝'))
    }
    for (const u of r.units) {
      if (u.literal && u.line.includes(FULL_BODY_MARKER)) return u.literal
    }
    throw new Error('服务器未返回邮件内容（UID ' + uid + '）')
  }

  /** 尽力发送 LOGOUT 并销毁连接（幂等） */
  public close(): void {
    if (this.closed) return
    this.closed = true
    try {
      this.socket.write('A9999 LOGOUT\r\n')
    } catch {
      /* 忽略 */
    }
    this.detachListeners()
    try {
      this.socket.destroy()
    } catch {
      /* 忽略 */
    }
  }

  // ========== 内部 ==========

  private sendCommand(command: string): Promise<ImapCommandResult> {
    if (this.closed) return Promise.reject(new Error('连接已关闭'))
    return new Promise<ImapCommandResult>((resolve, reject) => {
      const tag = 'A' + String(++this.tagNum).padStart(4, '0')
      this.currentTag = tag
      this.currentUnits = []
      this.currentResolve = resolve
      this.currentReject = reject
      this.currentTimer = setTimeout(() => {
        this.failCurrent(new Error('IMAP 命令超时（' + tag + '）'))
      }, this.commandTimeoutMs)
      try {
        this.socket.write(tag + ' ' + command + '\r\n')
      } catch (err) {
        this.failCurrent(err instanceof Error ? err : new Error(String(err)))
        return
      }
      // 缓冲里可能已有此前到达的响应
      this.drain()
    })
  }

  private drain(): void {
    const parsed = parseResponseUnits(this.buffer)
    if (parsed.consumed > 0) this.buffer = this.buffer.subarray(parsed.consumed)
    for (const u of parsed.units) this.dispatch(u)
  }

  private dispatch(u: ImapResponseUnit): void {
    if (this.currentTag !== null && u.tag === this.currentTag) {
      const result: ImapCommandResult = {
        units: this.currentUnits,
        status: u.status,
        text: u.line,
      }
      // 先捕获 resolve 再清理（clearCurrent 会把 currentResolve 置空）
      const resolve = this.currentResolve
      this.clearCurrent()
      if (resolve) resolve(result)
      return
    }
    if (this.currentTag === null) {
      // greeting 阶段：唤醒等待者（其后的主动响应丢弃）
      if (this.greetingResolve) this.greetingResolve()
      return
    }
    this.currentUnits.push(u)
  }

  private clearCurrent(): void {
    if (this.currentTimer) {
      clearTimeout(this.currentTimer)
      this.currentTimer = null
    }
    this.currentTag = null
    this.currentUnits = []
    this.currentResolve = null
    this.currentReject = null
  }

  private failCurrent(err: Error): void {
    if (this.currentReject) {
      const reject = this.currentReject
      this.clearCurrent()
      reject(err)
    }
  }

  /** greeting 阶段的失败出口（连接错误/关闭/响应超量） */
  private failGreeting(err: Error): void {
    if (!this.greetingReject) return
    const reject = this.greetingReject
    this.greetingResolve = null
    this.greetingReject = null
    reject(err)
  }

  private detachListeners(): void {
    if (this.onData) this.socket.off('data', this.onData)
    if (this.onError) this.socket.off('error', this.onError)
    if (this.onClose) this.socket.off('close', this.onClose)
  }

  /** 安全日志：只记命令名与用户名，绝不记参数（口令） */
  private logSafe(command: string, username?: string): void {
    this.log.info('ImapClient: ' + command + (username ? ' user=' + username : ''))
  }
}

// ========== 搜索响应解析（inc-53） ==========

/** 解析 '* SEARCH <uid...>' untagged 行（空结果 '* SEARCH' 返回空列表；uid 仅数字） */
function parseSearchUids(units: ImapResponseUnit[]): string[] {
  let uids: string[] = []
  for (const u of units) {
    const m = u.line.match(/^SEARCH(?:[^\d]*)([\d\s]*)$/)
    if (m) uids = m[1].trim().split(/\s+/).filter(Boolean)
  }
  return uids
}

// ========== 头块解析（列表摘要用） ==========

function parseHeaderBlock(buf: Buffer): Map<string, string> {
  const map = new Map<string, string>()
  const text = buf.toString('utf8').replace(/\r?\n[ \t]+/g, ' ')
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue
    const idx = line.indexOf(':')
    if (idx <= 0) continue
    const name = line.slice(0, idx).trim().toLowerCase()
    if (!map.has(name)) map.set(name, line.slice(idx + 1).trim())
  }
  return map
}
