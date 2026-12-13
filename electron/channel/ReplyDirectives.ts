/**
 * New World - Channel / ReplyDirectives (手动回复标签消费面)
 *
 * 融合 openclaw rich-output-protocol 回复指令标签(手动回复标签消费面):
 *   [[reply_to_current]] —— 原生回复当前入站消息;
 *   [[reply_to:<id>]]    —— 显式参照某消息 id(仅在确知 id 时使用)。
 *
 * 标签为投递元数据: 投递前剥离, 永不展示给 IM 用户;
 * 是否生效由通道配置治理(replyToMode off → 显式参照同剥离)。
 *
 * 语义对齐(openclaw inline-reply-tags.ts + directive-tags-batch.ts 等价):
 *   - 仅格式良好的完整标签被消费; 畸形/未闭合标签原样保留;
 *   - 多个显式标签并存 LAST WINS; 显式参照优先于 reply_to_current;
 *   - 代码区域(围栏块/内联代码段)内的标签不消费(原样保留);
 *   - id 消毒: 剥离控制字符与方括号, 256 码元截断, 空 → 无参照;
 *   - 剥离后间隙闭合: 独立标签行退化为空行(保留段落结构, 尾随换行上限两个);
 *     有标签时对消息边界做修剪(前导空行/尾随空白)。
 *
 * 诚实偏离(v1):
 *   - openclaw 以 micromark 全量 CommonMark 解析(codeText/codeFenced/codeIndented)
 *     判定代码区域; 此处为轻量扫描器: 围栏块(``` / ~~~, 未闭合围栏视为代码至文末)
 *     + 等长反引号内联代码段; 缩进代码(4 空格)不判定(backlog)。
 *   - 消息头部不完整标签(openclaw allowLeadingMalformed)v1 不消费, 原样保留。
 */

