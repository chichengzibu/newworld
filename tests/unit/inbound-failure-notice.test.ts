/**
 * InboundBridge 失败通知治理集成测试(inc-263)
 *
 * 覆盖: 生成失败回执的去重 / 恢复重置 / silent / afterFailures 阈值 / 发送失败诚实回执尝试与窗内 /
 * 每会话覆盖(inc-268, openclaw errorPolicy 层叠等价)。发送失败用例经 vi.spyOn(router, 'send') 控制结果,
 * 避开 RetryPolicy 真实退避等待(1s/2s/4s)。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ChannelRouter } from '../../electron/channel/ChannelRouter'
import { InboundBridge } from '../../electron/channel/InboundBridge'
import type { InboundEvent } from '../../electron/channel/InboundBridge'
import { IMMessageStore } from '../../electron/channel/IMMessageStore'
import { IMConfigStore } from '../../electron/channel/IMConfigStore'
import { EventBus } from '../../electron/runtime/bridge/EventBus'
import type { Channel, ChannelMessage, ChannelHealth, ChannelSendReceipt } from '../../electron/contracts/types'
import type { ChannelMetadata, ChannelKind } from '../../electron/channel/ChannelTypes'

function stubChannel(id: string, sendImpl?: (msg: ChannelMessage) => Promise<ChannelSendReceipt | undefined>): Channel {
  return {
    id,
    send: sendImpl ?? (async () => {}),
    onMessage: () => ({ dispose: () => {} }),
    healthCheck: async (): Promise<ChannelHealth> => ({ healthy: true }),
  }
}

function meta(id: string, kind: ChannelKind): Omit<ChannelMetadata, 'createdAt'> {
  return { id, kind, displayName: id, enabled: true, priority: 1, configRef: id }
}

function inbound(overrides: Partial<InboundEvent> = {}): InboundEvent {
  return {
    channelId: 'im-telegram',
    channelKind: 'im-telegram',
    message: { to: 'chat-777', from: 'user-555', text: '帮我总结一下' },
    allowed: true,
    sanitized: true,
    cleanContent: '帮我总结一下',
    ...overrides,
  }
}

function failedEvents(): Array<{ noticeSuppressed?: string; stage?: string }> {
  const events: Array<{ noticeSuppressed?: string; stage?: string }> = []
  EventBus.getInstance().subscribe('im:channel:reply:failed', (payload) =>
    events.push(payload as { noticeSuppressed?: string; stage?: string }),
  )
  return events
}

beforeEach(() => {
  ;(IMConfigStore as unknown as { instance: unknown }).instance = null
  ;(ChannelRouter as unknown as { instance: ChannelRouter | null }).instance = null
  InboundBridge.reset()
  EventBus.getInstance().clear()
  IMMessageStore.getInstance().clear()
  vi.restoreAllMocks()
})

describe('IFN-1: 生成失败回执治理', () => {
  it('首次回执送达; 同会话二次同因失败 → 抑制(事件携 noticeSuppressed)', async () => {
    const sendSpy = vi.fn(async () => {})
    ChannelRouter.getInstance().register(stubChannel('im-telegram', sendSpy), meta('im-telegram', 'im-telegram'))
    const events = failedEvents()
    const bridge = InboundBridge.getInstance({
      replyGenerator: async () => { throw new Error('模型未配置') },
    })
    await bridge.handle(inbound())
    await bridge.handle(inbound())
    expect(sendSpy).toHaveBeenCalledOnce()
    expect(sendSpy.mock.calls[0][0].text).toContain('模型未配置')
    expect(events).toHaveLength(2)
    expect(events[0].noticeSuppressed).toBeUndefined()
    expect(events[1].noticeSuppressed).toBe('same-fingerprint')
  })

  it('不同原因各自通知(指纹去重非全量抑制)', async () => {
    const sendSpy = vi.fn(async () => {})
    ChannelRouter.getInstance().register(stubChannel('im-telegram', sendSpy), meta('im-telegram', 'im-telegram'))
    let n = 0
    const bridge = InboundBridge.getInstance({
      replyGenerator: async () => { n++; throw new Error(n === 1 ? '限流' : '超时') },
    })
    await bridge.handle(inbound())
    await bridge.handle(inbound())
    expect(sendSpy).toHaveBeenCalledTimes(2)
    expect(sendSpy.mock.calls[0][0].text).toContain('限流')
    expect(sendSpy.mock.calls[1][0].text).toContain('超时')
  })

  it('失败 → 健康恢复 → 同因再失败 → 回执再通知(recovery 重置等价)', async () => {
    const sendSpy = vi.fn(async () => {})
    ChannelRouter.getInstance().register(stubChannel('im-telegram', sendSpy), meta('im-telegram', 'im-telegram'))
    let n = 0
    const bridge = InboundBridge.getInstance({
      replyGenerator: async () => { n++; if (n === 2) return '一切正常'; throw new Error('boom') },
    })
    await bridge.handle(inbound())
    await bridge.handle(inbound())
    await bridge.handle(inbound())
    expect(sendSpy).toHaveBeenCalledTimes(3)
    expect(sendSpy.mock.calls[0][0].text).toContain('暂时无法生成回复')
    expect(sendSpy.mock.calls[1][0].text).toBe('一切正常')
    expect(sendSpy.mock.calls[2][0].text).toContain('暂时无法生成回复')
  })

  it('silent 策略: 不发回执, 事件携 noticeSuppressed=silent', async () => {
    IMConfigStore.getInstance().set('im-telegram', { failureNoticeGovernance: { policy: 'silent' } })
    const sendSpy = vi.fn(async () => {})
    ChannelRouter.getInstance().register(stubChannel('im-telegram', sendSpy), meta('im-telegram', 'im-telegram'))
    const events = failedEvents()
    const bridge = InboundBridge.getInstance({
      replyGenerator: async () => { throw new Error('模型未配置') },
    })
    await bridge.handle(inbound())
    expect(sendSpy).not.toHaveBeenCalled()
    expect(events).toHaveLength(1)
    expect(events[0].noticeSuppressed).toBe('silent')
  })

  it('afterFailures=2: 首次抑制(below-threshold), 第二次通知', async () => {
    IMConfigStore.getInstance().set('im-telegram', { failureNoticeGovernance: { afterFailures: 2 } })
    const sendSpy = vi.fn(async () => {})
    ChannelRouter.getInstance().register(stubChannel('im-telegram', sendSpy), meta('im-telegram', 'im-telegram'))
    const events = failedEvents()
    const bridge = InboundBridge.getInstance({
      replyGenerator: async () => { throw new Error('模型未配置') },
    })
    await bridge.handle(inbound())
    expect(sendSpy).not.toHaveBeenCalled()
    expect(events[0].noticeSuppressed).toBe('below-threshold')
    await bridge.handle(inbound())
    expect(sendSpy).toHaveBeenCalledOnce()
    expect(events[1].noticeSuppressed).toBeUndefined()
  })
})

describe('IFN-2: 发送失败诚实回执', () => {
  it('发送失败 → 尝试回执(router.send 两次, 第二次携发送失败文本)', async () => {
    const router = ChannelRouter.getInstance()
    router.register(stubChannel('im-telegram', async () => {}), meta('im-telegram', 'im-telegram'))
    const sentTexts: string[] = []
    vi.spyOn(router, 'send').mockImplementation(async (_id: string, msg: ChannelMessage) => {
      sentTexts.push(msg.text ?? '')
      if ((msg.text ?? '').includes('发送失败')) return { ok: true }
      return { ok: false, error: 'network down' }
    })
    await InboundBridge.getInstance({ replyGenerator: async () => 'hi' }).handle(inbound())
    expect(sentTexts).toHaveLength(2)
    expect(sentTexts[0]).toBe('hi')
    expect(sentTexts[1]).toContain('消息发送失败')
    expect(sentTexts[1]).toContain('network down')
  })

  it('回执送达臂窗; 同因二次 → 抑制(不再发回执)', async () => {
    const router = ChannelRouter.getInstance()
    router.register(stubChannel('im-telegram', async () => {}), meta('im-telegram', 'im-telegram'))
    const sentTexts: string[] = []
    vi.spyOn(router, 'send').mockImplementation(async (_id: string, msg: ChannelMessage) => {
      sentTexts.push(msg.text ?? '')
      if ((msg.text ?? '').includes('发送失败')) return { ok: true }
      return { ok: false, error: 'network down' }
    })
    const bridge = InboundBridge.getInstance({ replyGenerator: async () => 'hi' })
    await bridge.handle(inbound())
    await bridge.handle(inbound())
    expect(sentTexts).toHaveLength(3)
    expect(sentTexts.filter(t => t.includes('发送失败'))).toHaveLength(1)
  })
})

describe('IFN-3: 签名分类(inc-265)', () => {
  it('provider 文案漂移同原 → 抑制(分类签名等价, 文案微变不产生新签名)', async () => {
    const sendSpy = vi.fn(async () => {})
    ChannelRouter.getInstance().register(stubChannel('im-telegram', sendSpy), meta('im-telegram', 'im-telegram'))
    const events = failedEvents()
    let n = 0
    const bridge = InboundBridge.getInstance({
      replyGenerator: async () => { n++; throw new Error(n === 1 ? 'rate limit exceeded (req-a)' : 'rate limit exceeded (req-b) 429') },
    })
    await bridge.handle(inbound())
    await bridge.handle(inbound())
    expect(sendSpy).toHaveBeenCalledOnce()
    expect(events).toHaveLength(2)
    expect(events[1].noticeSuppressed).toBe('same-fingerprint')
  })

  it('unknown 错误 → 文本指纹回落(不同文本各自通知)', async () => {
    const sendSpy = vi.fn(async () => {})
    ChannelRouter.getInstance().register(stubChannel('im-telegram', sendSpy), meta('im-telegram', 'im-telegram'))
    let n = 0
    const bridge = InboundBridge.getInstance({
      replyGenerator: async () => { n++; throw new Error('weird error #' + n) },
    })
    await bridge.handle(inbound())
    await bridge.handle(inbound())
    expect(sendSpy).toHaveBeenCalledTimes(2)
  })
})

describe('IFN-4: 未送达回执追踪(inc-267, openclaw delivery trace 等价)', () => {
  it('生成失败回执发送失败 → 追踪入态(错误透传)', async () => {
    const router = ChannelRouter.getInstance()
    router.register(stubChannel('im-telegram', async () => {}), meta('im-telegram', 'im-telegram'))
    vi.spyOn(router, 'send').mockImplementation(async () => ({ ok: false, error: 'network down' }))
    const bridge = InboundBridge.getInstance({ replyGenerator: async () => { throw new Error('模型未配置') } })
    await bridge.handle(inbound())
    const traces = bridge.noticeReceiptTraces()
    expect(traces).toHaveLength(1)
    expect(traces[0].scopeKey).toBe('im-telegram|chat-777')
    expect(traces[0].error).toBe('network down')
  })

  it('发送失败回执发送失败 → 追踪入态', async () => {
    const router = ChannelRouter.getInstance()
    router.register(stubChannel('im-telegram', async () => {}), meta('im-telegram', 'im-telegram'))
    vi.spyOn(router, 'send').mockImplementation(async () => ({ ok: false, error: 'send broken' }))
    const bridge = InboundBridge.getInstance({ replyGenerator: async () => 'hi' })
    await bridge.handle(inbound())
    const traces = bridge.noticeReceiptTraces()
    expect(traces).toHaveLength(1)
    expect(traces[0].error).toBe('send broken')
  })

  it('追踪入态后同因重试送达成功 → 追踪清除(隐式重试 + 恢复等价)', async () => {
    const router = ChannelRouter.getInstance()
    router.register(stubChannel('im-telegram', async () => {}), meta('im-telegram', 'im-telegram'))
    let n = 0
    vi.spyOn(router, 'send').mockImplementation(async () => {
      n++
      if (n === 1) return { ok: false, error: 'transient' }
      return { ok: true }
    })
    const bridge = InboundBridge.getInstance({ replyGenerator: async () => { throw new Error('模型未配置') } })
    await bridge.handle(inbound())
    expect(bridge.noticeReceiptTraces()).toHaveLength(1)
    await bridge.handle(inbound())
    expect(bridge.noticeReceiptTraces()).toHaveLength(0)
  })
})

describe('IFN-5: 每会话覆盖(inc-268, openclaw errorPolicy 层叠等价)', () => {
  it('每会话 silent 覆盖: 覆盖会话抑制(事件携 silent), 非覆盖会话照常通知', async () => {
    IMConfigStore.getInstance().set('im-telegram', {
      failureNoticeGovernance: { overrides: { 'chat-888': { policy: 'silent' } } },
    })
    const sendSpy = vi.fn(async () => {})
    ChannelRouter.getInstance().register(stubChannel('im-telegram', sendSpy), meta('im-telegram', 'im-telegram'))
    const events = failedEvents()
    const bridge = InboundBridge.getInstance({
      replyGenerator: async () => { throw new Error('模型未配置') },
    })
    await bridge.handle(inbound({ message: { to: 'chat-888', from: 'user-555', text: 'hi' } }))
    expect(sendSpy).not.toHaveBeenCalled()
    expect(events).toHaveLength(1)
    expect(events[0].noticeSuppressed).toBe('silent')
    await bridge.handle(inbound())
    expect(sendSpy).toHaveBeenCalledOnce()
    expect(sendSpy.mock.calls[0][0].text).toContain('模型未配置')
    expect(events[1].noticeSuppressed).toBeUndefined()
  })

  it('"*" 通配 silent + 精确 always: 精确会话照常通知, 通配会话抑制', async () => {
    IMConfigStore.getInstance().set('im-telegram', {
      failureNoticeGovernance: { overrides: { '*': { policy: 'silent' }, 'chat-777': { policy: 'always' } } },
    })
    const sendSpy = vi.fn(async () => {})
    ChannelRouter.getInstance().register(stubChannel('im-telegram', sendSpy), meta('im-telegram', 'im-telegram'))
    const events = failedEvents()
    const bridge = InboundBridge.getInstance({
      replyGenerator: async () => { throw new Error('模型未配置') },
    })
    await bridge.handle(inbound({ message: { to: 'chat-999', from: 'user-555', text: 'hi' } }))
    expect(sendSpy).not.toHaveBeenCalled()
    expect(events[0].noticeSuppressed).toBe('silent')
    await bridge.handle(inbound())
    expect(sendSpy).toHaveBeenCalledOnce()
    expect(events[1].noticeSuppressed).toBeUndefined()
  })

  it('每会话 afterFailures=2: 首次 below-threshold, 第二次通知', async () => {
    IMConfigStore.getInstance().set('im-telegram', {
      failureNoticeGovernance: { overrides: { 'chat-777': { afterFailures: 2 } } },
    })
    const sendSpy = vi.fn(async () => {})
    ChannelRouter.getInstance().register(stubChannel('im-telegram', sendSpy), meta('im-telegram', 'im-telegram'))
    const events = failedEvents()
    const bridge = InboundBridge.getInstance({
      replyGenerator: async () => { throw new Error('模型未配置') },
    })
    await bridge.handle(inbound())
    expect(sendSpy).not.toHaveBeenCalled()
    expect(events[0].noticeSuppressed).toBe('below-threshold')
    await bridge.handle(inbound())
    expect(sendSpy).toHaveBeenCalledOnce()
    expect(events[1].noticeSuppressed).toBeUndefined()
  })
})

describe('IFN-6: 话题级覆盖(inc-272, openclaw topics 字段合并纪律等价)', () => {
  it('话题级 silent: 带 threadId 的覆盖话题抑制, 同会话无话题照常通知', async () => {
    IMConfigStore.getInstance().set('im-telegram', {
      failureNoticeGovernance: { overrides: { 'chat-777': { topics: { '42': { policy: 'silent' } } } } },
    })
    const sendSpy = vi.fn(async () => {})
    ChannelRouter.getInstance().register(stubChannel('im-telegram', sendSpy), meta('im-telegram', 'im-telegram'))
    const events = failedEvents()
    const bridge = InboundBridge.getInstance({
      replyGenerator: async () => { throw new Error('模型未配置') },
    })
    await bridge.handle(inbound({ message: { to: 'chat-777', from: 'user-555', text: 'hi', threadId: '42' } }))
    expect(sendSpy).not.toHaveBeenCalled()
    expect(events).toHaveLength(1)
    expect(events[0].noticeSuppressed).toBe('silent')
    await bridge.handle(inbound({ message: { to: 'chat-777', from: 'user-555', text: 'hi' } }))
    expect(sendSpy).toHaveBeenCalledOnce()
    expect(events[1].noticeSuppressed).toBeUndefined()
  })

  it('话题通配 silent: '*' 话题键对带 threadId 的消息生效, 无 threadId 不受影响', async () => {
    IMConfigStore.getInstance().set('im-telegram', {
      failureNoticeGovernance: { overrides: { 'chat-777': { topics: { '*': { policy: 'silent' } } } } },
    })
    const sendSpy = vi.fn(async () => {})
    ChannelRouter.getInstance().register(stubChannel('im-telegram', sendSpy), meta('im-telegram', 'im-telegram'))
    const events = failedEvents()
    const bridge = InboundBridge.getInstance({
      replyGenerator: async () => { throw new Error('模型未配置') },
    })
    await bridge.handle(inbound({ message: { to: 'chat-777', from: 'user-555', text: 'hi', threadId: '7' } }))
    expect(sendSpy).not.toHaveBeenCalled()
    expect(events[0].noticeSuppressed).toBe('silent')
    await bridge.handle(inbound({ message: { to: 'chat-777', from: 'user-555', text: 'hi' } }))
    expect(sendSpy).toHaveBeenCalledOnce()
    expect(events[1].noticeSuppressed).toBeUndefined()
  })
})
