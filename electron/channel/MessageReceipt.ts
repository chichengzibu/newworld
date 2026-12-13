/**
 * New World - electron/channel/MessageReceipt (inc-288)
 *
 * 出站回执聚合模块(openclaw src/channels/message/receipt.ts + types.ts 纪律融合等价)。
 *
 * 【对标取证(存档 .tmp-build-logs/inc288-openclaw-*, 活体实取)】
 *  - src/channels/message/receipt.ts(6532B): createMessageReceiptFromOutboundResults 多结果聚合 ——
 *    not_sent 过滤 + parts 扁平化 + platformMessageIds 归一去重(normalizeUniqueTrimmedStringList)
 *    + primary = platformMessageIds[0](仅非空时存在) + threadId 聚合(多个 provider 线程 id → undefined 诚实歧义)
 *    + sourceResults 溯源; resolveMessageReceiptPrimaryId 回落链(primary ?? 首个归一 id ?? 首个 part id);
 *    resolveReceiptThreadId(part threadId 去重; >1 → undefined; 否则 part[0] ?? receipt.threadId ?? requested);
 *    listMessageReceiptPlatformIds(unique 归一)。
 *  - src/channels/message/types.ts(13183B): MessageReceiptPartKind 全集 text|media|voice|poll|card|preview|unknown;
 *    MessageReceiptPart {platformMessageId, kind, index, threadId?, replyToId?, nativeReplyAbsent?, raw?};
 *    MessageReceipt {primaryPlatformMessageId?, platformMessageIds, parts, threadId?, replyToId?, editToken?, deleteToken?, sentAt, raw?, sourceResults?};
 *    ChannelMessageSendResult.receipt 必填。
 *  - src/infra/outbound/message-action-result-acceptance.ts(3911B): 验收纪律 ——
 *    primaryPlatformMessageId 为 "unknown" 哨兵时显式拒绝(诚实身份, 不编造); 属消费方职责, 本模块不代其门控。
 *
 * 【inc-288 范围(如实声明)】
 *  - v1 聚合面: 单逻辑发送 → N 块平台 id(chunkIds 按发送序); openclaw 多结果聚合
 *    (createMessageReceiptFromOutboundResults results[] 跨目标/广播)在本项目无消费方, 未引入(backlog)。
 *  - 无身份不回执: 无任何有效 id → undefined(hasProviderIdentity 纪律, inc-285 通道诚实 undefined
 *    升至模块层; openclaw 构造恒返回结构且 platformMessageIds 可空 —— 偏离如实声明)。
 *  - parts v1: kind 缺省 'text'(本项目出站仅文本块, kind 全集为预留面); index = 有效 id 序内序数位置
 *    (openclaw partIndex 等价; 缺 id 块被过滤后序数前移, 诚实定位)。
 *  - parts threadId/replyToId 元数据不回填: Slack 多块仅首块携带 thread_ts, 逐块线程归属不同,
 *    诚实缺位(回执消费面迭代)。
 *  - editToken/deleteToken(live preview 编辑面, live.ts)未引入(backlog); sourceResults v1 单发送单条 {channel, messageId}。
 */

/** 回执 part 种类(openclaw MessageReceiptPartKind 全集等价, types.ts 活体取证) —— v1 出站仅文本块, 全集为预留面 */
export type MessageReceiptPartKind = 'text' | 'media' | 'voice' | 'poll' | 'card' | 'preview' | 'unknown'

/** 回执 part(openclaw MessageReceiptPart v1 投影等价; nativeReplyAbsent/raw 属 live preview 面, 未引入如实声明) */
export interface MessageReceiptPart {
  platformMessageId: string
  kind: MessageReceiptPartKind
  /** 有效 id 序内序数位置(openclaw partIndex 等价) */
  index: number
  threadId?: string
  replyToId?: string
}

/** 回执源结果(openclaw MessageReceiptSourceResult v1 投影等价: outcome/channel/messageId; target/pollId/meta 未引入) */
export interface MessageReceiptSourceResult {
  outcome?: 'not_sent'
  channel?: string
  messageId?: string
}

/** 出站回执聚合结构(openclaw MessageReceipt 等价; editToken/deleteToken 未引入 —— live preview 面 backlog) */
export interface MessageReceipt {
  primaryPlatformMessageId?: string
  platformMessageIds: string[]
  parts: MessageReceiptPart[]
  threadId?: string
  replyToId?: string
  sentAt: number
  sourceResults: MessageReceiptSourceResult[]
}

