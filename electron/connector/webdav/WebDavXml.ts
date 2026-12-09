/**
 * New World - Connector / webdav / WebDavXml（inc-44）
 *
 * WebDAV PROPFIND multistatus XML 解析（纯函数，零第三方依赖）。
 *
 * 【设计】
 *   · 手写扫描解析（延续 ImapMessage / IcsFeed 先例与 ADR-0004 依赖治理）：
 *     提取 response 段、href 与 propstat 子属性，不引入 XML 库；
 *   · 命名空间宽容：D:href / d:response / 无前缀都识别；
 *   · 失败关闭：缺 multistatus 根、缺 response、response 无 href 一律显式抛错，
 *     绝不返回半真目录 —— 残缺列表比报错更危险（与邮件 MIME 三重上限同哲学）；
 *   · 实体：&amp; &lt; &gt; &quot; &apos; 与数字引用 &#NN; / &#xNN; 全解码；
 *     href 再经 URI 解码（中文文件名的 percent-encoding 很常见）；
 *     非法数字引用与坏 URI 序列保留原文（如实，不猜）。
 *
 * 【纪律】纯函数、确定性、无 IO、失败显式。
 */

/** PROPFIND 响应里的一个条目（目录或文件） */
export interface WebDavEntry {
  /** href（已实体解码 + URI 解码；服务器原值） */
  href: string
  /** 文件名（href 末段；目录通常以 / 结尾，已去除） */
  name: string
  /** 目录（resourcetype 含 collection） */
  isCollection: boolean
  /** 可选显示名（服务器未提供时为 undefined） */
  displayName?: string
  contentType?: string
  /** getcontentlength（数字；缺失/非数字 → undefined） */
  size?: number
  lastModified?: string
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
}

const ENTITY_RE = /&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g

/** XML 实体解码：命名实体 + 十/十六进制数字引用；非法引用保留原文 */
export function decodeXmlEntities(raw: string): string {
  return raw.replace(ENTITY_RE, (m, ent: string) => {
    const named = NAMED_ENTITIES[ent]
    if (named !== undefined) return named
    const body = ent.slice(1) // 去掉 #
    const code = body[0] === 'x' || body[0] === 'X'
      ? parseInt(body.slice(1), 16)
      : parseInt(body, 10)
    if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return m
    try {
      return String.fromCodePoint(code)
    } catch {
      return m
    }
  })
}

/** URI 解码；非法序列（坏 percent-encoding）保留原文，不猜 */
function safeDecodeUri(raw: string): string {
  try {
    return decodeURIComponent(raw)
  } catch {
    return raw
  }
}

/** 取段内第一个 <prefix?>name ... </prefix?name> 的内文（命名空间前缀宽容）；无则 null */
function firstTagInner(segment: string, name: string): string | null {
  const prefix = '(?:[A-Za-z_][\\w.-]*:)?'
  const re = new RegExp(
    '<' + prefix + name + '(?:\\s[^>]*)?>([\\s\\S]*?)</' + prefix + name + '>',
  )
  const m = segment.match(re)
  return m ? m[1] : null
}

const MULTISTATUS_RE = /<(?:[A-Za-z_][\w.-]*:)?multistatus[\s>]/i
const RESPONSE_RE = /<(?:[A-Za-z_][\w.-]*:)?response[\s>][\s\S]*?<\/(?:[A-Za-z_][\w.-]*:)?response>/g
const COLLECTION_RE = /<(?:[A-Za-z_][\w.-]*:)?collection[\s/>]/i

/** href 末段 → 文件名（去尾部斜杠后取最后一段） */
export function entryNameOf(href: string): string {
  const trimmed = href.replace(/\/+$/, '')
  const idx = trimmed.lastIndexOf('/')
  return idx >= 0 ? trimmed.slice(idx + 1) : trimmed
}

/**
 * 解析 PROPFIND multistatus 响应 → 条目数组（含被查询目录自身的条目，
 * 由调用方按需过滤）。畸形响应显式抛错，绝不返回半真结果。
 */
export function parsePropfindResponse(xml: string): WebDavEntry[] {
  if (!MULTISTATUS_RE.test(xml)) {
    throw new Error('WebDAV PROPFIND 响应缺少 multistatus 根元素')
  }
  const responses = xml.match(RESPONSE_RE) ?? []
  if (responses.length === 0) {
    throw new Error('WebDAV PROPFIND 响应缺少 response 条目')
  }
  const entries: WebDavEntry[] = []
  for (const seg of responses) {
    const hrefRaw = firstTagInner(seg, 'href')
    if (hrefRaw === null || !hrefRaw.trim()) {
      throw new Error('WebDAV PROPFIND response 缺少 href')
    }
    const href = safeDecodeUri(decodeXmlEntities(hrefRaw.trim()))
    const resType = firstTagInner(seg, 'resourcetype') ?? ''
    const isCollection = COLLECTION_RE.test(resType)
    const displayNameRaw = firstTagInner(seg, 'displayname')
    const displayName = displayNameRaw !== null && displayNameRaw.trim()
      ? decodeXmlEntities(displayNameRaw.trim())
      : undefined
    const contentTypeRaw = firstTagInner(seg, 'getcontenttype')
    const contentType = contentTypeRaw !== null && contentTypeRaw.trim()
      ? contentTypeRaw.trim()
      : undefined
    const lenRaw = firstTagInner(seg, 'getcontentlength')
    const size = lenRaw !== null && /^\d+$/.test(lenRaw.trim()) ? Number(lenRaw.trim()) : undefined
    const lastModifiedRaw = firstTagInner(seg, 'getlastmodified')
    const lastModified = lastModifiedRaw !== null && lastModifiedRaw.trim()
      ? lastModifiedRaw.trim()
      : undefined
    entries.push({
      href,
      name: entryNameOf(href),
      isCollection,
      ...(displayName !== undefined ? { displayName } : {}),
      ...(contentType !== undefined ? { contentType } : {}),
      ...(size !== undefined ? { size } : {}),
      ...(lastModified !== undefined ? { lastModified } : {}),
    })
  }
  return entries
}