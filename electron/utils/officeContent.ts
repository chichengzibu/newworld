/**
 * New World — office 附件内容提取(主进程侧,决策队列 #2 D1 缺陷收口后半)
 *
 * 【为什么在主进程】渲染端 CSP 基线(script-src 'self',无 unsafe-eval)由构建回归
 * 防护门禁机器守卫;exceljs/jszip 浏览器构建内联的 setImmediate polyfill 含
 * new Function,进渲染端产物即违反基线(实测构建中断)。主进程无 CSP 约束,且
 * exceljs/jszip/zipDirectory 预算设施本就是主进程既有件(office 产物管线、
 * 备份、母版导入同源),聊天附件复用同一解析面是收敛而非叠加。
 *
 * 【信任模型】渲染端经 IPC 送 base64(项目二进制 over IPC 既有约定,同
 * readClipboardImage),主进程零 fs 访问、零路径面:只解析送来的字节。
 * 防线与 officeMasterImport 同谱:压缩尺寸上限 → ZIP 条目数上限 → 中央目录
 * 声明解压大小预算(readZipDeclaredSizes,不依赖 JSZip 私有字段)→ 解压后
 * 复核 → 提取文本上限;任一不过即失败关闭,错误如实返回。
 *
 * 【提取口径】.xlsx → exceljs(工作表名 + 逐行制表拼接,cell.text 含日期/公式
 * 缓存值格式化);.docx → jszip 读 word/document.xml,正则收集 w:p 段落内
 * w:t/w:tab/w:br(段落不可嵌套,非贪婪配对安全;实体解码),段落换行、
 * 连续空行折叠。失败一律返回 { ok:false, error },由调用方显式警告。
 */
import ExcelJS from 'exceljs'
import JSZip from 'jszip'
import { readZipDeclaredSizes } from '../core/zipDirectory'

/** 本模块受理的 office 扩展名(与渲染端 useChatAttachments 分发口径一致) */
export const OFFICE_CONTENT_EXTENSIONS = new Set(['.xlsx', '.docx'])

/** 压缩输入尺寸上限(渲染端预检 + 主进程复核,双保险) */
export const MAX_OFFICE_CONTENT_BYTES = 20 * 1024 * 1024

/** ZIP 条目数上限(与 officeMasterImport 同口径) */
const MAX_ZIP_ENTRIES = 8192

/** xlsx 解压总量预算(中央目录声明大小求和;exceljs 全量载入内存,从紧) */
const MAX_XLSX_UNCOMPRESSED_TOTAL_BYTES = 50 * 1024 * 1024

/** docx document.xml 单部件解压上限(声明大小已知时预拦;未知时解压后复核) */
const MAX_DOCX_XML_BYTES = 20 * 1024 * 1024

/** 提取文本上限:超限截断带标记(渲染端还有 50,000 字符注入上限二次收敛) */
const MAX_EXTRACTED_CHARS = 2 * 1024 * 1024

export interface OfficeExtractInput {
  /** 文件扩展名(小写含点,如 .xlsx);仅受理 OFFICE_CONTENT_EXTENSIONS */
  ext: string
  /** 文件内容 base64(渲染端 FileReader.readAsDataURL 产物) */
  base64: string
}

export type OfficeExtractResult =
  | { ok: true; text: string }
  | { ok: false; error: string }

/**
 * ZIP 预算核验(纯函数,便于单测):条目数、声明大小可确认性、总量/单部件上限。
 * xlsx 走 exceljs 内部解压、无解压后复核钩子,声明大小不可确认即失败关闭;
 * docx 有解压后复核兜底,未知声明大小降级放行(与 officeMasterImport 同策)。
 */
