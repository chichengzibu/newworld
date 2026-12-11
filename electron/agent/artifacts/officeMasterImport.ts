/**
 * New World - Office 母版导入(OOXML 主题提取 v1)
 *
 * 【要补的短板】模板目录此前只有两套内置主题(professional / minimal)与
 * 用户 JSON 清单,用户无法直接复用在 Word / Excel / PowerPoint 里做好的
 * 品牌模板。本模块读取真实 OOXML 容器(.docx/.dotx/.docm/.dotm、
 * .xlsx/.xltx/.xlsm/.xltm、.pptx/.potx/.ppsx/.pptm/.potm)里的主题部件
 * (theme1.xml),提取配色方案与字体方案,映射为渲染器令牌,让
 * create_artifact 直接套用用户品牌视觉。
 *
 * 【只读不落盘】复用项目已有 jszip:只解析 zip 中央目录并读取单个主题
 * 部件,从不整包解压到磁盘(无 zip-slip 面),不执行容器内任何内容。
 * 预算 fail-closed:单文件 ≤128 MiB、容器条目 ≤8192、主题部件声明的
 * 解压大小 ≤4 MiB,任一超限整包拒绝。
 *
 * 【映射口径】OOXML 主题只有 12 个颜色槽,渲染器 9 个颜色令牌中 7 个
 * 直接映射:primary=accent1、primaryDark=dk2、accent=accent2、
 * highlight=accent3、surface=lt1、surfaceAlt=lt2、text=dk1;其余
 * muted / border 由 text+surface 按固定公式派生(分别线性混合 50% /
 * 25%,见 mix())。字体取 fontScheme 的 major / minor,按 latin → ea →
 * Hans 脚本字体级联,空值与 + 开头的主题占位引用(如 +mn-lt)跳过;
 * 全部不可用则拒绝。
 *
 * 【信任模型】导入出的主题仍是惰性数据(纯 JSON 令牌,无可执行代码);
 * 原始母版文件只按原样存档到 masters/ 供溯源,本模块不解析、不执行它。
 */
import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import JSZip from 'jszip'
import { readZipDeclaredSizes } from '../../core/zipDirectory'

export type OfficeMasterFormat = 'word' | 'spreadsheet' | 'presentation'

export const OFFICE_MASTER_FORMATS: readonly OfficeMasterFormat[] = [
  'word', 'spreadsheet', 'presentation',
]

export const OFFICE_MASTER_FORMAT_LABELS: Record<OfficeMasterFormat, string> = {
  word: 'Word',
  spreadsheet: 'Excel',
  presentation: 'PowerPoint',
}

/** 渲染器令牌(id / label / description 由目录侧补齐,不在这里) */
export interface OfficeThemeTokens {
  fontFamily: string
  titleFontFamily: string
  primary: string
  primaryDark: string
  accent: string
  highlight: string
  surface: string
  surfaceAlt: string
  text: string
  muted: string
  border: string
}

export const MAX_IMPORT_FILE_BYTES = 128 * 1024 * 1024
const MAX_THEME_XML_BYTES = 4 * 1024 * 1024
const MAX_ZIP_ENTRIES = 8192
const MAX_ID_LEN = 64
const MAX_LABEL_LEN = 40
export const MAX_IMPORTED_FROM_LEN = 120
const MAX_FONT_LEN = 80
const COLOR_PATTERN = /^[0-9A-Fa-f]{6}$/
const ID_PATTERN = /^[a-z0-9][a-z0-9.-]*$/

const EXTENSION_TO_FORMAT: Record<string, OfficeMasterFormat> = {
  docx: 'word',
  dotx: 'word',
  docm: 'word',
  dotm: 'word',
  xlsx: 'spreadsheet',
  xltx: 'spreadsheet',
  xlsm: 'spreadsheet',
  xltm: 'spreadsheet',
  pptx: 'presentation',
  potx: 'presentation',
  ppsx: 'presentation',
  pptm: 'presentation',
  potm: 'presentation',
}

const THEME_PART_BY_FORMAT: Record<OfficeMasterFormat, string> = {
  word: 'word/theme/theme1.xml',
  spreadsheet: 'xl/theme/theme1.xml',
  presentation: 'ppt/theme/theme1.xml',
}

