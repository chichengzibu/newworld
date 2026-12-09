/**
 * New World - Connector / EmailConnector（inc-39）
 *
 * 邮件连接器。inc-39 起接入第一层真实能力：IMAP 只读
 * （协议层见 imap/ImapClient，MIME 解析见 imap/ImapMessage，零第三方依赖）。
 *
 * 【v1 能力边界（如实，不假装全支持）】
 *   · list_inbox    —— 最近 N 封邮件摘要（主题/发件人/日期，RFC 2047 已解码）
 *   · read_message  —— 单封邮件纯文本正文（HTML-only 自 inc-64 起转纯文本并标注 convertedFromHtml）
 *   · search_messages —— IMAP UID SEARCH 只读搜索（inc-53：from/subject/unseen/since，
 *     至少一个条件；按 UID 顺序取最近 N 封拉头块摘要，与 list_inbox 同形状；
 *     无状态变更。搜索是 RFC 3501 基础协议命令，不需要新凭据）
 *   · download_attachment —— 按索引提取附件解码字节（inc-58：read_message 附件清单的
 *     0 基下标；返回 Buffer 供工具层落盘，本层不写磁盘；越界/解码失败显式失败）
 *   · send_message  —— 发送（SMTP 隐式 TLS，inc-42；inc-59 起支持 attachments 附件数组，
 *     {filename, contentType, bytes} 形态，数量/体积纪律校验后透传 SMTP 层组装 multipart/mixed；
 *     inc-62 起支持 html 富文本正文，非空时 SMTP 层组装 multipart/alternative；工具层有 confirm 门控）
 *   · delete_message / mark_read —— 状态变更操作（删除/标记已读）需要审慎授权与
 *     产品级门控，本层不做，显式返回不可用（绝不伪造）
 *   · BODY.PEEK 读取，不置 \Seen；未配置账号时所有 verb 维持「邮件未接入」语义
 *
 * 【配置】EmailConfigStore（加密 store，含邮箱授权码/口令；ipc/connector-config 读写）：
 *   { enabled?, host?, port?, username?, password?, mailbox?, label?, smtpHost?, smtpPort? }
 *
 * 【纪律】连接/读取失败一律 ok:false 带真实原因；口令只进 ImapClient 的
 * LOGIN 命令字节，不进日志与错误消息（ImapClient 内部已保证）。
 */

import { LogManager } from '../core/LogManager'
import { EmailConfigStore, isEmailConfigured, type EmailConfig } from './EmailConfigStore'
import { ImapClient, type ImapSearchCriteria, type ImapMessageSummary } from './imap/ImapClient'
import { SmtpClient, smtpTargetOf } from './smtp/SmtpClient'
import type { SmtpAttachmentInput } from './smtp/SmtpMessage'
import { buildEmailMessage, extractAttachment } from './imap/ImapMessage'
import type {
  Connector,
  ConnectorIntent,
  ConnectorContext,
  ConnectorResult,
} from '../contracts/types'

