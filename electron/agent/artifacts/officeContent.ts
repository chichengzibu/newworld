export interface CsvCell {
  value: string | number
  numberFormat?: string
}

export interface MarkdownTable {
  headers: string[]
  rows: string[][]
}

export type MarkdownBlock =
  | { kind: 'heading'; level: 1 | 2 | 3; text: string }
  | { kind: 'paragraph'; text: string }
  | { kind: 'bullet'; text: string }
  | { kind: 'code'; lang: string; text: string }
  | { kind: 'table'; table: MarkdownTable }
  | { kind: 'image'; alt: string; src: string }

/** CSV row parser supporting quoted commas and escaped quotes without a third-party CSV dependency. */
export function parseCsvRow(line: string): string[] {
  const out: string[] = []
  let current = ''
  let inQuotes = false
  for (let i = 0; i < line.length; i++) {
    const char = line[i]
    if (char === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"'
        i++
      } else {
        inQuotes = !inQuotes
      }
    } else if (char === ',' && !inQuotes) {
      out.push(current)
      current = ''
    } else {
      current += char
    }
  }
  out.push(current)
  return out
}

/**
 * Keep identifiers such as `00123` as text, but store ordinary numbers and
 * percentages as numeric cells so exported workbooks remain calculable.
 */
export function parseCsvCell(raw: string): CsvCell {
  const text = raw.trim()
  if (!text) return { value: '' }

  const percent = /^([+-]?(?:\d+(?:\.\d+)?|\.\d+))%$/.exec(text)
  if (percent) {
    const value = Number(percent[1]) / 100
    if (Number.isFinite(value)) {
      return {
        value,
        numberFormat: percent[1].includes('.') ? '0.0%' : '0%',
      }
    }
  }

  if (
    /^[+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(text) &&
    !/^[+-]?0\d+$/.test(text)
  ) {
    const value = Number(text.replace(/,/g, ''))
    if (Number.isFinite(value)) {
      return {
        value,
        numberFormat: text.includes('.') || /e/i.test(text) ? '0.########' : '0',
      }
    }
  }

  return { value: raw }
}

export function parseCsvRows(content: string): CsvCell[][] {
  // 剥离开头 BOM(Excel/记事本导出常带),避免污染首列表头
  const text = content.replace(/^\uFEFF/, '')
  return splitCsvLines(text)
    .filter(line => line.trim())
    .map(line => parseCsvRow(line).map(parseCsvCell))
}

/**
 * 引号感知的行切分:只在引号外的 \r\n / \n / \r 处断行,引号内的换行属于字段值
 * (RFC 4180 多行字段);"" 转义不切换引号状态。每行仍交给 parseCsvRow 解析,
 * 逐行行为与按行 split 的旧实现完全一致,只修复了行边界检测。
 */
function splitCsvLines(text: string): string[] {
  const lines: string[] = []
  let current = ''
  let inQuotes = false
  for (let i = 0; i < text.length; i++) {
    const char = text[i]
    if (char === '"') {
      if (inQuotes && text[i + 1] === '"') {
        current += '""'
        i++
      } else {
        inQuotes = !inQuotes
        current += char
      }
    } else if ((char === '\n' || char === '\r') && !inQuotes) {
      if (char === '\r' && text[i + 1] === '\n') i++
      lines.push(current)
      current = ''
    } else {
      current += char
    }
  }
  lines.push(current)
  return lines
}

function splitMarkdownRow(line: string): string[] {
  const trimmed = line.trim()
  const inner = trimmed.startsWith('|') ? trimmed.slice(1) : trimmed
  const withoutTrailing = inner.endsWith('|') ? inner.slice(0, -1) : inner
  return withoutTrailing.split('|').map(cell => cell.trim())
}

function isTableDivider(line: string): boolean {
  const cells = splitMarkdownRow(line)
  return cells.length > 0 && cells.every(cell => /^:?-{3,}:?$/.test(cell))
}

function isTableStart(lines: string[], index: number): boolean {
  return (
    lines[index].includes('|') &&
    index + 1 < lines.length &&
    isTableDivider(lines[index + 1])
  )
}

function normalizeTableWidth(headers: string[], rows: string[][]): string[][] {
  const width = Math.max(headers.length, ...rows.map(row => row.length), 1)
  const normalizedHeaders = Array.from({ length: width }, (_, index) => headers[index] ?? '')
  const normalizedRows = rows.map(row =>
    Array.from({ length: width }, (_, index) => row[index] ?? ''),
  )
  return [normalizedHeaders, ...normalizedRows]
}

export function parseMarkdownBlocks(content: string): MarkdownBlock[] {
  const lines = content.split(/\r?\n/)
  const blocks: MarkdownBlock[] = []

  for (let index = 0; index < lines.length; index++) {
    const text = lines[index].trim()
    if (!text) continue

    const fence = matchFenceOpen(lines[index])
    if (fence) {
      // 围栏内行原样保留(不 trim、不跳空行);未闭合时延伸到内容末尾
      const closePattern = fenceClosePattern(fence.char, fence.length)
      const codeLines: string[] = []
      let cursor = index + 1
      let closed = false
      while (cursor < lines.length) {
        if (closePattern.test(lines[cursor])) {
          closed = true
          break
        }
        codeLines.push(lines[cursor])
        cursor++
      }
      blocks.push({ kind: 'code', lang: fence.lang, text: codeLines.join('\n') })
      index = closed ? cursor : lines.length - 1
      continue
    }

    if (isTableStart(lines, index)) {
      const headers = splitMarkdownRow(lines[index])
      const rows: string[][] = []
      index += 2
      while (index < lines.length && lines[index].includes('|') && lines[index].trim()) {
        rows.push(splitMarkdownRow(lines[index]))
        index++
      }
      index--
      const [normalizedHeaders, ...normalizedRows] = normalizeTableWidth(headers, rows)
      blocks.push({
        kind: 'table',
        table: { headers: normalizedHeaders, rows: normalizedRows },
      })
      continue
    }

    const imageMatch = /^!\[([^\]]*)\]\(([^)]+)\)$/.exec(text)
    if (imageMatch) {
      blocks.push({ kind: 'image', alt: imageMatch[1].trim(), src: imageMatch[2].trim() })
      continue
    }

    if (text.startsWith('### ')) {
      blocks.push({ kind: 'heading', level: 3, text: text.slice(4) })
    } else if (text.startsWith('## ')) {
      blocks.push({ kind: 'heading', level: 2, text: text.slice(3) })
    } else if (text.startsWith('# ')) {
      blocks.push({ kind: 'heading', level: 1, text: text.slice(2) })
    } else if (/^[-*]\s+/.test(text)) {
      blocks.push({ kind: 'bullet', text: text.replace(/^[-*]\s+/, '') })
    } else {
      blocks.push({ kind: 'paragraph', text })
    }
  }

  return blocks
}

