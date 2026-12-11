/**
 * New World - Connector / imap/ImapMessage（inc-39）
 *
 * 邮件消息纯函数解析层（零 I/O、零依赖，可确定性单测）：
 *   · RFC 2047 编码字解码（=?charset?B|Q?...?=，含跨字空白删除与 GBK 系字符集）
 *   · quoted-printable / base64 正文解码（字节级，保持字符集转换前的字节保真）
 *   · MIME 解析：头 unfold、multipart 递归拆分（boundary）、text/plain 优先选择、附件收集（inc-54）
 *   · HTML 回退（inc-64）：text/plain 缺失或纯空白且有 text/html 部件时，经 convertHtmlToText
 *     转成可读纯文本并以 convertedFromHtml 如实标注（有损转换不冒充原文）
 *   · HTML 透出（inc-66）：存在 text/html 部件时原始 HTML 经解码与封顶后以 html 字段透出
 *     （供展示层消毒渲染；agent 工具路径不消费该字段，正文仍走纯文本）
 *   · RFC 5322 日期归一（失败保留原文）
 *
 * 【v1 边界（如实）】
 *   · 正文优先 text/plain；HTML-only 消息自 inc-64 起经 convertHtmlToText 转为纯文本并标注
 *     convertedFromHtml（脚本/样式与远程资源去除，不加载任何远程内容）
 *   · 缺 charset 参数时按 UTF-8 解码（确定性口径，不做启发式猜测）
 *   · 体积/层级超限失败关闭（不静默截断到无感知）
 *   · 附件（inc-54）：收集附件元数据（文件名/类型/大小）；文本类附件（text/* 非 html、
 *     白名单扩展名）附解码内容（超 5 万字符截断）；二进制附件只列元数据不伪造内容；
 *     HTML 部件回退（inc-64）与附件可并存，正文与附件列表同时如实返回
 *   · 附件下载（inc-58）：extractAttachment 按索引提取解码后原始字节（与附件收集同一
 *     遍历序）；索引越界/解码失败/空内容显式抛错，绝不伪造字节；落盘在工具层（本层纯函数）
 *
 * 【与 IcsFeed 同一纪律】纯函数 + 显式抛错；socket/网络在 ImapClient，不进本文件。
 */

/** 单条消息原始体积上限（4MB）——超过即拒绝，不静默截断 */
export const MAX_MESSAGE_BYTES = 4 * 1024 * 1024
/** 选中正文的字符上限（20 万字符），超过则带标记截断（如实告知） */
export const MAX_TEXT_CHARS = 200_000
/** MIME 嵌套深度与部件数上限（防炸弹/防失控） */
export const MAX_MIME_DEPTH = 16
export const MAX_MIME_PARTS = 128
/** 单个文本类附件的内容字符上限（inc-54），超过则带标记截断（如实告知） */
export const MAX_ATTACHMENT_TEXT_CHARS = 50_000
/** HTML 正文字符上限（inc-66，与 MAX_TEXT_CHARS 同界），超过则带标记截断（如实告知） */
export const MAX_HTML_CHARS = 200_000

import { convertHtmlToText } from './HtmlToText'

export interface EmailMessageView {
  subject: string
  from: string
  to: string
  date: string
  text: string
  /** 附件列表（inc-54）；无附件时缺省（不占用空数组） */
  attachments?: EmailAttachmentView[]
  /** 正文由 text/html 部件转换而来（inc-64）；有损转换的如实标注，仅在转换发生时出现 */
  convertedFromHtml?: boolean
  /** 原始 HTML 正文（inc-66）：存在 text/html 部件时透出（与 plain 选择无关）；展示层渲染前必须消毒 */
  html?: string
  /** html 因超过上限被截断（inc-66） */
  htmlTruncated?: boolean
}

/** 附件视图：read_message 暴露的附件元数据；文本类附件附解码内容（大小受限） */
export interface EmailAttachmentView {
  /** 文件名（RFC 2231/2047 已解码；无法解析时为空串，展示层兜底） */
  filename: string
  /** MIME 类型（缺省 application/octet-stream） */
  contentType: string
  /** 解码后字节数（尽力而为；解码失败回退原始字节数） */
  size: number
  /** 文本类附件的解码内容（非文本附件无此字段） */
  text?: string
  /** text 是否因超过上限被截断 */
  textTruncated?: boolean
}

