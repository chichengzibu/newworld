/**
 * New World - electron/channel/SlackDeliveryReconcile (inc-280)
 *
 * Slack 未知发送对账 —— 持久投递元数据标记 + 会话历史扫描对账(纯函数 + 可注入 lookup, openclaw 融合等价)。
 *
 * 【对标取证(归档 .tmp-build-logs/inc280-*, api.github.com contents 端点活体实取)】
 *  - extensions/slack/src/send.ts(37482B, sha 6363b2b):
 *    常量族(L71-79): 元数据事件名 + delivery_id / part_index / part_count / signature 四键 +
 *    SLACK_RECONCILE_LOOKBACK_MS = 30_000 / CLOCK_SKEW_MS = 5min / LIMIT = 100 / MAX_PAGES = 10;
 *    createSlackDeliveryMetadataId = sha256(queueId).base64url(公开标记与秘密键分离 —— 标记对会话可见,
 *    原始 queueId 不入元数据);
 *    createSlackDeliveryMetadataSignature = HMAC-SHA256(key=queueId,
 *    data=JSON.stringify([event, channelId, threadTs ?? "", partIndex, partCount])).base64url
 *    (签名绑定通道/线程/分块坐标 —— 伪造标记须持原始 queueId);
 *    withSlackDeliveryMetadata: 无 queueId → 元数据原样(诚实无标记); 有 → marker 合入 event_payload;
 *    发送端挂载(L905 块路径 partCount 1 / L1010 分块路径 partCount messages.length, 签名 threadTs = 实际发送 threadTs);
 *    scanSlackConversationForDelivery: 分页(limit 100, cursor, 页预算 10)扫描 conversations.replies(线程)
 *    / conversations.history(通道), include_all_metadata 查询; 标记匹配 = delivery_id 相等 + partIndex/partCount
 *    整数有效(0 <= partIndex < partCount, partCount > 0)+ 签名 safeEqualSecret 常量时比较;
 *    证据序 none(0) < partial(1) < conflict(2) < complete(3);
 *    冲突(同 partIndex 异 messageId 或 partCount 不一致) → unresolved 不可重试;
 *    完整(全部 part 齐) → sent(首 part messageId + 线程 ts 取首 part 或扫描线程);
 *    耗尽 → partial/none unresolved(可重试 retryCount < 2); 页预算尽 → unresolved(可重试 retryCount < 2);
 *    reconcileSlackUnknownSend: deliveryId 必备(缺 → unresolved 不可重试); 扫描窗 = 发送时刻 - lookback - skew
 *    .. + skew; 读/写双客户端先读后写取证据序最优; 外层 catch → unresolved(可重试 retryCount < 3)。
 *  - src/infra/outbound/delivery-queue-reconciliation.ts(3811B, sha 11a856d): 平台对账基座 ——
 *    needsUnknownSendReconciliation(recoveryState = send_attempt_started / unknown_after_send);
 *    buildUnknownSendContext(queueId = 队列条目 id, enqueuedAt, retryCount, platformSendStartedAt 等);
 *    reconcileUnknownQueuedDelivery(能力门控 reconcileUnknownSend === true; 对账自身失败 → warn +
 *    unresolved 可重试按永久错误判别); buildReconciledSentResult(证明已发 → 构建已发结果, 不再重投)。
 *  - extensions/slack/src/channel.ts(28325B): 钩子注册 reconcileUnknownSend: true +
 *    reconcileUnknownSendKinds {text: true} + handler 委派 reconcileSlackUnknownSend。
 *  - 代码搜索(search/code): reconcileSlackUnknownSend 命中 3 文件(send/channel/专门测试);
 *    ChannelMessageUnknownSendContext 命中 8 文件(平台基座 + 通道适配器 + plugin-sdk 契约面)。
 *
 * 【本项目映射(偏离如实声明)】
 *  - 无持久投递队列: openclaw queueId = 队列条目 id(跨重试稳定) —— 本项目单进程直接发送,
 *    投递身份 = 每次 send() 内 randomUUID()(通道内部, 不入 ChannelMessage 契约); 死信重投为新身份新尝试。
 *    跨尝试身份对账(重投前先对账原尝试)挂 backlog(需台账级集成)。
 *  - 对账触发点 = 发送边界: openclaw 队列在 send_attempt_started / unknown_after_send 态对账 ——
 *    本项目在 SlackChannel.send 失败边界对账(投递确定性 != definitely-not-delivered 时, inc-241 分类器
 *    单一真源); 证明已发 → 视为成功(事实已在平台, 不制造假失败, 人工重投无重复风险)。
 *  - 单 token 模型: openclaw 读/写双 token 双客户端 —— 本项目单 botToken(扫描与发送同 token);
 *    缺 channels:history 类读取 scope → 扫描失败 → unresolved(诚实降级, 与 openclaw 缺读 token 同路径)。
 *  - 有界超时替代 DNS 重试: openclaw withSlackDnsRequestRetry —— 本项目对账请求 10s 硬超时(有界纪律同精神)。
 *  - 标记命名 newworld_* 族(openclaw openclaw_* 同位): 标记值仅本系统自产自扫, 命名不影响对账语义。
 */

