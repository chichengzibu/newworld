/**
 * New World - HTML → 纯文本转换器（inc-64，邮件 text/html 部件读取侧）
 *
 * 【定位】read_message 此前对 HTML-only 消息显式抛错（不做假转换）。
 * 本转换器把 HTML 落成可读纯文本，让「读邮件」对富格式商务邮件不再失败；
 * 转换是有损的，因此视图层用 convertedFromHtml 如实标注，绝不冒充原文。
 *
 * 【安全纪律】
 *   · 纯字符串处理：不加载任何远程资源（img 只取 alt，永不发请求）
 *   · script/style/noscript/template/svg/iframe/object/embed/head 连同内容整体丢弃
 *   · 注释、doctype、处理指令（含<!--[if mso]>条件注释）整体丢弃
 *   · a 标签只保留 http/https/mailto 绝对链接；javascript: 等危险协议与相对路径
 *     （无 base URL 语境）一律不输出
 *   · 控制字符（\n \t 之外）剥离；实体解码只认白名单命名实体 + 合法数字实体，
 *     非法实体原样保留（与浏览器容错一致）
 *   · 容错解析：畸形/未闭合标签不抛错，按浏览器风格尽力落文本
 *
 * 【有损边界（如实）】表格压成行文本、ol 编号保留但嵌套样式丢失、
 * CSS 版式/媒体查询/远程字体全部不参与；这些是「读内容」场景的可接受损失。
 */

/** 连同内容整体丢弃的标签（小写比较） */
const SKIP_CONTENT_TAGS = new Set([
  'script', 'style', 'noscript', 'template', 'svg', 'iframe', 'object', 'embed', 'head',
])

/** 块级标签：开/闭处产生换行分隔 */
const BLOCK_TAGS = new Set([
  'p', 'div', 'section', 'article', 'header', 'footer', 'main', 'aside', 'nav',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'ul', 'ol', 'li',
  'table', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th',
  'blockquote', 'pre', 'dl', 'dt', 'dd',
  'figure', 'figcaption', 'fieldset', 'legend', 'details', 'summary', 'address', 'center',
])

/** 命名实体白名单：常见 + 中文邮件高频符号；不在表内且非数字实体 → 原样保留 */
const NAMED_ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0',
  copy: '\u00a9', reg: '\u00ae', trade: '\u2122', deg: '\u00b0', middot: '\u00b7',
  bull: '\u2022', hellip: '\u2026', mdash: '\u2014', ndash: '\u2013',
  lsquo: '\u2018', rsquo: '\u2019', ldquo: '\u201c', rdquo: '\u201d',
  laquo: '\u00ab', raquo: '\u00bb', times: '\u00d7', divide: '\u00f7',
  eacute: '\u00e9', egrave: '\u00e8', agrave: '\u00e0', ccedil: '\u00e7',
}

/** 解析结果：标签名 + 属性表（键小写）+ 自闭合标志 */
interface ParsedTag {
  name: string
  attrs: Map<string, string>
  selfClosing: boolean
  /** 标签（含属性）在源串中的结束位置（'>' 之后） */
  end: number
}

/** 属性值去引号 + 基础实体解码（href/src 等属性里的实体） */
function decodeAttrValue(raw: string): string {
  let v = raw.trim()
  if (v.length >= 2 && ((v[0] === '"' && v.endsWith('"')) || (v[0] === "'" && v.endsWith("'")))) {
    v = v.slice(1, -1)
  }
  return decodeEntities(v)
}

/** 扫描标签真正的结束 '>'：引号内的 '>' 不算（HTML 规范语义） */
function findTagEnd(html: string, at: number): number {
  let i = at
  let quote = ''
  while (i < html.length) {
    const ch = html[i]
    if (quote) {
      if (ch === quote) quote = ''
    } else if (ch === '"' || ch === "'") {
      quote = ch
    } else if (ch === '>') {
      return i
    }
    i += 1
  }
  return -1
}