// ========== 字符集 ==========

const CHARSET_ALIASES: Record<string, string> = {
  'utf-8': 'utf-8', utf8: 'utf-8', 'unicode-1-1-utf-8': 'utf-8',
  'gbk': 'gb18030', gb2312: 'gb18030', 'gb_2312-80': 'gb18030', 'gb18030': 'gb18030', 'x-gbk': 'gb18030',
  big5: 'big5', 'big5-hkscs': 'big5', 'csbig5': 'big5',
  'iso-8859-1': 'iso-8859-1', latin1: 'iso-8859-1', 'iso_8859-1': 'iso-8859-1',
  'windows-1252': 'windows-1252', cp1252: 'windows-1252',
}

/** 字符集标签归一；未知标签回退 utf-8（确定性，不抛错——头部/正文尽力可读） */
export function normalizeCharset(charset: string | undefined): string {
  if (!charset) return 'utf-8'
  const key = charset.trim().toLowerCase()
  return CHARSET_ALIASES[key] ?? 'utf-8'
}

/** 按字符集解码字节；目标字符集不被运行时支持时回退 utf-8（fatal:false 永不抛） */
export function decodeBytes(buf: Buffer, charset: string | undefined): string {
  const label = normalizeCharset(charset)
  try {
    return new TextDecoder(label, { fatal: false }).decode(buf)
  } catch {
    return new TextDecoder('utf-8', { fatal: false }).decode(buf)
  }
}

// ========== RFC 2047 编码字 ==========

const ENCODED_WORD_RE = /=\?([^?]+)\?([bBqQ])\?([^?]*)\?=/g

/**
 * 解码字符串中的 RFC 2047 编码字。
 * 规则：两个编码字之间的纯空白按规范删除；其余空白保留；
 * 畸形编码字（未知编码/坏 base64）原样保留，不抛错。
 */
export function decodeRfc2047Words(input: string): string {
  if (!input || input.indexOf('=?') < 0) return input
  let out = ''
  let lastIndex = 0
  let prevWasWord = false
  ENCODED_WORD_RE.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = ENCODED_WORD_RE.exec(input)) !== null) {
    const gap = input.slice(lastIndex, m.index)
    if (prevWasWord && gap.trim() === '' && gap.length > 0) {
      // 两个编码字之间的空白 —— 删除（RFC 2047 §6.2）
      out = out.trimEnd()
    } else {
      out += gap
    }
    const decoded = decodeEncodedWord(m[1], m[2], m[3])
    out += decoded ?? m[0]
    prevWasWord = true
    lastIndex = m.index + m[0].length
  }
  out += input.slice(lastIndex)
  return out
}

function decodeEncodedWord(charset: string, encoding: string, payload: string): string | null {
  const enc = encoding.toLowerCase()
  if (enc === 'b') {
    const compact = payload.replace(/\s+/g, '')
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(compact) || compact.length === 0) return null
    try {
      const buf = Buffer.from(compact, 'base64')
      if (buf.length === 0) return null
      return decodeBytes(buf, charset)
    } catch {
      return null
    }
  }
  if (enc === 'q') {
    const bytes: number[] = []
    for (let i = 0; i < payload.length; i++) {
      const ch = payload[i]
      if (ch === '_') {
        bytes.push(0x20)
      } else if (ch === '=' && i + 3 <= payload.length) {
        const hex = payload.slice(i + 1, i + 3)
        if (/^[0-9a-fA-F]{2}$/.test(hex)) {
          bytes.push(parseInt(hex, 16))
          i += 2
        } else {
          bytes.push(...Buffer.from(ch, 'latin1'))
        }
      } else {
        bytes.push(...Buffer.from(ch, 'latin1'))
      }
    }
    return decodeBytes(Buffer.from(bytes), charset)
  }
  return null
}

// ========== quoted-printable / base64（字节级） ==========