import { createHash, createHmac, timingSafeEqual } from 'node:crypto'

/** 投递元数据事件名(openclaw SLACK_DELIVERY_METADATA_EVENT 同位) */
export const SLACK_DELIVERY_METADATA_EVENT = 'newworld_delivery'
/** event_payload 内投递标记键族(openclaw 四键同位) */
export const SLACK_DELIVERY_METADATA_KEY = 'newworld_delivery_id'
export const SLACK_DELIVERY_METADATA_PART_INDEX_KEY = 'newworld_delivery_part_index'
export const SLACK_DELIVERY_METADATA_PART_COUNT_KEY = 'newworld_delivery_part_count'
export const SLACK_DELIVERY_METADATA_SIGNATURE_KEY = 'newworld_delivery_signature'
/** 对账扫描窗回溯(openclaw SLACK_RECONCILE_LOOKBACK_MS 同口径) */
export const SLACK_RECONCILE_LOOKBACK_MS = 30_000
/** 对账时钟偏移容差(openclaw SLACK_RECONCILE_CLOCK_SKEW_MS 同口径) */
export const SLACK_RECONCILE_CLOCK_SKEW_MS = 5 * 60_000
/** 扫描分页大小(openclaw SLACK_RECONCILE_LIMIT 同口径) */
export const SLACK_RECONCILE_LIMIT = 100
/** 扫描页预算(openclaw SLACK_RECONCILE_MAX_PAGES 同口径) */
export const SLACK_RECONCILE_MAX_PAGES = 10
/** 对账请求硬超时(本项目加项: openclaw withSlackDnsRequestRetry 的有界等价) */
export const SLACK_RECONCILE_REQUEST_TIMEOUT_MS = 10_000

/** 投递元数据形态(Slack chat.postMessage metadata 参数) */
export interface SlackDeliveryMarkerMetadata {
  event_type: string
  event_payload: Record<string, unknown>
}

/** 对账结果(openclaw ChannelMessageUnknownSendReconciliationResult 等价, 双态) */
export type SlackReconciliationResult =
  /** inc-283: duplicated = 同身份重复投递(多次投递尝试各自发帖) —— 投递事实仍成立, 消息 id 取首见消息 */
  | { status: 'sent'; messageId: string; threadTs?: string; duplicated?: boolean }
  | { status: 'unresolved'; error: string; retryable: boolean }

/** 扫描查询形态(conversations.history / conversations.replies 参数子集) */
export interface SlackConversationLookupQuery {
  channel: string
  oldest: string
  latest: string
  limit: number
  include_all_metadata: boolean
  cursor?: string
  /** 线程作用域(conversations.replies 的 ts; 缺位 = 通道扫描 conversations.history) */
  ts?: string
}

/** 扫描响应形态(Slack envelope 子集) */
export interface SlackConversationLookupResponse {
  ok?: boolean
  error?: string
  messages?: unknown[]
  has_more?: boolean
  response_metadata?: { next_cursor?: unknown }
}