/** 映射口径必需的槽位(Office 默认主题都含;缺任何一个即整包拒绝) */
const REQUIRED_COLOR_SLOTS = [
  'dk1', 'dk2', 'lt1', 'lt2', 'accent1', 'accent2', 'accent3',
] as const

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    if (code <= 0x1f || code === 0x7f) return true
  }
  return false
}

function stripControlChars(value: string): string {
  let out = ''
  for (const ch of value) {
    const code = ch.codePointAt(0) ?? 0
    if (code > 0x1f && code !== 0x7f) out += ch
  }
  return out
}

function normalizeColor(value: string): string | null {
  return COLOR_PATTERN.test(value) ? value.toUpperCase() : null
}

/** 逐通道线性混合:t 是 b 的占比(0 → 纯 a,1 → 纯 b) */
function mix(a: string, b: string, t: number): string {
  const channels: string[] = []
  for (let i = 0; i < 3; i++) {
    const av = parseInt(a.slice(i * 2, i * 2 + 2), 16)
    const bv = parseInt(b.slice(i * 2, i * 2 + 2), 16)
    const v = Math.max(0, Math.min(255, Math.round(av * (1 - t) + bv * t)))
    channels.push(v.toString(16).padStart(2, '0').toUpperCase())
  }
  return channels.join('')
}

export function detectOfficeMasterFormat(fileName: string): OfficeMasterFormat | null {
  const ext = path.extname(fileName).slice(1).toLowerCase()
  return EXTENSION_TO_FORMAT[ext] ?? null
}

function readSlotColor(
  clrScheme: string,
  slot: (typeof REQUIRED_COLOR_SLOTS)[number],
): { ok: true; color: string } | { ok: false; error: string } {
  const block = clrScheme.match(new RegExp(`<a:${slot}(?:\\s[^>]*)?>[\\s\\S]*?</a:${slot}>`))
  if (!block) return { ok: false, error: `配色方案缺少槽位 ${slot}` }
  const inner = block[0]
  const srgb = inner.match(/<a:srgbClr\b[^>]*\bval="([^"]*)"/)
  if (srgb) {
    const color = normalizeColor(srgb[1])
    if (color) return { ok: true, color }
    return { ok: false, error: `槽位 ${slot} 颜色值非法: ${srgb[1]}` }
  }
  const sys = inner.match(/<a:sysClr\b[^>]*\blastClr="([^"]*)"/)
  if (sys) {
    const color = normalizeColor(sys[1])
    if (color) return { ok: true, color }
    return { ok: false, error: `槽位 ${slot} 系统色 lastClr 非法: ${sys[1]}` }
  }
  return { ok: false, error: `槽位 ${slot} 没有可解析的颜色(srgbClr val 或 sysClr lastClr)` }
}

function extractTypeface(fontScheme: string, which: 'majorFont' | 'minorFont'): string | null {
  const block = fontScheme.match(new RegExp(`<a:${which}(?:\\s[^>]*)?>[\\s\\S]*?</a:${which}>`))
  if (!block) return null
  const inner = block[0]
  const candidates: Array<string | undefined> = [
    inner.match(/<a:latin\b[^>]*\btypeface="([^"]*)"/)?.[1],
    inner.match(/<a:ea\b[^>]*\btypeface="([^"]*)"/)?.[1],
    // a:font 有 script 先、typeface 先两种属性顺序,都接受
    inner.match(/<a:font\b[^>]*\bscript="Hans"[^>]*\btypeface="([^"]*)"/)?.[1] ??
      inner.match(/<a:font\b[^>]*\btypeface="([^"]*)"[^>]*\bscript="Hans"/)?.[1],
  ]
  for (const candidate of candidates) {
    const value = (candidate ?? '').trim()
    // 空值与 + 开头的主题占位引用(如 +mn-lt)都算不可用
    if (!value || value.startsWith('+')) continue
    return value
  }
  return null
}

/**
 * 纯函数:theme1.xml → 渲染器令牌。fail-closed:任一必需槽位 / 字体
 * 缺失都整包拒绝,不静默用默认值补齐(避免「看起来导入了其实没有」)。
 */
