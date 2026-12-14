/**
 * New World - electron/channel/FeishuOutboundMedia (inc-325)
 * ═══════════════════════════════════════════════════════════════
 * 飞书出站媒体种类路由 —— openclaw sendMediaFeishu 路由纪律的融合等价。
 *
 * 【对标取证(归档 .tmp-build-logs/inc321-openclaw-feishu-media.ts 后半)】
 *  - resolveFeishuOutboundMediaKind: 图片 → im/v1/images + image_key + msg_type image(内联图泡);
 *    文档/音视频 → im/v1/files + file_type(mp4/mp3/opus/pdf/doc/xls/ppt/stream) + msg_type file。
 *  - FEISHU_MAX_IMAGE_UPLOAD_BYTES = 10MB(图片端点上限, 严于文件 30MB)。
 *  - openclaw 另有 ffmpeg 语音转 opus/视频封面/时长探测 —— 依赖 ffmpeg 面, 挂账 backlog。
 *
 * 【设计】纯函数: 扩展名白名单 → image; svg 一律不内联(与 inc-323 入站白名单同口径);
 * contentType image/*(非 svg)兜底; 文档扩展名 → 飞书预览 file_type; 其余 stream。
 */

import * as path from 'node:path'

/** 图片端点上限(10MB; openclaw FEISHU_MAX_IMAGE_UPLOAD_BYTES 等价) */
export const FEISHU_MAX_IMAGE_UPLOAD_BYTES = 10 * 1024 * 1024

/** 栅格图片扩展名白名单(与 inc-323 入站 reader 同口径; svg 不在列 —— 脚本面不内联) */
const IMAGE_EXTENSIONS: ReadonlySet<string> = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.ico', '.tiff', '.tif',
])

/** 文档扩展名 → 飞书 file_type(客户端预览面; openclaw detectFileType 等价子集) */
const FEISHU_FILE_TYPE_BY_EXTENSION: Readonly<Record<string, string>> = {
  '.mp4': 'mp4',
  '.mp3': 'mp3',
  '.opus': 'opus',
  '.ogg': 'opus',
  '.pdf': 'pdf',
  '.doc': 'doc',
  '.docx': 'doc',
  '.xls': 'xls',
  '.xlsx': 'xls',
  '.ppt': 'ppt',
  '.pptx': 'ppt',
}

/** 出站媒体种类描述符 */
export interface FeishuOutboundMediaKind {
  /** image → im/v1/images + image_key 内联; file → im/v1/files + file_key */
  msgType: 'image' | 'file'
  /** 上传 file_type(文件面; 图片面不使用) —— 缺省 stream */
  fileType: string
}

/**
 * 种类路由(纯函数): 扩展名白名单优先 → contentType image/*(非 svg)兜底 →
 * 文档扩展名 file_type 映射 → stream 缺省。诚实纪律: svg 不内联(两端同口径)。
 */
export function resolveOutboundMediaKind(params: {
  fileName?: unknown
  contentType?: unknown
}): FeishuOutboundMediaKind {
  const fileName = typeof params.fileName === 'string' ? params.fileName : ''
  const ext = path.extname(fileName).toLowerCase()
  if (IMAGE_EXTENSIONS.has(ext)) return { msgType: 'image', fileType: 'stream' }
  if (ext === '.svg') return { msgType: 'file', fileType: 'stream' }
  const contentType =
    typeof params.contentType === 'string' ? params.contentType.trim().toLowerCase() : ''
  if (contentType.startsWith('image/') && contentType !== 'image/svg+xml') {
    return { msgType: 'image', fileType: 'stream' }
  }
  return { msgType: 'file', fileType: FEISHU_FILE_TYPE_BY_EXTENSION[ext] ?? 'stream' }
}
