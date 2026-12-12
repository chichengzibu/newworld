/**
 * New World - electron/channel/DeliveryCertainty (inc-241)
 *
 * 投递确定性分类器 —— 「确定未投递」错误分类的纯函数实现(台账残余关闭)。
 *
 * 【问题(inc-239 残余)】死信台账能检视能重投, 但无法回答「重投会不会造成重复投递」——
 * 5xx 与超时类失败, 请求可能已被平台处理; 4xx 拒绝与连接未建立类失败则肯定没投递。
 * 用户重投前需要这个判断, UI 需要按它给出不同确认强度。
 *
 * 【取证纪律(如实声明)】平台业务错误码(企微 errcode / 钉钉 errcode / Slack error 码 /
 * 公众号 errmsg)的官方码级语义页全部不可达或空壳 —— 企微 90300 SPA 壳无内容、QQ bot-docs
 * error-trace 错误码章节空 stub、Slack api.slack.com/backend/errors 404、钉钉 open.dingtalk.com
 * 与公众号 wiki 不可达(存档 .tmp-build-logs/inc241-research-raw1.json + raw2.json)。
 * 因此分类器只输出传输层可证明的语义(HTTP 状态族/连接建立与否/本端分块部分投递事实/
 * 本端发送前置失败), 平台业务错误一律如实落 unknown —— 不猜不存在的码级证据。
 *
 * 【语义分层(判据 basis 如实溯源)】
 *  - possibly-delivered: ChunkSendError sentChunks > 0(部分块已投递是本端事实);
 *    HTTP 5xx(服务端可能在失败前已处理, 保守口径, 与 RetryPolicy 5xx 可重试但可能重复同精神)。
 *  - definitely-not-delivered: HTTP 4xx(除 408, 边缘拒绝于处理前 —— 与 ErrorClassifier
 *    permanent/permission 不可重试判定同族); ECONNREFUSED/ENOTFOUND/EAI_AGAIN(连接从未建立/
 *    DNS 从未解析, 请求物理上未离开本机); 本端发送前置失败(通道未启用/缺少配置/token 获取失败
 *    —— 发送请求从未发出; 错误文本是本通道自有常量串, 测试钉住防漂移)。
 *  - unknown: HTTP 408; ECONNRESET/ETIMEDOUT/超时/fetch failed(歧义网络失败, 请求可能已到达);
 *    平台业务错误(无码级证据)。
 */

import { isChunkSendError } from './MessageChunker'

/** 投递确定性三态(重投风险语义 —— UI 按此分级确认) */
export type DeliveryCertainty = 'definitely-not-delivered' | 'possibly-delivered' | 'unknown'

/** 判据溯源(诚实标注分类依据, 不做无证据断言) */
export type DeliveryCertaintyBasis =
  | 'chunk-partial'
  | 'http-4xx-rejected'
  | 'http-5xx-ambiguous'
  | 'http-408-ambiguous'
  | 'connect-never-established'
  | 'ambiguous-network-failure'
  | 'preflight-failure'
  | 'cooldown-gate-rejection'
  | 'no-code-level-evidence'

export interface DeliveryCertaintyVerdict {
  certainty: DeliveryCertainty
  basis: DeliveryCertaintyBasis
}

/** 磁盘/跨边界数据校验用(台账快照载入逐条校验, 与入站净化同纪律) */
export function isDeliveryCertainty(value: unknown): value is DeliveryCertainty {
  return value === 'definitely-not-delivered' || value === 'possibly-delivered' || value === 'unknown'
}

/**
 * 分类一个发送失败的投递确定性(纯函数, 无 IO)。
 * 判定顺序: 本端分块部分投递事实 → HTTP 状态族 → 本端发送前置失败 → 网络层语义 → 无证据 unknown。
 */
export function classifyDeliveryCertainty(error: unknown): DeliveryCertaintyVerdict {
  const text = error === undefined ? 'unknown error' : error instanceof Error ? error.message : String(error)
  // 1) 本端分块部分投递: 已发块数 > 0 是发送路径的自证事实
  if (isChunkSendError(error)) {
    const sent = (error as { sentChunks?: number }).sentChunks ?? 0
    if (sent > 0) return { certainty: 'possibly-delivered', basis: 'chunk-partial' }
  }
  // 2) HTTP 状态族(传输层通用事实, 无需平台证据)
  const m = text.match(/HTTP (\d{3})/)
  if (m) {
    const status = Number(m[1])
    if (status === 408) return { certainty: 'unknown', basis: 'http-408-ambiguous' }
    if (status >= 400 && status <= 499) return { certainty: 'definitely-not-delivered', basis: 'http-4xx-rejected' }
    if (status >= 500 && status <= 599) return { certainty: 'possibly-delivered', basis: 'http-5xx-ambiguous' }
  }
  // 3) 本端发送前置失败(通道自有常量错误文本; 发送请求从未发出)
  if (/未启用或未配置|缺少 |获取失败/.test(text)) return { certainty: 'definitely-not-delivered', basis: 'preflight-failure' }
  // 4) 网络层语义
  if (/ECONNREFUSED|ENOTFOUND|EAI_AGAIN/.test(text)) {
    return { certainty: 'definitely-not-delivered', basis: 'connect-never-established' }
  }
  if (/ECONNRESET|ETIMEDOUT|EPIPE|socket hang up|fetch failed|timeout|timed out|network/i.test(text)) {
    return { certainty: 'unknown', basis: 'ambiguous-network-failure' }
  }
  // 5) 平台业务错误(errcode/errmsg 等) —— 官方码级证据不可达, 如实 unknown 不猜
  return { certainty: 'unknown', basis: 'no-code-level-evidence' }
}
