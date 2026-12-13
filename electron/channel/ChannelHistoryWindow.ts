/**
 * New World - electron/channel/ChannelHistoryWindow (inc-278)
 *
 * 群消息待处理历史窗口 —— openclaw chatHistories / createChannelHistoryWindow 等价
 * (活体实取 .tmp-build-logs/inc278-*):
 *  - extensions/feishu/src/bot.ts(62301B): 门控静默消息记录(432-450 行 —— ingress.admission !== dispatch
 *    且非广播组: createChannelHistoryWindow({historyMap: chatHistories}).record({historyKey, limit, entry}),
 *    entry = {sender, body: senderName: content, timestamp, messageId}); 分派时消费(924-951 行 ——
 *    buildPendingContext 将历史包装为上下文前缀 + buildInboundHistory 结构化条目); 广播采纳清除(1378-1383 行);
 *    历史参数传入 turn 管线(1608-1613 行, 分派侧记录在管线内)。
 *  - src/auto-reply/reply/history.ts(9147B): recordChannelHistoryEntryIfEnabled —— 条目入栈 + 溢出头部 splice +
 *    键 delete/set 移尾(LRU); limit <= 0 = 禁用; MAX_HISTORY_KEYS = 1000 键界淘汰;
 *    buildHistoryContext —— 空历史原样返回当前消息, 非空 = [MARKER, historyText, '', CURRENT_MARKER, current] 拼接;
 *    buildInboundHistoryFromEntries —— slice(-limit) + 条目形状重建。
 *  - src/auto-reply/reply/history.types.ts(528B): HistoryEntry = {sender, body, timestamp?, messageId?, media?, structuredContext?}。
 *  - src/auto-reply/reply/history-limit.ts(621B): DEFAULT_GROUP_HISTORY_LIMIT = 50, MAX_PROMPT_HISTORY_LIMIT = 200,
 *    resolvePromptHistoryLimit —— 有限数(排除 MAX_SAFE_INTEGER schema 哨兵)trunc 后夹取 [0, 200], 否则回落缺省。
 *  - 代码搜索 pendingHistory 命中 49 文件 —— 待处理历史为平台级机制(reply-history SDK 导出族)。
 *
 * 【本项目映射(偏离如实声明)】
 *  - 键 = channelId|conversationId(openclaw historyKey = groupSession.peerId ?? chatId; 本项目多通道实例
 *    以 channelId 前缀隔离; channelId 与 conversationId 不含竖线, 与 BotThreadOwnership 同纪律);
 *  - 无 media / structuredContext 条目字段(本项目入站无媒体事实面, v1 不发明);
 *  - 无广播组概念(本项目无 broadcast agents) —— openclaw 非广播组限定自动满足;
 *  - 分派侧记录在 InboundBridge 本层完成(openclaw 在 turn 管线内; 本项目单轮生成器无管线层,
 *    记录时机 = 门控判定通过后, 语义等价: 历史恒持最近 limit 条群会话流);
 *  - 内存态不持久化(openclaw chatHistories 为进程内 Map, 同构; 重启清零如实声明)。
 */

/** 历史上下文标记(openclaw HISTORY_CONTEXT_MARKER 同文) */
export const HISTORY_CONTEXT_MARKER = '[Chat messages since your last reply - for context]'

/** 当前消息标记(openclaw CURRENT_MESSAGE_MARKER 同文) */
export const CURRENT_MESSAGE_MARKER = '[Current message - respond to this]'

/** 历史键上限(openclaw MAX_HISTORY_KEYS = 1000 同界; 键级 LRU 淘汰) */
export const CHANNEL_HISTORY_MAX_KEYS = 1000

/** 群历史缺省上限(openclaw DEFAULT_GROUP_HISTORY_LIMIT = 50 同口径) */
export const DEFAULT_GROUP_HISTORY_LIMIT = 50

/** 提示历史上限(openclaw MAX_PROMPT_HISTORY_LIMIT = 200 同界) */
export const MAX_PROMPT_HISTORY_LIMIT = 200

/** 历史条目(openclaw HistoryEntry 子集 —— 无 media / structuredContext, 本项目入站无媒体事实面, 如实声明) */
export interface HistoryEntry {
  sender: string
  body: string
  timestamp?: number
  messageId?: string
}

/**
 * resolvePromptHistoryLimit —— 历史窗口配置归一(openclaw resolvePromptHistoryLimit 原语义等价):
 * 有限数(排除 Number.MAX_SAFE_INTEGER schema 哨兵)trunc 后夹取 [0, MAX_PROMPT_HISTORY_LIMIT];
 * 非有限数回落 fallback; 结果仍非有限 → 0(禁用)。0 = 禁用(记录与上下文构建均关闭)。
 */
