/**
 * New World - Channel / vendor / WXBizMsgCrypt
 *
 * 腾讯 WXBizMsgCrypt 回调解密共享内核(企业微信 / 微信公众号同一官方谱系,纯函数实现)。
 *
 * 【谱系】企业微信《加解密方案说明》(developer.work.weixin.qq.com 文档 90968)
 * 与微信公众号《消息加解密接入指南》出自同一套 WXBizMsgCrypt 官方示例库:
 * 签名公式、AESKey 派生、AES-256-CBC、PKCS#7(块 32)、明文结构逐字节一致,
 * 唯一差别是 receiveid 语义(企业微信 = corpid/suiteid/空串,公众号 = appId)。
 * 本文件只含与厂商无关的纯函数;各厂商服务层各自持有 receiveid 校验目标。
 *
 * 【口径】官方文档 90968 / 90238:
 * - msg_signature = sha1(token/timestamp/nonce/msg_encrypt 四值按字典序
 *   升序排序拼接),小写 hex;
 * - AESKey = Base64_Decode(EncodingAESKey + "="),固定 32 字节;
 *   EncodingAESKey 为 43 位 [a-zA-Z0-9];
 * - AES-256-CBC,PKCS#7 填充至 32 字节倍数,IV 取 AESKey 前 16 字节;
 * - 明文结构 = random(16B) + msg_len(4B,网络字节序) + msg + receiveid;
 * - 被动响应包 = Encrypt/MsgSignature/TimeStamp/Nonce 组成的 XML;
 * - 填充为「块大小 32 的 PKCS#7」:AES 分组是 16 字节,OpenSSL 自动填充会
 *   拒绝 17-32 的填充值,加密侧也会多补一整块,必须 setAutoPadding(false)
 *   后手动填充/去填充(官方示例库同理;官方文档示例密文即 30 字节填充)。
 *
 * 【验证】企业微信单测使用官方文档 90968 示例的已知答案测试(KAT)向量:
 * 签名哈希、密文解密、receiveid 校验与明文结构逐项与官方示例对照;公众号
 * 端点复用本内核,由服务端测试覆盖同一向量。
 *
 * 【边界】本内核只含纯函数(无 HTTP/IO/配置读取)。回调端点、URL 验证
 * 挑战、字段映射、重试语义与媒体下载是各厂商服务层的职责;密文大小
 * 限制由接入层负责(与 IMWebhookServer maxBodyBytes 同口径)。
 */

import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto'

/** EncodingAESKey 固定长度:43 位 [a-zA-Z0-9](官方约束)。 */
export const ENCODING_AES_KEY_LENGTH = 43

/** AESKey 固定长度(字节),由 EncodingAESKey 解码而来。 */
export const AES_KEY_BYTES = 32

/** PKCS#7 块大小:官方要求填充至 32 字节倍数。 */
export const BLOCK_SIZE = 32

/** 解密/加密明文总长上限(字节):超大包失败关闭。 */
export const MAX_PLAINTEXT_BYTES = 1024 * 1024

const ENCODING_AES_KEY_RE = new RegExp(`^[A-Za-z0-9]{${ENCODING_AES_KEY_LENGTH}}$`)
const BASE64_STRICT_RE = /^[A-Za-z0-9+/]+={0,2}$/
const HEX40_RE = /^[0-9a-fA-F]{40}$/
const TIMESTAMP_RE = /^\d+$/
const CDATA_CLOSE = ']]>'

export interface WXBizDecryptParams {
  encodingAesKey: string
  token: string
  timestamp: string
  nonce: string
  /** 回调 URL/query 里的 msg_signature(小写 hex sha1)。 */
  msgSignature: string
  /** 回调体里的 msg_encrypt(Base64)。 */
  encrypt: string
  /** receiveid 校验目标:企业微信 = corpid/suiteid/空串,公众号 = appId。 */
  expectedReceiveId: string
}

export type WXBizDecryptFailureReason =
  | 'invalid-aes-key'
  | 'invalid-signature'
  | 'invalid-ciphertext'
  | 'malformed-plaintext'
  | 'receiveid-mismatch'

export type WXBizDecryptResult =
  | { ok: true; msg: string; receiveId: string }
  | { ok: false; reason: WXBizDecryptFailureReason }