/** 可注入扫描函数(测试以假 lookup 驱动; 生产接 slack.com fetch) */
export type SlackDeliveryLookup = (query: SlackConversationLookupQuery) => Promise<SlackConversationLookupResponse>

/** 扫描结果(证据序 + 对账结果; openclaw SlackConversationDeliveryScan 等价) */
export interface SlackConversationDeliveryScan {
  reconciliation: SlackReconciliationResult
  evidence: 'none' | 'partial' | 'conflict' | 'complete'
}

/** 证据序(openclaw SLACK_RECONCILIATION_EVIDENCE_RANK 同口径) */
export const SLACK_RECONCILIATION_EVIDENCE_RANK: Record<SlackConversationDeliveryScan['evidence'], number> = {
  none: 0,
  partial: 1,
  conflict: 2,
  complete: 3,
}

function normalizeOptionalString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed ? trimmed : undefined
}

function messageTextOf(err: unknown): string {
  if (err instanceof Error) return err.message
  return typeof err === 'string' ? err : String(err)
}

/** 投递身份派生(openclaw createSlackDeliveryMetadataId 等价: sha256(identity).base64url; 空 → undefined) */
export function createSlackDeliveryIdentity(identity: string): string | undefined {
  const normalized = normalizeOptionalString(identity)
  if (!normalized) return undefined
  return createHash('sha256').update(normalized).digest('base64url')
}

/** 投递标记签名(openclaw createSlackDeliverySignature 等价: HMAC-SHA256(key=identity,
 *  data=[event, channelId, threadTs ?? "", partIndex, partCount] JSON).base64url —— 绑定通道/线程/分块坐标) */
export function createSlackDeliverySignature(params: {
  identity: string
  channelId: string
  threadTs?: string
  partIndex: number
  partCount: number
}): string {
  return createHmac('sha256', params.identity)
    .update(
      JSON.stringify([
        SLACK_DELIVERY_METADATA_EVENT,
        params.channelId,
        params.threadTs ?? '',
        params.partIndex,
        params.partCount,
      ]),
    )
    .digest('base64url')
}

/** 投递元数据挂载(openclaw withSlackDeliveryMetadata 等价: 无身份 → 原样; 有 → marker 合入 event_payload) */
export function withSlackDeliveryMetadata(
  metadata: SlackDeliveryMarkerMetadata | undefined,
  params: {
    identity?: string
    channelId: string
    threadTs?: string
    partIndex: number
    partCount: number
  },
): SlackDeliveryMarkerMetadata | undefined {
  const identity = normalizeOptionalString(params.identity)
  const deliveryId = identity ? createSlackDeliveryIdentity(identity) : undefined
  if (!identity || !deliveryId) return metadata
  const marker: Record<string, unknown> = {
    [SLACK_DELIVERY_METADATA_KEY]: deliveryId,
    [SLACK_DELIVERY_METADATA_PART_INDEX_KEY]: params.partIndex,
    [SLACK_DELIVERY_METADATA_PART_COUNT_KEY]: params.partCount,
    [SLACK_DELIVERY_METADATA_SIGNATURE_KEY]: createSlackDeliverySignature({
      identity,
      channelId: params.channelId,
      threadTs: params.threadTs,
      partIndex: params.partIndex,
      partCount: params.partCount,
    }),
  }
  if (!metadata) {
    return { event_type: SLACK_DELIVERY_METADATA_EVENT, event_payload: marker }
  }
  const existingPayload =
    metadata.event_payload && typeof metadata.event_payload === 'object' ? metadata.event_payload : {}
  return {
    ...metadata,
    event_payload: { ...existingPayload, ...marker },
  }
}

/** Slack ts 格式化(openclaw formatSlackTimestampFromMs 等价: 毫秒 → 秒字符串 6 位小数, 负值归零) */
export function formatSlackTimestampFromMs(ms: number): string {
  return (Math.max(0, ms) / 1000).toFixed(6)
}

/** 常量时字符串比较(openclaw safeEqualSecret 等价纪律: 长度异 → false, 等长 timingSafeEqual) */
export function safeEqualStrings(a: string, b: string): boolean {
  if (typeof a !== 'string' || typeof b !== 'string') return false
  const ba = Buffer.from(a, 'utf8')
  const bb = Buffer.from(b, 'utf8')
  if (ba.length !== bb.length) return false
  return timingSafeEqual(ba, bb)
}

