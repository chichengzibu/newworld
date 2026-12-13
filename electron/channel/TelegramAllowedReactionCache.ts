/**
 * New World - electron/channel/TelegramAllowedReactionCache (inc-297)
 *
 * 会话允许反应进程内缓存(有界 TTL + 有界条目数)。
 *
 * 【对标取证(存档 .tmp-build-logs/inc297-openclaw-telegram-bot-message-context.ts, 20219B 活体实取, inc-297 轮抓取)】
 * openclaw resolveTelegramAllowedReactions: 消息上下文优先(msg.chat.available_reactions, 回报即免 getChat),
 * getChat 回落; 状态反应控制器按消息记忆单次解析(allowedStatusReactionEmojisPromise), 无跨消息缓存。
 *
 * 【超越面(上游 0 命中, 如实声明)】openclaw 无跨消息允许集缓存 —— 本模块补充有界 TTL 缓存:
 * 同一会话重复预取(查看器重复选中)不反复打 getChat; TTL 约束陈旧度(会话管理员可变更 available_reactions 配置);
 * 条目上限约束内存。平台错误不缓存(重试语义如实), 未知结果缓存(TTL 内无谓重试无意义)。
 */

/** 默认缓存 TTL(ms): 5 分钟 —— 会话管理员配置变更的陈旧度上界(如实声明)。 */
export const TELEGRAM_ALLOWED_REACTIONS_CACHE_TTL_MS = 5 * 60 * 1000

/** 默认缓存条目上限: 64 会话 —— 内存上界; 超限按插入序逐出最旧。 */
export const TELEGRAM_ALLOWED_REACTIONS_CACHE_LIMIT = 64

export interface TelegramAllowedReactionCacheEntry {
  /** 归一后允许集; undefined = 平台未回报(未知不编造) —— 同样入缓存, TTL 内无谓重试无意义 */
  allowed: readonly string[] | undefined
  /** 入缓存时刻(ms) —— TTL 判据 */
  atMs: number
}

export class TelegramAllowedReactionCache {
  private entries = new Map<string, TelegramAllowedReactionCacheEntry>()

  constructor(
    private readonly ttlMs: number = TELEGRAM_ALLOWED_REACTIONS_CACHE_TTL_MS,
    private readonly limit: number = TELEGRAM_ALLOWED_REACTIONS_CACHE_LIMIT,
  ) {}

  /** 读条目: 缺位或过期 → undefined(miss, 调用方回落平台); 命中 → 条目(allowed 可为 undefined = 未知)。 */
  get(chatRef: string, nowMs: number = Date.now()): TelegramAllowedReactionCacheEntry | undefined {
    const entry = this.entries.get(chatRef)
    if (!entry) return undefined
    if (nowMs - entry.atMs > this.ttlMs) {
      this.entries.delete(chatRef)
      return undefined
    }
    return entry
  }

  /** 写条目(同键覆盖重插, 刷新插入序与时刻); 超限按插入序逐出最旧条目。 */
  put(chatRef: string, allowed: readonly string[] | undefined, nowMs: number = Date.now()): void {
    this.entries.delete(chatRef)
    this.entries.set(chatRef, { allowed, atMs: nowMs })
    while (this.entries.size > this.limit) {
      const oldest = this.entries.keys().next()
      if (oldest.done === true) break
      this.entries.delete(oldest.value)
    }
  }

  clear(): void {
    this.entries.clear()
  }

  get size(): number {
    return this.entries.size
  }
}
