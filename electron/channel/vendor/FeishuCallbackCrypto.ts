/**
 * New World - Channel / vendor / FeishuCallbackCrypto
 *
 * 飞书事件订阅加解密内核(纯函数实现)。
 *
 * 【口径】官方文档《步骤三：接收事件》《将事件发送至开发者服务器》
 * (open.feishu.cn 事件订阅 > 安全校验 / 加密原理 / 响应处理示例):
 * - 加密原理:key = SHA256(Encrypt Key)(恒 32 字节);PKCS7 填充 16 字节块;
 *   iv = 随机 16 字节;应用收到 = base64(iv + AES-256-CBC(key, iv, 明文));
 * - 签名校验:sha256(timestamp + nonce + encrypt_key + 原始 body) 小写 hex,
 *   与请求头 X-Lark-Signature 比对;timestamp/nonce 取自 X-Lark-Request-Timestamp
 *   / X-Lark-Request-Nonce;签名作用于原始 body(而非 encrypt 字段),故验签与
 *   解密是两个独立步骤;
 * - URL 验证:推送体为 {"encrypt": "..."}(配置 Encrypt Key 时)或明文
 *   {"challenge", "token", "type": "url_verification"};两种模式响应均为明文
 *   {"challenge": "..."} 且需 1 秒内返回 —— 飞书没有加密被动回复(事件在
 *   3 秒内应答、回复走 API),因此本内核不提供加密函数;
 * - 事件结构两代:v1.0(ts/uuid/token/type/event)与 v2.0(schema/header.event_id/
 *   header.token/event);幂等键分别为 uuid / event_id(接入层去重是后续增量)。
 *
 * 【验证】单测使用官方文档《事件解密》Node.js 示例的已知答案测试(KAT)向量:
 * Encrypt Key "test key" 对密文 "P37w+VZImNgPEO1RBhJ6RtKl7n6zymIbEG1pReEzghk="
 * 解密逐字节得到 "hello world";签名期望值按官方公式以 .NET SHA256 独立计算
 * 后固化,跨实现核对。
 *
 * 【边界】本内核只含纯函数(无 HTTP/IO/配置读取)。回调端点、URL 验证挑战
 * 处理、事件字段映射、幂等去重与媒体下载是后续增量,尚未实现;内核对输入
 * 字符数与解密后明文字节数做双上限失败关闭,接入层 body 上限与
 * IMWebhookServer maxBodyBytes 同口径。
 */

import { createDecipheriv, createHash, timingSafeEqual } from 'node:crypto'

/** PKCS#7 块大小:AES 分组(与官方加密原理同口径)。 */
export const FEISHU_AES_BLOCK_SIZE = 16

/** 解密后明文总长上限(字节):超大包失败关闭。 */
export const FEISHU_MAX_PLAINTEXT_BYTES = 1024 * 1024

/** 输入密文 Base64 字符数上限:超大输入在解码前失败关闭。 */
export const FEISHU_MAX_ENCRYPT_B64_LENGTH = 2_000_000

const BASE64_STRICT_RE = /^[A-Za-z0-9+/]+={0,2}$/
const HEX64_RE = /^[0-9a-fA-F]{64}$/

export interface FeishuDecryptParams {
  /** 开发者后台(事件与回调 > 加密策略)的 Encrypt Key。 */
  encryptKey: string
  /** 回调体里的 encrypt 字段(Base64)。 */
  encrypt: string
}

export type FeishuDecryptFailureReason =
  | 'invalid-key'
  | 'invalid-encrypt-input'
  | 'cipher-too-short'
  | 'cipher-not-block-aligned'
  | 'invalid-ciphertext'
  | 'plaintext-too-large'

export type FeishuDecryptResult =
  | { ok: true; plaintext: string }
  | { ok: false; reason: FeishuDecryptFailureReason }

export interface FeishuSignatureParams {
  /** X-Lark-Request-Timestamp 请求头。 */
  timestamp: string
  /** X-Lark-Request-Nonce 请求头。 */
  nonce: string
  /** 开发者后台的 Encrypt Key。 */
  encryptKey: string
  /** 原始请求体字符串(推送原样,不得预处理)。 */
  rawBody: string
  /** X-Lark-Signature 请求头。 */
  signature: string
}