export function resolvePromptHistoryLimit(
  configured: unknown,
  fallback: number = DEFAULT_GROUP_HISTORY_LIMIT,
): number {
  const isSchemaMaximum =
    typeof configured === 'number' &&
    Number.isInteger(configured) &&
    configured >= Number.MAX_SAFE_INTEGER
  const selected =
    typeof configured === 'number' && Number.isFinite(configured) && !isSchemaMaximum
      ? configured
      : fallback
  return Number.isFinite(selected) ? Math.min(Math.max(0, Math.trunc(selected)), MAX_PROMPT_HISTORY_LIMIT) : 0
}

/** 键 → 条目数组; Map 插入序即键级 LRU 序(delete + set 移尾, openclaw record 同纪律) */
const historyMap = new Map<string, HistoryEntry[]>()

function makeHistoryKey(channelId: string, conversationId: string): string | undefined {
  if (!channelId || !conversationId) return undefined
  return channelId + '|' + conversationId
}

/**
 * recordGroupHistoryEntry —— 群历史条目记录(openclaw recordChannelHistoryEntryIfEnabled 等价):
 * 条目缺位 / limit <= 0 / 键非法 → 不记录(诚实忽略); 入栈 + 溢出头部裁剪 + 键移尾(LRU) + 键界淘汰。
 * 返回是否实际记录(测试断言面)。
 */
export function recordGroupHistoryEntry(
  channelId: string,
  conversationId: string,
  entry: HistoryEntry | null | undefined,
  limit: number,
): boolean {
  if (!entry || limit <= 0) return false
  const key = makeHistoryKey(channelId, conversationId)
  if (!key) return false
  const history = historyMap.get(key) ?? []
  history.push(entry)
  const overflowCount = history.length - limit
  if (overflowCount > 0) {
    history.splice(0, overflowCount)
  }
  historyMap.delete(key)
  historyMap.set(key, history)
  while (historyMap.size > CHANNEL_HISTORY_MAX_KEYS) {
    const oldest = historyMap.keys().next().value
    if (oldest === undefined) break
    historyMap.delete(oldest)
  }
  return true
}

/**
 * readGroupHistory —— 读取会话历史尾部(openclaw buildInboundHistoryFromEntries 等价):
 * limit <= 0 → [](禁用); 否则 slice(-limit)。条目形状重建(仅收 HistoryEntry 契约字段)。
 */
export function readGroupHistory(
  channelId: string,
  conversationId: string,
  limit: number,
): HistoryEntry[] {
  if (limit <= 0) return []
  const key = makeHistoryKey(channelId, conversationId)
  if (!key) return []
  const entries = historyMap.get(key) ?? []
  return entries.slice(-limit).map((entry) => ({
    sender: entry.sender,
    body: entry.body,
    ...(entry.timestamp !== undefined ? { timestamp: entry.timestamp } : {}),
    ...(entry.messageId ? { messageId: entry.messageId } : {}),
  }))
}

/** 默认条目格式化(openclaw formatEntry 等价: sender: body) */
export function formatHistoryEntry(entry: HistoryEntry): string {
  return entry.sender + ': ' + entry.body
}

/**
 * buildGroupHistoryContext —— 待处理历史上下文构建(openclaw buildChannelPendingHistoryContext 等价):
 * limit <= 0 / 空历史 → 原样返回当前消息(不注入); 非空 → [MARKER, historyText, '', CURRENT_MARKER, current] 拼接。
 * 注意: 调用方应在记录当前消息之前构建(当前消息不入历史, 避免历史与当前重复)。
 */
export function buildGroupHistoryContext(
  channelId: string,
  conversationId: string,
  currentMessage: string,
  limit: number,
  formatEntry: (entry: HistoryEntry) => string = formatHistoryEntry,
): string {
  if (limit <= 0) return currentMessage
  const entries = readGroupHistory(channelId, conversationId, limit)
  const historyText = entries.map(formatEntry).join('\n')
  if (!historyText.trim()) return currentMessage
  return [HISTORY_CONTEXT_MARKER, historyText, '', CURRENT_MESSAGE_MARKER, currentMessage].join('\n')
}

/**
 * clearGroupHistory —— 清除会话历史(openclaw clearChannelHistoryIfEnabled 等价):
 * limit > 0 时置空数组(键保留); limit <= 0 时不动(禁用语义)。
 */
export function clearGroupHistory(channelId: string, conversationId: string, limit: number): void {
  if (limit <= 0) return
  const key = makeHistoryKey(channelId, conversationId)
  if (!key) return
  historyMap.set(key, [])
}

/** 重置全部历史(测试隔离; openclaw clearForTest 同精神) */
export function resetGroupHistory(): void {
  historyMap.clear()
}

/** 当前历史键数(测试断言用) */
export function groupHistoryKeyCount(): number {
  return historyMap.size
}