export function parseOfficeThemeXml(
  xml: string,
): { ok: true; tokens: OfficeThemeTokens } | { ok: false; error: string } {
  if (typeof xml !== 'string' || xml.length === 0) return { ok: false, error: '主题部件内容为空' }
  if (xml.length > MAX_THEME_XML_BYTES) {
    return { ok: false, error: `主题部件超过 ${MAX_THEME_XML_BYTES} 字符` }
  }

  const clrScheme = xml.match(/<a:clrScheme\b[^>]*>[\s\S]*?<\/a:clrScheme>/)
  if (!clrScheme) return { ok: false, error: '主题部件没有配色方案(a:clrScheme)' }
  const fontScheme = xml.match(/<a:fontScheme\b[^>]*>[\s\S]*?<\/a:fontScheme>/)
  if (!fontScheme) return { ok: false, error: '主题部件没有字体方案(a:fontScheme)' }

  const slotColors: Record<string, string> = {}
  for (const slot of REQUIRED_COLOR_SLOTS) {
    const result = readSlotColor(clrScheme[0], slot)
    if (!result.ok) return result
    slotColors[slot] = result.color
  }

  const titleFontFamily = extractTypeface(fontScheme[0], 'majorFont')
  if (!titleFontFamily) {
    return { ok: false, error: '主题未声明可用的标题字体(latin / ea / Hans 均为空)' }
  }
  const fontFamily = extractTypeface(fontScheme[0], 'minorFont')
  if (!fontFamily) {
    return { ok: false, error: '主题未声明可用的正文字体(latin / ea / Hans 均为空)' }
  }
  for (const [token, font] of [['titleFontFamily', titleFontFamily], ['fontFamily', fontFamily]] as const) {
    if (font.length > MAX_FONT_LEN) return { ok: false, error: `${token} 超过 ${MAX_FONT_LEN} 字符` }
    if (hasControlChar(font)) return { ok: false, error: `${token} 含控制字符` }
  }

  const text = slotColors.dk1
  const surface = slotColors.lt1
  return {
    ok: true,
    tokens: {
      fontFamily,
      titleFontFamily,
      primary: slotColors.accent1,
      primaryDark: slotColors.dk2,
      accent: slotColors.accent2,
      highlight: slotColors.accent3,
      surface,
      surfaceAlt: slotColors.lt2,
      text,
      muted: mix(text, surface, 0.5),
      border: mix(text, surface, 0.25),
    },
  }
}

/**
 * 读取真实 OOXML 文件并提取主题令牌。只读:不解压到磁盘、不执行内容;
 * 容器 / 部件 / 字体任一不合格都 fail-closed,错误信息如实说明原因。
 */
export async function readOfficeMasterThemeFromFile(
  filePath: string,
): Promise<
  { ok: true; format: OfficeMasterFormat; tokens: OfficeThemeTokens } | { ok: false; error: string }