function unresolvedDelivery(error: string, retryable: boolean): SlackReconciliationResult {
  return { status: 'unresolved', error, retryable }
}

/** 消息形态收窄(Slack 会话消息子集) */
interface SlackScannedMessage {
  ts?: unknown
  thread_ts?: unknown
  metadata?: unknown
}

function asScannedMessages(response: SlackConversationLookupResponse): SlackScannedMessage[] {
  if (!Array.isArray(response.messages)) return []
  return response.messages.filter(
    (m): m is SlackScannedMessage => typeof m === 'object' && m !== null && !Array.isArray(m),
  )
}

interface SlackDeliveryPart {
  messageId: string
  threadTs?: string
  partIndex: number
  partCount: number
}

/**
 * 会话历史扫描对账(openclaw scanSlackConversationForDelivery 等价):
 * 分页扫描(conversations.replies 线程作用域 / conversations.history 通道作用域), 按投递标记匹配 ——
 * delivery_id 相等 + part 坐标整数有效 + 签名常量时比较; 证据序裁决 sent / 冲突 / 部分 / 无 / 页预算尽。
 */
export async function scanSlackConversationForDelivery(params: {
  lookup: SlackDeliveryLookup
  channelId: string
  threadTs?: string
  oldest: string
  latest: string
  identity: string
  deliveryId: string
  retryCount: number
}): Promise<SlackConversationDeliveryScan> {
  const lookupThreadTs = params.threadTs
  let cursor: string | undefined
  let expectedPartCount: number | undefined
  const deliveryParts = new Map<number, SlackDeliveryPart>()
  /** inc-283: 同身份同 part 坐标的重复消息计数(跨尝试重复投递容忍合并的证据) */
  let duplicateMessageCount = 0
  for (let page = 0; page < SLACK_RECONCILE_MAX_PAGES; page += 1) {
    const query: SlackConversationLookupQuery = {
      channel: params.channelId,
      oldest: params.oldest,
      latest: params.latest,
      include_all_metadata: true,
      limit: SLACK_RECONCILE_LIMIT,
      ...(cursor ? { cursor } : {}),
    }
    const response = await params.lookup(
      lookupThreadTs ? { ...query, ts: lookupThreadTs } : query,
    )
    for (const message of asScannedMessages(response)) {
      const meta = (message.metadata ?? undefined) as { event_payload?: unknown } | undefined
      const marker = (meta?.event_payload ?? undefined) as Record<string, unknown> | undefined
      if (!marker || marker[SLACK_DELIVERY_METADATA_KEY] !== params.deliveryId) continue
      const partIndex = marker[SLACK_DELIVERY_METADATA_PART_INDEX_KEY]
      const partCount = marker[SLACK_DELIVERY_METADATA_PART_COUNT_KEY]
      if (
        typeof partIndex !== 'number' ||
        !Number.isInteger(partIndex) ||
        typeof partCount !== 'number' ||
        !Number.isInteger(partCount) ||
        partIndex < 0 ||
        partCount <= 0 ||
        partIndex >= partCount
      ) {
        continue
      }
      const expectedSignature = createSlackDeliverySignature({
        identity: params.identity,
        channelId: params.channelId,
        threadTs: lookupThreadTs,
        partIndex,
        partCount,
      })
      const actualSignature = marker[SLACK_DELIVERY_METADATA_SIGNATURE_KEY]
      if (typeof actualSignature !== 'string' || !safeEqualStrings(actualSignature, expectedSignature)) {
        continue
      }
      const messageId = normalizeOptionalString(typeof message.ts === 'string' ? message.ts : undefined)
      if (!messageId) continue
      const messageThreadTs = normalizeOptionalString(
        typeof message.thread_ts === 'string' ? message.thread_ts : undefined,
      )
      const part: SlackDeliveryPart = {
        messageId,
        partIndex,
        partCount,
        ...(messageThreadTs ? { threadTs: messageThreadTs } : {}),
      }
      expectedPartCount ??= part.partCount
      const existing = deliveryParts.get(part.partIndex)
      if (expectedPartCount !== part.partCount) {
        return {
          reconciliation: unresolvedDelivery(
            'Slack history contains conflicting durable delivery markers',
            false,
          ),
          evidence: 'conflict',
        }
      }
      if (!existing) {
        deliveryParts.set(part.partIndex, part)
      } else if (existing.messageId !== part.messageId) {
        // 【inc-283】跨尝试身份复用(openclaw queueId 稳定复用 + partial-reply-reconciliation 等价):
        // 同身份同 part 坐标异消息 id = 多次投递尝试各自发帖(签名校验已通过, 非标记碰撞) ——
        // 投递事实成立(可能重复), 不再判 conflict 拒绝结论;
        // 对账结论取首见消息 id, duplicated 标志如实声明重复投递。
        duplicateMessageCount += 1
      }
    }
    if (expectedPartCount !== undefined && deliveryParts.size === expectedPartCount) {
      const completeParts = [...deliveryParts.values()].sort((a, b) => a.partIndex - b.partIndex)
      const reconciledThreadTs = completeParts[0]?.threadTs ?? params.threadTs
      return {
        reconciliation: {
          status: 'sent',
          messageId: completeParts[0].messageId,
          ...(reconciledThreadTs ? { threadTs: reconciledThreadTs } : {}),
          // inc-283: 同身份重复投递如实声明(多次投递尝试各自发帖, 投递事实仍成立)
          ...(duplicateMessageCount > 0 ? { duplicated: true } : {}),
        },
        evidence: 'complete',
      }
    }
    const nextCursor = normalizeOptionalString(response.response_metadata?.next_cursor)
    if (!nextCursor) {
      if (response.has_more === true) break
      return {
        reconciliation: unresolvedDelivery(
          deliveryParts.size > 0
            ? 'Slack history contains an incomplete durable delivery marker set'
            : 'Slack history contains no exact durable delivery marker',
          params.retryCount < 2,
        ),
        evidence: deliveryParts.size > 0 ? 'partial' : 'none',
      }
    }
    cursor = nextCursor
  }
  return {
    reconciliation: unresolvedDelivery(
      'Slack unknown-send reconciliation exceeded its history page budget',
      params.retryCount < 2,
    ),
    evidence: deliveryParts.size > 0 ? 'partial' : 'none',
  }
}