/** 指令 id 长度上限(openclaw MAX_REPLY_DIRECTIVE_ID_LENGTH 等价) */
const MAX_REPLY_DIRECTIVE_ID_LENGTH = 256
/** id 中不安全的控制字符与方括号(openclaw UNSAFE_REPLY_DIRECTIVE_CHARS_RE 等价) */
const UNSAFE_REPLY_DIRECTIVE_CHARS_RE = /[\p{Cc}[\]]/gu
/** 标签头(openclaw REPLY_HEAD 等价): [[ + 可选空白 + reply_to_current 或 reply_to: */
const REPLY_HEAD_RE = /\[\[\s*(reply_to_current|reply_to\s*:)/y

export interface ReplyDirectiveParseResult {
  /** 标签剥离后的干净文本(仅有标签时做边界修剪; 无标签恒等) */
  text: string
  /** 是否出现 [[reply_to_current]] 标签 */
  replyToCurrent: boolean
  /** 最后一个有效显式 id(多显式标签并存时后者胜; 无则 undefined) */
  replyToExplicitId?: string
  /** 是否消费了任一指令标签 */
  hasReplyTag: boolean
}

interface CodeRegion {
  start: number
  end: number
}

interface ReplyTagMatch {
  end: number
  /** 显式 id(原始值, 未消毒); reply_to_current 为 undefined */
  id?: string
}

function isWhitespaceChar(char: string | undefined): boolean {
  return char !== undefined && /\s/u.test(char)
}

function isBlankChar(char: string | undefined): boolean {
  return char === ' ' || char === '\t'
}

function isLineBreakChar(char: string | undefined): boolean {
  return char === '\n' || char === '\r'
}

function skipWhitespace(text: string, from: number): number {
  let cursor = from
  while (isWhitespaceChar(text[cursor])) {
    cursor += 1
  }
  return cursor
}

/** id 消毒(openclaw sanitizeReplyDirectiveId 等价): trim → 剥离不安全字符 → trim → 256 码元截断 */
function sanitizeReplyDirectiveId(rawReplyToId?: string): string | undefined {
  const trimmed = rawReplyToId?.trim()
  if (!trimmed) {
    return undefined
  }
  const sanitized = trimmed.replace(UNSAFE_REPLY_DIRECTIVE_CHARS_RE, '').trim()
  if (!sanitized) {
    return undefined
  }
  return sanitized.length <= MAX_REPLY_DIRECTIVE_ID_LENGTH
    ? sanitized
    : Array.from(sanitized).slice(0, MAX_REPLY_DIRECTIVE_ID_LENGTH).join('')
}

/** 在 marker 位置解析格式良好的完整标签(openclaw createInlineReplyTagReader complete 路径等价) */
function readReplyTag(text: string, marker: number): ReplyTagMatch | null {
  REPLY_HEAD_RE.lastIndex = marker
  const head = REPLY_HEAD_RE.exec(text)
  if (!head) {
    return null
  }
  const headEnd = REPLY_HEAD_RE.lastIndex
  const explicit = head[1]?.endsWith(':') === true
  const valueStart = skipWhitespace(text, headEnd)

  if (!explicit) {
    // reply_to_current: 跳空白后必须 ]] 闭合
    if (text.startsWith(']]', valueStart)) {
      return { end: valueStart + 2 }
    }
    return null
  }

  // 显式 id: 找 ], 修剪尾随空白, 要求 ]] 且 id 内无换行
  const found = text.indexOf(']', valueStart)
  const closeAt = found < 0 ? text.length : found
  let contentEnd = closeAt
  while (contentEnd > 0 && isWhitespaceChar(text[contentEnd - 1])) {
    contentEnd -= 1
  }
  if (!text.startsWith(']]', closeAt)) {
    return null
  }
  if (valueStart < closeAt) {
    const lineFeed = text.indexOf('\n', valueStart)
    const lineFeedAt = lineFeed < 0 ? text.length : lineFeed
    if (lineFeedAt < contentEnd) {
      return null
    }
    return { end: closeAt + 2, id: text.slice(valueStart, contentEnd) }
  }
  if (valueStart === closeAt) {
    // 空 id: 头与 ] 之间仅允许换行(如 [[reply_to:\n]]); 消费但无参照
    for (let cursor = headEnd; cursor < closeAt; cursor += 1) {
      if (text[cursor] !== '\n') {
        return null
      }
    }
    return { end: closeAt + 2, id: '' }
  }
  return null
}

/**
 * 代码区域扫描(openclaw markdown-code-regions 等价, 轻量 v1):
 * 围栏块(``` / ~~~, 允许至多 3 前导空格, 未闭合围栏视为代码至文末)
 * + 等长反引号内联代码段(CommonMark: 恰好等长才闭合)。
 * 缩进代码不判定(诚实偏离, 见文件头)。
 */
function findCodeRegions(text: string): CodeRegion[] {
  // 快速路径(openclaw fast-path 等价): 无反引号/波浪号 → 无代码区域
  if (!text.includes('`') && !text.includes('~')) {
    return []
  }
  const regions: CodeRegion[] = []
  const len = text.length
  // 第一遍: 围栏块
  let lineStart = 0
  while (lineStart < len) {
    const nl = text.indexOf('\n', lineStart)
    const lineEnd = nl < 0 ? len : nl
    const line = text.slice(lineStart, lineEnd)
    const fence = /^ {0,3}(`{3,}|~{3,})/.exec(line)
    if (!fence) {
      lineStart = lineEnd + 1
      continue
    }
    const fenceMarker = fence[1]
    const fenceChar = fenceMarker[0]
    if (fenceChar === '`' && line.slice(fenceMarker.length).includes('`')) {
      // 反引号围栏 info string 不得含反引号(CommonMark 纪律)
      lineStart = lineEnd + 1
      continue
    }
    const closeRe = new RegExp('^ {0,3}' + fenceChar + '{' + fenceMarker.length + ',}[ \\t]*$')
    let cursor = lineEnd + 1
    let closedEnd = -1
    while (cursor < len) {
      const nextNl = text.indexOf('\n', cursor)
      const nextLineEnd = nextNl < 0 ? len : nextNl
      if (closeRe.test(text.slice(cursor, nextLineEnd))) {
        closedEnd = nextLineEnd
        break
      }
      cursor = nextNl < 0 ? len : nextNl + 1
    }
    if (closedEnd < 0) {
      // 未闭合围栏: 代码区域延伸至文末(CommonMark 纪律)
      regions.push({ start: lineStart, end: len })
      return collectInlineCodeRegions(text, regions)
    }
    regions.push({ start: lineStart, end: closedEnd })
    lineStart = closedEnd + 1
  }
  return collectInlineCodeRegions(text, regions)
}

/** 第二遍: 内联代码段(openclaw codeText 等价, 轻量版): 等长反引号 run 配对, 跳过围栏区域 */
function collectInlineCodeRegions(text: string, regions: CodeRegion[]): CodeRegion[] {
  const len = text.length
  const insideRegion = (pos: number): boolean =>
    regions.some((region) => pos >= region.start && pos < region.end)
  let cursor = 0
  while (cursor < len) {
    if (text[cursor] !== '`' || insideRegion(cursor)) {
      cursor += 1
      continue
    }
    let runLen = 0
    let scan = cursor
    while (scan < len && text[scan] === '`') {
      runLen += 1
      scan += 1
    }
    let closed = false
    let probe = scan
    while (probe < len && !closed) {
      if (text[probe] !== '`' || insideRegion(probe)) {
        probe += 1
        continue
      }
      let probeLen = 0
      while (probe < len && text[probe] === '`') {
        probeLen += 1
        probe += 1
      }
      if (probeLen === runLen) {
        regions.push({ start: cursor, end: probe })
        cursor = probe
        closed = true
      }
    }
    if (!closed) {
      // 无闭合 → 字面反引号, 跳过本 run
      cursor = scan
    }
  }
  return regions
}

/** 间隙闭合(openclaw closeRemovedDirectiveGaps 等价): 标记剥离后闭合空白间隙 */
function closeRemovedDirectiveGaps(text: string, marker: string): string {
  if (!text.includes(marker)) {
    return text
  }
  const contentEnd = text.trimEnd().length
  const out: string[] = []
  let lastContentChar: string | undefined
  const push = (piece: string) => {
    out.push(piece)
    for (let i = piece.length - 1; i >= 0; i -= 1) {
      if (!isBlankChar(piece[i])) {
        lastContentChar = piece[i]
        return
      }
    }
  }
  const trimTrailingBlanks = () => {
    while (out.length > 0) {
      const last = out[out.length - 1] ?? ''
      let end = last.length
      while (end > 0 && isBlankChar(last[end - 1])) {
        end -= 1
      }
      if (end > 0) {
        out[out.length - 1] = last.slice(0, end)
        return
      }
      out.pop()
    }
  }
  const trailingBreaks = () => {
    let breaks = 0
    for (let p = out.length - 1; p >= 0; p -= 1) {
      const piece = out[p] ?? ''
      for (let i = piece.length - 1; i >= 0; i -= 1) {
        if (piece[i] === '\n') {
          breaks += 1
          if (breaks >= 2) {
            return breaks
          }
        } else if (piece[i] !== '\r') {
          return breaks
        }
      }
    }
    return breaks
  }
  let cursor = 0
  for (;;) {
    const markerStart = text.indexOf(marker, cursor)
    if (markerStart < 0) {
      push(text.slice(cursor))
      return out.join('')
    }
    let markerEnd = markerStart + marker.length
    while (text.startsWith(marker, markerEnd)) {
      markerEnd += marker.length
    }
    push(text.slice(cursor, markerStart))
    let next = markerEnd
    while (isBlankChar(text[next])) {
      next += 1
    }
    const atLineStart = lastContentChar === undefined || isLineBreakChar(lastContentChar)
    const atLineEnd = next >= text.length || isLineBreakChar(text[next])
    if (atLineStart && atLineEnd) {
      trimTrailingBlanks()
      let breaks = trailingBreaks()
      while (isLineBreakChar(text[next])) {
        const width = text.startsWith('\r\n', next) ? 2 : 1
        if (breaks < 2) {
          push(text.slice(next, next + width))
          breaks += 1
        }
        next += width
      }
    } else if (atLineStart || next >= contentEnd) {
      next = markerEnd
    } else {
      trimTrailingBlanks()
      if (!atLineEnd) {
        push(' ')
      }
    }
    cursor = next
  }
}

/** 消息边界修剪(openclaw trimDirectiveMessageBoundaries trim 模式等价) */
function trimMessageBoundaries(text: string, regions: CodeRegion[]): string {
  const inCode = (offset: number): boolean =>
    regions.some((region) => region.start <= offset && offset < region.end)
  let start = /^(?:\r?\n)*/u.exec(text)?.[0].length ?? 0
  if (/^[ \t]\S/u.test(text.slice(start, start + 2)) && !inCode(start)) {
    start += 1
  }
  let end = text.length
  const trimmedEnd = text.trimEnd().length
  const codeOwnsTail =
    trimmedEnd < end &&
    regions.some((region) => region.start <= trimmedEnd && region.end === text.length)
  end = codeOwnsTail ? end : Math.max(trimmedEnd, start)
  return text.slice(start, end)
}

/**
 * 解析回复文本中的回复指令标签(openclaw parseInlineDirectives 单文本等价)。
 * 纯函数: 仅消费代码区域外的格式良好完整标签; 畸形/代码内标签原样保留;
 * 未消费任何标签时 text 恒等(不做边界修剪)。
 */
export function parseReplyDirectives(text: string): ReplyDirectiveParseResult {
  if (!text) {
    return { text: '', replyToCurrent: false, hasReplyTag: false }
  }
  if (!text.includes('[[')) {
    // 门槛: 无任何标签标记 → 恒等(openclaw no-[[- 路径等价)
    return { text, replyToCurrent: false, hasReplyTag: false }
  }
  const regions = findCodeRegions(text)
  const isInsideCode = (pos: number): boolean =>
    regions.some((region) => pos >= region.start && pos < region.end)

  let sawCurrent = false
  let lastExplicitId: string | undefined
  let hasReplyTag = false
  const removed: Array<{ start: number; end: number }> = []
  let searchFrom = 0
  while (searchFrom < text.length) {
    const marker = text.indexOf('[[', searchFrom)
    if (marker < 0) {
      break
    }
    const tag = readReplyTag(text, marker)
    searchFrom = tag ? tag.end : marker + 1
    if (!tag || isInsideCode(marker)) {
      continue // 畸形或代码区域内 → 原样保留
    }
    hasReplyTag = true
    if (tag.id === undefined) {
      sawCurrent = true
    } else {
      const id = sanitizeReplyDirectiveId(tag.id)
      if (id) {
        lastExplicitId = id // 多显式标签并存后者胜
      }
    }
    removed.push({ start: marker, end: tag.end })
  }

  if (!hasReplyTag) {
    return { text, replyToCurrent: false, hasReplyTag: false }
  }

  // 剥离: 消费 span 替换为标记(openclaw marker 替换等价)
  let markerChar = '\uE000'
  while (text.includes(markerChar)) {
    markerChar += '\uE000'
  }
  let stripped = ''
  let cursor = 0
  for (const span of removed) {
    stripped += text.slice(cursor, span.start)
    stripped += markerChar
    cursor = span.end
  }
  stripped += text.slice(cursor)

  // 间隙闭合 + 消息边界修剪
  const closed = closeRemovedDirectiveGaps(stripped, markerChar)
  return {
    text: trimMessageBoundaries(closed, regions),
    replyToCurrent: sawCurrent,
    ...(lastExplicitId !== undefined ? { replyToExplicitId: lastExplicitId } : {}),
    hasReplyTag: true,
  }
}