/** 围栏代码块起始行:0-3 个前导空白 + 3 个以上反引号或波浪线 + 可选 info string。
 *  反引号围栏的 info string 不允许再含反引号(CommonMark),否则视为普通文本。 */
function matchFenceOpen(line: string): { char: string; length: number; lang: string } | null {
  const matched = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line)
  if (!matched) return null
  const fence = matched[1]
  const info = matched[2]
  const char = fence[0]
  if (char === '`' && info.includes('`')) return null
  const trimmedInfo = info.trim()
  return { char, length: fence.length, lang: trimmedInfo ? trimmedInfo.split(/\s+/)[0] : '' }
}

/** 围栏结束行:同字符、不短于起始长度、独占一行(允许前导/尾随空白)。 */
function fenceClosePattern(char: string, length: number): RegExp {
  return new RegExp(`^ {0,3}${char}{${length},}[ \\t]*$`)
}

/** 按空行把内容切成分隔段落(presentation 每页一段),围栏代码块内部的空行不切。
 *  无围栏时与 split(/\n\s*\n/) 语义一致:纯空白行也是分隔符,段落首尾空白去掉。 */
export function splitMarkdownSections(content: string): string[] {
  const lines = content.split(/\r?\n/)
  const sections: string[] = []
  let current: string[] = []
  let openFence: { close: RegExp } | null = null
  const flush = () => {
    const text = current.join('\n').trim()
    if (text) sections.push(text)
    current = []
  }
  for (const line of lines) {
    if (openFence) {
      current.push(line)
      if (openFence.close.test(line)) openFence = null
      continue
    }
    const fence = matchFenceOpen(line)
    if (fence) {
      openFence = { close: fenceClosePattern(fence.char, fence.length) }
      current.push(line)
      continue
    }
    if (!line.trim()) {
      flush()
      continue
    }
    current.push(line)
  }
  flush()
  return sections
}

export interface InlineSpan {
  text: string
  bold?: boolean
  italics?: boolean
  code?: boolean
}

/**
 * 行内 markdown emphasis 解析(Office 成品保真):把加粗/斜体/加粗斜体/行内代码标记拆成带样式
 * 的片段,由渲染器映射为多个 TextRun——此前这些标记会带着星号/反引号原样落进成品。规则取
 * CommonMark 的实用子集:定界符内容不得以空白开头或结尾(避免把乘号误判为斜体);不处理嵌套,
 * 未匹配或不完整的标记原样保留为普通文本;下划线斜体暂不支持,避免误伤 snake_case 标识符。
 */
export function parseInlineEmphasis(text: string): InlineSpan[] {
  const pattern = /\*\*\*(?!\s)([\s\S]+?)(?<!\s)\*\*\*|\*\*(?!\s)([\s\S]+?)(?<!\s)\*\*|\*(?!\s)([^*]+?)(?<!\s)\*|`([^`]+)`/g
  const spans: InlineSpan[] = []
  let lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) spans.push({ text: text.slice(lastIndex, match.index) })
    const [full, boldItalic, bold, italic, code] = match
    if (boldItalic !== undefined) spans.push({ text: boldItalic, bold: true, italics: true })
    else if (bold !== undefined) spans.push({ text: bold, bold: true })
    else if (italic !== undefined) spans.push({ text: italic, italics: true })
    else if (code !== undefined) spans.push({ text: code, code: true })
    lastIndex = match.index + full.length
  }
  if (lastIndex < text.length) spans.push({ text: text.slice(lastIndex) })
  return spans
}

export function numericSeriesFromTable(table: MarkdownTable): Array<{
  name: string
  labels: string[]
  values: number[]
}> {
  const labels = table.rows.map(row => row[0] ?? '')
  const series: Array<{ name: string; labels: string[]; values: number[] }> = []
  for (let column = 1; column < table.headers.length; column++) {
    const values = table.rows.map(row => parseCsvCell(row[column] ?? '').value)
    if (values.length < 2 || values.some(value => typeof value !== 'number')) continue
    series.push({
      name: table.headers[column] || `系列 ${column}`,
      labels,
      values: values as number[],
    })
  }
  return series
}