/**
 * 未知发送对账入口(openclaw reconcileSlackUnknownSend 等价 —— 单 token 模型适配):
 * 扫描窗 = 发送时刻 - lookback - clockSkew .. + clockSkew; 身份缺位 → unresolved 不可重试;
 * 扫描异常 → unresolved(可重试 retryCount < 3, openclaw 外层 catch 同口径)。
 */
export async function reconcileUnknownSlackSend(params: {
  lookup: SlackDeliveryLookup
  identity: string
  channelId: string
  threadTs?: string
  sentAt: number
  retryCount?: number
}): Promise<SlackReconciliationResult> {
  const retryCount = params.retryCount ?? 0
  const deliveryId = createSlackDeliveryIdentity(params.identity)
  if (!deliveryId) {
    return unresolvedDelivery('Slack unknown-send reconciliation requires a durable delivery id', false)
  }
  const oldest = formatSlackTimestampFromMs(
    params.sentAt - SLACK_RECONCILE_LOOKBACK_MS - SLACK_RECONCILE_CLOCK_SKEW_MS,
  )
  const latest = formatSlackTimestampFromMs(params.sentAt + SLACK_RECONCILE_CLOCK_SKEW_MS)
  try {
    const scan = await scanSlackConversationForDelivery({
      lookup: params.lookup,
      channelId: params.channelId,
      ...(params.threadTs ? { threadTs: params.threadTs } : {}),
      oldest,
      latest,
      identity: params.identity,
      deliveryId,
      retryCount,
    })
    return scan.reconciliation
  } catch (err) {
    return unresolvedDelivery(messageTextOf(err), retryCount < 3)
  }
}