/** quoted-printable 解码（RFC 2045）：=XX 十六进制、行尾软换行删除；畸形 =XY 原样保留 */
export function decodeQuotedPrintableBytes(buf: Buffer): Buffer {
  const out: number[] = []
  let i = 0
  while (i < buf.length) {
    const ch = buf[i]
    if (ch === 0x3d) { // '='
      const next = buf[i + 1]
      const next2 = buf[i + 2]
      if (next === 0x0d && next2 === 0x0a) { i += 3; continue } // CRLF 软换行（= \r \n 共 3 字节）
      if (next === 0x0a) { i += 2; continue } // LF 软换行（= \n 共 2 字节）
      if (next !== undefined && next2 !== undefined && isHex(next) && isHex(next2)) {
        out.push(parseInt(buf.slice(i + 1, i + 3).toString('latin1'), 16))
        i += 3
        continue
      }
      out.push(ch)
      i += 1
      continue
    }
    out.push(ch)
    i += 1
  }
  return Buffer.from(out)
}

function isHex(b: number): boolean {
  return (b >= 0x30 && b <= 0x39) || (b >= 0x61 && b <= 0x66) || (b >= 0x41 && b <= 0x46)
}

/** base64 解码（容忍换行/空白）；非法字符或超体积抛错（失败关闭） */
export function decodeBase64Bytes(buf: Buffer, maxBytes: number = MAX_MESSAGE_BYTES): Buffer {
  const compact = buf.toString('latin1').replace(/[\r\n \t]/g, '')
  if (compact.length === 0) return Buffer.alloc(0)
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(compact)) {
    throw new Error('base64 正文含非法字符')
  }
  const estimated = Math.floor((compact.length * 3) / 4)
  if (estimated > maxBytes) {
    throw new Error('解码后正文超过体积上限 ' + maxBytes + ' 字节')
  }
  return Buffer.from(compact, 'base64')
}

// ========== MIME 解析 ==========

export interface ParsedMessage {
  headers: Map<string, string>
  /** 原始部件体（含本部件的传输编码，未解码） */
  body: Buffer
  contentType: string
  charset: string | undefined
  transferEncoding: string
  /** multipart 时非空：递归解析出的部件 */
  parts: ParsedMessage[]
}

function splitTopLevel(raw: Buffer): { headerBuf: Buffer; bodyBuf: Buffer } {
  // 头/体以首个空行分隔；兼容 CRLF 与 LF
  const crlfs = raw.indexOf('\r\n\r\n', 0, 'latin1')
  const lfs = raw.indexOf('\n\n', 0, 'latin1')
  if (crlfs >= 0 && (lfs < 0 || crlfs <= lfs)) {
    return { headerBuf: raw.subarray(0, crlfs), bodyBuf: raw.subarray(crlfs + 4) }
  }
  if (lfs >= 0) {
    return { headerBuf: raw.subarray(0, lfs), bodyBuf: raw.subarray(lfs + 2) }
  }
  return { headerBuf: raw, bodyBuf: Buffer.alloc(0) }
}

/** 头 unfold（RFC 5322 §2.2.3）：续行（空白开头）并入上一行，折叠空白归一为单空格 */
export function unfoldHeaderBlock(headerText: string): string {
  return headerText.replace(/\r?\n[ \t]+/g, ' ')
}

function parseHeaderMap(headerText: string): Map<string, string> {
  const map = new Map<string, string>()
  const unfolded = unfoldHeaderBlock(headerText)
  for (const line of unfolded.split(/\r?\n/)) {
    if (!line.trim()) continue
    const idx = line.indexOf(':')
    if (idx <= 0) continue
    const name = line.slice(0, idx).trim().toLowerCase()
    const value = line.slice(idx + 1).trim()
    if (!map.has(name)) map.set(name, value)
  }
  return map
}

function parseContentType(raw: string | undefined): { value: string; params: Record<string, string> } {
  if (!raw) return { value: 'text/plain', params: {} }
  const segments = raw.split(';').map((s) => s.trim())
  const value = (segments[0] || '').toLowerCase()
  const params: Record<string, string> = {}
  for (const p of segments.slice(1)) {
    const eq = p.indexOf('=')
    if (eq <= 0) continue
    const key = p.slice(0, eq).trim().toLowerCase()
    let val = p.slice(eq + 1).trim()
    if (val.startsWith('"') && val.endsWith('"') && val.length >= 2) val = val.slice(1, -1)
    params[key] = val
  }
  return { value: value || 'text/plain', params }
}

