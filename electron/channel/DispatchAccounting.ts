/**
 * New World - electron/channel/DispatchAccounting (inc-270)
 *
 * 调度核算 —— 发送终端态的结构化分类(openclaw deliver-types.ts 调度核算等价)。
 *
 * 【问题(inc-239/241 挂账)】死信台账与投递确定性已回答「能否重投」与「有无重复投递风险」,
 * 但发送路径尚缺统一的终端态核算视图: 派发前拒绝(通道缺位/冷却门)、失败前部分投递、
 * 歧义投递四类事实散落在 rejectedByCooldown/partial/certainty 各布尔字段 —— 没有单一分类
 * 回答「这条消息在调度链路的哪一段死掉」。
 *
 * 【对标来源(本轮活体实取, 归档 .tmp-build-logs/inc270-research-raw2.json)】
 *  - openclaw src/infra/outbound/deliver-types.ts(6812B): PlatformMessageNotDispatchedError
 *    (code OPENCLAW_PLATFORM_MESSAGE_NOT_DISPATCHED, retryable 缺省 true, false 为「平台派发前拒绝」);
 *    OutboundAuditTerminal 四终端(sent / suppressed reasonCode / failed failureStage+sentBeforeError /
 *    unknown); OutboundDeliveryError.sentBeforeError 派生(显式 OR 有结果 OR 失败载荷先前投递);
 *    抑制原因码 7 项(cancelled_by_hook / no_visible_payload / adapter_returned_no_send 族)。
 *  - openclaw src/audit/audit-event-types.ts(10491B): AuditMessageFailureStage = platform_send | queue | unknown.
 *  - openclaw 上游 feishu send-context.ts(2865B, 与 inc257 归档逐字节一致): AsyncLocalStorage 环境
 *    权威绑定 + assertCurrent 终局交接转 not-dispatched 错 —— 本项目单进程单写者, 发送路径为同步
 *    调用链(ChannelRouter.send → channel.send), 无跨缓存客户端共享调用权威, 环境绑定层无对应面
 *    (偏离如实声明, 错误类型与终端分类落地)。
 *  - openclaw 上游 agents/command delivery-authority.ts(3230B): 投递守卫 prepare/release + restart-only
 *    abort 转 not-dispatched —— 依赖 openclaw 会话源权威体系, 本项目无对应面(如实声明)。
 *
 * 【设计(偏离如实声明)】
 *  - 终端联合: sent / suppressed(reason) / failed(stage, sentBeforeError) / unknown(stage, sentBeforeError)。
 *    failed = 可证失败(definitely-not-delivered 族); unknown = 歧义(possibly-delivered / unknown 确定性
 *    —— 请求可能已被平台处理)。sent 终端由调用方构造(recordSuccess 路径不入台账, 联合保留分类面完整性,
 *    测试钉住)。
 *  - stage 沿用 openclaw AuditMessageFailureStage 原值 platform_send / queue / unknown —— 本项目失败均
 *    发生于 channel.send 调用链(platform_send); 派发前拒绝(not-dispatched 错误 / preflight 失败)为 queue。
 *  - 抑制原因仅实现本项目有对应面者: cooldown-gate(冷却门 fail-fast)/ channel-missing(通道未注册)。
 *    openclaw hook 取消/空载荷族在本项目无对应面(如实声明)。
 *  - sentBeforeError 派生: ChunkSendError sentChunks > 0 的本端事实(发送路径自证); certainty 的
 *    possibly-delivered(5xx 族)不证明「已先前投递」而是「可能已投递」—— sentBeforeError 保持 false,
 *    歧义由 unknown 终端承担(与 openclaw sentBeforeError = 部分投递事实的诚实区分)。
 *  - PlatformMessageNotDispatchedError code 前缀 PICLAW_(openclaw OPENCLAW_ 族等价)。
 */

import { isChunkSendError } from './MessageChunker'
import { classifyDeliveryCertainty } from './DeliveryCertainty'

/** not-dispatched 错误码(openclaw PLATFORM_MESSAGE_NOT_DISPATCHED 族等价) */
export const PLATFORM_MESSAGE_NOT_DISPATCHED_CODE = 'PICLAW_PLATFORM_MESSAGE_NOT_DISPATCHED'

/**
 * 平台消息未派发错误(openclaw PlatformMessageNotDispatchedError 等价): 请求物理上未到达平台 ——
 * retryable 缺省 true(可重试的派发前拒绝); retryable=false 为「平台派发前拒绝」
 * (isPlatformMessageRejectedError 判定族)。
 */