> {
  const fileName = path.basename(filePath)
  const format = detectOfficeMasterFormat(fileName)
  if (!format) {
    return {
      ok: false,
      error: `不支持的文件类型: ${fileName}(支持 docx/dotx/docm/dotm、xlsx/xltx/xlsm/xltm、pptx/potx/ppsx/pptm/potm)`,
    }
  }

  let stat: Awaited<ReturnType<typeof fs.stat>>
  try {
    stat = await fs.stat(filePath)
  } catch {
    return { ok: false, error: `文件不存在: ${fileName}` }
  }
  if (!stat.isFile()) return { ok: false, error: `不是普通文件: ${fileName}` }
  if (stat.size === 0) return { ok: false, error: '文件为空' }
  if (stat.size > MAX_IMPORT_FILE_BYTES) {
    return { ok: false, error: `文件超过 ${MAX_IMPORT_FILE_BYTES} 字节` }
  }

  let buffer: Buffer
  try {
    buffer = await fs.readFile(filePath)
  } catch (error) {
    return { ok: false, error: `读取失败: ${error instanceof Error ? error.message : String(error)}` }
  }

  let zip: JSZip
  try {
    zip = await JSZip.loadAsync(buffer)
  } catch {
    return { ok: false, error: '不是有效的 OOXML 容器(zip 解析失败)' }
  }

  const names = Object.keys(zip.files)
  if (names.length > MAX_ZIP_ENTRIES) {
    return { ok: false, error: `容器条目超过 ${MAX_ZIP_ENTRIES} 个` }
  }
  if (!zip.file('[Content_Types].xml')) {
    return { ok: false, error: '不是标准 OOXML 容器(缺少 [Content_Types].xml)' }
  }

  const themePart = THEME_PART_BY_FORMAT[format]
  const themeEntry = zip.file(themePart)
  if (!themeEntry) {
    const candidates = names.filter(name => /theme\/theme\d+\.xml$/i.test(name))
    const hint = candidates.length
      ? `;容器内实际找到的主题部件: ${candidates.join(', ')}(文件扩展名可能与内容不符)`
      : ';容器内没有任何主题部件'
    return { ok: false, error: `未找到主题部件 ${themePart}${hint}` }
  }

  // 先按声明的解压大小拦截(解压炸弹防护),解压后再按实际长度复核。
  // 声明大小直接解析 ZIP 中央目录(zipDirectory),不再依赖 JSZip 私有
  // _data 字段;解析确认不了时 declaredSize 为 null,由下方解压后复核兜底。
  const declaredSize = readZipDeclaredSizes(buffer).get(themePart) ?? null
  if (declaredSize !== null && declaredSize > MAX_THEME_XML_BYTES) {
    return {
      ok: false,
      error: `主题部件声明解压大小 ${declaredSize} 字节,超过上限 ${MAX_THEME_XML_BYTES} 字节`,
    }
  }
  let xml: string
  try {
    xml = await themeEntry.async('string')
  } catch {
    return { ok: false, error: '主题部件解压失败(内容可能损坏)' }
  }
  if (xml.length > MAX_THEME_XML_BYTES) {
    return { ok: false, error: `主题部件解压后超过 ${MAX_THEME_XML_BYTES} 字符` }
  }

  const parsed = parseOfficeThemeXml(xml)
  if (!parsed.ok) return parsed
  return { ok: true, format, tokens: parsed.tokens }
}

/**
 * 从母版文件名派生模板 id:小写、非法字符转 -,去首尾 -,截断 64 字符。
 * 派生不出合法 id 的文件名(纯中文 / 纯符号等)确定性回退 master-N
 * (N 从 1 起取第一个未占用值),不随机、不依赖时间;派生出的 id 已被
 * 占用时如实报错,不静默造重复模板。
 */
export function deriveMasterTemplateId(
  fileName: string,
  isTaken: (id: string) => boolean,
  reservedIds: readonly string[],
): { ok: true; id: string } | { ok: false; error: string } {
  const stem = path.basename(fileName).replace(/\.[^.]+$/, '')
  const sanitized = stem
    .toLowerCase()
    .replace(/[^a-z0-9.-]+/g, '-')
    .replace(/^[.-]+/, '')
    .replace(/[.-]+$/, '')
    .slice(0, MAX_ID_LEN)
  const shapeOk =
    sanitized.length > 0 && ID_PATTERN.test(sanitized) && !reservedIds.includes(sanitized)
  if (shapeOk) {
    // id 形状合法但已被占用:如实报错,不静默造重复模板
    if (isTaken(sanitized)) {
      return { ok: false, error: `模板 id 已存在: ${sanitized}(目录中已有同名模板,请改名后重试)` }
    }
    return { ok: true, id: sanitized }
  }
  // 派生不出合法 id 的文件名(纯中文 / 纯符号 / 撞内置保留字)→ 确定性回退
  for (let n = 1; n <= 9999; n++) {
    const fallback = `master-${n}`
    if (!reservedIds.includes(fallback) && !isTaken(fallback)) return { ok: true, id: fallback }
  }
  return { ok: false, error: `无法从文件名派生唯一模板 id: ${fileName}` }
}

/** 展示名:保留原词干(含中文),去控制字符,截断 40 字符 */
export function deriveMasterLabel(fileName: string): string {
  const stem = path.basename(fileName).replace(/\.[^.]+$/, '').trim()
  const cleaned = stripControlChars(stem).trim()
  if (!cleaned) return '导入母版'
  return cleaned.length > MAX_LABEL_LEN ? cleaned.slice(0, MAX_LABEL_LEN) : cleaned
}

/** 溯源用原始文件名:basename,去控制字符,截断 120 字符 */
export function sanitizeImportedFrom(fileName: string): string {
  const cleaned = stripControlChars(path.basename(fileName)).trim()
  return cleaned.length > MAX_IMPORTED_FROM_LEN ? cleaned.slice(0, MAX_IMPORTED_FROM_LEN) : cleaned
}