/** 解析一条 MIME 消息（递归 multipart）；体积/层级/部件超限抛错（失败关闭） */
export function parseMimeMessage(raw: Buffer, depth = 0, partCount = { n: 0 }): ParsedMessage {
  if (raw.length > MAX_MESSAGE_BYTES) {
    throw new Error('消息超过体积上限 ' + MAX_MESSAGE_BYTES + ' 字节')
  }
  if (depth > MAX_MIME_DEPTH) {
    throw new Error('消息 MIME 嵌套超过上限 ' + MAX_MIME_DEPTH + ' 层')
  }
  partCount.n += 1
  if (partCount.n > MAX_MIME_PARTS) {
    throw new Error('消息 MIME 部件超过上限 ' + MAX_MIME_PARTS + ' 个')
  }
  const { headerBuf, bodyBuf } = splitTopLevel(raw)
  const headers = parseHeaderMap(headerBuf.toString('latin1'))
  const ct = parseContentType(headers.get('content-type'))
  const transferEncoding = (headers.get('content-transfer-encoding') || '7bit').trim().toLowerCase()
  const parsed: ParsedMessage = {
    headers,
    body: bodyBuf,
    contentType: ct.value,
    charset: ct.params['charset'],
    transferEncoding,
    parts: [],
  }
  if (ct.value.startsWith('multipart/')) {
    const boundary = ct.params['boundary']
    if (!boundary) {
      // multipart 缺 boundary —— 如实按单部件处理（不猜）
      return parsed
    }
    parsed.parts = splitMultipart(bodyBuf, boundary, depth, partCount)
  }
  return parsed
}

function splitMultipart(body: Buffer, boundary: string, depth: number, partCount: { n: number }): ParsedMessage[] {
  const delim = Buffer.from('--' + boundary)
  const delimEnd = Buffer.concat([delim, Buffer.from('--')])
  const lines = splitLinesWithEnds(body)
  const parts: ParsedMessage[] = []
  let current: Buffer[] | null = null
  for (const seg of lines) {
    const trimmed = trimLineEnd(seg)
    if (trimmed.equals(delim)) {
      // 部件分隔：收尾上一段，并开始收集下一段
      if (current && current.length > 0) parts.push(parseMimeMessage(Buffer.concat(current), depth + 1, partCount))
      current = []
      continue
    }
    if (trimmed.equals(delimEnd)) {
      // 结束定界符 —— 收尾当前部件，之后不再有部件
      if (current && current.length > 0) parts.push(parseMimeMessage(Buffer.concat(current), depth + 1, partCount))
      current = null
      continue
    }
    if (current) current.push(seg)
    // 首个定界符之前的 preamble 丢弃
  }
  // 没有结束定界符 —— 也收录最后一段（宽容，但不伪造）
  if (current && current.length > 0) parts.push(parseMimeMessage(Buffer.concat(current), depth + 1, partCount))
  return parts
}

function splitLinesWithEnds(buf: Buffer): Buffer[] {
  const segs: Buffer[] = []
  let start = 0
  for (let i = 0; i < buf.length; i++) {
    if (buf[i] === 0x0a) {
      segs.push(buf.subarray(start, i + 1))
      start = i + 1
    }
  }
  if (start < buf.length) segs.push(buf.subarray(start))
  return segs
}

function trimLineEnd(seg: Buffer): Buffer {
  let end = seg.length
  while (end > 0 && (seg[end - 1] === 0x0d || seg[end - 1] === 0x0a)) end -= 1
  return seg.subarray(0, end)
}

/**
 * 从 MIME 树中递归选择 text/plain 部件体（原始体，未做传输编码解码）。
 * multipart/alternative 优先第一个 text/plain；找不到返回 null。
 */
export function selectTextPlainBody(msg: ParsedMessage): Buffer | null {
  if (msg.contentType.startsWith('text/plain')) {
    return msg.body
  }
  for (const p of msg.parts) {
    const found = selectTextPlainBody(p)
    if (found) return found
  }
  return null
}

/** 消息树中是否存在 text/html 部件 */
export function hasHtmlPart(msg: ParsedMessage): boolean {
  if (msg.contentType.startsWith('text/html')) return true
  return msg.parts.some(hasHtmlPart)
}

/** 按传输编码解码部件体为字节（base64 / quoted-printable / 直解） */
export function decodePartBytes(body: Buffer, transferEncoding: string): Buffer {
  const te = transferEncoding
  if (te === 'base64') return decodeBase64Bytes(body)
  if (te === 'quoted-printable') return decodeQuotedPrintableBytes(body)
  return body
}