/** PKCS#7 去填充:长度不合法或填充字节不一致返回 null(失败关闭)。 */
function pkcs7Unpad(data: Buffer, blockSize: number): Buffer | null {
  if (data.length === 0 || data.length % blockSize !== 0) return null
  const padLen = data[data.length - 1]
  if (padLen < 1 || padLen > blockSize) return null
  for (let i = data.length - padLen; i < data.length; i += 1) {
    if (data[i] !== padLen) return null
  }
  return data.subarray(0, data.length - padLen)
}

/**
 * 由 Encrypt Key 派生 AES 密钥:SHA256 恒为 32 字节;非字符串或空串返回 null。
 */
export function deriveFeishuAesKey(encryptKey: string): Buffer | null {
  if (typeof encryptKey !== 'string' || encryptKey.length === 0) return null
  return createHash('sha256').update(encryptKey, 'utf8').digest()
}

/**
 * 事件签名(官方口径):timestamp + nonce + encrypt_key + 原始 body 依次
 * UTF-8 拼接后 sha256,输出小写 hex。
 */
export function computeFeishuSignature(
  timestamp: string,
  nonce: string,
  encryptKey: string,
  rawBody: string,
): string {
  return createHash('sha256').update(timestamp + nonce + encryptKey + rawBody, 'utf8').digest('hex')
}

/**
 * 签名校验:恒定时间比较;签名不是 64 位 hex、timestamp/nonce/encryptKey 为空
 * 或任一输入非字符串均直接 false(失败关闭)。
 */
export function verifyFeishuSignature(params: FeishuSignatureParams): boolean {
  const { timestamp, nonce, encryptKey, rawBody, signature } = params
  if (typeof signature !== 'string' || !HEX64_RE.test(signature)) return false
  if (typeof timestamp !== 'string' || timestamp.length === 0) return false
  if (typeof nonce !== 'string' || nonce.length === 0) return false
  if (typeof encryptKey !== 'string' || encryptKey.length === 0) return false
  if (typeof rawBody !== 'string') return false
  const computed = computeFeishuSignature(timestamp, nonce, encryptKey, rawBody)
  const a = Buffer.from(computed, 'utf8')
  const b = Buffer.from(signature.toLowerCase(), 'utf8')
  return a.length === b.length && timingSafeEqual(a, b)
}

/**
 * 事件解密(官方加密原理逆操作):Base64 解码 -> iv = 前 16 字节 ->
 * AES-256-CBC 解密(关闭自动填充、手动严格 PKCS#7 去填充)-> UTF-8 明文。
 * 任一步失败返回对应 reason,不抛异常。明文不要求是 JSON —— 官方 KAT 的
 * 明文即裸文本,结构解析属于接入层职责。
 */
export function decryptFeishuEvent(params: FeishuDecryptParams): FeishuDecryptResult {
  const { encryptKey, encrypt } = params
  const key = deriveFeishuAesKey(encryptKey)
  if (!key) return { ok: false, reason: 'invalid-key' }
  if (
    typeof encrypt !== 'string' || encrypt.length === 0 ||
    encrypt.length > FEISHU_MAX_ENCRYPT_B64_LENGTH || !BASE64_STRICT_RE.test(encrypt)
  ) {
    return { ok: false, reason: 'invalid-encrypt-input' }
  }
  let data: Buffer
  try {
    data = Buffer.from(encrypt, 'base64')
  } catch {
    return { ok: false, reason: 'invalid-encrypt-input' }
  }
  if (data.length <= FEISHU_AES_BLOCK_SIZE) return { ok: false, reason: 'cipher-too-short' }
  const body = data.subarray(FEISHU_AES_BLOCK_SIZE)
  if (body.length % FEISHU_AES_BLOCK_SIZE !== 0) return { ok: false, reason: 'cipher-not-block-aligned' }
  let decrypted: Buffer
  try {
    const decipher = createDecipheriv(
      'aes-256-cbc',
      key,
      data.subarray(0, FEISHU_AES_BLOCK_SIZE),
    ).setAutoPadding(false)
    decrypted = Buffer.concat([decipher.update(body), decipher.final()])
  } catch {
    return { ok: false, reason: 'invalid-ciphertext' }
  }
  const plaintext = pkcs7Unpad(decrypted, FEISHU_AES_BLOCK_SIZE)
  if (!plaintext) return { ok: false, reason: 'invalid-ciphertext' }
  if (plaintext.length > FEISHU_MAX_PLAINTEXT_BYTES) return { ok: false, reason: 'plaintext-too-large' }
  return { ok: true, plaintext: plaintext.toString('utf8') }
}
