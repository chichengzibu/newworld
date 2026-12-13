import { describe, it, expect, beforeEach, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => '/tmp/newworld-channelrouter-test') },
}))

vi.mock('electron-log', () => ({
  default: {
    info: () => {},
    warn: () => {},
    error: () => {},
    debug: () => {},
    transports: { file: { resolvePathFn: () => {}, maxSize: 0, format: '' }, console: { level: 'info' } },
  },
}))

/**
 * inc-261: IMConfigStore mock —— register 路径注入 sendGovernance 配置(无磁盘写, 无跨运行污染);
 * 其余用例 map 为空 → get = undefined → 跟随缺省策略(行为与 inc-236 完全一致)。
 */
const { sendGovernanceConfigs } = vi.hoisted(() => ({
  sendGovernanceConfigs: new Map<string, Record<string, unknown>>(),
}))
vi.mock('../../electron/channel/IMConfigStore', () => ({
  IMConfigStore: {
    getInstance: () => ({
      get: (kind: string) => sendGovernanceConfigs.get(kind),
    }),
  },
}))

/**
 * P2-01: ChannelRouter.send (IM 消息快捷回复)
 *
 * 验证 ChannelRouter:
 * - send 不存在的 channel → ok=false
 * - send 成功 → 调 channel.send + 发布 im:channel:send:ok
 * - send 失败 → 调 channel.send + 发布 im:channel:send:fail
 * - register / unregister / listMetadata
 */

import { ChannelRouter } from '../../electron/channel/ChannelRouter'
import { IMMessageStore } from '../../electron/channel/IMMessageStore'
import { EventBus } from '../../electron/runtime/bridge/EventBus'
import type { Channel, ChannelMessage, ChannelSendReceipt } from '../../electron/contracts/types'
import type { ChannelMetadata, ChannelKind } from '../../electron/channel/ChannelTypes'
import { ChunkSendError } from '../../electron/channel/MessageChunker'

function makeStubChannel(id: string, sendImpl?: (msg: ChannelMessage) => Promise<ChannelSendReceipt | undefined>): Channel {
  return {
    id,
    send: sendImpl ?? (async () => {}),
    onMessage: () => ({ dispose: () => {} }),
    healthCheck: async () => ({ healthy: true }),
  }
}

function makeMeta(id: string, kind: ChannelKind = 'im-feishu'): Omit<ChannelMetadata, 'createdAt'> {
  return { id, kind, displayName: id, enabled: true, priority: 50, configRef: `cfg-${id}` }
}

