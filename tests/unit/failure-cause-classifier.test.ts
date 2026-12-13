/**
 * inc-265: 失败原因分类 + 通知签名 —— FailureCauseClassifier 单元测试
 * (openclaw failure-alerts 族「Classified causes ignore changing provider prose」等价;
 * 分类枚举对齐 packages/gateway-protocol/src/failover-reasons.ts 冻结族, 取证见调研文档 inc-265)。
 */
import { describe, it, expect } from 'vitest'
import {
  classifyFailureCause,
  failureNoticeSignature,
  normalizeFailureFingerprint,
} from '../../electron/channel/FailureCauseClassifier'

describe('FCC-1: 原因分类(有序关键词启发式)', () => {
  it('auth 族: 401/403/unauthorized/invalid token/凭证/session expired', () => {
    expect(classifyFailureCause('401 Unauthorized')).toBe('auth')
    expect(classifyFailureCause('Invalid token provided')).toBe('auth')
    expect(classifyFailureCause('凭证失效, 请重新登录')).toBe('auth')
    expect(classifyFailureCause('Session expired')).toBe('auth')
  })

  it('rate-limit 族: 429/rate limit/too many requests/限流/频率', () => {
    expect(classifyFailureCause('429 Too Many Requests')).toBe('rate-limit')
    expect(classifyFailureCause('rate limit exceeded')).toBe('rate-limit')
    expect(classifyFailureCause('请求频率过高')).toBe('rate-limit')
  })

  it('cooldown 族: send cooldown/冷却(ChannelSendGuard 内部拒绝文案)', () => {
    expect(classifyFailureCause('channel im-telegram in send cooldown, 5s remaining')).toBe('cooldown')
    expect(classifyFailureCause('冷却中')).toBe('cooldown')
  })

  it('overloaded 族: 503/overloaded/服务器繁忙', () => {
    expect(classifyFailureCause('503 Service Unavailable')).toBe('overloaded')
    expect(classifyFailureCause('服务器繁忙, 请稍后再试')).toBe('overloaded')
  })

  it('timeout 族: timed out/ETIMEDOUT/超时/deadline exceeded', () => {
    expect(classifyFailureCause('Request timed out')).toBe('timeout')
    expect(classifyFailureCause('ETIMEDOUT')).toBe('timeout')
    expect(classifyFailureCause('连接超时')).toBe('timeout')
  })

  it('network 族: ECONN*/fetch failed/network down/连接/网络', () => {
    expect(classifyFailureCause('ECONNREFUSED 127.0.0.1:443')).toBe('network')
    expect(classifyFailureCause('fetch failed')).toBe('network')
    expect(classifyFailureCause('network down')).toBe('network')
  })

  it('model-config 族: 模型未配置/model_not_found/no model', () => {
    expect(classifyFailureCause('模型未配置')).toBe('model-config')
    expect(classifyFailureCause('model_not_found: gpt-x')).toBe('model-config')
    expect(classifyFailureCause('No model available')).toBe('model-config')
  })

  it('unknown 回落 + 大小写不敏感', () => {
    expect(classifyFailureCause('boom')).toBe('unknown')
    expect(classifyFailureCause('')).toBe('unknown')
    expect(classifyFailureCause('RATE LIMIT EXCEEDED')).toBe('rate-limit')
  })

  it('顺序优先级: 具体规则在前(auth > rate-limit > cooldown > overloaded > timeout > network > model-config)', () => {
    expect(classifyFailureCause('401 rate limit timeout')).toBe('auth')
    expect(classifyFailureCause('rate limit timeout')).toBe('rate-limit')
    expect(classifyFailureCause('connection timed out')).toBe('timeout')
    expect(classifyFailureCause('cooldown after timeout')).toBe('cooldown')
  })
})

describe('FCC-2: 通知签名', () => {
  it('分类命中 → cause:<类别>, 跨文案稳定(openclaw 分类签名等价)', () => {
    expect(failureNoticeSignature('rate limit exceeded (req-a)')).toBe('cause:rate-limit')
    expect(failureNoticeSignature('RATE LIMIT EXCEEDED (req-b) 429')).toBe('cause:rate-limit')
    expect(failureNoticeSignature('模型未配置')).toBe('cause:model-config')
    expect(failureNoticeSignature('模型未配置, 请在设置中配置')).toBe('cause:model-config')
  })

  it('unknown → text:<归一指纹>(空白折叠, 文本级回落)', () => {
    expect(failureNoticeSignature('weird  error')).toBe('text:weird error')
    expect(failureNoticeSignature('weird error #1')).not.toBe(failureNoticeSignature('weird error #2'))
  })

  it('空/纯空白 → 空签名(无法签名, guard 不去重照常通知)', () => {
    expect(failureNoticeSignature('   ')).toBe('')
    expect(failureNoticeSignature('')).toBe('')
  })

  it('normalizeFailureFingerprint 移入后行为不变', () => {
    expect(normalizeFailureFingerprint('  a\t\tb  ')).toBe('a b')
    expect(normalizeFailureFingerprint('   ')).toBe('')
  })
})
