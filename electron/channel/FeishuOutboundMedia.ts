/**
 * New World - electron/channel/FeishuOutboundMedia (inc-325)
 * ═══════════════════════════════════════════════════════════════
 * 飞书出站媒体种类路由 —— openclaw sendMediaFeishu 路由纪律的融合等价。
 *
 * 【对标取证(归档 .tmp-build-logs/inc321-openclaw-feishu-media.ts 后半)】
 *  - resolveFeishuOutboundMediaKind: 图片 → im/v1/images + image_key + msg_type image(内联图泡);
 *    文档/音视频 → im/v1/files + file_type(mp4/mp3/opus/pdf/doc/xls/ppt/stream) + msg_type file。
 *  - FEISHU_MAX_IMAGE_UPLOAD_BYTES = 10MB(图片端点上限, 严于文件 30MB)。
 *  - openclaw 另有 ffmpeg 语音转 opus/时长探测/视频封面 —— inc-339/inc-340 已融合(electron/core/media/FfmpegMedia)。
 *
 * 【设计】纯函数: 扩展名白名单 → image; svg 一律不内联(与 inc-323 入站白名单同口径);
 * contentType image/*(非 svg)兜底; 文档扩展名 → 飞书预览 file_type; 其余 stream。
 */

import * as path from 'node:path'
import { isOggOpusAudio } from '../core/media/FfmpegMedia'

/** 图片端点上限(10MB; openclaw FEISHU_MAX_IMAGE_UPLOAD_BYTES 等价) */
export const FEISHU_MAX_IMAGE_UPLOAD_BYTES = 10 * 1024 * 1024

/** 可转码为 Opus 的音频扩展名(openclaw FEISHU_TRANSCODABLE_AUDIO_EXTS 逐项等价, 12 个) */
export const FEISHU_TRANSCODABLE_AUDIO_EXTS: ReadonlySet<string> = new Set([
  '.aac', '.aiff', '.alac', '.amr', '.caf', '.flac',
  '.m4a', '.mp3', '.oga', '.wav', '.webm', '.wma',
])

/** 语音气泡文件名(openclaw FEISHU_VOICE_FILE_NAME 等价) */
export const FEISHU_VOICE_FILE_NAME = 'voice.ogg'

/** 栅格图片扩展名白名单(与 inc-323 入站 reader 同口径; svg 不在列 —— 脚本面不内联) */
const IMAGE_EXTENSIONS: ReadonlySet<string> = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.ico', '.tiff', '.tif',
])

/** 视频扩展名(openclaw resolveFeishuOutboundMediaKind video 分支等价: .mp4/.mov/.avi) */
const VIDEO_EXTENSIONS: ReadonlySet<string> = new Set(['.mp4', '.mov', '.avi'])

/** 文档扩展名 → 飞书 file_type(客户端预览面; openclaw detectFileType 等价子集) */
const FEISHU_FILE_TYPE_BY_EXTENSION: Readonly<Record<string, string>> = {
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
  /** image → im/v1/images + image_key 内联; audio → 语音气泡(file_key + duration); media → 视频(file_key + image_key 封面); file → im/v1/files + file_key */
  msgType: 'image' | 'file' | 'audio' | 'media'
  /** 上传 file_type(文件面; 图片面不使用) —— 缺省 stream */
  fileType: string
}

/**
 * 种类路由(纯函数): 扩展名白名单优先 → svg 不内联 → 容器嗅探(inc-339, 原生
 * ogg/opus → audio 语音气泡) → 视频扩展名/mime(inc-340 → media) → contentType
 * image/*(非 svg)兜底 → 文档扩展名 file_type 映射 → stream 缺省。诚实纪律:
 * svg 不内联(两端同口径); 扩展名白名单先行(inc-325 契约保留)。
 */
export function resolveOutboundMediaKind(params: {
  fileName?: unknown
  contentType?: unknown
  /** 【inc-339】文件头部字节(尽力读取); 供 isOggOpusAudio 容器嗅探 —— 原生 ogg/opus 恒走语音气泡 */
  buffer?: Buffer
}): FeishuOutboundMediaKind {
  const fileName = typeof params.fileName === 'string' ? params.fileName : ''
  const ext = path.extname(fileName).toLowerCase()
  if (IMAGE_EXTENSIONS.has(ext)) return { msgType: 'image', fileType: 'stream' }
  if (ext === '.svg') return { msgType: 'file', fileType: 'stream' }
  if (params.buffer && isOggOpusAudio(params.buffer)) {
    return { msgType: 'audio', fileType: 'opus' }
  }
  const contentType =
    typeof params.contentType === 'string' ? params.contentType.trim().toLowerCase() : ''
  // 【inc-340】视频路由(openclaw video 分支等价: .mp4/.mov/.avi 或 video mp4/quicktime/x-msvideo)
  if (
    VIDEO_EXTENSIONS.has(ext) ||
    contentType === 'video/mp4' ||
    contentType === 'video/quicktime' ||
    contentType === 'video/x-msvideo'
  ) {
    return { msgType: 'media', fileType: 'mp4' }
  }
  if (contentType.startsWith('image/') && contentType !== 'image/svg+xml') {
    return { msgType: 'image', fileType: 'stream' }
  }
  return { msgType: 'file', fileType: FEISHU_FILE_TYPE_BY_EXTENSION[ext] ?? 'stream' }
}