describe('P2-01: ChannelRouter.send IM 消息快捷回复', () => {
  beforeEach(() => {
    ;(ChannelRouter as unknown as { instance: ChannelRouter | null }).instance = null
    EventBus.getInstance().clear()
  })

  it('singleton', () => {
    const a = ChannelRouter.getInstance()
    const b = ChannelRouter.getInstance()
    expect(a).toBe(b)
  })

  it('send 不存在的 channel → 返回 ok=false 错误信息', async () => {
    const router = ChannelRouter.getInstance()
    const result = await router.send('im-ghost', { to: 'u1', text: 'hi' })
    expect(result.ok).toBe(false)
    expect(result.error).toContain('not found')
  })
  it('inc-270: send 不存在的 channel → 未派发终端入台账(载荷保留可重投, 不臂冷却)', async () => {
    const router = ChannelRouter.getInstance()
    const result = await router.send('im-ghost-270', { to: 'u9', text: 'hello' })
    expect(result.ok).toBe(false)
    expect(result.error).toContain('not found')
    const entry = router.sendGuard.ledger().find((x) => x.channelId === 'im-ghost-270')
    expect(entry).toBeDefined()
    expect(entry?.certainty).toBe('definitely-not-delivered')
    expect(entry?.dispatch).toEqual({ outcome: 'failed', stage: 'queue', sentBeforeError: false })
    expect(entry?.payload).toEqual({ to: 'u9', text: 'hello' })
    expect(router.sendGuard.getCooldownState('im-ghost-270').consecutiveFailures).toBe(0)
  })

  it('send 成功 → 调 channel.send 并发布 im:channel:send:ok 事件', async () => {
    const sendSpy = vi.fn(async () => {})
    const router = ChannelRouter.getInstance()
    const channel = makeStubChannel('im-feishu-1', sendSpy)
    router.register(channel, makeMeta('im-feishu-1', 'im-feishu'))

    const busSpy = vi.fn()
    EventBus.getInstance().subscribe('im:channel:send:ok', busSpy)

    const result = await router.send('im-feishu-1', { to: 'user-1', text: 'Hello' })
    expect(result.ok).toBe(true)
    expect(sendSpy).toHaveBeenCalledOnce()
    expect(sendSpy).toHaveBeenCalledWith({ to: 'user-1', text: 'Hello' })

    // 事件稍后触发,等 microtask flush
    await new Promise((r) => setTimeout(r, 0))
    expect(busSpy).toHaveBeenCalled()
    const callArg = busSpy.mock.calls[0][0] as { channelId: string }
    expect(callArg.channelId).toBe('im-feishu-1')
  })

  it('send 失败 → 返回 ok=false + 发布 im:channel:send:fail 事件', async () => {
    const sendSpy = vi.fn(async () => {
      throw new Error('网络超时')
    })
    const router = ChannelRouter.getInstance()
    const channel = makeStubChannel('im-dingtalk-1', sendSpy)
    router.register(channel, makeMeta('im-dingtalk-1', 'im-dingtalk'))

    const busSpy = vi.fn()
    EventBus.getInstance().subscribe('im:channel:send:fail', busSpy)

    const result = await router.send('im-dingtalk-1', { to: 'u2', text: 'ping' })
    expect(result.ok).toBe(false)
    expect(result.error).toContain('网络超时')

    await new Promise((r) => setTimeout(r, 0))
    expect(busSpy).toHaveBeenCalled()
    const callArg = busSpy.mock.calls[0][0] as { channelId: string; error: string }
    expect(callArg.channelId).toBe('im-dingtalk-1')
    expect(callArg.error).toContain('网络超时')
  })

  it('P3-04: send 失败 → 重试 3 次后失败 (maxAttempts 边界)', async () => {
    const sendSpy = vi.fn(async () => {
      throw new Error('503 service unavailable')
    })
    const router = ChannelRouter.getInstance()
    router.register(makeStubChannel('im-retry-1', sendSpy), makeMeta('im-retry-1', 'im-feishu'))

    const result = await router.send('im-retry-1', { to: 'u', text: 'hi' })
    expect(result.ok).toBe(false)
    expect(sendSpy).toHaveBeenCalledTimes(3) // RetryPolicy maxAttempts=3
  }, 30000) // 重试延迟 ~1s+2s+4s 需 7s

  it('P3-04: send 第 2 次成功 → 立即返回 ok=true,不重试', async () => {
    let count = 0
    const sendSpy = vi.fn(async () => {
      count++
      if (count < 2) throw new Error('network blip') // 'network' → transient → retryable
      return undefined
    })
    const router = ChannelRouter.getInstance()
    router.register(makeStubChannel('im-retry-2', sendSpy), makeMeta('im-retry-2', 'im-feishu'))

    const result = await router.send('im-retry-2', { to: 'u', text: 'hi' })
    expect(result.ok).toBe(true)
    expect(sendSpy).toHaveBeenCalledTimes(2)
  }, 30000)

  it('register / unregister / listMetadata 生命周期', () => {
    const router = ChannelRouter.getInstance()
    router.register(makeStubChannel('im-tg-1'), makeMeta('im-tg-1', 'im-telegram'))
    router.register(makeStubChannel('im-tg-2'), makeMeta('im-tg-2', 'im-telegram'))
    expect(router.listMetadata()).toHaveLength(2)
    expect(router.get('im-tg-1')).toBeDefined()
    expect(router.unregister('im-tg-1')).toBe(true)
    expect(router.get('im-tg-1')).toBeUndefined()
    expect(router.listMetadata()).toHaveLength(1)
  })

  it('listByKind 按通道种类过滤', () => {
    const router = ChannelRouter.getInstance()
    router.register(makeStubChannel('im-feishu-1'), makeMeta('im-feishu-1', 'im-feishu'))
    router.register(makeStubChannel('im-dingtalk-1'), makeMeta('im-dingtalk-1', 'im-dingtalk'))
    router.register(makeStubChannel('im-feishu-2'), makeMeta('im-feishu-2', 'im-feishu'))
    const feishu = router.listByKind('im-feishu')
    expect(feishu).toHaveLength(2)
    expect(feishu.every((m) => m.kind === 'im-feishu')).toBe(true)
  })

  it('重复 register 同一个 channelId → 覆盖 + 警告', () => {
    const router = ChannelRouter.getInstance()
    router.register(makeStubChannel('im-feishu-1'), makeMeta('im-feishu-1', 'im-feishu'))
    router.register(makeStubChannel('im-feishu-1'), makeMeta('im-feishu-1', 'im-feishu'))
    expect(router.listMetadata()).toHaveLength(1)
  })

  it('健康检查所有 channel', async () => {
    const router = ChannelRouter.getInstance()
    router.register(
      makeStubChannel('im-healthy', async () => {}),
      makeMeta('im-healthy', 'im-feishu'),
    )
    router.register(
      {
        id: 'im-bad',
        send: async () => {},
        onMessage: () => ({ dispose: () => {} }),
        healthCheck: async () => ({ healthy: false, error: 'token 失效' }),
      },
      makeMeta('im-bad', 'im-dingtalk'),
    )
    const health = await router.healthCheckAll()
    expect(health['im-healthy']?.healthy).toBe(true)
    expect(health['im-bad']?.healthy).toBe(false)
    expect(health['im-bad']?.error).toBe('token 失效')
  })

  it('send 多个连续消息 → 每次都正确调用 channel.send', async () => {
    const sendSpy = vi.fn(async () => {})
    const router = ChannelRouter.getInstance()
    router.register(makeStubChannel('im-feishu-1', sendSpy), makeMeta('im-feishu-1', 'im-feishu'))

    const r1 = await router.send('im-feishu-1', { to: 'u1', text: 'msg 1' })
    const r2 = await router.send('im-feishu-1', { to: 'u2', text: 'msg 2' })
    const r3 = await router.send('im-feishu-1', { to: 'u3', text: 'msg 3' })

    expect(r1.ok && r2.ok && r3.ok).toBe(true)
    expect(sendSpy).toHaveBeenCalledTimes(3)
  })
})