/** 从 html[at] 起解析一个标签；解析失败（无 '>'）返回 null，调用方按单字符 '<' 处理 */
function parseTag(html: string, at: number): ParsedTag | null {
  const close = findTagEnd(html, at)
  if (close < 0) return null
  let inner = html.slice(at, close)
  let selfClosing = false
  if (inner.endsWith('/')) {
    selfClosing = true
    inner = inner.slice(0, -1)
  }
  // 标签名：第一个字母序列（允许 <b>、<h1> 等）；无名字（如纯 '<'）按无效处理
  const nameMatch = /^([a-zA-Z][a-zA-Z0-9]*)/.exec(inner)
  if (!nameMatch) return null
  const name = nameMatch[1].toLowerCase()
  const rest = inner.slice(nameMatch[0].length)
  const attrs = new Map<string, string>()
  // 属性扫描：name(=value)?，value 可带引号（引号内允许 '>'）
  let i = 0
  while (i < rest.length) {
    while (i < rest.length && /\s/.test(rest[i])) i += 1
    if (i >= rest.length) break
    const nameStart = i
    while (i < rest.length && !/[\s=]/.test(rest[i])) i += 1
    const attrName = rest.slice(nameStart, i).toLowerCase()
    while (i < rest.length && /\s/.test(rest[i])) i += 1
    if (rest[i] !== '=') {
      if (attrName) attrs.set(attrName, '')
      continue
    }
    i += 1 // '='
    while (i < rest.length && /\s/.test(rest[i])) i += 1
    let value: string
    if (rest[i] === '"' || rest[i] === "'") {
      const quote = rest[i]
      const vStart = ++i
      while (i < rest.length && rest[i] !== quote) i += 1
      value = rest.slice(vStart, i)
      i += 1 // 闭引号（缺失时自然到结尾）
    } else {
      const vStart = i
      while (i < rest.length && !/\s/.test(rest[i])) i += 1
      value = rest.slice(vStart, i)
    }
    if (attrName) attrs.set(attrName, decodeAttrValue(value))
  }
  return { name, attrs, selfClosing, end: close + 1 }
}

/** 实体解码：白名单命名实体 + 十进制/十六进制数字实体；非法实体原样保留 */
export function decodeEntities(s: string): string {
  if (s.indexOf('&') < 0) return s
  return s.replace(/&(#\d+|#[xX][0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);/g, (whole, body: string) => {
    if (body[0] === '#') {
      const isHex = body[1] === 'x' || body[1] === 'X'
      const code = parseInt(isHex ? body.slice(2) : body.slice(1), isHex ? 16 : 10)
      // 合法码点才解码（排除 0 与平面外代理区），否则原样保留
      if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) {
        return whole
      }
      try {
        return String.fromCodePoint(code)
      } catch {
        return whole
      }
    }
    const named = NAMED_ENTITIES[body.toLowerCase()]
    return named !== undefined ? named : whole
  })
}