export interface WXBizEncryptParams {
  encodingAesKey: string
  token: string
  /** 响应包时间戳(调用方生成)。 */
  timestamp: string
  /** 响应包随机数(调用方生成)。 */
  nonce: string
  /** 写入明文的 receiveid。 */
  receiveId: string
  /** 被动回复消息明文(XML 消息体)。 */
  msg: string
}

export interface WXBizEncryptedReply {
  /** 密文 msg_encrypt(Base64)。 */
  encrypt: string
  /** 响应包签名(小写 hex sha1)。 */
  signature: string
}
/** PKCS#7 填充(块 32):对齐时补满一整块,至少 1 字节。 */
function pkcs7Pad(data: Buffer, blockSize: number): Buffer {
  const padLen = blockSize - (data.length % blockSize)
  return Buffer.concat([data, Buffer.alloc(padLen, padLen)])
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
 * 由 EncodingAESKey 派生 AESKey:校验 43 位字符集后 Base64 解码(key + "="),
 * 必须恰为 32 字节;任何不符返回 null。
 */
export function deriveAesKey(encodingAesKey: string): Buffer | null {
  if (typeof encodingAesKey !== 'string' || !ENCODING_AES_KEY_RE.test(encodingAesKey)) return null
  let key: Buffer
  try {
    key = Buffer.from(encodingAesKey + '=', 'base64')
  } catch {
    return null
  }
  return key.length === AES_KEY_BYTES ? key : null
}

/**
 * 消息签名(官方口径):token/timestamp/nonce/msg_encrypt 四值按字典序升序
 * 排序拼接后 sha1,输出小写 hex。
 */
export function computeMsgSignature(
  token: string,
  timestamp: string,
  nonce: string,
  encrypt: string,
): string {
  const sorted = [token, timestamp, nonce, encrypt].sort()
  return createHash('sha1').update(sorted.join(''), 'utf8').digest('hex')
}

/** 签名校验:恒定时间比较;收到的签名不是 40 位 hex 直接 false。 */
export function verifyMsgSignature(
  expectedSignature: string,
  token: string,
  timestamp: string,
  nonce: string,
  encrypt: string,
): boolean {
  if (typeof expectedSignature !== 'string' || !HEX40_RE.test(expectedSignature)) return false
  const computed = computeMsgSignature(token, timestamp, nonce, encrypt)
  const a = Buffer.from(computed, 'utf8')
  const b = Buffer.from(expectedSignature.toLowerCase(), 'utf8')
  return a.length === b.length && timingSafeEqual(a, b)
}
/**
 * 回调解密(官方 DecryptMsg 一步到位):签名校验 -> Base64 解码 ->
 * AES-256-CBC 解密 -> PKCS#7 去填充 -> 解析 random(16B)+msg_len(4B BE)+
 * msg+receiveid -> 校验 msg_len 与 receiveid。任一步失败返回对应 reason,
 * 不抛异常。
 */
export function decryptCallbackMessage(params: WXBizDecryptParams): WXBizDecryptResult {
  const { encodingAesKey, token, timestamp, nonce, msgSignature, encrypt, expectedReceiveId } = params
  if (
    typeof token !== 'string' || typeof timestamp !== 'string' || typeof nonce !== 'string' ||
    typeof msgSignature !== 'string' || typeof encrypt !== 'string' ||
    typeof expectedReceiveId !== 'string'
  ) {
    return { ok: false, reason: 'invalid-signature' }
  }
  const key = deriveAesKey(encodingAesKey)
  if (!key) return { ok: false, reason: 'invalid-aes-key' }
  if (!verifyMsgSignature(msgSignature, token, timestamp, nonce, encrypt)) {
    return { ok: false, reason: 'invalid-signature' }
  }
  if (!BASE64_STRICT_RE.test(encrypt)) return { ok: false, reason: 'invalid-ciphertext' }
  let aes: Buffer
  try {
    aes = Buffer.from(encrypt, 'base64')
  } catch {
    return { ok: false, reason: 'invalid-ciphertext' }
  }
  if (aes.length === 0 || aes.length % BLOCK_SIZE !== 0) {
    return { ok: false, reason: 'invalid-ciphertext' }
  }
  let decrypted: Buffer
  try {
    // 官方口径:PKCS#7 块大小 32,关闭自动填充后手动去填充(见文件头)
    const decipher = createDecipheriv('aes-256-cbc', key, key.subarray(0, 16)).setAutoPadding(false)
    decrypted = Buffer.concat([decipher.update(aes), decipher.final()])
  } catch {
    return { ok: false, reason: 'invalid-ciphertext' }
  }
  const body = pkcs7Unpad(decrypted, BLOCK_SIZE)
  if (!body) return { ok: false, reason: 'invalid-ciphertext' }
  // 结构:random(16B) + msg_len(4B 网络字节序) + msg + receiveid
  const headerLen = 16 + 4
  if (body.length < headerLen) return { ok: false, reason: 'malformed-plaintext' }
  const msgLen = body.readUInt32BE(16)
  if (msgLen > body.length - headerLen) return { ok: false, reason: 'malformed-plaintext' }
  if (msgLen > MAX_PLAINTEXT_BYTES) return { ok: false, reason: 'malformed-plaintext' }
  const msg = body.subarray(headerLen, headerLen + msgLen).toString('utf8')
  const receiveId = body.subarray(headerLen + msgLen).toString('utf8')
  if (receiveId !== expectedReceiveId) return { ok: false, reason: 'receiveid-mismatch' }
  return { ok: true, msg, receiveId }
}

/**
 * 被动回复加密(官方 EncryptMsg 口径):random(16B)+msg_len+msg+receiveid ->
 * PKCS#7 填充 -> AES-256-CBC 加密 -> Base64,并生成响应包签名。
 * 密钥非法或明文超长返回 null(调用方据此失败关闭,不伪造响应)。
 */
export function encryptPassiveReply(params: WXBizEncryptParams): WXBizEncryptedReply | null {
  const { encodingAesKey, token, timestamp, nonce, receiveId, msg } = params
  if (
    typeof msg !== 'string' || typeof receiveId !== 'string' ||
    typeof token !== 'string' || typeof timestamp !== 'string' || typeof nonce !== 'string'
  ) {
    return null
  }
  const key = deriveAesKey(encodingAesKey)
  if (!key) return null
  const msgBytes = Buffer.from(msg, 'utf8')
  const receiveIdBytes = Buffer.from(receiveId, 'utf8')
  if (16 + 4 + msgBytes.length + receiveIdBytes.length > MAX_PLAINTEXT_BYTES) return null
  const lenField = Buffer.alloc(4)
  lenField.writeUInt32BE(msgBytes.length, 0)
  const plain = Buffer.concat([randomBytes(16), lenField, msgBytes, receiveIdBytes])
  // 明文已手动补齐到 32 的倍数;关闭自动填充,避免 final() 再多补一整块
  const cipher = createCipheriv('aes-256-cbc', key, key.subarray(0, 16)).setAutoPadding(false)
  const encrypted = Buffer.concat([cipher.update(pkcs7Pad(plain, BLOCK_SIZE)), cipher.final()])
  const encrypt = encrypted.toString('base64')
  return { encrypt, signature: computeMsgSignature(token, timestamp, nonce, encrypt) }
}

/**
 * 构造被动响应包(官方《接收消息》XML 格式):Encrypt/MsgSignature/TimeStamp/
 * Nonce。timestamp 必须纯数字;任何值含 ]]> 即拒绝(防 CDATA 逃逸注入)。
 */
export function buildPassiveReplyXml(
  reply: WXBizEncryptedReply,
  timestamp: string,
  nonce: string,
): string | null {
  if (typeof timestamp !== 'string' || !TIMESTAMP_RE.test(timestamp)) return null
  for (const value of [reply.encrypt, reply.signature, nonce]) {
    if (value.includes(CDATA_CLOSE)) return null
  }
  return [
    '<xml>',
    `<Encrypt><![CDATA[${reply.encrypt}]]></Encrypt>`,
    `<MsgSignature><![CDATA[${reply.signature}]]></MsgSignature>`,
    `<TimeStamp>${timestamp}</TimeStamp>`,
    `<Nonce><![CDATA[${nonce}]]></Nonce>`,
    '</xml>',
  ].join('\n')
}