describe('inc-239: ChannelRouter 死信重投 resendFailed', () => {
  beforeEach(() => {
    ;(ChannelRouter as unknown as { instance: ChannelRouter | null }).instance = null
    EventBus.getInstance().clear()
  })

  it('重投成功 → kind=resubmitted 且条目移出台账(已投递不再是死信)', async () => {
    const router = ChannelRouter.getInstance()
    let fail = true
    router.register(
      makeStubChannel('im-feishu', async () => {
        if (fail) throw new Error('HTTP 401: unauthorized')
      }),
      makeMeta('im-feishu', 'im-feishu'),
    )
    const first = await router.send('im-feishu', { to: 'u1', text: 'hello' })
    expect(first.ok).toBe(false)
    const entry = router.sendGuard.ledger()[0]
    expect(entry?.payload).toEqual({ to: 'u1', text: 'hello' })
    expect(entry?.attempts).toBe(1)
    fail = false
    const res = await router.resendFailed(entry?.id ?? '')
    expect(res.ok).toBe(true)
    expect(res.kind).toBe('resubmitted')
    expect(router.sendGuard.ledger()).toHaveLength(0)
  })

  it('重投失败 → kind=failed, 原条目 attempts+1 且错误刷新(轨迹连续, 新失败另入一条带载荷条目)', async () => {
    const router = ChannelRouter.getInstance()
    let n = 0
    router.register(
      makeStubChannel('im-feishu', async () => {
        n += 1
        throw new Error(`HTTP 401: attempt ${n}`)
      }),
      makeMeta('im-feishu', 'im-feishu'),
    )
    await router.send('im-feishu', { to: 'u1', text: 'hello' })
    const entry = router.sendGuard.ledger()[0]
    const res = await router.resendFailed(entry?.id ?? '')
    expect(res.ok).toBe(false)
    expect(res.kind).toBe('failed')
    const after = router.sendGuard.ledger()
    expect(after).toHaveLength(2)
    const original = after.find((r) => r.id === entry?.id)
    expect(original?.attempts).toBe(2)
    expect(original?.error).toContain('attempt 2')
    expect(original?.payload).toEqual({ to: 'u1', text: 'hello' })
  })

  it('不存在的 id → kind=not-found', async () => {
    const router = ChannelRouter.getInstance()
    const res = await router.resendFailed('ghost-id')
    expect(res.ok).toBe(false)
    expect(res.kind).toBe('not-found')
  })

  it('无保留载荷的条目(冷却拒绝记录) → kind=unrecoverable(openclaw 死信纪律等价)', async () => {
    const router = ChannelRouter.getInstance()
    router.register(
      makeStubChannel('im-feishu', async () => {
        throw new Error('HTTP 401: unauthorized')
      }),
      makeMeta('im-feishu', 'im-feishu'),
    )
    // 3 次失败臂冷却(阈值 3); 第 4 次被冷却门 fail-fast 拒绝 —— 该记录无载荷(未发生真实发送)
    for (let i = 0; i < 3; i += 1) {
      const r = await router.send('im-feishu', { to: 'u1', text: `boom ${i}` })
      expect(r.ok).toBe(false)
    }
    expect(router.sendGuard.getCooldownState('im-feishu').inCooldown).toBe(true)
    const rejected = await router.send('im-feishu', { to: 'u1', text: 'during cooldown' })
    expect(rejected.ok).toBe(false)
    const rejection = router.sendGuard.ledger().find((r) => r.rejectedByCooldown)
    expect(rejection).toBeDefined()
    expect(rejection?.payload).toBeUndefined()
    const res = await router.resendFailed(rejection?.id ?? '')
    expect(res.ok).toBe(false)
    expect(res.kind).toBe('unrecoverable')
  })
})
describe('inc-242: resendFailed 冷却门拒绝不消耗尝试计数(有界自动重投纪律协同)', () => {
  beforeEach(() => {
    ;(ChannelRouter as unknown as { instance: ChannelRouter | null }).instance = null
    EventBus.getInstance().clear()
  })

  it('冷却门拒绝 → send 返回 rejectedByCooldown=true; 手动重投亦被拒且 attempts 不变', async () => {
    const router = ChannelRouter.getInstance()
    router.register(
      makeStubChannel('im-feishu', async () => {
        throw new Error('HTTP 401: unauthorized')
      }),
      makeMeta('im-feishu', 'im-feishu'),
    )
    // 3 次失败臂冷却(阈值 3); HTTP 401 为不可重试错误, 无退避等待
    for (let i = 0; i < 3; i += 1) {
      const r = await router.send('im-feishu', { to: 'u1', text: 'boom ' + i })
      expect(r.ok).toBe(false)
      expect(r.rejectedByCooldown).toBeUndefined()
    }
    expect(router.sendGuard.getCooldownState('im-feishu').inCooldown).toBe(true)
    // 第 4 次发送被冷却门 fail-fast 拒绝(0 请求) —— rejectedByCooldown 标志
    const rejected = await router.send('im-feishu', { to: 'u1', text: 'during cooldown' })
    expect(rejected.ok).toBe(false)
    expect(rejected.rejectedByCooldown).toBe(true)
    // 找真实失败条目(带载荷)手动重投 → 重投发送同样被冷却门拒绝
    const entry = router.sendGuard.ledger().find((r) => r.payload !== undefined && !r.rejectedByCooldown)
    expect(entry).toBeDefined()
    expect(entry?.attempts).toBe(1)
    const res = await router.resendFailed(entry?.id ?? '')
    expect(res.ok).toBe(false)
    expect(res.kind).toBe('failed')
    // 冷却拒绝不构成真实投递尝试 —— attempts 不消耗(openclaw attempts 纪律)
    const after = router.sendGuard.ledger().find((r) => r.id === entry?.id)
    expect(after?.attempts).toBe(1)
  })

  it('非冷却期重投 → 真实投递尝试失败, attempts +1(inc-239 留痕纪律不变)', async () => {
    const router = ChannelRouter.getInstance()
    router.register(
      makeStubChannel('im-feishu-2', async () => {
        throw new Error('HTTP 401: unauthorized')
      }),
      makeMeta('im-feishu-2', 'im-feishu'),
    )
    const first = await router.send('im-feishu-2', { to: 'u2', text: 'boom' })
    expect(first.ok).toBe(false)
    expect(first.rejectedByCooldown).toBeUndefined()
    expect(router.sendGuard.getCooldownState('im-feishu-2').inCooldown).toBe(false)
    const entry = router.sendGuard.ledger().find((r) => r.payload !== undefined && !r.rejectedByCooldown)
    expect(entry).toBeDefined()
    expect(entry?.attempts).toBe(1)
    const res = await router.resendFailed(entry?.id ?? '')
    expect(res.ok).toBe(false)
    expect(res.kind).toBe('failed')
    const after = router.sendGuard.ledger().find((r) => r.id === entry?.id)
    expect(after?.attempts).toBe(2)
  })
})

