/**
 * 企业微信回调加解密内核单测
 *
 * 核心是官方文档《加解密方案说明》(developer.work.weixin.qq.com 文档 90968)
 * 示例的已知答案测试(KAT):签名哈希、密文、receiveid 与明文结构都是厂商
 * 提供的真实向量,实现必须逐字节解出官方明文。另覆盖:密钥派生、篡改拒绝、
 * 畸形密文/明文失败关闭、加解密往返、被动响应包构造与 URL 验证 echo 语义。
 */
import { describe, expect, it } from 'vitest'
import { createCipheriv, createHash, randomBytes } from 'node:crypto'
import type { WechatWorkDecryptParams } from '../../electron/channel/vendor/WechatWorkCallbackCrypto'
import {
  buildWechatWorkPassiveReplyXml,
  computeWechatWorkSignature,
  decryptWechatWorkCallback,
  deriveWechatWorkAesKey,
  encryptWechatWorkPassiveReply,
  verifyWechatWorkSignature,
  WECHAT_WORK_MAX_PLAINTEXT_BYTES,
} from '../../electron/channel/vendor/WechatWorkCallbackCrypto'

// 官方文档 90968 示例参数 —— 厂商真实向量(签名/密文/receiveid/明文均可对照)。
const KAT = {
  token: 'QDG6eK',
  encodingAesKey: 'jWmYm7qr5nMoAUwZRjGtBxmz3KA1tkAj3ykkR6q2B2C',
  timestamp: '1409659813',
  nonce: '1372623149',
  msgSignature: '477715d11cdb4164915debcba66cb864d751f3e6',
  encrypt: 'RypEvHKD8QQKFhvQ6QleEB4J58tiPdvo+rtK1I9qca6aM/wvqnLSV5zEPeusUiX5L5X/0lWfrf0QADHHhGd3QczcdCUpj911L3vg3W/sYYvuJTs3TUUkSUXxaccAS0qhxchrRYt66wiSpGLYL42aM6A8dTT+6k4aSknmPj48kzJs8qLjvd4Xgpue06DOdnLxAUHzM6+kDZ+HMZfJYuR+LtwGc2hgf5gsijff0ekUNXZiqATP7PF5mZxZ3Izoun1s4zG4LUMnvw2r+KqCKIw+3IQH03v+BCA9nMELNqbSf6tiWSrXJB3LAVGUcallcrw8V2t9EL4EhzJWrQUax5wLVMNS0+rUPA3k22Ncx4XXZS9o0MBH27Bo6BpNelZpS+/uh9KsNlY6bHCmJU9p8g7m3fVKn28H3KDYA5Pl/T8Z1ptDAVe0lXdQ2YoyyH2uyPIGHBZZIs2pDBS8R07+qN+E7Q==',
  receiveId: 'wx5823bf96d3bd56c7',
}

// 官方密文解密后的逐字节明文(284 字节,官方示例文本消息)。
const KAT_MSG = '<xml><ToUserName><![CDATA[wx5823bf96d3bd56c7]]></ToUserName>\n<FromUserName><![CDATA[mycreate]]></FromUserName>\n<CreateTime>1409659813</CreateTime>\n<MsgType><![CDATA[text]]></MsgType>\n<Content><![CDATA[hello]]></Content>\n<MsgId>4561255354251345929</MsgId>\n<AgentID>218</AgentID>\n</xml>'

function katDecryptParams(overrides: Partial<WechatWorkDecryptParams> = {}): WechatWorkDecryptParams {
  return {
    encodingAesKey: KAT.encodingAesKey,
    token: KAT.token,
    timestamp: KAT.timestamp,
    nonce: KAT.nonce,
    msgSignature: KAT.msgSignature,
    encrypt: KAT.encrypt,
    expectedReceiveId: KAT.receiveId,
    ...overrides,
  }
}

