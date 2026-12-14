/**
 * 飞书事件订阅加解密内核单测
 *
 * 核心是官方文档《事件解密》Node.js 示例的已知答案测试(KAT)向量:
 * Encrypt Key "test key" 对密文逐字节解出 "hello world";签名期望值按官方
 * 公式 sha256(timestamp+nonce+encrypt_key+原始 body) 以 .NET SHA256 独立
 * 计算后固化,跨实现核对。另覆盖:密钥派生、篡改拒绝、畸形密文失败关闭、
 * 加解密往返(测试侧按官方加密原理五步用自动填充机制独立实现加密,与内核
 * 的手动严格去填充是不同机制)、块边界尺寸与大小上限。
 */
import { describe, expect, it } from 'vitest'
import { createCipheriv, createHash, randomBytes } from 'node:crypto'
import {
  computeFeishuSignature,
  decryptFeishuEvent,
  deriveFeishuAesKey,
  verifyFeishuSignature,
  FEISHU_MAX_ENCRYPT_B64_LENGTH,
  FEISHU_MAX_PLAINTEXT_BYTES,
} from '../../electron/channel/vendor/FeishuCallbackCrypto'

// 官方文档《事件解密》Node.js 示例 —— 厂商真实向量。
const KAT = {
  encryptKey: 'test key',
  encrypt: 'P37w+VZImNgPEO1RBhJ6RtKl7n6zymIbEG1pReEzghk=',
  plaintext: 'hello world',
}

// 签名 KAT:官方公式拼接 '1700000000' + 'nonce-abc' + 'test key' + '{"a":1}',
// 期望值由 .NET SHA256 独立计算(跨实现核对,非本实现自证)。
const SIGN_KAT = {
  timestamp: '1700000000',
  nonce: 'nonce-abc',
  encryptKey: 'test key',
  rawBody: '{"a":1}',
  signature: 'e368e2809609a9c62ce25fdd0a4b332dbf5ca4b2bf10630efc8a984c74b61d42',
}

/** 测试侧按官方加密原理五步加密(自动填充,与内核手动去填充机制不同)。 */
function encryptForTest(encryptKey: string, plaintext: string): string {
  const key = createHash('sha256').update(encryptKey, 'utf8').digest()
  const iv = randomBytes(16)
  const cipher = createCipheriv('aes-256-cbc', key, iv)
  const encrypted = Buffer.concat([cipher.update(Buffer.from(plaintext, 'utf8')), cipher.final()])
  return Buffer.concat([iv, encrypted]).toString('base64')
}

describe('FeishuCallbackCrypto: 官方 KAT', () => {
  it('官方密文逐字节解出官方明文 hello world', () => {
    const res = decryptFeishuEvent({ encryptKey: KAT.encryptKey, encrypt: KAT.encrypt })
    expect(res.ok).toBe(true)
    if (res.ok) expect(res.plaintext).toBe(KAT.plaintext)
  })

  it('computeFeishuSignature 与 .NET 独立计算一致', () => {
    expect(
      computeFeishuSignature(SIGN_KAT.timestamp, SIGN_KAT.nonce, SIGN_KAT.encryptKey, SIGN_KAT.rawBody),
    ).toBe(SIGN_KAT.signature)
  })

  it('verifyFeishuSignature 官方公式签名通过、任何改动拒绝', () => {
    const base = {
      timestamp: SIGN_KAT.timestamp,
      nonce: SIGN_KAT.nonce,
      encryptKey: SIGN_KAT.encryptKey,
      rawBody: SIGN_KAT.rawBody,
      signature: SIGN_KAT.signature,
    }
    expect(verifyFeishuSignature(base)).toBe(true)
    // 大写 hex 同样通过(恒定时间比较前先归一)
    expect(verifyFeishuSignature({ ...base, signature: SIGN_KAT.signature.toUpperCase() })).toBe(true)
    expect(verifyFeishuSignature({ ...base, rawBody: '{"a":2}' })).toBe(false)
    expect(verifyFeishuSignature({ ...base, nonce: 'other-nonce' })).toBe(false)
    expect(verifyFeishuSignature({ ...base, encryptKey: 'other key' })).toBe(false)
  })
})

describe('FeishuCallbackCrypto: 密钥派生', () => {
  it('非空字符串恒派生 32 字节 SHA256', () => {
    const key = deriveFeishuAesKey('test key')
    expect(key?.length).toBe(32)
    expect(key?.toString('hex')).toBe(createHash('sha256').update('test key', 'utf8').digest('hex'))
  })

  it('空串 / 非字符串返回 null', () => {
    expect(deriveFeishuAesKey('')).toBeNull()
    expect(deriveFeishuAesKey(undefined as unknown as string)).toBeNull()
    expect(deriveFeishuAesKey(42 as unknown as string)).toBeNull()
  })
})