describe('inc-261: register 应用每通道失败治理策略(IMConfig.sendGovernance)', () => {
  beforeEach(() => {
    sendGovernanceConfigs.clear()
    ;(ChannelRouter as unknown as { instance: ChannelRouter | null }).instance = null
    EventBus.getInstance().clear()
  })

  it('配置 failureThreshold = 1 → 注册即应用: 首次失败即臂冷却', () => {
    sendGovernanceConfigs.set('im-feishu', { sendGovernance: { failureThreshold: 1 } })
    const router = ChannelRouter.getInstance()
    router.register(makeStubChannel('gov-a'), makeMeta('gov-a', 'im-feishu'))
    expect(router.sendGuard.getEffectivePolicy('gov-a')).toEqual({ failureThreshold: 1, cooldownMs: 60_000 })
    const fail = router.sendGuard.recordFailure('gov-a', new Error('e1'))
    expect(fail.cooldownArmed).toBe(true)
  })

  it('无配置 → 缺省策略(3 次 / 60s): 首次失败不臂冷却', () => {
    const router = ChannelRouter.getInstance()
    router.register(makeStubChannel('gov-b'), makeMeta('gov-b', 'im-feishu'))
    expect(router.sendGuard.getEffectivePolicy('gov-b')).toEqual({ failureThreshold: 3, cooldownMs: 60_000 })
    expect(router.sendGuard.recordFailure('gov-b', new Error('e1')).cooldownArmed).toBe(false)
  })

  it('非法配置值 → normalizeSendGovernance 丢弃回落缺省(诚实回落不抛)', () => {
    sendGovernanceConfigs.set('im-feishu', { sendGovernance: { failureThreshold: 0, cooldownMs: -5 } })
    const router = ChannelRouter.getInstance()
    router.register(makeStubChannel('gov-c'), makeMeta('gov-c', 'im-feishu'))
    expect(router.sendGuard.getEffectivePolicy('gov-c')).toEqual({ failureThreshold: 3, cooldownMs: 60_000 })
  })

  it('unregister 清除策略覆盖 → 重注册按当时配置重新应用', () => {
    sendGovernanceConfigs.set('im-feishu', { sendGovernance: { failureThreshold: 1 } })
    const router = ChannelRouter.getInstance()
    router.register(makeStubChannel('gov-d'), makeMeta('gov-d', 'im-feishu'))
    expect(router.sendGuard.getEffectivePolicy('gov-d').failureThreshold).toBe(1)
    router.unregister('gov-d')
    sendGovernanceConfigs.clear()
    router.register(makeStubChannel('gov-d'), makeMeta('gov-d', 'im-feishu'))
    expect(router.sendGuard.getEffectivePolicy('gov-d')).toEqual({ failureThreshold: 3, cooldownMs: 60_000 })
  })
})

