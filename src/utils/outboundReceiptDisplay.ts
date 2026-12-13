/**
 * New World - src/utils/outboundReceiptDisplay (inc-290)
 *
 * 出站回执展示映射 —— 消息查看器出站回执展示(inc-288 MessageReceipt 记录面的用户面闭合)。
 *
 * 【对标来源(本轮活体实取, 归档 .tmp-build-logs/inc290-*)】
 *  - openclaw src/channels/message/receipt.ts: MessageReceipt 全集结构 platformMessageIds[] +
 *    主 id 回落链(primary ?? 首个归一 id ?? 首个 part id)+ normalizeUniqueTrimmedStrings
 *    归一(trim → 空过滤 → 去重保序)—— 展示面复用同一归一纪律(渲染端本地实现, 跨进程模块不可引入)。
 *  - openclaw src/plugin-sdk/channel-outbound.ts(12434B): MessageReceipt 为 plugin-sdk 出站一等面
 *    (listMessageReceiptPlatformIds / resolveMessageReceiptPrimaryId 导出)—— 回执为消费方一等公民。
 *  - 行业消息状态 UX(WhatsApp/Telegram/iMessage 的送达回执): 出站行一眼给出投递确认信号 ——
 *    本项目以平台 id 为具体回执(逐块一枚平台 id), 多块以数量徽标呈现。
 *
 * 【设计】纯函数无 IO: 无有效 id → undefined(出站无回执 → 不渲染回执, 诚实不编造);
 * 归一复用 MessageReceipt 纪律(trim → 空过滤 → 去重保序); 主 id 回落链 primary ?? 全集首 id;
 * 全集缺位时仅主 id 存在(chunkIds 退化为 [primaryId], multiPart false)。
 */

/** 出站回执展示描述符 */
export interface OutboundReceiptDisplay {
  /** 主平台 id(回落链: providerMessageId ?? 全集首 id) */
  primaryId: string
  /** 逐块全集(归一去重保序; 全集缺位时退化为 [primaryId]) */
  chunkIds: string[]
  /** 块总数(>= 1) */
  chunkCount: number
  /** 是否多块(chunkCount > 1) */
  multiPart: boolean
}

/** 归一: trim → 空过滤 → 去重(保持首现序)(openclaw normalizeUniqueTrimmedStrings 等价) */
function normalizeIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string') continue
    const trimmed = item.trim()
    if (!trimmed) continue
    if (seen.has(trimmed)) continue
    seen.add(trimmed)
    out.push(trimmed)
  }
  return out
}

/**
 * 出站回执 → 展示映射(纯函数):
 *  - providerMessageId / providerMessageIds 皆缺位或空 → undefined(出站无回执, 不渲染, 诚实)
 *  - primaryId = providerMessageId(trim 非空) ?? 全集首 id
 *  - chunkIds = 归一全集; 全集为空时退化为 [primaryId]
 *  - multiPart = chunkCount > 1
 */
export function describeOutboundReceipt(message: unknown): OutboundReceiptDisplay | undefined {
  if (message === null || typeof message !== 'object') return undefined
  const rec = message as Record<string, unknown>
  const fullSet = normalizeIds(rec.providerMessageIds)
  const primaryRaw = typeof rec.providerMessageId === 'string' ? rec.providerMessageId.trim() : ''
  const primaryId = primaryRaw || fullSet[0] || ''
  if (!primaryId) return undefined
  const chunkIds = fullSet.length > 0 ? fullSet : [primaryId]
  return {
    primaryId,
    chunkIds,
    chunkCount: chunkIds.length,
    multiPart: chunkIds.length > 1,
  }
}
