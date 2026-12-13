/**
 * New World - electron/channel/DeadLetterAutoRetry (inc-242)
 *
 * 死信有界自动重投调度器(openclaw resubmitted 运行时重试有界纪律等价)。
 *
 * 【对标取证(存档 .tmp-build-logs/inc242-research-raw1.json + inc239-research-raw1.json +
 * inc236-research-raw7.json)】openclaw ingress-queue.ts(21112B 实取): resubmit(id) 把一条保留的
 * 失败原子归还队列(kind: resubmitted 带 previous failed record / not-found / active / completed /
 * unrecoverable), 运行时在有界窗口内重试; ingress-retry-policy.ts 重试预算有界(maxAttempts 8 族,
 * 死信 24h); dead-letters.ts 注记 resubmitted 后 runtime 5 分钟内重试; prune 纪律(TTL + maxEntries)。
 *
 * 【设计(与本项目既有纪律的协同)】
 *  - 只自动重投「确定未投递且有保留载荷」的条目(inc-241 DeliveryCertainty 协同): 无重复投递风险;
 *    possibly-delivered / unknown / 旧记录缺位条目一律人工裁决 —— inc-241 分级确认纪律不被自动化绕过。
 *  - 永久投递错误条目失去自动重投资格(inc-293, openclaw isPermanentDeliveryError 融合等价):
 *    平台已明确拒绝(会话不存在/bot 被拉黑等), 自动重试无意义且消耗有界预算, 转人工裁决。
 *  - 有界: 每条目自动重投至多 3 次(attempts 计满即止, 转人工), 每分钟扫描一轮 —— 保守于
 *    openclaw maxAttempts 8 族(本项目单进程无 durable queue, 保守口径如实)。
 *  - 零新投递路径: 重投复用 ChannelRouter.resendFailed(载荷/冷却门/台账语义全复用);
 *    冷却门拒绝不消耗尝试计数(inc-242 send 返回 rejectedByCooldown 标志)。
 *  - 状态不另持久化: 合格性由持久台账字段派生(certainty/payload/attempts/ts —— inc-239 持久化为基座),
 *    重启后扫描自然恢复; 存储失败非致命纪律同构。
 */

import { LogManager } from '../core/LogManager'
import type { SendFailureRecord } from './ChannelSendGuard'
import type { ChannelRouter } from './ChannelRouter'

/** 每条目自动重投上限(计满转人工) —— openclaw ingress-retry-policy 有界重试预算纪律等价的保守口径 */
export const DEAD_LETTER_AUTO_RETRY_MAX_ATTEMPTS = 3
/** 扫描间隔 —— openclaw resubmitted 后 5 分钟内运行时重试有界窗口的保守等价(每分钟一轮) */
export const DEAD_LETTER_AUTO_RETRY_INTERVAL_MS = 60_000

export interface DeadLetterAutoRetryOptions {
  maxAttempts?: number
  intervalMs?: number
  /** 注入时钟(测试确定性用) */
  now?: () => number
}

/**
 * 纯谓词: 台账条目是否合格自动重投 ——
 * 有保留载荷 + 投递确定性为确定未投递(inc-241 协同) + 尝试未计满 + 距上次留痕超过间隔。
 */
export function isAutoRetryEligible(
  entry: SendFailureRecord,
  now: number,
  opts: DeadLetterAutoRetryOptions = {},
): boolean {
  const maxAttempts = opts.maxAttempts ?? DEAD_LETTER_AUTO_RETRY_MAX_ATTEMPTS
  const intervalMs = opts.intervalMs ?? DEAD_LETTER_AUTO_RETRY_INTERVAL_MS
  if (!entry.payload) return false
  // 【inc-293】永久投递错误(平台明确拒绝)不自动重投(openclaw isPermanentDeliveryError 停止恢复等价)
  if (entry.permanentError === true) return false
  if (entry.certainty !== 'definitely-not-delivered') return false
  if (entry.attempts >= maxAttempts) return false
  if (now - entry.ts < intervalMs) return false
  return true
}

/**
 * 死信有界自动重投调度器: 每 intervalMs 扫描台账, 对合格条目调 ChannelRouter.resendFailed。
 * 冷却预检: 当前处于冷却的通道跳过(不消耗尝试, 不制造拒绝记录刷屏台账), 期满下一轮再试。
 */
export class DeadLetterAutoRetry {
  private timer: ReturnType<typeof setInterval> | null = null
  private sweeping = false
  private readonly maxAttempts: number
  private readonly intervalMs: number
  private readonly now: () => number

  constructor(opts: DeadLetterAutoRetryOptions = {}) {
    this.maxAttempts = opts.maxAttempts ?? DEAD_LETTER_AUTO_RETRY_MAX_ATTEMPTS
    this.intervalMs = opts.intervalMs ?? DEAD_LETTER_AUTO_RETRY_INTERVAL_MS
    this.now = opts.now ?? (() => Date.now())
  }

  start(router: ChannelRouter): void {
    if (this.timer !== null) return
    this.timer = setInterval(() => {
      void this.sweep(router)
    }, this.intervalMs)
  }

  stop(): void {
    if (this.timer !== null) {
      clearInterval(this.timer)
      this.timer = null
    }
  }

  /** 一轮扫描(重入防护: 上轮未完成则跳过; 单轮失败只 warn 不抛 —— 存储故障不得拖垮发送路径同纪律) */
  async sweep(router: ChannelRouter): Promise<void> {
    if (this.sweeping) return
    this.sweeping = true
    const log = LogManager.getInstance()
    try {
      const guard = router.sendGuard
      const now = this.now()
      const eligible = guard.ledger().filter(
        (entry) => isAutoRetryEligible(entry, now, { maxAttempts: this.maxAttempts, intervalMs: this.intervalMs }),
      )
      for (const entry of eligible) {
        if (guard.getCooldownState(entry.channelId).inCooldown) continue
        // 重发前复核: 台账可能已被并行人工重投/上一轮改变
        const current = guard.ledger().find((r) => r.id === entry.id)
        if (!current || !isAutoRetryEligible(current, this.now(), { maxAttempts: this.maxAttempts, intervalMs: this.intervalMs })) continue
        const result = await router.resendFailed(entry.id)
        log.info(`[DeadLetterAutoRetry] auto-retry ${result.kind} entry=${entry.id} channel=${entry.channelId}`)
      }
    } catch (e) {
      log.warn('[DeadLetterAutoRetry] sweep 失败(非致命)', e)
    } finally {
      this.sweeping = false
    }
  }
}
