/**
 * New World - electron/channel/InboundMediaUnderstanding (inc-324)
 * ═══════════════════════════════════════════════════════════════
 * 入站媒体理解面 —— 媒体事实文本化(理解提示) + 已下载图片采集(视觉 dataUrl)。
 *
 * 【对标取证(本轮活体实取, 归档 .tmp-build-logs)】
 *  - inc324-openclaw-media-understanding-runner.ts(24604B): openclaw 媒体理解为独立子系统
 *    (provider registry + capability 匹配 + 附件选择/处置 + 缓存 + 自动模型路由) —— 体量远超本轮;
 *    本方以主模型原生视觉直达(单轮生成器), 理解卸载/音频转写挂账 backlog。
 *  - inc324-openclaw-agent-turn-attachments.ts(5668B): 纯媒体消息照常分派(hasInboundMedia);
 *    图片附件 → base64 { mediaType, data } 进 agent turn; 10MB 上限 + 1s 读取超时;
 *    mime 必须 image/* —— 本方复用 InboundMediaReader 白名单与 5MB 上限(更严, 如实声明)。
 *  - inc324-openclaw-harness-messaging-media.ts(2366B): 媒体键别名归一采集 —— 本方契约单键 media
 *    (inc-321 定型), 无多键归一需求。
 *
 * 【设计】纯函数 + 注入式读取: 事实行文本缺位不编造; 图片采集 root 必填(根守卫在 reader 侧),
 * 读取失败/非图片诚实跳过; 单消息内联张数保守封顶(防 token/上下文爆炸)。
 */

import { readInboundMediaFile } from './InboundMediaReader'

/** 单消息视觉内联张数上限(保守常量; openclaw 为独立理解 runner 逐张调度, 本方主模型直达封顶) */
export const INBOUND_REPLY_IMAGE_MAX_COUNT = 2

/** 入站回复视觉图片(dataUrl 形态, LlmMessage.images 直用) */
export interface InboundReplyImage {
  dataUrl: string
}

/** 种类 → 中文标签(与渲染端 inboundMediaDisplay 同口径; 跨进程模块不可互引, 如实重复) */
function mediaKindLabel(kind: unknown): string {
  switch (kind) {
    case 'image':
      return '图片'
    case 'document':
      return '文件'
    case 'audio':
      return '语音'
    case 'video':
      return '视频'
    default:
      return '资源'
  }
}

/** 事实标签回落链: fileName(trim) → key(trim) → 未知资源(【inc-342】导出供卸载模块复用) */
export function mediaFactLabel(fact: Record<string, unknown>): string {
  const name = typeof fact.fileName === 'string' ? fact.fileName.trim() : ''
  if (name) return name
  const key = typeof fact.key === 'string' ? fact.key.trim() : ''
  if (key) return key
  return '未知资源'
}

/**
 * 媒体事实 → 理解提示事实行(纯函数): 空/非数组 → 空串(诚实不编造)。
 * 形态: [入站媒体] 图片 photo.png(已下载) / 语音 aud_1(待下载)
 */
export function describeInboundMediaFacts(media: unknown): string {
  if (!Array.isArray(media) || media.length === 0) return ''
  const parts: string[] = []
  for (const item of media) {
    if (item === null || typeof item !== 'object') continue
    const fact = item as Record<string, unknown>
    const downloaded = typeof fact.path === 'string' && fact.path.trim().length > 0
    parts.push(mediaKindLabel(fact.kind) + ' ' + mediaFactLabel(fact) + (downloaded ? '(已下载)' : '(待下载)'))
  }
  if (parts.length === 0) return ''
  return '[入站媒体] ' + parts.join(' / ')
}

/**
 * 已下载图片 → 视觉 dataUrl 采集: root 必填(reader 根守卫); 仅 image 且有 path;
 * 读取失败诚实跳过; 张数封顶 INBOUND_REPLY_IMAGE_MAX_COUNT(read 可注入, 测试用)。
 */
export async function collectInboundReplyImages(params: {
  media: unknown
  root?: string
  read?: typeof readInboundMediaFile
  maxCount?: number
}): Promise<InboundReplyImage[]> {
  const root = typeof params.root === 'string' ? params.root.trim() : ''
  if (!root || !Array.isArray(params.media)) return []
  const requested = typeof params.maxCount === 'number' && params.maxCount > 0 ? Math.floor(params.maxCount) : INBOUND_REPLY_IMAGE_MAX_COUNT
  const maxCount = Math.min(requested, INBOUND_REPLY_IMAGE_MAX_COUNT)
  const read = params.read ?? readInboundMediaFile
  const out: InboundReplyImage[] = []
  for (const item of params.media) {
    if (out.length >= maxCount) break
    if (item === null || typeof item !== 'object') continue
    const fact = item as Record<string, unknown>
    if (fact.kind !== 'image') continue
    const p = typeof fact.path === 'string' ? fact.path.trim() : ''
    if (!p) continue
    const result = await read({ root, filePath: p })
    if (result.success) out.push({ dataUrl: result.data.dataUrl })
  }
  return out
}