/**
 * 归一: trim → 空过滤 → 去重(保持首现序)(openclaw normalizeUniqueTrimmedStringList 等价);
 * undefined/null 与非字符串诚实过滤(无身份不编造)。
 */
export function normalizeUniqueTrimmedStrings(values: readonly (string | undefined | null)[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const value of values) {
    if (typeof value !== 'string') continue
    const trimmed = value.trim()
    if (!trimmed) continue
    if (seen.has(trimmed)) continue
    seen.add(trimmed)
    out.push(trimmed)
  }
  return out
}

/** 平台 id 清单(openclaw listMessageReceiptPlatformIds 等价: unique 归一, 幂等) */
export function listReceiptPlatformIds(receipt: MessageReceipt): string[] {
  return normalizeUniqueTrimmedStrings(receipt.platformMessageIds)
}

/**
 * 主 id 解析(openclaw resolveMessageReceiptPrimaryId 回落链等价):
 * primary ?? 首个归一平台 id ?? 首个 part id ?? undefined(诚实无身份, 不编造)。
 * 'unknown' 哨兵拒绝(message-action-result-acceptance.ts 取证)属消费方职责, 本层不代门控。
 */
export function resolveReceiptPrimaryId(receipt: MessageReceipt): string | undefined {
  const primary = typeof receipt.primaryPlatformMessageId === 'string' ? receipt.primaryPlatformMessageId.trim() : ''
  if (primary) return primary
  const ids = listReceiptPlatformIds(receipt)
  if (ids.length) return ids[0]
  for (const part of receipt.parts) {
    const partId = typeof part.platformMessageId === 'string' ? part.platformMessageId.trim() : ''
    if (partId) return partId
  }
  return undefined
}

/**
 * 线程 id 解析(openclaw resolveReceiptThreadId 等价): part threadId 去重;
 * 多个 → undefined(诚实歧义, 不聚合猜测); 否则 part[0] ?? receipt.threadId ?? requestedThreadId。
 */
export function resolveReceiptThreadId(receipt: MessageReceipt, requestedThreadId?: string): string | undefined {
  const partThreadIds = normalizeUniqueTrimmedStrings(receipt.parts.map((part) => part.threadId))
  if (partThreadIds.length > 1) return undefined
  const receiptThread = typeof receipt.threadId === 'string' && receipt.threadId.trim() ? receipt.threadId.trim() : undefined
  const requested = typeof requestedThreadId === 'string' && requestedThreadId.trim() ? requestedThreadId.trim() : undefined
  return partThreadIds[0] ?? receiptThread ?? requested
}

/**
 * 聚合构造(openclaw createMessageReceiptFromOutboundResults 单发送投影等价, inc-288 v1):
 * chunkIds = 逐块平台 id(发送序; 缺位/空白诚实过滤 —— 无身份不编造, inc-285 解析失败非致命纪律);
 * 无任何有效 id → undefined(hasProviderIdentity 纪律: 无身份不回执);
 * platformMessageIds = 归一去重; parts = 有效 id 一一对应(kind 缺省 'text', index = 序内序数位置);
 * sentAt = 参数 ?? Date.now(); sourceResults = 单发送单条 {channel, messageId: 主 id}。
 * parts threadId/replyToId 不回填(逐块线程归属不同, 头注如实声明)。
 */
export function buildMessageReceipt(params: {
  channelId: string
  chunkIds: readonly (string | undefined | null)[]
  kind?: MessageReceiptPartKind
  sentAt?: number
}): MessageReceipt | undefined {
  const kind = params.kind ?? 'text'
  const parts: MessageReceiptPart[] = []
  for (const rawId of params.chunkIds) {
    const trimmed = typeof rawId === 'string' ? rawId.trim() : ''
    if (!trimmed) continue
    parts.push({ platformMessageId: trimmed, kind, index: parts.length })
  }
  const platformMessageIds = normalizeUniqueTrimmedStrings(parts.map((part) => part.platformMessageId))
  if (!platformMessageIds.length) return undefined
  const primary = platformMessageIds[0]
  return {
    primaryPlatformMessageId: primary,
    platformMessageIds,
    parts,
    sentAt: params.sentAt ?? Date.now(),
    sourceResults: [{ channel: params.channelId, messageId: primary }],
  }
}
