/**
 * New World - electron/channel/InboundMediaOffload (inc-342 理解卸载体系)
 * ═══════════════════════════════════════════════════════════════
 * openclaw 媒体理解卸载纪律的融合等价(取证 inc324-openclaw-media-understanding-doc.md):
 *  - 原生视觉优先: 内联上限内图片原图直达主模型(openclaw native vision skip 等价 ——
 *    "primary image model already supports vision natively → skips the [Image] summary
 *    block and passes the original image into the model directly");
 *  - 卸载覆盖: 超出内联上限的已下载图片经独立视觉模型描述为文本补充理解
 *    (openclaw 显式 image model 条目 / text-only primary 卸载等价 ——
 *    "image attachments are preserved as offloaded refs so a configured image model
 *    can still inspect them instead of losing the attachment");
 *  - 诚实降级: 执行器失败/超时/空描述 → 跳过(事实行兜底), 永不编造描述;
 *  - 音频转写执行器已兑现(inc-343/344 InboundAudioOffload); 视频抽帧执行器已兑现(inc-389 InboundVideoOffload)。
 *
 * 【设计】纯函数 + 注入缝: split 单读单遍(inline/offload 精确分拆, 零双读);
 * offload 逐项超时(Promise.race) + maxChars 截断 + 张数封顶(openclaw
 * attachments policy maxAttachments 与 image maxChars 500 / timeoutSeconds 60 同口径)。
 */

import { readInboundMediaFile } from './InboundMediaReader'
import {
  INBOUND_REPLY_IMAGE_MAX_COUNT,
  mediaFactLabel,
  type InboundReplyImage,
} from './InboundMediaUnderstanding'

/** 卸载描述张数上限(保守常量; openclaw attachments policy 同纪律) */
export const INBOUND_MEDIA_OFFLOAD_MAX_COUNT = 3
/** 单图描述超时(openclaw image timeoutSeconds 60 等价) */
export const INBOUND_MEDIA_OFFLOAD_TIMEOUT_MS = 60_000
/** 描述文本上限(openclaw image maxChars 500 等价) */
export const INBOUND_MEDIA_OFFLOAD_MAX_CHARS = 500

/** 卸载候选(未内联图片: label 展示面 + dataUrl 描述面) */
export interface InboundMediaOffloadCandidate {
  label: string
  dataUrl: string
}

export interface SplitInboundImagesResult {
  /** 内联集(与 collectInboundReplyImages 输出同口径; 前 inlineLimit 张可读图片) */
  inline: InboundReplyImage[]
  /** 卸载候选集(超出内联上限的图片, 按读取顺序; 封顶 INBOUND_MEDIA_OFFLOAD_MAX_COUNT) */
  offload: InboundMediaOffloadCandidate[]
}

function positiveIntOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : fallback
}

/**
 * 单读单遍分拆(openclaw 附件选择/处置纪律等价): 图片事实逐张读取
 * (root 守卫 + reader 尺寸/白名单纪律), 前 inlineLimit 张可读 → inline;
 * 其余 → offload 候选; 读取失败诚实跳过(不占额); 非图片/缺 path 忽略。
 */
export async function splitInboundImages(params: {
  media: unknown
  root?: string
  inlineLimit?: number
  offloadLimit?: number
  read?: typeof readInboundMediaFile
}): Promise<SplitInboundImagesResult> {
  const inline: InboundReplyImage[] = []
  const offload: InboundMediaOffloadCandidate[] = []
  const root = typeof params.root === 'string' ? params.root.trim() : ''
  if (!root || !Array.isArray(params.media)) return { inline, offload }
  const inlineLimit = Math.min(
    positiveIntOr(params.inlineLimit, INBOUND_REPLY_IMAGE_MAX_COUNT),
    INBOUND_REPLY_IMAGE_MAX_COUNT,
  )
  const offloadLimit = Math.min(
    positiveIntOr(params.offloadLimit, INBOUND_MEDIA_OFFLOAD_MAX_COUNT),
    INBOUND_MEDIA_OFFLOAD_MAX_COUNT,
  )
  const read = params.read ?? readInboundMediaFile
  for (const item of params.media) {
    if (inline.length >= inlineLimit && offload.length >= offloadLimit) break
    if (item === null || typeof item !== 'object') continue
    const fact = item as Record<string, unknown>
    if (fact.kind !== 'image') continue
    const p = typeof fact.path === 'string' ? fact.path.trim() : ''
    if (!p) continue
    const result = await read({ root, filePath: p })
    if (!result.success) continue
    if (inline.length < inlineLimit) {
      inline.push({ dataUrl: result.data.dataUrl })
    } else {
      offload.push({ label: mediaFactLabel(fact), dataUrl: result.data.dataUrl })
    }
  }
  return { inline, offload }
}