// ========== 日期 ==========

/** RFC 5322 日期归一为 ISO 串；解析失败保留原文（如实，不伪造时间） */
export function normalizeEmailDate(raw: string | undefined): string {
  if (!raw) return ''
  const trimmed = raw.trim()
  if (!trimmed) return ''
  const t = Date.parse(trimmed)
  if (Number.isNaN(t)) return trimmed
  return new Date(t).toISOString()
}

// ========== 顶层组装 ==========

function decodeHeaderValue(value: string | undefined, charset: string | undefined): string {
  if (!value) return ''
  // 编码词优先：标准 RFC 2047 词本身是纯 ASCII，ASCII 快速路径会漏掉它
  if (value.indexOf('=?') >= 0) return decodeRfc2047Words(value)
  // eslint-disable-next-line no-control-regex -- \x00-\x7f 是标准 ASCII 区间判定，非匹配控制字符
  if (/^[\x00-\x7f]*$/.test(value)) return value
  // 明文非 ASCII（不合规服务器未编码）：头按 latin1 解码保字节，用消息字符集重解码
  return decodeBytes(Buffer.from(value, 'latin1'), charset)
}

/**
 * 从原始消息字节组装 D3/Agent 消费的消息视图。
 * 失败关闭：超体积、超层级显式抛错；正文按 text/plain 优先、HTML 回退（inc-64）如实组装。
 */
export function buildEmailMessage(raw: Buffer): EmailMessageView {
  const msg = parseMimeMessage(raw)
  const charset = msg.charset
  const subject = decodeHeaderValue(msg.headers.get('subject'), charset)
  const from = decodeHeaderValue(msg.headers.get('from'), charset)
  const to = decodeHeaderValue(msg.headers.get('to'), charset)
  const date = normalizeEmailDate(msg.headers.get('date'))
  const attachments = collectAttachments(msg)

  const plain = selectTextPlainBody(msg)
  const htmlPart = findHtmlPart(msg)

  // 正文选择（inc-64）：text/plain 优先；plain 部件缺失或纯空白且有 HTML 部件时，
  // 转换 HTML 并以 convertedFromHtml 如实标注。两者皆无 → 空正文 + 附件列表（不伪造内容）。
  let text = ''
  let convertedFromHtml = false
  if (plain) {
    // 选中部件的传输编码以「包含它的最近 multipart 父级」为准——
    // selectTextPlainBody 只回体字节，这里重新定位部件以拿到其 transferEncoding
    const part = findTextPlainPart(msg)
    const partCharset = part && part.charset ? part.charset : charset
    const decoded = decodeBytes(decodePartBytes(plain, part ? part.transferEncoding : msg.transferEncoding), partCharset)
    text = decoded.replace(/\r\n/g, '\n')
    if (text.trim() === '' && htmlPart) {
      convertedFromHtml = true
      text = htmlPartToText(htmlPart, charset)
    }
  } else if (htmlPart) {
    convertedFromHtml = true
    text = htmlPartToText(htmlPart, charset)
  }

  if (text.length > MAX_TEXT_CHARS) {
    text = text.slice(0, MAX_TEXT_CHARS) + '\n…[正文超过 ' + MAX_TEXT_CHARS + ' 字符，已截断]'
  }
  const view: EmailMessageView = { subject, from, to, date, text }
  if (convertedFromHtml) view.convertedFromHtml = true
  // inc-66: 原始 HTML 正文透出（与正文选择独立）—— 展示层决定是否渲染富文本。
  // 本层只解码与封顶，不执行、不加载远程资源；展示层必须经 EMAIL_SANITIZE_CONFIG 消毒后才可 v-html。
  if (htmlPart) {
    let html = decodeBytes(
      decodePartBytes(htmlPart.body, htmlPart.transferEncoding),
      htmlPart.charset ? htmlPart.charset : charset,
    )
    html = html.replace(/\r\n/g, '\n')
    if (html.length > MAX_HTML_CHARS) {
      html = html.slice(0, MAX_HTML_CHARS) + '\n…[HTML 超过 ' + MAX_HTML_CHARS + ' 字符，已截断]'
      view.htmlTruncated = true
    }
    view.html = html
  }
  return withAttachments(view, attachments)
}