describe('inc-282: resendFailed 重投前对账门（跨尝试身份对账）', () => {
  beforeEach(() => {
    ;(ChannelRouter as unknown as { instance: ChannelRouter | null }).instance = null
    EventBus.getInstance().clear()
  })

  function failure(message: string, identity?: string): Error {
    const err = new Error(message)
    if (identity) (err as { deliveryIdentity?: string }).deliveryIdentity = identity
    return err
  }

  function makeReconcilableChannel(
    id: string,
    sendImpl: (msg: ChannelMessage) => Promise<void>,
    reconcileImpl: NonNullable<Channel['reconcileUnknownSend']>,
  ): Channel {
    return {
      ...makeStubChannel(id, sendImpl),
      reconcileUnknownSend: reconcileImpl,
    }
  }

  it('能力 + 台账身份 + 非确定未投递 + 对账证明已发 → kind=reconciled(条目移除, 不再派发, 不发投递事件)', async () => {
    const router = ChannelRouter.getInstance()
    let sendCalls = 0
    let reconcileArgs: { deliveryIdentity: string; channelId: string; threadTs?: string; sentAt: number } | undefined
    const reconcileSpy = vi.fn(async (params: { deliveryIdentity: string; channelId: string; threadTs?: string; sentAt: number }) => {
      reconcileArgs = params
      return { status: 'sent' as const, messageId: '111.222' }
    })
    router.register(
      makeReconcilableChannel('im-slack-x', async () => {
        sendCalls += 1
        throw failure('平台业务错误: 无码级证据', 'inc282-router-identity')
      }, reconcileSpy),
      makeMeta('im-slack-x', 'im-slack'),
    )
    const okSpy = vi.fn()
    EventBus.getInstance().subscribe('im:channel:send:ok', okSpy)
    const first = await router.send('im-slack-x', { to: 'C1', text: 'hi', threadId: '100.1' })
    expect(first.ok).toBe(false)
    const entry = router.sendGuard.ledger()[0]
    expect(entry?.deliveryIdentity).toBe('inc282-router-identity')
    expect(entry?.certainty).toBe('unknown')
    expect(entry?.payload).toEqual({ to: 'C1', text: 'hi', threadId: '100.1' })
    const res = await router.resendFailed(entry?.id ?? '')
    expect(res.ok).toBe(true)
    expect(res.kind).toBe('reconciled')
    expect(router.sendGuard.ledger()).toHaveLength(0)
    expect(sendCalls).toBe(1)
    expect(okSpy).not.toHaveBeenCalled()
    expect(reconcileSpy).toHaveBeenCalledTimes(1)
    expect(reconcileArgs?.deliveryIdentity).toBe('inc282-router-identity')
    expect(reconcileArgs?.channelId).toBe('im-slack-x')
    expect(reconcileArgs?.threadTs).toBe('100.1')
    expect(reconcileArgs?.sentAt).toBe(entry?.ts)
  })

  it('对账未决 → 按原失败路径继续重投(attempts 计数纪律不变)', async () => {
    const router = ChannelRouter.getInstance()
    const reconcileSpy = vi.fn(async () => ({ status: 'unresolved' as const, error: 'no exact marker' }))
    router.register(
      makeReconcilableChannel('im-slack-y', async () => {
        throw failure('平台业务错误: 无码级证据', 'inc282-router-identity-2')
      }, reconcileSpy),
      makeMeta('im-slack-y', 'im-slack'),
    )
    await router.send('im-slack-y', { to: 'C1', text: 'hi' })
    const entry = router.sendGuard.ledger()[0]
    const res = await router.resendFailed(entry?.id ?? '')
    expect(res.ok).toBe(false)
    expect(res.kind).toBe('failed')
    expect(reconcileSpy).toHaveBeenCalledTimes(1)
    const original = router.sendGuard.ledger().find((r) => r.id === entry?.id)
    expect(original?.attempts).toBe(2)
  })

  it('对账抛错 → 非致命, 按原失败路径继续重投', async () => {
    const router = ChannelRouter.getInstance()
    const reconcileSpy = vi.fn(async () => {
      throw new Error('reconcile down')
    })
    router.register(
      makeReconcilableChannel('im-slack-z', async () => {
        throw failure('平台业务错误: 无码级证据', 'inc282-router-identity-3')
      }, reconcileSpy),
      makeMeta('im-slack-z', 'im-slack'),
    )
    await router.send('im-slack-z', { to: 'C1', text: 'hi' })
    const entry = router.sendGuard.ledger()[0]
    const res = await router.resendFailed(entry?.id ?? '')
    expect(res.ok).toBe(false)
    expect(res.kind).toBe('failed')
    expect(reconcileSpy).toHaveBeenCalledTimes(1)
    const original = router.sendGuard.ledger().find((r) => r.id === entry?.id)
    expect(original?.attempts).toBe(2)
  })

  it('确定未投递(HTTP 404) → 不对账, 直接按原路径重投(安全重投语义不变)', async () => {
    const router = ChannelRouter.getInstance()
    const reconcileSpy = vi.fn(async () => ({ status: 'sent' as const, messageId: '111.222' }))
    router.register(
      makeReconcilableChannel('im-slack-w', async () => {
        throw failure('HTTP 404: channel_not_found', 'inc282-router-identity-4')
      }, reconcileSpy),
      makeMeta('im-slack-w', 'im-slack'),
    )
    await router.send('im-slack-w', { to: 'C1', text: 'hi' })
    const entry = router.sendGuard.ledger()[0]
    expect(entry?.certainty).toBe('definitely-not-delivered')
    const res = await router.resendFailed(entry?.id ?? '')
    expect(res.kind).toBe('failed')
    expect(reconcileSpy).not.toHaveBeenCalled()
    const original = router.sendGuard.ledger().find((r) => r.id === entry?.id)
    expect(original?.attempts).toBe(2)
  })

  it('无投递身份 → 不对账(旧语义: 直接重投)', async () => {
    const router = ChannelRouter.getInstance()
    const reconcileSpy = vi.fn(async () => ({ status: 'sent' as const, messageId: '111.222' }))
    router.register(
      makeReconcilableChannel('im-slack-v', async () => {
        throw failure('平台业务错误: 无码级证据')
      }, reconcileSpy),
      makeMeta('im-slack-v', 'im-slack'),
    )
    await router.send('im-slack-v', { to: 'C1', text: 'hi' })
    const entry = router.sendGuard.ledger()[0]
    expect(entry?.deliveryIdentity).toBeUndefined()
    const res = await router.resendFailed(entry?.id ?? '')
    expect(res.kind).toBe('failed')
    expect(reconcileSpy).not.toHaveBeenCalled()
  })

  it('通道无对账能力 → 不对账(即使台账带身份 —— 可选能力纪律)', async () => {
    const router = ChannelRouter.getInstance()
    router.register(
      makeStubChannel('im-slack-u', async () => {
        throw failure('平台业务错误: 无码级证据', 'inc282-router-identity-6')
      }),
      makeMeta('im-slack-u', 'im-slack'),
    )
    await router.send('im-slack-u', { to: 'C1', text: 'hi' })
    const entry = router.sendGuard.ledger()[0]
    expect(entry?.deliveryIdentity).toBe('inc282-router-identity-6')
    const res = await router.resendFailed(entry?.id ?? '')
    expect(res.kind).toBe('failed')
    const original = router.sendGuard.ledger().find((r) => r.id === entry?.id)
    expect(original?.attempts).toBe(2)
  })

  it('重投回放携带 threadId(原线程锚点保留, 对账 threadTs 同源)', async () => {
    const router = ChannelRouter.getInstance()
    const seen: Array<ChannelMessage | undefined> = []
    let reconcileThreadTs: string | undefined
    const reconcileSpy = vi.fn(async (params: { threadTs?: string }) => {
      reconcileThreadTs = params.threadTs
      return { status: 'unresolved' as const, error: 'no exact marker' }
    })
    router.register(
      makeReconcilableChannel('im-slack-t', async (msg) => {
        seen.push(msg)
        throw failure('平台业务错误: 无码级证据', 'inc282-router-identity-7')
      }, reconcileSpy),
      makeMeta('im-slack-t', 'im-slack'),
    )
    await router.send('im-slack-t', { to: 'C1', text: 'hi', threadId: '100.1' })
    const entry = router.sendGuard.ledger()[0]
    expect(entry?.payload).toEqual({ to: 'C1', text: 'hi', threadId: '100.1' })
    const res = await router.resendFailed(entry?.id ?? '')
    expect(res.kind).toBe('failed')
    expect(seen).toHaveLength(2)
    expect(seen[1]?.threadId).toBe('100.1')
    expect(reconcileThreadTs).toBe('100.1')
  })
})


