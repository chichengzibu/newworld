/**
 * New World - src/utils/inboundMediaDisplay (inc-323)
 *
 * 入站媒体展示映射 —— 消息查看器入站媒体事实面的用户面(inc-321/322 媒体管道落库后的消费闭合)。
 *
 * 【对标来源(本轮活体实取, 归档 .tmp-build-logs)】
 *  - inc323-openclaw-ui-attachment-payload-store.ts(5002B): openclaw UI 附件面 ——
 *    附件事实以 chip/缩略形态入列, dataUrl ↔ blob ↔ objectURL 转换 + 尺寸守卫;
 *    本方展示面只读事实(种类/文件名/下载态), 预览读取在主进程根守卫侧(InboundMediaReader)。
 *  - inc323-openclaw-ui-message-normalizer.ts(22717B): 消息规范化附件字段消费面参照 ——
 *    无附件时内容列不编造占位, 有附件时给出可扫读摘要。
 *
 * 【设计】纯函数无 IO: 缺位不编造(无媒体 → 空数组/空串); 展示描述符由事实推导 ——
 * 种类标签(图片/文件/语音/视频)、事实标签(fileName → key → 未知资源)、状态(path 有则已下载)、
 * 可预览判定(图片 + 本地文件); 渲染端本地实现(跨进程模块类型不可引入, 同 outboundReceiptDisplay 纪律)。
 */

import i18n from '@/locales'

/** 入站媒体事实展示描述符 */
export interface InboundMediaFactView {
  /** 媒体种类(原始值; image/document/audio/video) */
  kind: string
  /** 展示标签(fileName → key → 未知资源) */
  label: string
  /** 下载状态(已下载/待下载) */
  state: string
  /** 是否可内联预览(图片且已有本地文件) */
  canPreview: boolean
  /** 本地文件路径(未下载诚实缺位) */
  path?: string
  /** 原始文件名(缺位诚实缺位) */
  fileName?: string
}

/** 种类 → 展示标签(语言包键; openclaw resolveFeishuMediaKind 四态等价, 未知诚实回落 资源) */
export function mediaKindLabel(kind: unknown): string {
  switch (kind) {
    case 'image':
      return i18n.global.t('inboundMedia.kindImage')
    case 'document':
      return i18n.global.t('inboundMedia.kindDocument')
    case 'audio':
      return i18n.global.t('inboundMedia.kindAudio')
    case 'video':
      return i18n.global.t('inboundMedia.kindVideo')
    default:
      return i18n.global.t('inboundMedia.kindResource')
  }
}

/** 事实标签回落链: fileName(trim) → key(trim) → 未知资源 */
export function mediaFactLabel(fact: { fileName?: unknown; key?: unknown }): string {
  const name = typeof fact.fileName === 'string' ? fact.fileName.trim() : ''
  if (name) return name
  const key = typeof fact.key === 'string' ? fact.key.trim() : ''
  if (key) return key
  return i18n.global.t('inboundMedia.unknownResource')
}

/** 下载状态: path 有值 → 已下载; 否则待下载(诚实缺位) */
export function mediaFactState(fact: { path?: unknown }): string {
  return typeof fact.path === 'string' && fact.path.trim() ? i18n.global.t('inboundMedia.downloaded') : i18n.global.t('inboundMedia.pendingDownload')
}

/** 可内联预览判定: 图片且已有本地文件(与主进程白名单纪律对齐 —— svg 不在此列) */
export function canInlinePreview(fact: { kind?: unknown; path?: unknown }): boolean {
  return fact.kind === 'image' && typeof fact.path === 'string' && fact.path.trim().length > 0
}

/**
 * 原始媒体数组 → 展示描述符数组(纯函数): 非数组/空 → [](内容列不渲染媒体摘要, 诚实)。
 */
export function describeInboundMediaFacts(raw: unknown): InboundMediaFactView[] {
  if (!Array.isArray(raw)) return []
  const out: InboundMediaFactView[] = []
  for (const item of raw) {
    if (item === null || typeof item !== 'object') continue
    const fact = item as Record<string, unknown>
    const path = typeof fact.path === 'string' && fact.path.trim() ? fact.path : undefined
    const fileName = typeof fact.fileName === 'string' && fact.fileName.trim() ? fact.fileName : undefined
    out.push({
      kind: typeof fact.kind === 'string' ? fact.kind : '',
      label: mediaFactLabel({ fileName: fact.fileName, key: fact.key }),
      state: mediaFactState({ path }),
      canPreview: canInlinePreview({ kind: fact.kind, path }),
      path,
      fileName,
    })
  }
  return out
}

/** 内容列媒体摘要: N 项媒体(已下载 M) —— 空数组 → 空串(诚实不编造) */
export function summarizeInboundMedia(facts: readonly InboundMediaFactView[] | unknown): string {
  if (!Array.isArray(facts) || facts.length === 0) return ''
  // 【inc-427】path 真值判定与 mediaFactState 已下载口径等价, 不再比较展示串(语言切换即漂移)
  const downloaded = facts.filter((f) => f && typeof (f as InboundMediaFactView).path === 'string' && (f as InboundMediaFactView).path!.trim()).length
  const base = i18n.global.t('inboundMedia.summary', { count: facts.length })
  return downloaded > 0 ? base + i18n.global.t('inboundMedia.downloadedSuffix', { count: downloaded }) : base
}
