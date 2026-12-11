/**
 * New World - Connector / smtp/SmtpMessage（inc-42）
 *
 * 发件消息构建（RFC 5322 头 + RFC 2047 编码），纯函数，零第三方依赖。
 *
 * 【设计】
 *   · 正文一律 base64 传输编码（7-bit 安全、中文友好），行宽 75 字符；
 *   · 非 ASCII 头值（主题）走 RFC 2047 B 编码词 =?UTF-8?B?...?=，纯 ASCII 原样；
 *   · 任何头字段都先做 CR/LF 清洗 —— 头部注入防护（主题/收件人里的
 *     换行不能变成新头字段）；
 *   · 正文经 base64 后字母表不含「.」，行首 . 的 dot-stuffing
 *     （RFC 5321 4.5.2）不可达，无需额外处理；
 *   · 消息整体纯 ASCII（头已编码/清洗 + base64 正文），因此可以安全的
 *     字符串写入 socket（utf8 与 latin1 字节一致）。
 *
 * 【inc-59 发送侧附件】带附件时升级为 multipart/mixed：正文 part + N 个附件 part，
 *   boundary 用 randomUUID 派生（base64 字母表不含 -_= 之外的冲突字符，天然不碰撞）；
 *   附件文件名 ASCII 走 filename="..."、非 ASCII 走 RFC 2231 filename*=UTF-8''（与 ImapMessage
 *   解码侧对称），并清洗 CR/LF 与路径分隔符；附件体 base64 折行同正文。
 *   无附件时消息形态与 inc-42 逐字节一致（单 part，回归不变）。
 *
 * 【inc-62 HTML 正文】input.html 非空时正文升级为 multipart/alternative[text/plain, text/html]
 *   （独立 randomUUID boundary，与外层不碰撞）；与附件组合时该 alternative 块嵌套进
 *   multipart/mixed 的首 part。HTML 原样 base64 传输 —— 不净化（净化会破坏合法标记），
 *   base64 已杜绝 MIME 结构注入，收件侧渲染/XSS 防护属阅读端职责。
 *   无 html 时「无附件单 part」「有附件 multipart/mixed」两种形态与既往逐字节一致。
 *
 * 【纪律】与 ImapMessage 相同：纯函数、确定性、无 IO、失败显式。
 */

import { randomUUID } from 'node:crypto'

/** 头字段清洗：CR/LF 一律去除（防头部注入），不替换为空格以免拼接出伪字段 */
function sanitizeHeaderField(raw: string): string {
  return raw.replace(/[\r\n]+/g, '')
}

/**
 * 头值编码：清洗后纯可打印 ASCII → 原样；
 * 含非 ASCII → RFC 2047 B 编码词 =?UTF-8?B?<base64>?=
 */
export function encodeHeaderValue(raw: string): string {
  const clean = sanitizeHeaderField(raw)
  if (!/[^\x20-\x7E]/.test(clean)) return clean
  return '=?UTF-8?B?' + Buffer.from(clean, 'utf8').toString('base64') + '?='
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

/** RFC 5322 日期：'Wed, 09 Dec 2026 10:30:45 +0800'（带本地时区偏移） */
export function formatRfc5322Date(d: Date): string {
  const offsetMin = -d.getTimezoneOffset()
  const sign = offsetMin >= 0 ? '+' : '-'
  const abs = Math.abs(offsetMin)
  return (
    WEEKDAYS[d.getDay()] + ', ' + pad2(d.getDate()) + ' ' + MONTHS[d.getMonth()] + ' ' +
    d.getFullYear() + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds()) +
    ' ' + sign + pad2(Math.floor(abs / 60)) + pad2(abs % 60)
  )
}

/** 附件输入（inc-59）：文件名/类型/原始字节；数量与体积纪律由连接器层把关，本层只做组装 */
export interface SmtpAttachmentInput {
  filename: string
  contentType: string
  bytes: Buffer
}

