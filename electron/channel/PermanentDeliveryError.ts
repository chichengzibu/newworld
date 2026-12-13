/**
 * New World - electron/channel/PermanentDeliveryError (inc-293)
 *
 * 永久投递错误识别(openclaw delivery-queue-recovery-policy.ts isPermanentDeliveryError 融合等价)。
 *
 * 【对标取证(存档 .tmp-build-logs/inc292r-openclaw-src-infra-outbound-delivery-queue-recovery-policy.ts,
 * 3336B 活体实取, inc-292 轮抓取)】openclaw PERMANENT_ERROR_PATTERNS 十条正则(均 /i):
 * no conversation reference found / chat not found / user not found / bot.*not.*member /
 * bot was blocked by the user / forbidden: bot was kicked / chat_id is empty /
 * recipient is not a valid / ambiguous .* recipient / User .* not in room ——
 * isPermanentDeliveryError 命中即停止自动恢复重放(平台已明确拒绝, 重试无意义且消耗有界重试预算)。
 *
 * 【融合范围如实声明】模式表为上游原文口径(Telegram 系措辞为主): 我方 TelegramChannel 错误文本
 * 含平台 description 原文(TelegramChannel.ts L124 实取), 模式可直接命中; Slack(下划线错误码如
 * channel_not_found)/飞书族/企微措辞未覆盖 —— 通道口径扩展留 backlog, 不编造模式。
 *
 * 【消费面】ChannelSendGuard.recordFailure 入记标记 permanentError + markResubmitAttempt 重投失败
 * 升级为永久事实(只升不降); DeadLetterAutoRetry.isAutoRetryEligible 命中即失去自动重投资格
 * (转人工裁决, 与 inc-241 分级确认纪律协同); 死信面板永久标记可见。
 */

/**
 * 永久投递错误模式表(openclaw PERMANENT_ERROR_PATTERNS 融合等价, 十条原文口径)。
 * 平台明确拒绝且重试无意义的错误形态: 会话/用户不存在, bot 非成员/被拉黑/被踢, 目标非法/歧义。
 */
export const PERMANENT_DELIVERY_ERROR_PATTERNS: readonly RegExp[] = [
  /no conversation reference found/i,
  /chat not found/i,
  /user not found/i,
  /bot.*not.*member/i,
  /bot was blocked by the user/i,
  /forbidden: bot was kicked/i,
  /chat_id is empty/i,
  /recipient is not a valid/i,
  /ambiguous .* recipient/i,
  /User .* not in room/i,
]

/**
 * 永久投递错误判定(openclaw isPermanentDeliveryError 等价, 纯函数无 IO)。
 * 空串/非字符串一律 false(诚实不猜); 命中任一模式即 true。
 */
export function isPermanentDeliveryError(error: unknown): boolean {
  const text = typeof error === 'string' ? error : error instanceof Error ? error.message : ''
  if (!text) return false
  return PERMANENT_DELIVERY_ERROR_PATTERNS.some((re) => re.test(text))
}