/** 链接协议白名单：只输出绝对 http/https/mailto；其余（javascript:/data:/相对路径）不输出 */
function safeLinkHref(raw: string | undefined): string {
  if (!raw) return ''
  const href = raw.trim()
  if (/^https?:\/\//i.test(href) || /^mailto:/i.test(href)) return href
  return ''
}

/** 文本运行内：剥离控制字符（保留 \n \t）、nbsp 归一空格、连续空白折叠为单空格 */
function normalizeTextRun(s: string): string {
  let out = ''
  for (const ch of s) {
    const code = ch.codePointAt(0) as number
    if (code === 0x0a || code === 0x09) {
      out += ch
    } else if (code === 0x0d || (code < 0x20 && code !== 0x0a)) {
      // 控制字符丢弃（\r 归一交给调用方的 \r\n → \n）
    } else if (code === 0xa0) {
      out += ' '
    } else {
      out += ch
    }
  }
  return out.replace(/[ \t]+/g, ' ')
}

/**
 * HTML → 纯文本。容错、零依赖、线性时间；不抛错（畸形输入尽力落文本）。
 * 输出已做空白收口：行尾无空格、连续空行最多一个、首尾无空白。
 */
export function convertHtmlToText(html: string): string {
  const src = html.replace(/\r\n?/g, '\n')
  const out: string[] = []
  let lastChar = ''

  const push = (s: string): void => {
    if (!s) return
    out.push(s)
    lastChar = s[s.length - 1]
  }
  /** 块级分隔：前一个非空字符不是换行时补一个 */
  const blockBreak = (): void => {
    if (out.length > 0 && lastChar !== '\n') push('\n')
  }

  let skipTag: string | null = null
  let preDepth = 0
  /** 列表栈：'ul' | 'ol'，ol 带计数器 */
  const listStack: Array<{ kind: 'ul' | 'ol'; count: number }> = []
  let cellCol = 0
  let pendingLink = ''

  let i = 0
  while (i < src.length) {
    const lt = src.indexOf('<', i)
    if (lt < 0) {
      if (!skipTag) {
        const text = normalizeTextRun(decodeEntities(src.slice(i)))
        if (preDepth > 0) push(src.slice(i))
        else push(text)
      }
      break
    }
    if (lt > i && !skipTag) {
      const rawText = src.slice(i, lt)
      const text = normalizeTextRun(decodeEntities(rawText))
      if (preDepth > 0) push(rawText)
      else if (text.trim() === '') {
        // 纯空白运行：块级分隔后不落地（避免空行），内联之间保留为单空格
        if (lastChar !== '\n' && lastChar !== '') push(' ')
      } else {
        // 行首空格不落地（块分隔后）；行中空格源内已有，不额外补（避免 'a < b' 变双空格）
        push(lastChar === '\n' || lastChar === '' ? text.replace(/^ /, '') : text)
      }
    }
    if (lt < 0) break

    // ---- 标记分派 ----
    if (src.startsWith('<!--', lt)) {
      const end = src.indexOf('-->', lt + 4)
      i = end < 0 ? src.length : end + 3
      continue
    }
    if (src.startsWith('<!', lt) || src.startsWith('<?', lt)) {
      // doctype / CDATA / 处理指令：跳到 '>'（自闭合场景极少）
      const end = src.indexOf('>', lt)
      i = end < 0 ? src.length : end + 1
      continue
    }
    if (src.startsWith('</', lt)) {
      const parsed = parseTag(src, lt + 2)
      if (!parsed) {
        i = lt + 1
        continue
      }
      i = parsed.end
      if (skipTag) {
        if (parsed.name === skipTag) skipTag = null
        continue
      }
      if (parsed.name === 'pre' && preDepth > 0) preDepth -= 1
      if (parsed.name === 'a' && pendingLink) {
        push(' (' + pendingLink + ')')
        pendingLink = ''
      }
      if (parsed.name === 'td' || parsed.name === 'th') continue
      if (parsed.name === 'tr') {
        cellCol = 0
        blockBreak()
        continue
      }
      if (parsed.name === 'li') {
        blockBreak()
        continue
      }
      if (parsed.name === 'ul' || parsed.name === 'ol') {
        listStack.pop()
        blockBreak()
        continue
      }
      if (BLOCK_TAGS.has(parsed.name)) blockBreak()
      continue
    }

    const parsed = parseTag(src, lt + 1)
    if (!parsed) {
      // 无 '>' 的残尾：按字面文本处理，避免死循环
      if (!skipTag) push('<')
      i = lt + 1
      continue
    }
    i = parsed.end
    const { name } = parsed

    if (skipTag) continue // 跳过区内的任何开标签都不改变状态（同名嵌套按首个闭标签收口）

    if (SKIP_CONTENT_TAGS.has(name)) {
      // 跳过区不产生块分隔：脚本/样式在浏览器里不可见，不应凭空多出空行
      skipTag = name
      continue
    }

    switch (name) {
      case 'br':
        push('\n')
        continue
      case 'hr':
        blockBreak()
        push('---')
        blockBreak()
        continue
      case 'img': {
        const alt = (parsed.attrs.get('alt') || '').trim()
        push(alt ? '[图片: ' + alt + ']' : '[图片]')
        continue
      }
      case 'a': {
        const href = safeLinkHref(parsed.attrs.get('href'))
        if (href) pendingLink = href
        continue
      }
      case 'pre':
        preDepth += 1
        blockBreak()
        continue
      case 'td':
      case 'th': {
        if (cellCol > 0) push(' | ')
        cellCol += 1
        continue
      }
      case 'li': {
        const top = listStack[listStack.length - 1]
        blockBreak()
        if (top && top.kind === 'ol') {
          top.count += 1
          push(top.count + '. ')
        } else {
          push('• ')
        }
        continue
      }
      case 'ul':
      case 'ol': {
        blockBreak()
        listStack.push({ kind: name, count: 0 })
        continue
      }
      default:
        if (BLOCK_TAGS.has(name)) {
          blockBreak()
          if (name === 'tr') cellCol = 0
        }
        continue
    }
  }

  // ---- 收口：行尾空格、连续空行、首尾空白 ----
  const text = out.join('')
  const lines = text.split('\n').map((l) => l.replace(/[ \t]+$/, ''))
  const collapsed: string[] = []
  for (const line of lines) {
    if (line === '' && collapsed.length > 0 && collapsed[collapsed.length - 1] === '') continue
    collapsed.push(line)
  }
  return collapsed.join('\n').trim()
}