/** 定位 MIME 树中第一个 text/plain 部件（与 selectTextPlainBody 同遍历序） */
function findTextPlainPart(msg: ParsedMessage): ParsedMessage | null {
  if (msg.contentType.startsWith('text/plain')) return msg
  for (const p of msg.parts) {
    const found = findTextPlainPart(p)
    if (found) return found
  }
  return null
}

/** 定位 MIME 树中第一个 text/html 部件（inc-64；与 selectTextPlainBody 同遍历序） */
function findHtmlPart(msg: ParsedMessage): ParsedMessage | null {
  if (msg.contentType.startsWith('text/html')) return msg
  for (const p of msg.parts) {
    const found = findHtmlPart(p)
    if (found) return found
  }
  return null
}

/** HTML 部件按部件字符集（缺省回退消息字符集）解码后转纯文本（inc-64） */
/** fallbackCharset 与 decodeBytes 同口径接受 string | undefined（缺省按 UTF-8 解码，inc-66 冒烟门禁暴露的类型修正） */
function htmlPartToText(part: ParsedMessage, fallbackCharset: string | undefined): string {
  const partCharset = part.charset ? part.charset : fallbackCharset
  return convertHtmlToText(decodeBytes(decodePartBytes(part.body, part.transferEncoding), partCharset))
}

// ========== 附件解析（inc-54） ==========

/** 视图组装：有附件才挂 attachments 字段（无附件不占用空数组，保持既有形状） */
function withAttachments(view: EmailMessageView, attachments: EmailAttachmentView[]): EmailMessageView {
  return attachments.length > 0 ? { ...view, attachments } : view
}

/** 视为文本的扩展名（小写比较；text/* 之外的白名单，避免把二进制当文本解） */
const TEXT_EXTENSIONS = ['.txt', '.csv', '.tsv', '.md', '.json', '.log', '.xml', '.yaml', '.yml', '.ini', '.conf']

/** 解析 Content-Disposition：disposition（小写）+ filename + filename*（RFC 2231 原始值） */
function parseContentDisposition(raw: string | undefined): { disposition: string; filename: string; filenameStar: string } {
  if (!raw) return { disposition: '', filename: '', filenameStar: '' }
  const segments = raw.split(';').map((s) => s.trim())
  const disposition = (segments[0] || '').toLowerCase()
  let filename = ''
  let filenameStar = ''
  for (const p of segments.slice(1)) {
    const eq = p.indexOf('=')
    if (eq <= 0) continue
    const key = p.slice(0, eq).trim().toLowerCase()
    let val = p.slice(eq + 1).trim()
    if (val.startsWith('"') && val.endsWith('"') && val.length >= 2) val = val.slice(1, -1)
    if (key === 'filename') filename = val
    else if (key === 'filename*') filenameStar = val
  }
  return { disposition, filename, filenameStar }
}