export class PlatformMessageNotDispatchedError extends Error {
  readonly code = PLATFORM_MESSAGE_NOT_DISPATCHED_CODE
  readonly retryable: boolean

  constructor(message: string, options: { cause?: unknown; retryable?: boolean } = {}) {
    const retryable = options.retryable !== false
    super(retryable ? message : message.trim() || 'Platform rejected the message before dispatch', { cause: options.cause })
    this.name = 'PlatformMessageNotDispatchedError'
    this.retryable = retryable
  }
}

export function isPlatformMessageNotDispatchedError(error: unknown): error is PlatformMessageNotDispatchedError {
  return error instanceof PlatformMessageNotDispatchedError
}

export function isPlatformMessageRejectedError(error: unknown): error is PlatformMessageNotDispatchedError & { readonly retryable: false } {
  return error instanceof PlatformMessageNotDispatchedError && !error.retryable
}

/** 失败阶段(openclaw AuditMessageFailureStage 原值) */
export type DispatchFailureStage = 'platform_send' | 'queue' | 'unknown'

/** 抑制原因(仅本项目有对应面者; openclaw hook 取消族无对应 —— 如实声明) */
export type DispatchSuppressionReason = 'cooldown-gate' | 'channel-missing'

/** 调度终端联合(openclaw OutboundAuditTerminal 等价) */
export type DispatchTerminal =
  | { outcome: 'sent' }
  | { outcome: 'suppressed'; reason: DispatchSuppressionReason }
  | { outcome: 'failed'; stage: DispatchFailureStage; sentBeforeError: boolean }
  | { outcome: 'unknown'; stage: DispatchFailureStage; sentBeforeError: boolean }

/** 分类输入事实(本端可证事实; 缺位 = 未知) */
export interface DispatchFacts {
  /** ChunkSendError 已投递块数(本端部分投递事实) */
  sentChunks?: number
  /** 冷却门拒绝(0 请求) */
  rejectedByCooldown?: boolean
  /** 通道缺位(未注册) */
  channelMissing?: boolean
}

/** sentBeforeError 派生(openclaw OutboundDeliveryError.sentBeforeError 等价 —— 本项目面为分块部分投递本端事实) */
export function deriveSentBeforeError(error: unknown, facts?: DispatchFacts): boolean {
  if (facts?.sentChunks !== undefined) return facts.sentChunks > 0
  return isChunkSendError(error) && ((error as { sentChunks?: number }).sentChunks ?? 0) > 0
}

/**
 * 调度终端分类(纯函数, 无 IO): 冷却门/通道缺位 → suppressed; not-dispatched 错误 → failed/queue;
 * 其余经投递确定性 —— definitely-not-delivered → failed(preflight 失败判据为 queue, 其余 platform_send),
 * possibly-delivered / unknown → unknown 终端(请求可能已被平台处理, 不猜)。
 */
export function classifyDispatchTerminal(error: unknown, facts: DispatchFacts = {}): DispatchTerminal {
  if (facts.rejectedByCooldown) return { outcome: 'suppressed', reason: 'cooldown-gate' }
  if (facts.channelMissing) return { outcome: 'suppressed', reason: 'channel-missing' }
  const sentBeforeError = deriveSentBeforeError(error, facts)
  if (isPlatformMessageNotDispatchedError(error)) {
    return { outcome: 'failed', stage: 'queue', sentBeforeError: false }
  }
  const verdict = classifyDeliveryCertainty(error)
  const stage: DispatchFailureStage = verdict.basis === 'preflight-failure' ? 'queue' : 'platform_send'
  if (verdict.certainty === 'definitely-not-delivered') {
    return { outcome: 'failed', stage, sentBeforeError }
  }
  return { outcome: 'unknown', stage, sentBeforeError }
}

/** 磁盘/跨边界数据校验用(台账快照载入逐条校验, 与投递确定性同纪律) */
export function isDispatchTerminal(value: unknown): value is DispatchTerminal {
  if (value === null || typeof value !== 'object') return false
  const rec = value as Record<string, unknown>
  if (rec.outcome === 'sent') return true
  if (rec.outcome === 'suppressed') return rec.reason === 'cooldown-gate' || rec.reason === 'channel-missing'
  if (rec.outcome === 'failed' || rec.outcome === 'unknown') {
    const stageOk = rec.stage === 'platform_send' || rec.stage === 'queue' || rec.stage === 'unknown'
    return stageOk && typeof rec.sentBeforeError === 'boolean'
  }
  return false
}