/** 统一的"未接入"结果 —— 显式失败，绝不伪造数据（与日历连接器同一语义） */
function unavailable(verb: string): ConnectorResult {
  return {
    ok: false,
    error: `邮件未接入：无法执行 ${verb}。请在设置中配置邮箱账号后重试。`,
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * 【inc-59】发送附件纪律：单附件 ≤ 8 MB、最多 5 个、合计 ≤ 16 MB。
 * base64 膨胀约 33% 后仍在常见 SMTP 服务器单封限额（25 MB 级）之内；
 * 工具层（工作区读文件）与连接器层（verb 参数）双重把关，连接器是最终权威。
 */
export const MAX_SEND_ATTACHMENTS = 5
export const MAX_SEND_ATTACHMENT_BYTES = 8 * 1024 * 1024
export const MAX_SEND_TOTAL_ATTACHMENT_BYTES = 16 * 1024 * 1024

/** list_inbox 的 limit 归一（非法/缺省 10，上限 50，与 ImapClient.listRecent 同界） */
function toLimit(raw: unknown): number {
  const n = Number(raw)
  if (!Number.isFinite(n) || n < 1) return 10
  return Math.min(50, Math.floor(n))
}

/** 会话最小接口（ImapClient 结构满足；测试注入假实现） */
export interface ImapSession {
  selectMailbox(name?: string): Promise<{ exists: number }>
  listRecent(limit: number): Promise<Array<{ uid: string; subject: string; from: string; date: string }>>
  fetchRaw(uid: string): Promise<Buffer>
  searchMessages(criteria: ImapSearchCriteria, limit: number): Promise<ImapMessageSummary[]>
  close(): void
}

export interface ImapSessionOptions {
  host: string
  port?: number
  username: string
  password: string
  mailbox?: string
}

export type ImapConnect = (opts: ImapSessionOptions) => Promise<ImapSession>

/** 最小 SMTP 会话接口（SmtpClient 结构满足；测试注入假实现） */
export interface SmtpSession {
  sendMail(input: {
    from: string
    to: string[]
    subject: string
    text: string
    /** HTML 正文（inc-62，可选）；非空时 SMTP 层组装 multipart/alternative（与附件组合时嵌套） */
    html?: string
    /** 附件列表（inc-59，可选）；非空时 SMTP 层组装 multipart/mixed */
    attachments?: SmtpAttachmentInput[]
    date?: Date
    messageId?: string
  }): Promise<{ accepted: string[]; messageId: string }>
  close(): void
}

export interface SmtpConnectOptions {
  host: string
  port?: number
  username: string
  password: string
}

export type SmtpConnect = (opts: SmtpConnectOptions) => Promise<SmtpSession>

function sessionOptionsOf(cfg: EmailConfig): ImapSessionOptions {
  const opts: ImapSessionOptions = {
    host: cfg.host as string,
    username: cfg.username as string,
    password: cfg.password as string,
  }
  if (cfg.port !== undefined) opts.port = cfg.port
  if (cfg.mailbox) opts.mailbox = cfg.mailbox
  return opts
}

export class EmailConnector implements Connector {
  public readonly id: string = 'email'
  private log = LogManager.getInstance()
  private connectImpl: ImapConnect
  private smtpConnectImpl: SmtpConnect

  constructor(
    connectImpl: ImapConnect = ImapClient.connect,
    smtpConnectImpl: SmtpConnect = SmtpClient.connect,
  ) {
    this.connectImpl = connectImpl
    this.smtpConnectImpl = smtpConnectImpl
  }

  async execute(
    intent: ConnectorIntent,
    _ctx: ConnectorContext,
  ): Promise<ConnectorResult> {
    switch (intent.verb) {
      case 'list_inbox':
        return this.listInbox(intent)
      case 'read_message':
        return this.readMessage(intent)
      case 'send_message':
        return this.sendMessage(intent)
      case 'search_messages':
        return this.searchMessages(intent)
      case 'download_attachment':
        return this.downloadAttachment(intent)
      case 'delete_message':
      case 'mark_read':
        // 配置了账号也只读 —— 删除/标记是状态变更操作，需要审慎授权，不含糊其辞
        if (this.loadConfig()) {
          return {
            ok: false,
            error: `邮件 IMAP v1 只读：${intent.verb} 是状态变更操作，需要审慎授权与产品级门控，暂未接入。`,
          }
        }
        return unavailable(intent.verb)
      default:
        return { ok: false, error: `unknown verb: ${intent.verb}` }
    }
  }

  /** 读取配置；未启用/未配置完整账号返回 null（维持「邮件未接入」语义） */
  private loadConfig(): EmailConfig | null {
    const cfg = EmailConfigStore.getInstance().get()
    if (cfg.enabled === false) return null
    if (!isEmailConfigured(cfg)) return null
    return cfg
  }

  private async listInbox(intent: ConnectorIntent): Promise<ConnectorResult> {
    const cfg = this.loadConfig()
    if (!cfg) return unavailable(intent.verb)
    const limit = toLimit(intent.args.limit)
    let session: ImapSession | null = null
    try {
      session = await this.connectImpl(sessionOptionsOf(cfg))
      // SELECT 校验邮箱可开（不存在/无权限时显式失败，不返回半真列表）
      await session.selectMailbox(cfg.mailbox)
      const messages = await session.listRecent(limit)
      return { ok: true, data: { mailbox: cfg.mailbox || 'INBOX', messages } }
    } catch (error) {
      this.log.warn('EmailConnector: 收件箱读取失败', errorMessage(error))
      return { ok: false, error: '读取收件箱失败：' + errorMessage(error) }
    } finally {
      if (session) session.close()
    }
  }

  private async readMessage(intent: ConnectorIntent): Promise<ConnectorResult> {
    const cfg = this.loadConfig()
    if (!cfg) return unavailable(intent.verb)
    const uid = intent.args.uid
    if (typeof uid !== 'string' || !uid.trim()) {
      return { ok: false, error: 'read_message 缺少 uid 参数' }
    }
    let session: ImapSession | null = null
    try {
      session = await this.connectImpl(sessionOptionsOf(cfg))
      const raw = await session.fetchRaw(uid.trim())
      const msg = buildEmailMessage(raw)
      return { ok: true, data: { uid: uid.trim(), ...msg } }
    } catch (error) {
      this.log.warn('EmailConnector: 邮件读取失败', errorMessage(error))
      return { ok: false, error: '读取邮件失败：' + errorMessage(error) }
    } finally {
      if (session) session.close()
    }
  }

  /** search_messages（inc-53）：IMAP UID SEARCH 只读搜索。至少一个条件；
   *  结果按 UID 顺序取最近 limit 封的头块摘要（与 list_inbox 同形状）。无状态变更。 */
  private async searchMessages(intent: ConnectorIntent): Promise<ConnectorResult> {
    const cfg = this.loadConfig()
    if (!cfg) return unavailable(intent.verb)

    const parsed = this.parseSearchCriteria(intent.args)
    if (!parsed.criteria) return { ok: false, error: parsed.error ?? 'search_messages 缺少条件' }

    const limit = toLimit(intent.args.limit)
    let session: ImapSession | null = null
    try {
      session = await this.connectImpl(sessionOptionsOf(cfg))
      // SELECT 校验邮箱可开（不存在/无权限时显式失败，不返回半真结果）
      await session.selectMailbox(cfg.mailbox)
      const messages = await session.searchMessages(parsed.criteria, limit)
      return { ok: true, data: { mailbox: cfg.mailbox || 'INBOX', messages } }
    } catch (error) {
      this.log.warn('EmailConnector: 邮件搜索失败', errorMessage(error))
      return { ok: false, error: '搜索邮件失败：' + errorMessage(error) }
    } finally {
      if (session) session.close()
    }
  }

  /** download_attachment（inc-58）：按索引提取附件解码字节。uid + index 必填；
   *  返回 Buffer 供工具层落盘（本层纯协议+解析，不写磁盘）。失败关闭：未配置/缺参/越界/解码失败显式失败。 */
  private async downloadAttachment(intent: ConnectorIntent): Promise<ConnectorResult> {
    const cfg = this.loadConfig()
    if (!cfg) return unavailable(intent.verb)
    const uid = intent.args.uid
    if (typeof uid !== 'string' || !uid.trim()) {
      return { ok: false, error: 'download_attachment 缺少 uid 参数（邮件 uid，取自 list_inbox/search_messages 结果）' }
    }
    const index = intent.args.index
    if (typeof index !== 'number' || !Number.isInteger(index) || index < 0) {
      return { ok: false, error: 'download_attachment 缺少 index 参数（附件索引，0 起整数，取自 read_message 附件清单）' }
    }
    let session: ImapSession | null = null
    try {
      session = await this.connectImpl(sessionOptionsOf(cfg))
      const raw = await session.fetchRaw(uid.trim())
      const att = extractAttachment(raw, index)
      return {
        ok: true,
        data: { uid: uid.trim(), index, filename: att.filename, contentType: att.contentType, size: att.bytes.length, bytes: att.bytes },
      }
    } catch (error) {
      this.log.warn('EmailConnector: 附件提取失败', errorMessage(error))
      return { ok: false, error: '下载邮件附件失败：' + errorMessage(error) }
    } finally {
      if (session) session.close()
    }
  }

  /**
   * 解析 send_message 的 attachments 参数（inc-59）：数组、逐项 {filename, contentType, bytes}，
   * 数量/单文件体积/合计体积纪律校验，失败关闭。contentType 缺省 application/octet-stream；
   * filename 只清洗首尾空白（路径成分已在工具层剥掉，此处不猜路径语义）。
   */
  private parseSendAttachments(args: Record<string, unknown>): { attachments?: SmtpAttachmentInput[]; error?: string } {
    const raw = args.attachments
    if (typeof raw === 'undefined') return {}
    if (!Array.isArray(raw)) {
      return { error: 'send_message attachments 参数必须是数组（元素为 {filename, contentType, bytes}）' }
    }
    if (raw.length === 0) return {}
    if (raw.length > MAX_SEND_ATTACHMENTS) {
      return { error: '附件数量超过上限：最多 ' + MAX_SEND_ATTACHMENTS + ' 个（当前 ' + raw.length + ' 个）' }
    }
    const out: SmtpAttachmentInput[] = []
    let total = 0
    for (let i = 0; i < raw.length; i++) {
      const item = raw[i] as { filename?: unknown; contentType?: unknown; bytes?: unknown } | null
      const filename = typeof item?.filename === 'string' ? item.filename.trim() : ''
      if (!filename) {
        return { error: 'send_message attachments[' + i + '] 缺少 filename（非空字符串）' }
      }
      const contentType = typeof item?.contentType === 'string' && item.contentType.trim()
        ? item.contentType.trim()
        : 'application/octet-stream'
      const bytes = item?.bytes
      if (!Buffer.isBuffer(bytes) || bytes.length === 0) {
        return { error: 'send_message attachments[' + i + '] 缺少 bytes（非空 Buffer）' }
      }
      if (bytes.length > MAX_SEND_ATTACHMENT_BYTES) {
        return { error: 'send_message attachments[' + i + '] 超过单文件上限（' + MAX_SEND_ATTACHMENT_BYTES + ' 字节）' }
      }
      total += bytes.length
      if (total > MAX_SEND_TOTAL_ATTACHMENT_BYTES) {
        return { error: '附件合计体积超过上限（' + MAX_SEND_TOTAL_ATTACHMENT_BYTES + ' 字节）' }
      }
      out.push({ filename, contentType, bytes })
    }
    return { attachments: out }
  }

  /** 解析搜索条件：from/subject/unseen/since 至少其一；类型校验失败关闭（语义校验在 ImapClient 层） */
  private parseSearchCriteria(args: Record<string, unknown>): { criteria?: ImapSearchCriteria; error?: string } {
    const criteria: ImapSearchCriteria = {}
    for (const field of ['from', 'subject', 'since'] as const) {
      const raw = args[field]
      if (typeof raw === 'undefined') continue
      if (typeof raw !== 'string') return { error: 'search_messages ' + field + ' 参数必须是字符串' }
      if (raw.trim() !== '') criteria[field] = raw.trim()
    }
    if (typeof args.unseen !== 'undefined') {
      if (typeof args.unseen !== 'boolean') return { error: 'search_messages unseen 参数必须是布尔值' }
      if (args.unseen) criteria.unseen = true
    }
    if (!criteria.from && !criteria.subject && !criteria.unseen && !criteria.since) {
      return { error: 'search_messages 需要至少一个条件（from / subject / unseen / since）' }
    }
    return { criteria }
  }

  /** 地址校验：可打印无空白、恰一个 @、非空域名（保守形态，发件场景足够；CRLF 天然被排除） */
  private static readonly ADDR_RE = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/

  /** 收件人解析：字符串（中英文逗号/分号分隔）或数组；trim、去重、逐个校验 */
  private parseRecipients(raw: unknown): { addresses?: string[]; error?: string } {
    const list: string[] = Array.isArray(raw)
      ? raw.map((v) => String(v))
      : typeof raw === 'string'
        ? raw.split(/[,，;；]/)
        : []
    const cleaned: string[] = []
    const invalid: string[] = []
    for (const item of list) {
      const addr = item.trim()
      if (!addr) continue
      if (!EmailConnector.ADDR_RE.test(addr)) invalid.push(addr)
      else if (!cleaned.includes(addr)) cleaned.push(addr)
    }
    if (invalid.length > 0) return { error: '收件人地址非法：' + invalid.join(', ') }
    if (cleaned.length === 0) return { error: 'send_message 缺少收件人（to）' }
    return { addresses: cleaned }
  }

  /** send_message（inc-42）：SMTP 纯文本发送。未配置/发件人非法/SMTP 目标不可推导均显式失败；
   *  口令只进连接参数，绝不进日志与错误消息（SmtpClient 内部同纪律） */
  private async sendMessage(intent: ConnectorIntent): Promise<ConnectorResult> {
    const cfg = this.loadConfig()
    if (!cfg) return unavailable(intent.verb)
    const parsed = this.parseRecipients(intent.args.to)
    if (!parsed.addresses) return { ok: false, error: parsed.error }
    const subject = typeof intent.args.subject === 'string' ? intent.args.subject : ''
    const text = typeof intent.args.text === 'string' ? intent.args.text : ''
    // HTML 正文（inc-62）：仅非空字符串才透传 —— 空串退化单 part 的语义在 SmtpMessage 兜底，此处先行归一
    const html = typeof intent.args.html === 'string' && intent.args.html.length > 0 ? intent.args.html : undefined
    const parsedAtt = this.parseSendAttachments(intent.args)
    if (parsedAtt.error) return { ok: false, error: parsedAtt.error }
    const from = cfg.username as string
    if (!EmailConnector.ADDR_RE.test(from)) {
      return { ok: false, error: '邮箱账号不是有效的邮件地址，无法作为发件人（请检查设置中的账号）' }
    }
    const target = smtpTargetOf(cfg)
    if (!target) {
      return { ok: false, error: '无法确定 SMTP 服务器：IMAP 主机不以 imap. 开头且未配置 smtpHost' }
    }
    let session: SmtpSession | null = null
    try {
      session = await this.smtpConnectImpl({
        host: target.host,
        port: target.port,
        username: cfg.username as string,
        password: cfg.password as string,
      })
      const { messageId } = await session.sendMail({ from, to: parsed.addresses, subject, text, html, attachments: parsedAtt.attachments })
      return { ok: true, data: { accepted: parsed.addresses, messageId } }
    } catch (error) {
      this.log.warn('EmailConnector: 邮件发送失败', errorMessage(error))
      return { ok: false, error: '发送邮件失败：' + errorMessage(error) }
    } finally {
      if (session) session.close()
    }
  }
}