describe('WechatWorkCallbackCrypto 官方已知答案测试(KAT)', () => {
  it('matches the official documented signature hash', () => {
    const sig = computeWechatWorkSignature(KAT.token, KAT.timestamp, KAT.nonce, KAT.encrypt)
    expect(sig).toBe('477715d11cdb4164915debcba66cb864d751f3e6')
    // 官方文档明示排序拼接顺序:nonce < timestamp < token < encrypt(字典序升序)
    const sortStr = KAT.nonce + KAT.timestamp + KAT.token + KAT.encrypt
    expect(sig).toBe(createHash('sha1').update(sortStr, 'utf8').digest('hex'))
  })

  it('verifies the official signature and rejects tampering', () => {
    expect(verifyWechatWorkSignature(KAT.msgSignature, KAT.token, KAT.timestamp, KAT.nonce, KAT.encrypt)).toBe(true)
    // 签名比较大小写不敏感(hex 口径)
    expect(verifyWechatWorkSignature(KAT.msgSignature.toUpperCase(), KAT.token, KAT.timestamp, KAT.nonce, KAT.encrypt)).toBe(true)
    expect(verifyWechatWorkSignature('0'.repeat(40), KAT.token, KAT.timestamp, KAT.nonce, KAT.encrypt)).toBe(false)
    expect(verifyWechatWorkSignature(KAT.msgSignature, KAT.token, KAT.timestamp, KAT.nonce, KAT.encrypt + 'A')).toBe(false)
    expect(verifyWechatWorkSignature('not-a-hex-signature', KAT.token, KAT.timestamp, KAT.nonce, KAT.encrypt)).toBe(false)
  })

  it('decrypts the official documented ciphertext byte-for-byte', () => {
    const res = decryptWechatWorkCallback(katDecryptParams())
    if (!res.ok) {
      throw new Error('expected ok, got reason=' + res.reason)
    }
    expect(res.msg).toBe(KAT_MSG)
    expect(res.receiveId).toBe('wx5823bf96d3bd56c7')
  })

  it('rejects a wrong receiveId', () => {
    const res = decryptWechatWorkCallback(katDecryptParams({ expectedReceiveId: 'wx0000000000000000' }))
    expect(res).toEqual({ ok: false, reason: 'receiveid-mismatch' })
  })
})

describe('密钥派生与失败关闭', () => {
  it('derives the 32-byte AESKey only from a valid 43-char key', () => {
    const key = deriveWechatWorkAesKey(KAT.encodingAesKey)
    expect(key).not.toBeNull()
    expect(key?.length).toBe(32)
    const badKeys = [
      '',
      'short',
      KAT.encodingAesKey.slice(0, 42),
      KAT.encodingAesKey + 'x',
      KAT.encodingAesKey.slice(0, 20) + '-' + KAT.encodingAesKey.slice(21),
    ]
    for (const bad of badKeys) {
      expect(deriveWechatWorkAesKey(bad)).toBeNull()
    }
    // 解密路径同样失败关闭:非法密钥先于签名被拒
    expect(decryptWechatWorkCallback(katDecryptParams({ encodingAesKey: 'bad' })))
      .toEqual({ ok: false, reason: 'invalid-aes-key' })
  })

  it('fails closed on tampered or malformed ciphertext', () => {
    // 篡改密文一个字符(签名仍按原文) -> 签名拒绝
    const flipped = 'A' + KAT.encrypt.slice(1)
    expect(decryptWechatWorkCallback(katDecryptParams({ encrypt: flipped })))
      .toEqual({ ok: false, reason: 'invalid-signature' })
    // Base64 字符集合法但解码后不是 32 字节倍数(签名自洽) -> invalid-ciphertext
    const badB64 = 'QUJDREVGR0h'
    expect(decryptWechatWorkCallback(katDecryptParams({
      encrypt: badB64,
      msgSignature: computeWechatWorkSignature(KAT.token, KAT.timestamp, KAT.nonce, badB64),
    }))).toEqual({ ok: false, reason: 'invalid-ciphertext' })
    // 字符集非法 -> invalid-ciphertext
    const badChars = 'not-base64!!'
    expect(decryptWechatWorkCallback(katDecryptParams({
      encrypt: badChars,
      msgSignature: computeWechatWorkSignature(KAT.token, KAT.timestamp, KAT.nonce, badChars),
    }))).toEqual({ ok: false, reason: 'invalid-ciphertext' })
    // 长度仍是 32 倍数但解密后填充非法 -> invalid-ciphertext
    const corrupt = flipped.slice(0, -8) + 'AAAAAAAA'
    expect(decryptWechatWorkCallback(katDecryptParams({
      encrypt: corrupt,
      msgSignature: computeWechatWorkSignature(KAT.token, KAT.timestamp, KAT.nonce, corrupt),
    }))).toEqual({ ok: false, reason: 'invalid-ciphertext' })
  })

  it('fails closed on malformed plaintext structure', () => {
    const key = deriveWechatWorkAesKey(KAT.encodingAesKey)
    if (!key) throw new Error('KAT key must derive')
    // 构造 msg_len 远大于实际内容的明文:结构校验必须失败关闭
    const lenField = Buffer.alloc(4)
    lenField.writeUInt32BE(0xfffffff0, 0)
    const plain = Buffer.concat([randomBytes(16), lenField, Buffer.from('x'), Buffer.from(KAT.receiveId)])
    const padLen = 32 - (plain.length % 32)
    const cipher = createCipheriv('aes-256-cbc', key, key.subarray(0, 16)).setAutoPadding(false)
    const padded = Buffer.concat([plain, Buffer.alloc(padLen, padLen)])
    const enc = Buffer.concat([cipher.update(padded), cipher.final()]).toString('base64')
    expect(decryptWechatWorkCallback(katDecryptParams({
      encrypt: enc,
      msgSignature: computeWechatWorkSignature(KAT.token, KAT.timestamp, KAT.nonce, enc),
    }))).toEqual({ ok: false, reason: 'malformed-plaintext' })
  })
})

