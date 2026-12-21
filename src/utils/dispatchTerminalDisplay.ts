/**
 * New World - src/utils/dispatchTerminalDisplay (inc-271)
 *
 * 调度终端展示映射 —— 死信台账 UI 终端标签渲染(inc-270 DispatchAccounting 的用户面闭合)。
 *
 * 【对标来源(本轮活体实取, 归档 .tmp-build-logs/inc271-*)】
 *  - openclaw 上游 audit-event-row.ts(15826B): 消息审计行以扁平化编码呈现 ——
 *    message_outcome / reason_code / failure_stage 列族, 行解码逐列校验(坏行如实抛) ——
 *    终端/原因/阶段三维一行的展示纪律等价。
 *  - openclaw docs/cli/audit.md(21407B): 台账记录身份/次序/来源/动作/状态与规范化结局码 ——
 *    人类可查询的结局编码面; 本项目以台账表格标签承载同语义。
 *
 * 【设计】纯函数无 IO: 非法/缺位输入 → undefined(旧记录无核算 = 不渲染标签, 不编造);
 * 标签类型语义 —— info = 本端/可恢复, warning = 投递歧义, danger = 确定平台侧失败。
 */

import i18n from '@/locales'

/** el-tag 类型(本项目面板既有口径: info/warning/danger 分级) */
export type DispatchTerminalTagType = 'info' | 'warning' | 'danger'

export interface DispatchTerminalDisplay {
  /** 标签文案(用户可见) */
  label: string
  /** el-tag 类型 */
  type: DispatchTerminalTagType
}

/**
 * 调度终端 → 展示映射(纯函数):
 *  - suppressed + cooldown-gate → 本端抑制(info, 冷却门 fail-fast 非真实失败)
 *  - suppressed + channel-missing → 通道缺位(info, 未派发可重投)
 *  - failed + queue → 未派发(info, 请求从未离开本机)
 *  - failed + platform_send/unknown → 派发失败(danger, 确定平台侧失败)
 *  - unknown → 投递不明(warning, 可能已被平台处理, 重投有重复风险)
 *  - sent/缺位/非法形态 → undefined(失败台账不渲染已投递; 旧记录无核算不编造)
 */
export function describeDispatchTerminal(dispatch: unknown): DispatchTerminalDisplay | undefined {
  if (dispatch === null || typeof dispatch !== 'object') return undefined
  const rec = dispatch as Record<string, unknown>
  if (rec.outcome === 'suppressed') {
    if (rec.reason === 'cooldown-gate') return { label: i18n.global.t('dispatchTerminal.cooldownGate'), type: 'info' }
    if (rec.reason === 'channel-missing') return { label: i18n.global.t('dispatchTerminal.channelMissing'), type: 'info' }
    return undefined
  }
  if (rec.outcome === 'failed') {
    if (rec.stage === 'queue') return { label: i18n.global.t('dispatchTerminal.notDispatched'), type: 'info' }
    return { label: i18n.global.t('dispatchTerminal.dispatchFailed'), type: 'danger' }
  }
  if (rec.outcome === 'unknown') return { label: i18n.global.t('dispatchTerminal.deliveryUnknown'), type: 'warning' }
  return undefined
}