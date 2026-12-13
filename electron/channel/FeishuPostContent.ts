/**
 * New World - electron/channel/FeishuPostContent(inc-320)
 * ═══════════════════════════════════════════════════════════════
 * 飞书 post 富文本入站映射 —— openclaw extensions/feishu/src/post.ts 融合等价(纯函数无 IO)。
 *
 * 【对标取证(归档 .tmp-build-logs/inc320-openclaw-feishu-post.ts, 9653B 活体实取)】
 *  - parsePostContent/renderPostContent: post content JSON(title + content 段落数组) → 文本;
 *    元素渲染 text/a/at/img/media/emotion/md/lark_md/br/hr/code/code_block, style 行内样式
 *    (bold/italic/underline/lineThrough), markdown 特殊字符转义, 代码围栏自适应反引号长度;
 *    locale 载荷解析(i18n: parsed.post → 嵌套值逐一探测); 解析失败/无段落 → 回落字面量。
 *
 * 【与 openclaw 的偏离(如实声明)】
 *  - attachments 面不移植: img/media 仅渲染占位符(Openclaw renderMediaPlaceholders 缺省 true 等价),
 *    image_key/file_key 不收集 —— 本项目 v1 无媒体管道, 收集键是死数据;
 *  - mentionedOpenIds 不收集(消费面 = 出站 at 渲染, 挂账 backlog);
 *  - CommandSource at 区间保护不移植(与 inc-318 同偏离声明);
 *  - 回落字面量取 openclaw 原文 '[Rich text message]'(对标可比性优先)。
 */

/** 解析失败/空段落回落字面量(openclaw FALLBACK_POST_TEXT 等价) */
export const FEISHU_POST_FALLBACK_TEXT = '[Rich text message]'

