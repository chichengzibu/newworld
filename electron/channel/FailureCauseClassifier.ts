/**
 * New World - Channel / FailureCauseClassifier (inc-265, v2 词表扩充 inc-269)
 *
 * 失败原因分类 + 通知签名 —— openclaw failure-alerts 族「分类原因忽略 provider 文案漂移」等价。
 *
 * [问题(inc-263/264 挂账)]FailureNoticeGuard 指纹为文本级 —— provider 文案微变(请求 id / 时间戳 /
 * 措辞差异)即产生新指纹, 同类故障窗内重复通知。openclaw 用分类原因做签名:
 *   - packages/gateway-protocol/src/failover-reasons.ts(本轮活体实取, inc-269 复核字节一致):
 *     FAILOVER_REASONS 冻结枚举 auth / auth_permanent / format / rate_limit / overloaded / billing /
 *     server_error / route_unavailable / timeout / tls_certificate / context_overflow / model_not_found /
 *     session_expired / empty_response / no_error_details / unclassified / unknown;
 *   - failure-alerts.ts: 签名 = sha256([status, scope, cause, route...]), cause = 分类原因优先,
 *     「Classified causes ignore changing provider prose; unknown errors stay private」。
 *   - inc-269 新增取证: openclaw 上游 src/agents/failover/classify-core.ts(谓词→原因规则表,
 *     408/499 与 500..599 归 server_error, 402 文本归 billing, TLS 经 inspectTlsCertificateError 独立判定);
 *     src/gateway/openai-compat-errors.ts(OpenAI 兼容错误归一化); RFC 9110 §15.5.2/15.5.3/15.6.4
 *     (402/429/5xx 语义, rfc-editor 实取)。
 *
 * [设计(本项目 v2, 偏离如实声明)]openclaw 在传输/provider 层以结构化 FailoverSignal{status, code,
 * errorType} 分类; 本项目失败仅存错误文本 —— 以有序关键词启发式分类(中英双语)。v2 将可映射面扩至
 * 12 类: billing / auth / rate-limit / cooldown / overloaded / server-error / tls-certificate / format /
 * context-overflow / timeout / network / model-config。不可映射声明: auth_permanent / session_expired
 * (文本启发无法可靠拆分瞬态与永久, session expired 留在 auth); route_unavailable(语义模糊, 无独立文本模式);
 * empty_response / no_error_details / unclassified(无详情标记类, 非文本可匹配)。
 * 签名: 分类命中 → cause:<类别>(跨文案稳定); 未命中 → text:<归一指纹>(文本级回落); 空 → ''(不去重)。
 * scope 维度由 guard scopeKey 承担(openclaw 签名含 scope/route 的等价分层)。
 */

/** 失败原因类别(v2 启发式; 与 openclaw FAILOVER_REASONS 冻结枚举的映射见头注) */
export type FailureCauseCategory = 'billing' | 'auth' | 'rate-limit' | 'cooldown' | 'overloaded' | 'server-error' | 'tls-certificate' | 'format' | 'context-overflow' | 'timeout' | 'network' | 'model-config' | 'unknown'

/** 指纹归一(inc-263 自 FailureNoticeGuard 移入 —— 空白折叠 + trim; 空结果 = 无法指纹化) */
export function normalizeFailureFingerprint(text: string): string {
  return text.trim().replace(/\s+/gu, ' ')
}

interface CauseRule {
  category: FailureCauseCategory
  /** 小写关键词(中文不受大小写影响); 规则按序首个命中即返回 '—— 顺序即优先级(测试钉住)' */
  needles: readonly string[]
}

/**
 * 有序规则表: billing > auth > rate-limit > cooldown > overloaded > server-error > tls-certificate > format >
 * context-overflow > timeout > network > model-config(具体优先于宽泛; inc-269 扩 5 类。
 * 新增词条对 400/5xx 等数字采用 'http 402' 'status 500' 等限定形式, 避免 '5000ms' 'insufficient permissions' 类子串误匹配)。
 */
const CAUSE_RULES: readonly CauseRule[] = [
  { category: 'billing', needles: ['http 402', 'payment required', 'billing', 'insufficient_quota', 'insufficient credit', 'insufficient balance', 'insufficient funds', 'quota exceeded', 'credit balance', '欠费', '余额不足', '额度不足', '额度用尽', '账户余额'] },
  { category: 'auth', needles: ['401', '403', 'unauthorized', 'forbidden', 'invalid token', 'token expired', 'token 失效', '凭证', 'session expired', 'auth'] },
  { category: 'rate-limit', needles: ['429', 'rate limit', 'rate-limit', 'ratelimit', 'too many requests', '限流', '请求过多', '频率'] },
  { category: 'cooldown', needles: ['send cooldown', 'in cooldown', 'cooldown', '冷却'] },
  { category: 'overloaded', needles: ['overloaded', '503', '服务器繁忙', '负载过高'] },
  { category: 'server-error', needles: ['internal server error', 'bad gateway', 'gateway timeout', 'http 500', 'http 502', 'http 504', '500 error', '502 error', '504 error', 'status 500', 'status 502', 'status 504', '服务器内部错误', '网关错误'] },
  { category: 'tls-certificate', needles: ['certificate', '证书', 'tls', 'ssl', 'self-signed', 'self signed', 'unable to verify', 'cert expired'] },
  { category: 'format', needles: ['bad request', 'invalid request', 'malformed', 'http 400', '400 bad request', 'invalid json', 'invalid payload', 'invalid parameter', 'invalid arguments', '格式错误', '请求格式', '参数错误'] },
  { category: 'context-overflow', needles: ['context length', 'context_length', 'context window', 'maximum context', 'context overflow', 'context exceeded', 'token limit', 'prompt is too long', 'prompt too long', '上下文超长', '上下文溢出', '超出上下文', '上下文超限'] },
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