export function planOfficeArchiveBudget(
  sizes: Map<string, number | null>,
  format: '.xlsx' | '.docx',
): { ok: true } | { ok: false; error: string } {
  if (sizes.size === 0) {
    return { ok: false, error: '不是有效的 zip 容器(中央目录无法解析)' }
  }
  if (sizes.size > MAX_ZIP_ENTRIES) {
    return { ok: false, error: `容器条目超过 ${MAX_ZIP_ENTRIES} 个` }
  }
  if (format === '.xlsx') {
    let total = 0
    for (const [name, size] of sizes) {
      if (size === null) {
        return { ok: false, error: `条目 ${name} 声明解压大小无法确认,拒绝解析` }
      }
      total += size
    }
    if (total > MAX_XLSX_UNCOMPRESSED_TOTAL_BYTES) {
      return {
        ok: false,
        error: `解压总量声明 ${total} 字节,超过上限 ${MAX_XLSX_UNCOMPRESSED_TOTAL_BYTES} 字节`,
      }
    }
    return { ok: true }
  }
  // docx:document.xml 声明大小已知即预拦;未知(null/缺条目)由解压后复核兜底
  const docSize = sizes.get('word/document.xml')
  if (docSize !== null && docSize !== undefined && docSize > MAX_DOCX_XML_BYTES) {
    return {
      ok: false,
      error: `document.xml 声明解压大小 ${docSize} 字节,超过上限 ${MAX_DOCX_XML_BYTES} 字节`,
    }
  }
  return { ok: true }
}

/**
 * 提取 office 附件文本。失败返回 { ok:false, error }(不 throw),
 * 调用方据此显式警告且不进附件列表(延续「不静默丢内容」纪律)。
 */
export async function extractOfficeContent(input: OfficeExtractInput): Promise<OfficeExtractResult> {
  if (!input || typeof input.ext !== 'string' || typeof input.base64 !== 'string') {
    return { ok: false, error: '请求参数无效' }
  }
  const { ext, base64 } = input
  if (!OFFICE_CONTENT_EXTENSIONS.has(ext)) {
    return { ok: false, error: `不支持的 office 格式: ${String(ext)}` }
  }
  if (base64.length === 0) {
    return { ok: false, error: '文件内容为空' }
  }
  // base64 长度先行预检(≈4/3 膨胀):不合法/超限时免去整串解码
  const maxBase64Length = Math.ceil((MAX_OFFICE_CONTENT_BYTES / 3) * 4) + 8
  if (base64.length > maxBase64Length) {
    return { ok: false, error: `文件超过内容解析大小上限(${MAX_OFFICE_CONTENT_BYTES / 1024 / 1024}MB)` }
  }
  let buffer: Buffer
  try {
    buffer = Buffer.from(base64, 'base64')
  } catch {
    return { ok: false, error: 'base64 解码失败' }
  }
  if (buffer.length === 0) {
    return { ok: false, error: '文件内容为空' }
  }
  if (buffer.length > MAX_OFFICE_CONTENT_BYTES) {
    return { ok: false, error: `文件超过内容解析大小上限(${MAX_OFFICE_CONTENT_BYTES / 1024 / 1024}MB)` }
  }

  const format = ext === '.xlsx' ? '.xlsx' : '.docx'
  const budget = planOfficeArchiveBudget(readZipDeclaredSizes(buffer), format)
  if (!budget.ok) return { ok: false, error: budget.error }

  try {
    const text = format === '.xlsx' ? await extractXlsxText(buffer) : await extractDocxText(buffer)
    if (!text) {
      return { ok: false, error: format === '.xlsx' ? 'xlsx 无可提取文本' : 'docx 无可提取文本' }
    }
    if (text.length > MAX_EXTRACTED_CHARS) {
      return {
        ok: true,
        text:
          text.slice(0, MAX_EXTRACTED_CHARS) +
          `\n\n【内容已截断:原文 ${text.length} 字符,提取上限 ${MAX_EXTRACTED_CHARS} 字符】`,
      }
    }
    return { ok: true, text }
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    return { ok: false, error: `${format} 解析失败:${reason}` }
  }
}

