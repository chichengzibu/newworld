/**
 * New World - Channel / FailureCauseClassifier (inc-265)
 *
 * 失败原因分类 + 通知签名 —— openclaw failure-alerts 族「分类原因忽略 provider 文案漂移」等价。
 *
 * 【问题(inc-263/264 挂账)】FailureNoticeGuard 指纹为文本级 —— provider 文案微变(请求 id / 时间戳 /
 * 措辞差异)即产生新指纹, 同类故障窗内重复通知。openclaw 用分类原因做签名:
 *   - src/agents/failover/signal.ts + packages/gateway-protocol/src/failover-reasons.ts(本轮活体实取):
 *     FAILOVER_REASONS 冻结枚举 auth / auth_permanent / format / rate_limit / overloaded / billing /
 *     server_error / route_unavailable / timeout / tls_certificate / context_overflow / model_not_found /
 *     session_expired / empty_response / no_error_details / unclassified / unknown;
 *   - failure-alerts.ts: 签名 = sha256([status, scope, cause, route...]), cause = 分类原因优先,
 *     「Classified causes ignore changing provider prose; unknown errors stay private」。
 *
 * 【设计(本项目 v1, 偏离如实声明)】openclaw 在传输/provider 层以结构化 FailoverSignal{status, code,
 * errorType} 分类; 本项目失败仅存错误文本 —— 以有序关键词启发式分类(中英双语), 类别与 openclaw
 * 冻结枚举对齐可映射者(auth / rate_limit→rate-limit / overloaded / timeout / model_not_found→model-config),
 * 另设 network(连接族, openclaw 无独立类)与 cooldown(ChannelSendGuard 内部拒绝, openclaw 无对应)。
 * 签名: 分类命中 → cause:<类别>(跨文案稳定); 未命中 → text:<归一指纹>(文本级回落); 空 → ''(不去重)。
 * scope 维度由 guard scopeKey 承担(openclaw 签名含 scope/route 的等价分层)。
 */

/** 失败原因类别(v1 启发式; 与 openclaw FAILOVER_REASONS 冻结枚举的映射见头注) */
export type FailureCauseCategory = 'auth' | 'rate-limit' | 'cooldown' | 'overloaded' | 'timeout' | 'network' | 'model-config' | 'unknown'

/** 指纹归一(inc-263 自 FailureNoticeGuard 移入 —— 空白折叠 + trim; 空结果 = 无法指纹化) */
export function normalizeFailureFingerprint(text: string): string {
  return text.trim().replace(/\s+/gu, ' ')
}

interface CauseRule {
  category: FailureCauseCategory
  /** 小写关键词(中文不受大小写影响); 规则按序首个命中即返回 —— 顺序即优先级(测试钉住) */
  needles: readonly string[]
}

/** 有序规则表: auth > rate-limit > cooldown > overloaded > timeout > network > model-config(具体优先于宽泛) */
const CAUSE_RULES: readonly CauseRule[] = [
  { category: 'auth', needles: ['401', '403', 'unauthorized', 'forbidden', 'invalid token', 'token expired', 'token 失效', '凭证', 'session expired', 'auth'] },
  { category: 'rate-limit', needles: ['429', 'rate limit', 'rate-limit', 'ratelimit', 'too many requests', '限流', '请求过多', '频率'] },
  { category: 'cooldown', needles: ['send cooldown', 'in cooldown', 'cooldown', '冷却'] },
  { category: 'overloaded', needles: ['overloaded', '503', '服务器繁忙', '负载过高'] },
  { category: 'timeout', needles: ['timeout', 'timed out', 'etimedout', '超时', 'deadline exceeded'] },
  { category: 'network', needles: ['econnrefused', 'econnreset', 'enotfound', 'eai_again', 'fetch failed', 'network', '连接', '网络'] },
  { category: 'model-config', needles: ['模型未配置', '无可用模型', 'no model', 'model not found', 'model_not_found', '模型不存在'] },
]

/** 分类纯函数: 大小写不敏感关键词匹配, 有序首命中; 未命中 → 'unknown'(文本级指纹回落)。 */
export function classifyFailureCause(text: string): FailureCauseCategory {
  // 关键词匹配前先归一空白(inc-265 连带: 原始文案不规则空白不得让单空格关键词失配)
  const lower = normalizeFailureFingerprint(text).toLowerCase()
  for (const rule of CAUSE_RULES) {
    for (const needle of rule.needles) {
      if (lower.includes(needle)) return rule.category
    }
  }
  return 'unknown'
}

/**
 * 通知签名(openclaw failure-alerts 分类签名等价): 分类命中 → cause:<类别>(provider 文案微变不产生新签名);
 * 未命中 → text:<归一指纹>(未知错误保持文本级去重); 空/纯空白 → ''(无法签名, guard 不去重照常通知)。
 */
export function failureNoticeSignature(rawText: string): string {
  const category = classifyFailureCause(rawText)
  if (category !== 'unknown') return `cause:${category}`
  const fingerprint = normalizeFailureFingerprint(rawText)
  return fingerprint ? `text:${fingerprint}` : ''
}