describe('inc-283: 重投复用投递身份 + 对账重复投递结论', () => {
  beforeEach(() => {
    ;(ChannelRouter as unknown as { instance: ChannelRouter | null }).instance = null
    EventBus.getInstance().clear()
  })

  function failure283(message: string, identity?: string): Error {
    const err = new Error(message)
    if (identity) (err as { deliveryIdentity?: string }).deliveryIdentity = identity
    return err
  }

  it('重投回放携带台账投递身份(openclaw queueId 稳定复用等价)', async () => {
    const router = ChannelRouter.getInstance()
    const seen: Array<ChannelMessage | undefined> = []
    router.register(
      makeStubChannel('im-slack-r1', async (msg) => {
        seen.push(msg)
        throw failure283('HTTP 404: channel_not_found', 'inc283-router-identity')
      }),
      makeMeta('im-slack-r1', 'im-slack'),
    )
    await router.send('im-slack-r1', { to: 'C1', text: 'hi' })
    const entry = router.sendGuard.ledger()[0]
    expect(entry?.deliveryIdentity).toBe('inc283-router-identity')
    const res = await router.resendFailed(entry?.id ?? '')
    expect(res.kind).toBe('failed')
    expect(seen).toHaveLength(2)
    expect(seen[1]?.deliveryIdentity).toBe('inc283-router-identity')
  })

  it('对账证明已发且重复投递 -> kind=reconciled 且 duplicated=true(条目终结)', async () => {
    const router = ChannelRouter.getInstance()
    const reconcileSpy = vi.fn(async () => ({ status: 'sent' as const, messageId: '111.222', duplicated: true }))
    router.register(
      {
        ...makeStubChannel('im-slack-r2', async () => {
          throw failure283('平台业务错误: 无码级证据', 'inc283-router-identity-2')
        }),
        reconcileUnknownSend: reconcileSpy,
      },
      makeMeta('im-slack-r2', 'im-slack'),
    )
    await router.send('im-slack-r2', { to: 'C1', text: 'hi' })
    const entry = router.sendGuard.ledger()[0]
    const res = await router.resendFailed(entry?.id ?? '')
    expect(res.ok).toBe(true)
    expect(res.kind).toBe('reconciled')
    expect(res.duplicated).toBe(true)
    expect(router.sendGuard.ledger()).toHaveLength(0)
  })

  it('对账证明已发无重复 -> duplicated 缺位(旧语义不变)', async () => {
    const router = ChannelRouter.getInstance()
    const reconcileSpy = vi.fn(async () => ({ status: 'sent' as const, messageId: '111.222' }))
    router.register(
      {
        ...makeStubChannel('im-slack-r3', async () => {
          throw failure283('平台业务错误: 无码级证据', 'inc283-router-identity-3')
        }),
        reconcileUnknownSend: reconcileSpy,
      },
      makeMeta('im-slack-r3', 'im-slack'),
    )
    await router.send('im-slack-r3', { to: 'C1', text: 'hi' })
    const entry = router.sendGuard.ledger()[0]
    const res = await router.resendFailed(entry?.id ?? '')
    expect(res.ok).toBe(true)
    expect(res.kind).toBe('reconciled')
    expect(res.duplicated).toBeUndefined()
  })
})