async function extractXlsxText(buffer: Buffer): Promise<string> {
  const workbook = new ExcelJS.Workbook()
  // exceljs 类型面声明自有 Buffer(extends ArrayBuffer,与 Node Buffer 结构冲突);
  // 运行时实际接受任意字节形态。收敛为新鲜 ArrayBuffer 副本,类型与运行时两全,
  // 顺带隔离 exceljs 对入缓冲区的别名。
  const bytes = new Uint8Array(buffer.length)
  bytes.set(buffer)
  await workbook.xlsx.load(bytes.buffer)
  const parts: string[] = []
  workbook.eachSheet((sheet) => {
    const header = `[工作表] ${sheet.name}`
    const rowTexts: string[] = []
    sheet.eachRow({ includeEmpty: false }, (row) => {
      const cells: string[] = []
      row.eachCell({ includeEmpty: false }, (cell) => {
        const cellText = (cell.text || '').trim()
        if (cellText) cells.push(cellText)
      })
      if (cells.length) rowTexts.push(cells.join('\t'))
    })
    parts.push(rowTexts.length ? header + '\n' + rowTexts.join('\n') : header + '\n(空工作表)')
  })
  if (!parts.length) throw new Error('未找到工作表')
  return parts.join('\n\n')
}

async function extractDocxText(buffer: Buffer): Promise<string> {
  let zip: JSZip
  try {
    zip = await JSZip.loadAsync(buffer)
  } catch {
    throw new Error('不是有效的 OOXML 容器(zip 解析失败)')
  }
  const entry = zip.file('word/document.xml')
  if (!entry) {
    throw new Error('非有效 docx:缺少 word/document.xml')
  }
  let xml: string
  try {
    xml = await entry.async('string')
  } catch {
    throw new Error('document.xml 解压失败(内容可能损坏)')
  }
  if (xml.length > MAX_DOCX_XML_BYTES) {
    throw new Error(`document.xml 解压后超过 ${MAX_DOCX_XML_BYTES} 字符`)
  }
  const joined = extractDocxParagraphs(xml).replace(/\n{3,}/g, '\n\n').trim()
  if (!joined) throw new Error('docx 无可提取文本')
  return joined
}

/**
 * 收集 document.xml 的段落文本。OOXML 段落不可嵌套,非贪婪配对安全;
 * 段落内 w:t 取文本(实体解码)、w:tab → 制表符、w:br → 换行。
 * 正则口径与 officeMasterImport 的主题部件提取同谱:面向机器生成的
 * 良构 OOXML,损坏内容体现为空文本/解析失败,不做容错性扩展。
 */
function extractDocxParagraphs(xml: string): string {
  const paragraphs =
    xml.match(/<w:p(?:\s[^>]*)?\/>|<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>/g) ?? []
  const lines: string[] = []
  for (const paragraph of paragraphs) {
    const parts =
      paragraph.match(
        /<w:t(?:\s[^>]*)?\/>|<w:t(?:\s[^>]*)?>[\s\S]*?<\/w:t>|<w:tab(?:\s[^>]*)?\/>|<w:br(?:\s[^>]*)?\/>/g,
      ) ?? []
    let text = ''
    for (const part of parts) {
      if (part.startsWith('<w:tab')) {
        text += '\t'
        continue
      }
      if (part.startsWith('<w:br')) {
        text += '\n'
        continue
      }
      const match = part.match(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/)
      if (match) text += decodeXmlEntities(match[1])
    }
    lines.push(text)
  }
  return lines.join('\n')
}

/** XML 实体解码:数字实体先于命名实体,&amp; 最后(避免二次解码)。 */
function decodeXmlEntities(text: string): string {
  return text
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) => codePointToString(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => codePointToString(parseInt(dec, 10)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
}

function codePointToString(codePoint: number): string {
  if (!Number.isFinite(codePoint) || codePoint < 0 || codePoint > 0x10ffff) return ''
  try {
    return String.fromCodePoint(codePoint)
  } catch {
    return ''
  }
}
