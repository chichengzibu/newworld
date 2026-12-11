/**
 * New World - Channel / vendor / DingTalkCallbackCrypto (inc-30)
 *
 * 钉钉企业机器人 HTTP 模式回调签名内核(纯函数实现)。
 *
 * 【口径】官方文档《机器人接收消息》
 * (open.dingtalk.com/document/orgapp/receive-message):
 * 创建机器人时消息接收模式选择 HTTP 模式后,用户 @群机器人 或单聊发消息,
 * 钉钉 POST 消息体的同时携带请求头 timestamp(毫秒时间戳)与 sign(签名值),
 * 服务端须两步校验,同时通过才是合法请求:
 * - timestamp 与系统当前时间戳相差 1 小时以上 → 非法;
 * - sign 与开发者计算结果不一致 → 非法。
 * 签名算法(官方 Java 示例口径):stringToSign = timestamp + "\n" + appSecret,
 * HmacSHA256(密钥 = appSecret 的 UTF-8 字节),输出 Base64;
 * appSecret 为应用的 Client Secret(与 DingTalkChannel 取 accessToken 同源)。
 * HTTP 模式无加密体、无挑战应答:签名只覆盖 timestamp,不覆盖请求体。
 *
 * 【验证】单测固化 .NET HMACSHA256 独立计算的 KAT 向量(跨实现核对):
 * 官方示例参数(ts=1577262236757, secret="this is a secret")与 UTF-8
 * 混合密钥向量;负例覆盖时间窗/数字格式/长度/Base64 形状的失败关闭路径。
 *
 * 【边界】本内核只含纯函数(无 HTTP/IO/配置读取)。有界 body、幂等去重、
 * 消息映射与响应码在 DingTalkCallbackServer(inc-30);签名不覆盖 body,
 * body 的可信依赖验签通过后的注入管线(IMInboundGuard/IMPermissionManager)。
 */

import { createHmac, timingSafeEqual } from 'node:crypto'

/** 官方时间窗:timestamp 与当前时间相差超过 1 小时即非法请求。 */
export const DINGTALK_TIMESTAMP_MAX_SKEW_MS = 60 * 60 * 1000

/** timestamp 必须为全数字的毫秒时间戳字符串。 */
const TIMESTAMP_DIGITS_RE = /^\d+$/

/** HMAC-SHA256 的 32 字节摘要标准 Base64:43 字符 + 1 个 '=' 填充(官方输出形状)。 */
const SIGN_BASE64_RE = /^[A-Za-z0-9+/]{43}=$/

export interface DingTalkVerifyParams {
  /** 请求头 timestamp(毫秒时间戳字符串)。 */
  timestamp: string
  /** 请求头 sign(Base64 签名值)。 */
  sign: string
  /** 应用的 Client Secret。 */
  appSecret: string
  /** 当前时间(毫秒);测试可注入,缺省 Date.now()。 */
  nowMs?: number
}

export type DingTalkVerifyFailureReason =
  | 'invalid-input'
  | 'invalid-timestamp'
  | 'timestamp-expired'
  | 'signature-mismatch'

export type DingTalkVerifyResult =
  | { ok: true }
  | { ok: false; reason: DingTalkVerifyFailureReason }

/**
 * 事件签名(官方口径):Base64(HmacSHA256(timestamp + "\n" + appSecret, appSecret))。
 * 纯公式函数;调用方保证 timestamp/appSecret 非空(校验入口有失败关闭门槛)。
 */
export function computeDingTalkSign(timestamp: string, appSecret: string): string {
  const stringToSign = timestamp + '\n' + appSecret
  return createHmac('sha256', appSecret).update(stringToSign, 'utf8').digest('base64')
}

/**
 * 签名校验(官方两步校验):时间窗 → 签名一致,失败关闭并返回具体原因,
 * 供端点映射响应码与 lastError 观测。
 */
export function verifyDingTalkSignature(params: DingTalkVerifyParams): DingTalkVerifyResult {
  const { timestamp, sign, appSecret } = params
  const nowMs = params.nowMs ?? Date.now()
  if (
    typeof timestamp !== 'string' ||
    typeof sign !== 'string' ||
    typeof appSecret !== 'string' ||
    timestamp.length === 0 ||
    sign.length === 0 ||
    appSecret.length === 0
  ) {
    return { ok: false, reason: 'invalid-input' }
  }
  if (!TIMESTAMP_DIGITS_RE.test(timestamp)) {
    return { ok: false, reason: 'invalid-timestamp' }
  }
  const timestampMs = Number(timestamp)
  if (!Number.isSafeInteger(timestampMs)) {
    return { ok: false, reason: 'invalid-timestamp' }
  }
  // 官方规则为「相差 1 小时以上」:过去与未来同窗口取绝对值。
  if (Math.abs(nowMs - timestampMs) > DINGTALK_TIMESTAMP_MAX_SKEW_MS) {
    return { ok: false, reason: 'timestamp-expired' }
  }
  // 形状不符的 sign 不可能与期望值(恒为 44 字符标准 Base64)相等,先快速失败。
  if (!SIGN_BASE64_RE.test(sign)) {
    return { ok: false, reason: 'signature-mismatch' }
  }
  const expected = Buffer.from(computeDingTalkSign(timestamp, appSecret), 'utf8')
  const actual = Buffer.from(sign, 'utf8')
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
    return { ok: false, reason: 'signature-mismatch' }
  }
  return { ok: true }
}