describe('inc-288: 平台回执全集回填(出站台账 providerMessageId + providerMessageIds + result platformMessageId)', () => {
  it('通道回报回执全集 → result 返回主 platformMessageId + 台账记录携带 providerMessageId 与 providerMessageIds', async () => {
    const router = ChannelRouter.getInstance()
    router.register(makeStubChannel('im-receipt-1', async () => ({ platformMessageIds: ['om_receipt_1'] })), makeMeta('im-receipt-1', 'im-feishu'))
    const result = await router.send('im-receipt-1', { to: 'oc_1', text: 'hi' })
    expect(result).toEqual({ ok: true, platformMessageId: 'om_receipt_1' })
    const stored = IMMessageStore.getInstance().query({ channelId: 'im-receipt-1', direction: 'out', limit: 10 })
    expect(stored).toHaveLength(1)
    expect(stored[0].message.providerMessageId).toBe('om_receipt_1')
expect(stored[0].message.providerMessageIds).toEqual(['om_receipt_1'])
  })

it('通道回报多块回执全集 → 台账主 id = 首块 + providerMessageIds 全集保序', async () => {
  const router = ChannelRouter.getInstance()
  router.register(makeStubChannel('im-receipt-3', async () => ({ platformMessageIds: ['om_multi_a', 'om_multi_b'] })), makeMeta('im-receipt-3', 'im-feishu'))
  const result = await router.send('im-receipt-3', { to: 'oc_3', text: 'hi' })
  expect(result).toEqual({ ok: true, platformMessageId: 'om_multi_a' })
  const stored = IMMessageStore.getInstance().query({ channelId: 'im-receipt-3', direction: 'out', limit: 10 })
  expect(stored).toHaveLength(1)
  expect(stored[0].message.providerMessageId).toBe('om_multi_a')
  expect(stored[0].message.providerMessageIds).toEqual(['om_multi_a', 'om_multi_b'])
})
  it('通道无法回报 → result 无 platformMessageId + 台账记录原样(不编造)', async () => {
    const router = ChannelRouter.getInstance()
    router.register(makeStubChannel('im-receipt-2', async () => undefined), makeMeta('im-receipt-2', 'im-feishu'))
    const result = await router.send('im-receipt-2', { to: 'oc_2', text: 'hi' })
    expect(result).toEqual({ ok: true })
    const stored = IMMessageStore.getInstance().query({ channelId: 'im-receipt-2', direction: 'out', limit: 10 })
    expect(stored).toHaveLength(1)
    expect(stored[0].message.providerMessageId).toBeUndefined()
  })
})

describe('inc-291: 部分失败事件与台账携带 sentChunkIds', () => {
  beforeEach(() => {
    ;(ChannelRouter as unknown as { instance: ChannelRouter | null }).instance = null
    EventBus.getInstance().clear()
  })

  it('通道抛带 sentChunkIds 的 ChunkSendError → fail 事件 partial 携带 + 台账条目入记', async () => {
    const router = ChannelRouter.getInstance()
    router.register(
      makeStubChannel('im-inc291-1', async () => {
        throw new ChunkSendError('ChunkSendError: 1/2 chunks sent before failure: HTTP 400: bad request', 1, 2, { sentChunkIds: ['111', '222'] })
      }),
      makeMeta('im-inc291-1', 'im-feishu'),
    )
    const busSpy = vi.fn()
    EventBus.getInstance().subscribe('im:channel:send:fail', busSpy)
    const result = await router.send('im-inc291-1', { to: 'u1', text: 'hi' })
    expect(result.ok).toBe(false)
    await new Promise((r) => setTimeout(r, 0))
    expect(busSpy).toHaveBeenCalled()
    const callArg = busSpy.mock.calls[0][0] as { channelId: string; partial?: { sentChunkIds?: string[] } }
    expect(callArg.partial?.sentChunkIds).toEqual(['111', '222'])
    const entry = router.sendGuard.ledger()[0]
    expect(entry?.partial).toBe(true)
    expect(entry?.sentChunkIds).toEqual(['111', '222'])
  })

  it('通道抛无 id 的 ChunkSendError(空数组) → 事件 partial 字段缺位, 台账字段缺位', async () => {
    const router = ChannelRouter.getInstance()
    router.register(
      makeStubChannel('im-inc291-2', async () => {
        throw new ChunkSendError('ChunkSendError: 1/2 chunks sent before failure: HTTP 400: bad request', 1, 2)
      }),
      makeMeta('im-inc291-2', 'im-feishu'),
    )
    const busSpy = vi.fn()
    EventBus.getInstance().subscribe('im:channel:send:fail', busSpy)
    await router.send('im-inc291-2', { to: 'u1', text: 'hi' })
    await new Promise((r) => setTimeout(r, 0))
    const callArg = busSpy.mock.calls[0][0] as { partial?: { sentChunkIds?: string[] } }
    expect(callArg.partial?.sentChunkIds).toBeUndefined()
    expect(router.sendGuard.ledger()[0]?.sentChunkIds).toBeUndefined()
  })
})