describe('FeishuCallbackCrypto: 往返与边界', () => {
  const cases: Array<[string, string]> = [
    ['ASCII 单块', 'hello world'],
    ['中文多字节', '你好世界,飞书事件订阅'],
    ['URL 验证 challenge JSON', JSON.stringify({ challenge: 'ajls384kdjxxxx', token: 'tk', type: 'url_verification' })],
    ['v2.0 事件结构', JSON.stringify({ schema: '2.0', header: { event_id: 'e1', token: 'tk', event_type: 'im.message.receive_v1' }, event: {} })],
    ['空字符串', ''],
    ['块边界 15 字节', 'a'.repeat(15)],
    ['块边界 16 字节', 'a'.repeat(16)],
    ['块边界 17 字节', 'a'.repeat(17)],
    ['多块 1000 字节', 'x'.repeat(1000)],
  ]
  for (const [name, plaintext] of cases) {
    it(`往返: ${name}`, () => {
      const res = decryptFeishuEvent({ encryptKey: 'test key', encrypt: encryptForTest('test key', plaintext) })
      expect(res.ok).toBe(true)
      if (res.ok) expect(res.plaintext).toBe(plaintext)
    })
  }

  it('超过明文上限失败关闭(plaintext-too-large)', () => {
    const huge = 'y'.repeat(FEISHU_MAX_PLAINTEXT_BYTES + 64 * 1024)
    const res = decryptFeishuEvent({ encryptKey: 'test key', encrypt: encryptForTest('test key', huge) })
    expect(res).toEqual({ ok: false, reason: 'plaintext-too-large' })
  })
})

describe('FeishuCallbackCrypto: 失败关闭', () => {
  it('KAT 密文篡改一位即拒绝', () => {
    const idx = 10
    const tampered = (KAT.encrypt[idx] === 'A' ? 'B' : 'A') + KAT.encrypt.slice(idx + 1)
    const res = decryptFeishuEvent({ encryptKey: KAT.encryptKey, encrypt: tampered })
    expect(res.ok).toBe(false)
  })

  it('往返密文篡改一位即拒绝', () => {
    const encrypt = encryptForTest('test key', 'hello world')
    const idx = 20
    const flipped = (encrypt[idx] === 'A' ? 'B' : 'A') + encrypt.slice(idx + 1)
    const res = decryptFeishuEvent({ encryptKey: 'test key', encrypt: flipped })
    expect(res.ok).toBe(false)
  })

  it('畸形输入逐项失败关闭', () => {
    expect(decryptFeishuEvent({ encryptKey: '', encrypt: KAT.encrypt })).toEqual({ ok: false, reason: 'invalid-key' })
    expect(decryptFeishuEvent({ encryptKey: 'test key', encrypt: '' })).toEqual({ ok: false, reason: 'invalid-encrypt-input' })
    expect(decryptFeishuEvent({ encryptKey: 'test key', encrypt: 'not base64 !!!' })).toEqual({ ok: false, reason: 'invalid-encrypt-input' })
    expect(decryptFeishuEvent({ encryptKey: 'test key', encrypt: 'A'.repeat(FEISHU_MAX_ENCRYPT_B64_LENGTH + 1) })).toEqual({ ok: false, reason: 'invalid-encrypt-input' })
    expect(decryptFeishuEvent({ encryptKey: 'test key', encrypt: undefined as unknown as string })).toEqual({ ok: false, reason: 'invalid-encrypt-input' })
  })

  it('密文过短 / 非块对齐各报对应 reason', () => {
    const ivOnly = randomBytes(16).toString('base64')
    expect(decryptFeishuEvent({ encryptKey: 'test key', encrypt: ivOnly })).toEqual({ ok: false, reason: 'cipher-too-short' })
    const misaligned = Buffer.concat([randomBytes(16), randomBytes(20)]).toString('base64')
    expect(decryptFeishuEvent({ encryptKey: 'test key', encrypt: misaligned })).toEqual({ ok: false, reason: 'cipher-not-block-aligned' })
  })

  it('块对齐但填充非法的固定密文报 invalid-ciphertext', () => {
    // inc-361: 原 randomBytes 版本有约 1/256 概率随机密文恰解出合法 PKCS#7 填充(flaky);
    // 固化为预验证填充非法的固定候选(padLen=52; sha256 派生确定性字节, 见 .tmp-build-logs/find-fixed-cipher.cjs)。
    const fixedCipher = 'iCghgseJRA3OWbSxHagxpIgoIYLHiUQNzlm0sR2oMaS/iiKUAum++ElpGTaymMeDrVPdpE4A2w+2bRtd1+QutH7GUQRTLuQA8sMsZSD+Nf0='
    const res = decryptFeishuEvent({ encryptKey: 'test key', encrypt: fixedCipher })
    expect(res).toEqual({ ok: false, reason: 'invalid-ciphertext' })
  })

  it('verifyFeishuSignature:空 / 畸形输入失败关闭', () => {
    const base = {
      timestamp: SIGN_KAT.timestamp,
      nonce: SIGN_KAT.nonce,
      encryptKey: SIGN_KAT.encryptKey,
      rawBody: SIGN_KAT.rawBody,
      signature: SIGN_KAT.signature,
    }
    expect(verifyFeishuSignature({ ...base, signature: 'zz' })).toBe(false)
    expect(verifyFeishuSignature({ ...base, signature: '' })).toBe(false)
    expect(verifyFeishuSignature({ ...base, timestamp: '' })).toBe(false)
    expect(verifyFeishuSignature({ ...base, nonce: '' })).toBe(false)
    expect(verifyFeishuSignature({ ...base, encryptKey: '' })).toBe(false)
  })
})