describe('加解密往返与被动响应包', () => {
  const encryptParams = (msg: string) => ({
    encodingAesKey: KAT.encodingAesKey,
    token: KAT.token,
    timestamp: '1700000000',
    nonce: '42',
    receiveId: KAT.receiveId,
    msg,
  })

  it('round-trips messages of various shapes', () => {
    const cases = [
      '',
      'hello',
      '你好，世界',
      'x'.repeat(31),
      'x'.repeat(32),
      'x'.repeat(1000),
      '<xml><Content><![CDATA[a]]b]]></Content></xml>',
    ]
    for (const msg of cases) {
      const reply = encryptWechatWorkPassiveReply(encryptParams(msg))
      expect(reply).not.toBeNull()
      if (!reply) continue
      const res = decryptWechatWorkCallback({
        encodingAesKey: KAT.encodingAesKey,
        token: KAT.token,
        timestamp: '1700000000',
        nonce: '42',
        msgSignature: reply.signature,
        encrypt: reply.encrypt,
        expectedReceiveId: KAT.receiveId,
      })
      if (!res.ok) throw new Error('round-trip failed for msg len ' + msg.length + ': ' + res.reason)
      expect(res.msg).toBe(msg)
      expect(res.receiveId).toBe(KAT.receiveId)
    }
  })

  it('rejects invalid keys and oversized plaintext on encrypt', () => {
    expect(encryptWechatWorkPassiveReply({ ...encryptParams('m'), encodingAesKey: 'bad' })).toBeNull()
    expect(encryptWechatWorkPassiveReply(encryptParams('x'.repeat(WECHAT_WORK_MAX_PLAINTEXT_BYTES + 1)))).toBeNull()
  })

  it('builds the passive reply XML envelope per the official format', () => {
    const reply = encryptWechatWorkPassiveReply(encryptParams('<xml><Content><![CDATA[hi]]></Content></xml>'))
    expect(reply).not.toBeNull()
    if (!reply) return
    const xml = buildWechatWorkPassiveReplyXml(reply, '1700000000', '42')
    expect(xml).not.toBeNull()
    if (!xml) return
    expect(xml.startsWith('<xml>')).toBe(true)
    expect(xml.trimEnd().endsWith('</xml>')).toBe(true)
    expect(xml).toContain(`<Encrypt><![CDATA[${reply.encrypt}]]></Encrypt>`)
    expect(xml).toContain(`<MsgSignature><![CDATA[${reply.signature}]]></MsgSignature>`)
    expect(xml).toContain('<TimeStamp>1700000000</TimeStamp>')
    expect(xml).toContain('<Nonce><![CDATA[42]]></Nonce>')
    // 响应包签名自洽:内核可验证自己构造的响应
    expect(verifyWechatWorkSignature(reply.signature, KAT.token, '1700000000', '42', reply.encrypt)).toBe(true)
    // 注入与格式防线
    expect(buildWechatWorkPassiveReplyXml(reply, '123<abc', '42')).toBeNull()
    expect(buildWechatWorkPassiveReplyXml({ encrypt: 'a]]>b', signature: reply.signature }, '1700000000', '42')).toBeNull()
    expect(buildWechatWorkPassiveReplyXml(reply, '1700000000', 'n]]>')).toBeNull()
  })

  it('supports URL verification echo semantics (VerifyURL: 签名 + 解密原样返回)', () => {
    const echo = randomBytes(8).toString('hex')
    const reply = encryptWechatWorkPassiveReply(encryptParams(echo))
    expect(reply).not.toBeNull()
    if (!reply) return
    const res = decryptWechatWorkCallback({
      encodingAesKey: KAT.encodingAesKey,
      token: KAT.token,
      timestamp: '1700000000',
      nonce: '42',
      msgSignature: reply.signature,
      encrypt: reply.encrypt,
      expectedReceiveId: KAT.receiveId,
    })
    if (!res.ok) throw new Error('echo decrypt failed: ' + res.reason)
    expect(res.msg).toBe(echo)
  })
})