/** RFC 2231 filename*（charset'lang/pct-encoded）解码；解析失败回退原样（不抛错） */
function decodeRfc2231Filename(raw: string): string {
  const m = /^([^']*)'([^']*)'(.*)$/.exec(raw)
  const payload = m ? m[3] : raw
  try {
    return decodeURIComponent(payload)
  } catch {
    return payload
  }
}

/** 附件文件名：filename*（2231）→ filename（2047/明文按字符集）→ Content-Type name → 空串 */
function resolveAttachmentFilename(part: ParsedMessage): string {
  const charset = part.charset
  const cd = parseContentDisposition(part.headers.get('content-disposition'))
  if (cd.filenameStar) {
    const decoded = decodeRfc2231Filename(cd.filenameStar)
    if (decoded) return decoded
  }
  if (cd.filename) {
    const decoded = decodeHeaderValue(cd.filename, charset)
    if (decoded) return decoded
  }
  const name = parseContentType(part.headers.get('content-type')).params['name']
  if (name) {
    const decoded = decodeHeaderValue(name, charset)
    if (decoded) return decoded
  }
  return ''
}

/** 附件判定：Content-Disposition attachment，或能解析出文件名（CD filename/filename* 或 CT name） */
function isAttachmentPart(part: ParsedMessage): boolean {
  const cd = parseContentDisposition(part.headers.get('content-disposition'))
  if (cd.disposition.includes('attachment')) return true
  return resolveAttachmentFilename(part) !== ''
}

/** 文本类附件判定：text/*（不含 text/html）或白名单扩展名 */
function isTextAttachment(contentType: string, filename: string): boolean {
  if (contentType.startsWith('text/html')) return false
  if (contentType.startsWith('text/')) return true
  const lower = filename.toLowerCase()
  return TEXT_EXTENSIONS.some((ext) => lower.endsWith(ext))
}

/**
 * 收集附件（inc-54）：遍历部件树。
 * multipart/alternative（正文变体）与 multipart/related（内联资源）子树不计附件 ——
 * 它们是正文的一部分，不是「附件」；其余带文件名/attachment 处置的部件才计入。
 */
export function collectAttachments(msg: ParsedMessage): EmailAttachmentView[] {
  return collectAttachmentParts(msg).map(toAttachmentView)
}

/** 附件部件收集（inc-58 起与 extractAttachment 共用同一遍历序，索引口径一致） */
function collectAttachmentParts(msg: ParsedMessage): ParsedMessage[] {
  const out: ParsedMessage[] = []
  walkForAttachmentParts(msg, false, out)
  return out
}

function walkForAttachmentParts(part: ParsedMessage, inBodyContainer: boolean, out: ParsedMessage[]): void {
  for (const child of part.parts) {
    if (child.contentType.startsWith('multipart/')) {
      // 任何 multipart 子树都下钻；alternative/related 标记为正文容器（其叶子不计附件）
      const isBodyContainer = child.contentType.startsWith('multipart/alternative') || child.contentType.startsWith('multipart/related')
      walkForAttachmentParts(child, inBodyContainer || isBodyContainer, out)
      continue
    }
    if (inBodyContainer) continue
    if (!isAttachmentPart(child)) continue
    out.push(child)
  }
}

/** 单附件视图：文件名/类型/大小尽力解析；文本类附解码内容；解码失败如实回退不伪造 */
function toAttachmentView(part: ParsedMessage): EmailAttachmentView {
  const filename = resolveAttachmentFilename(part)
  const contentType = part.contentType || 'application/octet-stream'
  const view: EmailAttachmentView = { filename, contentType, size: part.body.length }
  try {
    const bytes = decodePartBytes(part.body, part.transferEncoding)
    view.size = bytes.length
    if (isTextAttachment(contentType, filename)) {
      const normalized = decodeBytes(bytes, part.charset).replace(/\r\n/g, '\n')
      if (normalized.length > MAX_ATTACHMENT_TEXT_CHARS) {
        view.text = normalized.slice(0, MAX_ATTACHMENT_TEXT_CHARS)
        view.textTruncated = true
      } else {
        view.text = normalized
      }
    }
  } catch {
    // 解码失败（坏 base64/超体积）：保留原始字节数、不附内容，绝不伪造
  }
  return view
}

/** 附件字节视图（inc-58 下载落盘 v1）：bytes 是解码后原始字节，仅在进程内流转（不进 JSON/IPC/日志） */
export interface EmailAttachmentBytes {
  filename: string
  contentType: string
  bytes: Buffer
}

/**
 * 按索引提取附件字节（inc-58 下载落盘 v1）。遍历序与 collectAttachments 完全一致
 * （共用 collectAttachmentParts），index 是 read_message 附件清单的 0 基下标。
 * 失败关闭：索引越界/解码失败/空内容显式抛错，绝不伪造字节；体积受消息上限
 * （parseMimeMessage 4MB）与 MIME 深度/部件上限约束。
 */
export function extractAttachment(raw: Buffer, index: number): EmailAttachmentBytes {
  if (!Number.isInteger(index) || index < 0) {
    throw new Error('附件索引必须是非负整数')
  }
  const msg = parseMimeMessage(raw)
  const parts = collectAttachmentParts(msg)
  if (index >= parts.length) {
    throw new Error('附件索引越界：该消息共 ' + parts.length + ' 个附件（索引从 0 起）')
  }
  const part = parts[index]
  const filename = resolveAttachmentFilename(part)
  const contentType = part.contentType || 'application/octet-stream'
  let bytes: Buffer
  try {
    bytes = decodePartBytes(part.body, part.transferEncoding)
  } catch {
    throw new Error('附件解码失败（坏 base64/超体积），无法下载')
  }
  if (bytes.length === 0) {
    throw new Error('附件内容为空，无法下载')
  }
  return { filename, contentType, bytes }
}