/** 卸载理解结果(图片描述行) */
export interface InboundMediaUnderstandingResult {
  label: string
  description: string
}

/** 理解执行器缝: dataUrl → 描述文本(单测 DI; 生产接线 visionComplete) */
export type InboundImageDescriber = (dataUrl: string) => Promise<string>

function withOffloadTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`入站媒体卸载描述超时 ${ms}ms`)), ms)
  })
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer)
  })
}

/**
 * 逐项卸载描述(openclaw 模型失败/超时回退纪律等价): 失败/超时/空描述 → 诚实跳过;
 * maxChars 截断; maxCount 封顶; 不抛(调用方拿到的永远是可用结果)。
 */
export async function offloadInboundImageDescriptions(params: {
  candidates: InboundMediaOffloadCandidate[]
  describeImage: InboundImageDescriber
  timeoutMs?: number
  maxChars?: number
  maxCount?: number
}): Promise<InboundMediaUnderstandingResult[]> {
  const out: InboundMediaUnderstandingResult[] = []
  if (!Array.isArray(params.candidates)) return out
  const timeoutMs = positiveIntOr(params.timeoutMs, INBOUND_MEDIA_OFFLOAD_TIMEOUT_MS)
  const maxChars = positiveIntOr(params.maxChars, INBOUND_MEDIA_OFFLOAD_MAX_CHARS)
  const maxCount = Math.min(
    positiveIntOr(params.maxCount, INBOUND_MEDIA_OFFLOAD_MAX_COUNT),
    INBOUND_MEDIA_OFFLOAD_MAX_COUNT,
  )
  for (const candidate of params.candidates) {
    if (out.length >= maxCount) break
    if (candidate === null || typeof candidate !== 'object') continue
    const dataUrl = typeof candidate.dataUrl === 'string' ? candidate.dataUrl.trim() : ''
    if (!dataUrl) continue
    try {
      const raw = await withOffloadTimeout(params.describeImage(dataUrl), timeoutMs)
      const text = typeof raw === 'string' ? raw.trim() : ''
      if (!text) continue
      out.push({
        label:
          typeof candidate.label === 'string' && candidate.label.trim()
            ? candidate.label.trim()
            : '未知资源',
        description: text.slice(0, maxChars),
      })
    } catch {
      // 失败/超时/空描述 → 诚实跳过(事实行兜底), 永不编造
    }
  }
  return out
}

/**
 * 理解结果 → 事实行(纯函数): 空结果 → 空串(诚实不编造)。
 * 形态: [入站媒体理解] 图片 a.png: 描述 / 图片 b.png: 描述
 */
export function formatInboundMediaUnderstanding(
  results: InboundMediaUnderstandingResult[],
): string {
  if (!Array.isArray(results) || results.length === 0) return ''
  const parts: string[] = []
  for (const item of results) {
    if (item === null || typeof item !== 'object') continue
    const description = typeof item.description === 'string' ? item.description.trim() : ''
    if (!description) continue
    const label =
      typeof item.label === 'string' && item.label.trim() ? item.label.trim() : '未知资源'
    parts.push('图片 ' + label + ': ' + description)
  }
  if (parts.length === 0) return ''
  return '[入站媒体理解] ' + parts.join(' / ')
}