export interface SmtpMessageInput {
  from: string
  to: string[]
  subject: string
  text: string
  /** HTML 正文（inc-62，可选）；非空时正文升级为 multipart/alternative（与附件组合时嵌套） */
  html?: string
  /** 附件列表（inc-59，可选）；非空时消息升级为 multipart/mixed */
  attachments?: SmtpAttachmentInput[]
  /** 测试注入确定性日期；缺省当前时间 */
  date?: Date
  /** 测试注入确定性 Message-ID；缺省 <randomUUID@newworld> */
  messageId?: string
}

export interface SmtpMessage {
  /** 完整消息文本（纯 ASCII，CRLF 行尾） */
  text: string
  /** 同一消息的字节形式（latin1，与 text 字节一致） */
  bytes: Buffer
  messageId: string
}

/** base64 按 75 字符折行（RFC 5322 行长限制）；末行不留尾随空行 */
function wrapBase64(b64: string): string {
  let wrapped = b64.replace(/(.{75})/g, '$1\r\n')
  if (wrapped.endsWith('\r\n')) wrapped = wrapped.slice(0, -2)
  return wrapped
}

/** RFC 2231 ext-gr：attr-char 白名单之外的字节一律百分号编码（UTF-8 字节级） */
function encodeRfc2231Attr(raw: string): string {
  let out = ''
  for (const b of Buffer.from(raw, 'utf8')) {
    const c = String.fromCharCode(b)
    out += /[A-Za-z0-9!#/** 构建完整发件消息（头 + base64 正文，CRLF 行尾，不含 DATA 终止符） */+\-.^_`|~]/.test(c) ? c : '%' + b.toString(16).toUpperCase().padStart(2, '0')
  }
  return out
}

/**
 * Content-Disposition 附件文件名：纯可打印 ASCII（不含引号）走 filename="..."；
 * 其余（中文/特殊字符）走 RFC 2231 filename*=UTF-8''...（与 ImapMessage 解码侧对称）。
 * 文件名先清洗 CR/LF 与路径分隔符 —— 头部注入与目录成分在组装层兜底。
 */
function attachmentDisposition(filename: string): string {
  const clean = filename.replace(/[\r\n"/\\]+/g, '_') || 'attachment'
  if (!/[^\x20-\x7E]/.test(clean) && !clean.includes('"')) {
    return 'Content-Disposition: attachment; filename="' + clean + '"'
  }
  return "Content-Disposition: attachment; filename*=UTF-8''" + encodeRfc2231Attr(clean)
}

/** multipart/alternative 块（inc-62）：text/plain 在前、text/html 在后（RFC 2046 —— 客户端择一渲染，
 *  优先富文本）；各 part 正文 base64 折行，收尾关闭边界无尾随 CRLF（DATA 终止符不变量）。 */
function alternativeBody(text: string, html: string, boundary: string): string {
  return (
    '--' + boundary + '\r\n' +
      'Content-Type: text/plain; charset=UTF-8\r\n' +
      'Content-Transfer-Encoding: base64\r\n\r\n' +
      wrapBase64(Buffer.from(text, 'utf8').toString('base64')) + '\r\n' +
    '--' + boundary + '\r\n' +
      'Content-Type: text/html; charset=UTF-8\r\n' +
      'Content-Transfer-Encoding: base64\r\n\r\n' +
      wrapBase64(Buffer.from(html, 'utf8').toString('base64')) + '\r\n' +
    '--' + boundary + '--'
  )
}

/** multipart 内的附件 part（inc-59）：Content-Type/Disposition/编码头 + base64 折行附件字节 */
function attachmentPart(boundary: string, att: SmtpAttachmentInput): string {
  return (
    '--' + boundary + '\r\n' +
      'Content-Type: ' + (sanitizeHeaderField(att.contentType) || 'application/octet-stream') + '\r\n' +
      attachmentDisposition(att.filename) + '\r\n' +
      'Content-Transfer-Encoding: base64\r\n\r\n' +
      wrapBase64(att.bytes.toString('base64'))
  )
}

/**
 * 构建完整发件消息（头 + base64 正文，CRLF 行尾，不含 DATA 终止符）。正文形态四例（inc-62）：
 *   · 无 html 无附件 → 单 text/plain part（inc-42 形态，逐字节不变）；
 *   · 有 html 无附件 → 顶层 multipart/alternative[text/plain, text/html]；
 *   · 无 html 有附件 → multipart/mixed[text/plain, ...附件]（inc-59 形态，逐字节不变）；
 *   · 有 html 有附件 → multipart/mixed[multipart/alternative[text,html], ...附件]。
 * 各层 boundary 均 randomUUID 派生，互不碰撞；html 为空串视为未提供（退化单 part）。
 */
export function buildSmtpMessage(input: SmtpMessageInput): SmtpMessage {
  const date = input.date ?? new Date()
  const messageId = input.messageId && input.messageId.trim()
    ? sanitizeHeaderField(input.messageId.trim())
    : '<' + randomUUID() + '@newworld>'
  const baseHeaders = [
    'Date: ' + formatRfc5322Date(date),
    'From: ' + sanitizeHeaderField(input.from),
    'To: ' + sanitizeHeaderField(input.to.join(', ')),
    'Subject: ' + encodeHeaderValue(input.subject),
    'Message-ID: ' + messageId,
    'MIME-Version: 1.0',
  ]
  const attachments = input.attachments ?? []
  const html = input.html && input.html.length > 0 ? input.html : undefined
  const textBody = wrapBase64(Buffer.from(input.text, 'utf8').toString('base64'))

  if (html === undefined && attachments.length === 0) {
    // 单 part（inc-42 形态，逐字节不变）
    const headers = [...baseHeaders, 'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64']
    const text = headers.join('\r\n') + '\r\n\r\n' + textBody
    return { text, bytes: Buffer.from(text, 'latin1'), messageId }
  }

  if (html === undefined) {
    // multipart/mixed[text/plain, ...附件]（inc-59 形态，逐字节不变）
    const boundary = '----=_NewWorld_' + randomUUID()
    const headers = [...baseHeaders, 'Content-Type: multipart/mixed; boundary="' + boundary + '"']
    const parts: string[] = [
      '--' + boundary + '\r\n' +
        'Content-Type: text/plain; charset=UTF-8\r\n' +
        'Content-Transfer-Encoding: base64\r\n\r\n' + textBody,
    ]
    for (const att of attachments) parts.push(attachmentPart(boundary, att))
    parts.push('--' + boundary + '--')
    const text = headers.join('\r\n') + '\r\n\r\n' + parts.join('\r\n')
    return { text, bytes: Buffer.from(text, 'latin1'), messageId }
  }

  // 有 html：正文是 multipart/alternative[text, html]（独立 boundary，与外层不碰撞）
  const altBoundary = '----=_NewWorld_' + randomUUID()
  if (attachments.length === 0) {
    // 顶层 multipart/alternative
    const headers = [...baseHeaders, 'Content-Type: multipart/alternative; boundary="' + altBoundary + '"']
    const text = headers.join('\r\n') + '\r\n\r\n' + alternativeBody(input.text, html, altBoundary)
    return { text, bytes: Buffer.from(text, 'latin1'), messageId }
  }

  // multipart/mixed[multipart/alternative[text,html], ...附件]
  const mixedBoundary = '----=_NewWorld_' + randomUUID()
  const headers = [...baseHeaders, 'Content-Type: multipart/mixed; boundary="' + mixedBoundary + '"']
  const parts: string[] = [
    '--' + mixedBoundary + '\r\n' +
      'Content-Type: multipart/alternative; boundary="' + altBoundary + '"\r\n\r\n' +
      alternativeBody(input.text, html, altBoundary),
  ]
  for (const att of attachments) parts.push(attachmentPart(mixedBoundary, att))
  parts.push('--' + mixedBoundary + '--')
  const text = headers.join('\r\n') + '\r\n\r\n' + parts.join('\r\n')
  return { text, bytes: Buffer.from(text, 'latin1'), messageId }
}