describe('inc-292: resendFailed 逐块断点续投(部分失败证据消费)', () => {
  beforeEach(() => {
    ;(ChannelRouter as unknown as { instance: ChannelRouter | null }).instance = null
    EventBus.getInstance().clear()
  })

  it('部分失败 + 通道声明断点能力 → 重投携带 resumeAfterChunks 且成功回报 resumedChunks', async () => {
    const router = ChannelRouter.getInstance()
    let first = true
    let received: ChannelMessage | undefined
    const channel: Channel = {
      id: 'im-tg',
      supportsChunkResume: true,
      send: async (msg) => {
        received = msg
        if (first) {
          first = false
          throw new ChunkSendError('ChunkSendError: 2/5 chunks sent before failure: boom', 2, 5, { sentChunkIds: ['id-1', 'id-2'] })
        }
      },
      onMessage: () => ({ dispose: () => {} }),
      healthCheck: async () => ({ healthy: true }),
    }
    router.register(channel, makeMeta('im-tg', 'im-telegram'))
    await router.send('im-tg', { to: 'u1', text: 'long text' })
    const entry = router.sendGuard.ledger().find((r) => r.partial)
    expect(entry?.sentChunks).toBe(2)
    const res = await router.resendFailed(entry?.id ?? '')
    expect(res.ok).toBe(true)
    expect(res.kind).toBe('resubmitted')
    expect(res.resumedChunks).toBe(2)
    expect(received?.resumeAfterChunks).toBe(2)
    expect(router.sendGuard.ledger().find((r) => r.id === entry?.id)).toBeUndefined()
  })

  it('通道未声明断点能力 → 诚实回落全量回放(不携带 resumeAfterChunks)', async () => {
    const router = ChannelRouter.getInstance()
    let first = true
    let received: ChannelMessage | undefined
    const channel: Channel = {
      id: 'im-tg',
      send: async (msg) => {
        received = msg
        if (first) {
          first = false
          throw new ChunkSendError('ChunkSendError: 2/5 chunks sent before failure: boom', 2, 5, { sentChunkIds: ['id-1', 'id-2'] })
        }
      },
      onMessage: () => ({ dispose: () => {} }),
      healthCheck: async () => ({ healthy: true }),
    }
    router.register(channel, makeMeta('im-tg', 'im-telegram'))
    await router.send('im-tg', { to: 'u1', text: 'long text' })
    const entry = router.sendGuard.ledger().find((r) => r.partial)
    const res = await router.resendFailed(entry?.id ?? '')
    expect(res.ok).toBe(true)
    expect(res.resumedChunks).toBeUndefined()
    expect(received?.resumeAfterChunks).toBeUndefined()
  })

  it('无部分失败证据(常规失败) → 全量回放', async () => {
    const router = ChannelRouter.getInstance()
    let received: ChannelMessage | undefined
    let fail = true
    const failing: Channel = {
      id: 'im-tg',
      supportsChunkResume: true,
      send: async (msg) => {
        if (fail) throw new Error('HTTP 500: boom')
        received = msg
      },
      onMessage: () => ({ dispose: () => {} }),
      healthCheck: async () => ({ healthy: true }),
    }
    router.register(failing, makeMeta('im-tg', 'im-telegram'))
    await router.send('im-tg', { to: 'u1', text: 'text' })
    const entry = router.sendGuard.ledger()[0]
    expect(entry?.partial).toBe(false)
    fail = false
    const res = await router.resendFailed(entry?.id ?? '')
    expect(res.ok).toBe(true)
    expect(res.resumedChunks).toBeUndefined()
    expect(received?.resumeAfterChunks).toBeUndefined()
  })
})

describe('inc-293: 失败事件携带永久错误标记', () => {
  beforeEach(() => {
    ;(ChannelRouter as unknown as { instance: ChannelRouter | null }).instance = null
    EventBus.getInstance().clear()
  })

  it('平台明确拒绝错误 → im:channel:send:fail 事件携带 permanent=true', async () => {
    const router = ChannelRouter.getInstance()
    const events: Array<Record<string, unknown>> = []
    EventBus.getInstance().subscribe('im:channel:send:fail', (payload: unknown) => { events.push(payload as Record<string, unknown>) })
    router.register(
      makeStubChannel('im-tg', async () => {
        throw new Error('Telegram sendMessage: API 400 Bad Request: chat not found')
      }),
      makeMeta('im-tg', 'im-telegram'),
    )
    const r = await router.send('im-tg', { to: 'u1', text: 'hi' })
    expect(r.ok).toBe(false)
    const ev = events.find((e) => e.channelId === 'im-tg')
    expect(ev?.permanent).toBe(true)
    // 台账同步入记永久标记(UI 死信面板消费面)
    const entry = router.sendGuard.ledger().find((rec) => rec.channelId === 'im-tg')
    expect(entry?.permanentError).toBe(true)
  })

  it('瞬态错误 → 事件不携带 permanent 字段(诚实缺位)', async () => {
    const router = ChannelRouter.getInstance()
    const events: Array<Record<string, unknown>> = []
    EventBus.getInstance().subscribe('im:channel:send:fail', (payload: unknown) => { events.push(payload as Record<string, unknown>) })
    router.register(
      makeStubChannel('im-tg', async () => {
        throw new Error('HTTP 502 boom')
      }),
      makeMeta('im-tg', 'im-telegram'),
    )
    await router.send('im-tg', { to: 'u1', text: 'hi' })
    const ev = events.find((e) => e.channelId === 'im-tg')
    expect(ev?.permanent).toBeUndefined()
  })
})
