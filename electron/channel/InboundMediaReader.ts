/**
 * New World - electron/channel/InboundMediaReader(inc-323)
 * ═══════════════════════════════════════════════════════════════
 * 入站媒体本地预览读取 —— 纯函数 + 根守卫(防任意文件读取)。
 *
 * 【对标取证(归档 .tmp-build-logs)】
 *  - inc323-openclaw-ui-attachment-payload-store.ts(5002B): openclaw UI 附件面 ——
 *    dataUrl ↔ blob ↔ objectURL 转换 + 尺寸守卫; 本方采 dataUrl 形态(渲染端 img src),
 *    尺寸上限取 5MB 内联预览(严于 openclaw blob 路径守卫, 保守取齐);
 *  - inc323-openclaw-ui-message-normalizer.ts(22717B): 消息规范化附件字段消费面参照。
 *
 * 【安全纪律(如实声明)】
 *  - 路径必须位于入站媒体根内(path.resolve + 前缀守卫; .. 穿越与根外路径拒绝);
 *  - 仅图片扩展名白名单(png/jpg/jpeg/gif/webp/bmp/ico/tiff)—— svg 不内联(脚本面);
 *  - 尺寸上限 5MB(超限拒绝); 非常规文件/不可读拒绝;
 *  - 拒绝形态 success:false + error —— 渲染端 chip 展示不受影响(诚实缺位)。
 */

import { readFile, stat } from 'node:fs/promises'
import * as path from 'node:path'

/** 内联预览尺寸上限(5MB; openclaw 附件守卫量级参照, 保守取齐) */
export const INBOUND_MEDIA_INLINE_MAX_BYTES = 5 * 1024 * 1024

/** 图片扩展名白名单 → mime(svg 不内联 —— 脚本面) */
const IMAGE_MIME_BY_EXTENSION: Readonly<Record<string, string>> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
  '.tiff': 'image/tiff',
  '.tif': 'image/tiff',
}

/** 扩展名 → mime(白名单外 undefined) */
export function mimeFromInboundMediaPath(filePath: string): string | undefined {
  return IMAGE_MIME_BY_EXTENSION[path.extname(filePath).toLowerCase()]
}

export interface InboundMediaReadOk {
  success: true
  data: { dataUrl: string; mime: string; size: number }
}
export interface InboundMediaReadErr {
  success: false
  error: string
}
export type InboundMediaReadResult = InboundMediaReadOk | InboundMediaReadErr

/**
 * 根守卫路径解析: 必须位于 root 内(含 root 自身 —— 常规文件检查在调用方);
 * 根外/穿越/空路径 → undefined(不抛)。
 */
export function resolveInboundMediaPath(root: string, filePath: string): string | undefined {
  if (typeof filePath !== 'string' || filePath.trim().length === 0) return undefined
  const rootResolved = path.resolve(root)
  const target = path.resolve(filePath)
  if (target === rootResolved) return target
  if (!target.startsWith(rootResolved + path.sep)) return undefined
  return target
}

/**
 * 入站媒体内联预览读取: 根守卫 → 扩展名白名单 → 尺寸上限 → dataUrl。
 * 全部拒绝形态 success:false + error(不抛) —— 渲染端 chip 展示不受影响。
 */
export async function readInboundMediaFile(params: { root: string; filePath: string }): Promise<InboundMediaReadResult> {
  const target = resolveInboundMediaPath(params.root, params.filePath)
  if (!target) return { success: false, error: 'path is outside the inbound media root' }
  const mime = mimeFromInboundMediaPath(target)
  if (!mime) return { success: false, error: 'unsupported media type for inline preview' }
  try {
    const info = await stat(target)
    if (!info.isFile()) return { success: false, error: 'not a regular file' }
    if (info.size > INBOUND_MEDIA_INLINE_MAX_BYTES) {
      return { success: false, error: 'media exceeds inline preview size limit' }
    }
    const bytes = await readFile(target)
    if (bytes.length > INBOUND_MEDIA_INLINE_MAX_BYTES) {
      return { success: false, error: 'media exceeds inline preview size limit' }
    }
    return {
      success: true,
      data: { dataUrl: 'data:' + mime + ';base64,' + bytes.toString('base64'), mime, size: bytes.length },
    }
  } catch {
    return { success: false, error: 'media file is not readable' }
  }
}
