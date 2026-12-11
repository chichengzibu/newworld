import { describe, expect, it } from 'vitest'
import { createHmac } from 'node:crypto'
import {
  DINGTALK_TIMESTAMP_MAX_SKEW_MS,
  computeDingTalkSign,
  verifyDingTalkSignature,
} from '../../electron/channel/vendor/DingTalkCallbackCrypto'

/** KAT:官方 Java 示例参数,.NET HMACSHA256 独立计算固化(inc-30 跨实现核对)。 */
const KAT_TS = '1577262236757'
const KAT_SECRET = 'this is a secret'
const KAT_SIGN = 'DJrE6qdyVGCQz9z5r2MDuNcNAhwYnuAkyj13cx169CA='

const NOW = 1_700_000_000_000

describe('computeDingTalkSign —— KAT 与输出形状', () => {
  it('官方示例参数向量(.NET HMACSHA256 交叉核对)', () => {
    expect(computeDingTalkSign(KAT_TS, KAT_SECRET)).toBe(KAT_SIGN)
  })

  it('UTF-8 混合密钥向量(.NET HMACSHA256 交叉核对)', () => {
    expect(computeDingTalkSign('1700000000000', '密钥test-secret'))
      .toBe('j82eMxw+b+C1UTR2XZTKohU400e18kQa+SQN1WtA/yY=')
  })

  it('输出为 44 字符标准 Base64(末位 =)且确定', () => {
    const sign = computeDingTalkSign('1699999999999', 'secret-a')
    expect(sign).toMatch(/^[A-Za-z0-9+/]{43}=$/)
    expect(computeDingTalkSign('1699999999999', 'secret-a')).toBe(sign)
  })

  it('与独立 node:crypto 构造路径一致(Buffer 显式 UTF-8 编码)', () => {
    const ts = '1577262236758'
    const secret = 'another-secret-42'
    const independent = createHmac('sha256', Buffer.from(secret, 'utf8'))
      .update(Buffer.from(ts + '\n' + secret, 'utf8'))
      .digest('base64')
    expect(computeDingTalkSign(ts, secret)).toBe(independent)
  })
})

describe('verifyDingTalkSignature —— 官方两步校验', () => {
  const SECRET = 'this is a secret'
  const TS = String(NOW - 1000)
  const VALID_SIGN = computeDingTalkSign(TS, SECRET)

  it('时间戳与签名均通过 → ok', () => {
    expect(verifyDingTalkSignature({
      timestamp: TS,
      sign: VALID_SIGN,
      appSecret: SECRET,
      nowMs: NOW,
    })).toEqual({ ok: true })
  })

  it('时间窗边界:恰好相差 1 小时仍有效', () => {
    expect(verifyDingTalkSignature({
      timestamp: TS,
      sign: VALID_SIGN,
      appSecret: SECRET,
      nowMs: Number(TS) + DINGTALK_TIMESTAMP_MAX_SKEW_MS,
    })).toEqual({ ok: true })
  })

  it('时间戳过期(过去方向超过 1 小时)→ timestamp-expired', () => {
    expect(verifyDingTalkSignature({
      timestamp: TS,
      sign: VALID_SIGN,
      appSecret: SECRET,
      nowMs: Number(TS) + DINGTALK_TIMESTAMP_MAX_SKEW_MS + 1,
    })).toEqual({ ok: false, reason: 'timestamp-expired' })
  })

  it('时间戳超前(未来方向超过 1 小时)→ timestamp-expired', () => {
    expect(verifyDingTalkSignature({
      timestamp: TS,
      sign: VALID_SIGN,
      appSecret: SECRET,
      nowMs: Number(TS) - DINGTALK_TIMESTAMP_MAX_SKEW_MS - 1,
    })).toEqual({ ok: false, reason: 'timestamp-expired' })
  })

  it('签名被篡改一位 → signature-mismatch', () => {
    const mid = Math.floor(VALID_SIGN.length / 2)
    const flip = VALID_SIGN[mid] === 'a' ? 'b' : 'a'
    const tampered = VALID_SIGN.slice(0, mid) + flip + VALID_SIGN.slice(mid + 1)
    expect(verifyDingTalkSignature({
      timestamp: TS,
      sign: tampered,
      appSecret: SECRET,
      nowMs: NOW,
    })).toEqual({ ok: false, reason: 'signature-mismatch' })
  })

  it('签名用错误密钥计算 → signature-mismatch', () => {
    expect(verifyDingTalkSignature({
      timestamp: TS,
      sign: computeDingTalkSign(TS, 'wrong-secret'),
      appSecret: SECRET,
      nowMs: NOW,
    })).toEqual({ ok: false, reason: 'signature-mismatch' })
  })

  it('签名形状非法(非 Base64 字符 / 长度不符)→ signature-mismatch', () => {
    for (const bad of ['short-sign', 'A'.repeat(44), VALID_SIGN.slice(0, 43), '含中文的签名值!!!!!!!']) {
      expect(verifyDingTalkSignature({
        timestamp: TS,
        sign: bad,
        appSecret: SECRET,
        nowMs: NOW,
      })).toEqual({ ok: false, reason: 'signature-mismatch' })
    }
  })

  it('空输入(timestamp/sign/appSecret)→ invalid-input', () => {
    expect(verifyDingTalkSignature({
      timestamp: '', sign: VALID_SIGN, appSecret: SECRET, nowMs: NOW,
    })).toEqual({ ok: false, reason: 'invalid-input' })
    expect(verifyDingTalkSignature({
      timestamp: TS, sign: '', appSecret: SECRET, nowMs: NOW,
    })).toEqual({ ok: false, reason: 'invalid-input' })
    expect(verifyDingTalkSignature({
      timestamp: TS, sign: VALID_SIGN, appSecret: '', nowMs: NOW,
    })).toEqual({ ok: false, reason: 'invalid-input' })
  })

  it('timestamp 含非数字字符 → invalid-timestamp', () => {
    for (const bad of ['abc', '1700000000.5', '-1700000000000', '17e5', ' 1700000000000']) {
      expect(verifyDingTalkSignature({
        timestamp: bad,
        sign: VALID_SIGN,
        appSecret: SECRET,
        nowMs: NOW,
      })).toEqual({ ok: false, reason: 'invalid-timestamp' })
    }
  })

  it('timestamp 超出安全整数范围 → invalid-timestamp', () => {
    expect(verifyDingTalkSignature({
      timestamp: '9'.repeat(30),
      sign: VALID_SIGN,
      appSecret: SECRET,
      nowMs: NOW,
    })).toEqual({ ok: false, reason: 'invalid-timestamp' })
  })

  it('timestamp 为 0(1970,远超时间窗)→ timestamp-expired', () => {
    expect(verifyDingTalkSignature({
      timestamp: '0',
      sign: VALID_SIGN,
      appSecret: SECRET,
      nowMs: NOW,
    })).toEqual({ ok: false, reason: 'timestamp-expired' })
  })

  it('nowMs 缺省取系统当前时间', () => {
    const ts = String(Date.now())
    expect(verifyDingTalkSignature({
      timestamp: ts,
      sign: computeDingTalkSign(ts, SECRET),
      appSecret: SECRET,
    })).toEqual({ ok: true })
  })
})