/** markdown 特殊字符(openclaw MARKDOWN_SPECIAL_CHARS 等价) */
const MARKDOWN_SPECIAL_CHARS_RE = /([\\`*_{}[\]()#+\-!|>~])/g

function toStringOrEmpty(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function escapeMarkdownText(text: string): string {
  return text.replace(MARKDOWN_SPECIAL_CHARS_RE, '\\$1')
}

function normalizeTag(value: unknown): string {
  return typeof value === 'string' ? value.trim().toLowerCase() : ''
}

/** 行内样式包裹(openclaw applyInlineStyles 等价: bold/italic/underline/lineThrough) */
function applyInlineStyles(text: string, style: unknown): string {
  const content = text.trim()
  if (!content || !Array.isArray(style)) return text
  let rendered = content
  if (style.some((x) => x === 'bold')) rendered = '**' + rendered + '**'
  if (style.some((x) => x === 'italic')) rendered = '*' + rendered + '*'
  if (style.some((x) => x === 'underline')) rendered = '<u>' + rendered + '</u>'
  if (style.some((x) => x === 'lineThrough')) rendered = '~~' + rendered + '~~'
  return text.replace(content, () => rendered)
}

/** 行内代码围栏自适应(openclaw wrapInlineCode 等价) */
function wrapInlineCode(text: string): string {
  const maxRun = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length))
  const fence = '`'.repeat(maxRun + 1)
  const needsPadding = text.startsWith('`') || text.endsWith('`')
  const body = needsPadding ? ' ' + text + ' ' : text
  return fence + body + fence
}

/** 链接渲染(openclaw renderLinkElement 等价: text 缺位回落 href; href 特殊字符转义) */
function renderLinkElement(element: Record<string, unknown>): string {
  const href = toStringOrEmpty(element.href).trim()
  const rawText = toStringOrEmpty(element.text)
  const text = rawText || href
  if (!text) return ''
  if (!href) return escapeMarkdownText(text)
  const escapedHref = href.replace(/[\\()<>\s]/gu, (c) => (c === '(' || c === ')' ? '\\' + c : encodeURIComponent(c)))
  return '[' + escapeMarkdownText(text) + '](' + escapedHref + ')'
}

/** @提及渲染(openclaw renderMentionElement 等价: user_name → user_id → open_id 优先序) */
function renderMentionElement(element: Record<string, unknown>): string {
  const mention = toStringOrEmpty(element.user_name) || toStringOrEmpty(element.user_id) || toStringOrEmpty(element.open_id)
  if (!mention) return ''
  return '@' + escapeMarkdownText(mention)
}

/** 代码块渲染(openclaw code_block/pre 等价: 语言白名单 + 围栏长度自适应 + CRLF 归一) */
function renderCodeBlockElement(element: Record<string, unknown>): string {
  const language = (toStringOrEmpty(element.language) || toStringOrEmpty(element.lang)).trim().replace(/[^A-Za-z0-9_+#.-]/g, '')
  const code = (toStringOrEmpty(element.text) || toStringOrEmpty(element.content)).replace(/\r\n/g, '\n')
  const trailingNewline = code.endsWith('\n') ? '' : '\n'
  let fenceLength = 3
  for (const run of code.match(/`+/g) ?? []) fenceLength = Math.max(fenceLength, run.length + 1)
  const fence = '`'.repeat(fenceLength)
  return fence + language + '\n' + code + trailingNewline + fence
}

/** 单元素渲染(openclaw renderElement 等价; img/media → 占位符, attachments 不收集) */
function renderPostElement(element: unknown): string {
  if (!isPlainObject(element)) return escapeMarkdownText(toStringOrEmpty(element))
  const tag = normalizeTag(element.tag)
  switch (tag) {
    case 'text':
      return applyInlineStyles(escapeMarkdownText(toStringOrEmpty(element.text)), element.style)
    case 'a':
      return applyInlineStyles(renderLinkElement(element), element.style)
    case 'at':
      return applyInlineStyles(renderMentionElement(element), element.style)
    case 'img':
      return '![image]'
    case 'media':
      return '[media]'
    case 'emotion':
      return escapeMarkdownText(toStringOrEmpty(element.emoji) || toStringOrEmpty(element.text) || toStringOrEmpty(element.emoji_type))
    case 'md':
    case 'lark_md':
      return toStringOrEmpty(element.text) || toStringOrEmpty(element.content)
    case 'br':
      return '\n'
    case 'hr':
      return '\n\n---\n\n'
    case 'code': {
      const code = toStringOrEmpty(element.text) || toStringOrEmpty(element.content)
      return code ? wrapInlineCode(code) : ''
    }
    case 'code_block':
    case 'pre':
      return renderCodeBlockElement(element)
    default:
      return escapeMarkdownText(toStringOrEmpty(element.text))
  }
}

interface FeishuPostPayload {
  title: string
  content: unknown[]
}

function toPostPayload(candidate: unknown): FeishuPostPayload | null {
  if (!isPlainObject(candidate) || !Array.isArray(candidate.content)) return null
  return { title: toStringOrEmpty(candidate.title), content: candidate.content }
}

/** locale 载荷解析(openclaw resolveLocalePayload 等价: 直接形态 → post 字段 → 嵌套值逐一探测) */
function resolveLocalePayload(candidate: unknown): FeishuPostPayload | null {
  const direct = toPostPayload(candidate)
  if (direct) return direct
  if (!isPlainObject(candidate)) return null
  for (const value of Object.values(candidate)) {
    const localePayload = toPostPayload(value)
    if (localePayload) return localePayload
  }
  return null
}

export interface FeishuPostParseResult {
  /** 渲染文本(title + 段落; 解析失败/空 → 回落字面量) */
  text: string
}

/**
 * post content JSON → 入站文本(openclaw parsePostContent 融合等价):
 * JSON 解析失败/无有效载荷/空渲染 → FEISHU_POST_FALLBACK_TEXT(不编造, openclaw 同);
 * 内部渲染异常同样回落字面量(openclaw renderPostContent 外层 try/catch 等价 —— 永不抛)。
 * title 与正文以空行相接, 段落以换行相接(openclaw join 纪律等价)。
 */
export function parseFeishuPostContent(content: string): FeishuPostParseResult {
  let parsed: unknown
  try {
    parsed = JSON.parse(content)
  } catch {
    return { text: FEISHU_POST_FALLBACK_TEXT }
  }
  // openclaw renderPostContent 外层 try/catch 等价: 任何内部异常 → 回落字面量(永不抛)
  try {
    const payload =
      toPostPayload(parsed) ??
      (isPlainObject(parsed) ? (resolveLocalePayload(parsed.post) ?? resolveLocalePayload(parsed)) : null)
    if (!payload) return { text: FEISHU_POST_FALLBACK_TEXT }
    const paragraphs: string[] = []
    for (const paragraph of payload.content) {
      if (!Array.isArray(paragraph)) continue
      paragraphs.push(paragraph.map((el) => renderPostElement(el)).join(''))
    }
    const title = escapeMarkdownText(payload.title.trim())
    const body = paragraphs.join('\n').trim()
    const merged = [title, body].filter((x) => x.length > 0).join('\n\n')
    return { text: merged || FEISHU_POST_FALLBACK_TEXT }
  } catch {
    return { text: FEISHU_POST_FALLBACK_TEXT }
  }
}
