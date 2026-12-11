/**
 * New World - 媒体资产加载(图片占位:PNG/JPEG/GIF)
 *
 * 【要补的短板】create_artifact 此前只能产出纯文本成品;中文办公的
 * 报告/通知/合同常要嵌公司 logo、产品图、签名图 —— 图片占位是
 * readiness 点名的 Office 缺口(图片/媒体占位)。本模块是图片进入
 * 成品的唯一入口:识别、限尺寸、限路径,全部 fail-closed。
 *
 * 【边界(如实声明)】
 * - 识别 PNG / JPEG / GIF(按文件头魔数,不信扩展名);WebP/BMP 暂不支持
 *   (exceljs 与 docx 均无对应支持,也没有真实渲染验收能背书);
 * - GIF 三类成品均嵌入:docx 渲染库(8.5)把媒体部件键固定为 .png,document 路径
 *   经 docxMediaRepair.repairDocxGifMedia 后处理修复落真实 .gif 部件(inc-101);
 * - 路径必须落在 userData/workspace 内 —— 相对路径按 workspace 解析,
 *   绝对路径也必须在 workspace 下;realpath 复核防符号链接/junction 逃逸;
 * - 单文件 ≤ MAX_MEDIA_BYTES,超限拒绝,不静默截断。
 */
import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import { getHost } from '../../platform/runtime'

/** 单张图片上限:防把超大文件塞进成品;8 MiB 对办公图(logo/照片/截图)绰绰有余 */
export const MAX_MEDIA_BYTES = 8 * 1024 * 1024

export type MediaFormat = 'png' | 'jpeg' | 'gif'

export interface MediaAsset {
  buffer: Buffer
  format: MediaFormat
  /** 像素尺寸 —— 渲染端按它做等比缩放,不变形 */
  width: number
  height: number
}

export type MediaLoadResult =
  | { ok: true; asset: MediaAsset }
  | { ok: false; error: string }

/** 按文件头魔数识别图片格式;不识别返回 null(不信扩展名) */
export function sniffImageFormat(buffer: Buffer): MediaFormat | null {
  if (buffer.length < 8) return null
  // PNG:89 50 4E 47 0D 0A 1A 0A
  if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) {
    return 'png'
  }
  // JPEG:FF D8 FF
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'jpeg'
  }
  // GIF:字节 0-5 为 ASCII "GIF87a" / "GIF89a"(长度 < 8 的截断形态已被首行拒绝)
  const gifMagic = buffer.toString('ascii', 0, 6)
  if (gifMagic === 'GIF87a' || gifMagic === 'GIF89a') return 'gif'
  return null
}

/** PNG 尺寸:IHDR 块宽高(大端 uint32),位于字节 16-23 */
export function pngDimensions(buffer: Buffer): { width: number; height: number } | null {
  if (buffer.length < 24) return null
  if (buffer.toString('ascii', 12, 16) !== 'IHDR') return null
  const width = buffer.readUInt32BE(16)
  const height = buffer.readUInt32BE(20)
  if (width === 0 || height === 0) return null
  return { width, height }
}

/** JPEG 尺寸:扫描段标记找 SOF0-SOF3(C0-C3),高在 +5、宽在 +7;到 SOS 仍无 SOF 判损坏 */
export function jpegDimensions(buffer: Buffer): { width: number; height: number } | null {
  if (buffer.length < 4) return null
  if (buffer[0] !== 0xff || buffer[1] !== 0xd8) return null
  let offset = 2
  while (offset + 8 < buffer.length) {
    if (buffer[offset] !== 0xff) {
      offset += 1
      continue
    }
    const marker = buffer[offset + 1]
    // 独立标记(无长度域):SOI / EOI / RSTn / TEM
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      offset += 2
      continue
    }
    if (marker === 0xda) return null
    const length = buffer.readUInt16BE(offset + 2)
    if (length < 2) return null
    if (marker >= 0xc0 && marker <= 0xc3) {
      const height = buffer.readUInt16BE(offset + 5)
      const width = buffer.readUInt16BE(offset + 7)
      if (width === 0 || height === 0) return null
      return { width, height }
    }
    offset += 2 + length
  }
  return null
}

/** GIF 尺寸:逻辑屏幕描述符(LSD)的宽高(小端 uint16),位于字节 6-9 */
export function gifDimensions(buffer: Buffer): { width: number; height: number } | null {
  if (buffer.length < 10) return null
  const magic = buffer.toString('ascii', 0, 6)
  if (magic !== 'GIF87a' && magic !== 'GIF89a') return null
  const width = buffer.readUInt16LE(6)
  const height = buffer.readUInt16LE(8)
  if (width === 0 || height === 0) return null
  return { width, height }
}

/**
 * 加载并校验一张图片。任何一步不过都 fail-closed 并给出人能看懂的原因 ——
 * 缺图/坏图/超大/越界都不生成半成品成品。
 */
export async function loadImageAsset(rawSrc: string): Promise<MediaLoadResult> {
  const src = String(rawSrc ?? '').trim()
  if (!src) return { ok: false, error: '图片路径为空' }
  if (src.startsWith('data:')) return { ok: false, error: '暂不支持 data: URL 图片,请先把图片放入工作区' }

  const workspace = path.join(getHost().getPath('userData'), 'workspace')
  const resolved = path.resolve(workspace, src)
  const lexicalRelative = path.relative(workspace, resolved)
  if (lexicalRelative.startsWith('..') || path.isAbsolute(lexicalRelative)) {
    return { ok: false, error: `图片路径必须位于工作区内:${src}` }
  }

  // realpath 复核:workspace 内的符号链接/junction 指向外部时,真实路径会暴露
  let realWorkspace: string
  let realResolved: string
  try {
    realWorkspace = await fs.realpath(workspace)
    realResolved = await fs.realpath(resolved)
  } catch {
    return { ok: false, error: `图片文件不存在或不可读:${src}` }
  }
  const realRelative = path.relative(realWorkspace, realResolved)
  if (realRelative.startsWith('..') || path.isAbsolute(realRelative)) {
    return { ok: false, error: `图片不能通过链接指向工作区外:${src}` }
  }

  let buffer: Buffer
  try {
    buffer = await fs.readFile(realResolved)
  } catch {
    return { ok: false, error: `图片文件不存在或不可读:${src}` }
  }
  if (buffer.length > MAX_MEDIA_BYTES) {
    return { ok: false, error: `图片超过 ${MAX_MEDIA_BYTES / 1024 / 1024} MiB 上限:${src}` }
  }

  const format = sniffImageFormat(buffer)
  if (!format) {
    return { ok: false, error: `暂只支持 PNG/JPEG/GIF 图片(按文件头识别):${src}` }
  }
  const dimensions =
    format === 'png' ? pngDimensions(buffer) : format === 'jpeg' ? jpegDimensions(buffer) : gifDimensions(buffer)
  if (!dimensions) {
    return { ok: false, error: `图片头损坏,无法解析尺寸:${src}` }
  }
  return { ok: true, asset: { buffer, format, width: dimensions.width, height: dimensions.height } }
}
