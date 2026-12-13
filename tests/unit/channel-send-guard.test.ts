import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'



vi.mock('electron', () => ({

  app: { getPath: vi.fn(() => '/tmp/newworld-sendguard-test') },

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

 * inc-236: 出站发送失败治理 —— 每通道失败冷却 + 发送失败台账(dead letter 语义) + 部分失败语义。

 * 对标 openclaw: channel-health-monitor 重启冷却 / failure-alerts 冷却去重 /

 * ingress-retry-policy 重试预算 + 死信 / deliver-types OutboundDeliveryError 部分失败

 * (活体实取存档 .tmp-build-logs/inc236-research-raw1..7.json,详见 ChannelSendGuard.ts 头注)。

 */

import { ChannelSendGuard, normalizeSendGovernance } from '../../electron/channel/ChannelSendGuard'

import type { SendFailureRecord } from '../../electron/channel/ChannelSendGuard'

import {

  ChunkSendError,

  isChunkSendError,

  sendChunksSequentially,

  SLACK_TEXT_CHUNK_LIMIT,

} from '../../electron/channel/MessageChunker'

import { PlatformMessageNotDispatchedError } from '../../electron/channel/DispatchAccounting'

import { ChannelRouter } from '../../electron/channel/ChannelRouter'

import { EventBus } from '../../electron/runtime/bridge/EventBus'

import { IMConfigStore } from '../../electron/channel/IMConfigStore'

import { SlackChannel } from '../../electron/channel/SlackChannel'

import type { Channel, ChannelMessage, ChannelSendReceipt } from '../../electron/contracts/types'

import type { ChannelMetadata, ChannelKind } from '../../electron/channel/ChannelTypes'



describe('ChannelSendGuard: 冷却状态机(注入时钟)', () => {

  it('连续失败达阈值 → 臂冷却; 窗内 canAttempt 拒绝且 retryAfterMs 倒数', () => {

    let t = 1_000_000

    const guard = new ChannelSendGuard({ failureThreshold: 3, cooldownMs: 60_000, now: () => t })

    expect(guard.canAttempt('c1')).toEqual({ allowed: true, retryAfterMs: 0 })

    guard.recordFailure('c1', new Error('e1'))

    guard.recordFailure('c1', new Error('e2'))

    expect(guard.canAttempt('c1').allowed).toBe(true) // 2 < 3 阈值

    const r3 = guard.recordFailure('c1', new Error('e3'))

    expect(r3.cooldownArmed).toBe(true)

    expect(r3.retryAfterMs).toBe(60_000)

    const gate = guard.canAttempt('c1')

    expect(gate.allowed).toBe(false)

    expect(gate.retryAfterMs).toBe(60_000)

    t += 30_000

    expect(guard.canAttempt('c1')).toEqual({ allowed: false, retryAfterMs: 30_000 })

  })



  it('冷却期满放行探测; 探测失败重臂冷却(half-open 语义)', () => {

    let t = 0

    const guard = new ChannelSendGuard({ failureThreshold: 2, cooldownMs: 10_000, now: () => t })

    guard.recordFailure('c1')

    guard.recordFailure('c1')

    expect(guard.canAttempt('c1').allowed).toBe(false)

    t += 10_000

    expect(guard.canAttempt('c1').allowed).toBe(true) // 探测放行

    const r = guard.recordFailure('c1', new Error('probe failed'))

    expect(r.cooldownArmed).toBe(true)

    expect(guard.canAttempt('c1').retryAfterMs).toBe(10_000) // 重臂

  })



  it('探测成功 → 完全重置(计数与冷却清零)', () => {

    let t = 0

    const guard = new ChannelSendGuard({ failureThreshold: 2, cooldownMs: 10_000, now: () => t })

    guard.recordFailure('c1')

    guard.recordFailure('c1')

    t += 10_000

    guard.recordSuccess('c1')

    expect(guard.canAttempt('c1')).toEqual({ allowed: true, retryAfterMs: 0 })

    expect(guard.getCooldownState('c1')).toEqual({ inCooldown: false, remainingMs: 0, consecutiveFailures: 0 })

  })



  it('通道间隔离: 一个通道的失败不影响另一通道', () => {

    const guard = new ChannelSendGuard({ failureThreshold: 2, cooldownMs: 60_000, now: () => 0 })

    guard.recordFailure('c1')

    guard.recordFailure('c1')

    expect(guard.canAttempt('c1').allowed).toBe(false)

    expect(guard.canAttempt('c2').allowed).toBe(true)

  })



  it('getCooldownState 报告冷却状态与连续失败计数', () => {

    let t = 0

    const guard = new ChannelSendGuard({ failureThreshold: 3, cooldownMs: 60_000, now: () => t })

    guard.recordFailure('c1')

    expect(guard.getCooldownState('c1')).toEqual({ inCooldown: false, remainingMs: 0, consecutiveFailures: 1 })

    guard.recordFailure('c1')

    guard.recordFailure('c1')

    expect(guard.getCooldownState('c1')).toEqual({ inCooldown: true, remainingMs: 60_000, consecutiveFailures: 3 })

    t += 60_000

    expect(guard.getCooldownState('c1')).toEqual({ inCooldown: false, remainingMs: 0, consecutiveFailures: 3 })

  })



  it('未知通道状态: 允许发送 + 全零', () => {

    const guard = new ChannelSendGuard()

    expect(guard.canAttempt('ghost')).toEqual({ allowed: true, retryAfterMs: 0 })

    expect(guard.getCooldownState('ghost')).toEqual({ inCooldown: false, remainingMs: 0, consecutiveFailures: 0 })

  })



  it('参数校验: 阈值/冷却/上限非法即抛', () => {

    expect(() => new ChannelSendGuard({ failureThreshold: 0 })).toThrow()

    expect(() => new ChannelSendGuard({ cooldownMs: -1 })).toThrow()

    expect(() => new ChannelSendGuard({ maxLedgerEntries: 0 })).toThrow()

  })

})



describe('ChannelSendGuard: 失败台账(dead letter 语义)', () => {

  it('最终失败入台账: 错误文本 + cooldownArmed 标志', () => {

    const t = 0

    const guard = new ChannelSendGuard({ failureThreshold: 2, cooldownMs: 60_000, now: () => t })

    guard.recordFailure('c1', new Error('token 失效'))

    const led = guard.ledger()

    expect(led).toHaveLength(1)

    expect(led[0].channelId).toBe('c1')

    expect(led[0].error).toBe('token 失效')

    expect(led[0].partial).toBe(false)

    expect(led[0].cooldownArmed).toBe(false)

    expect(led[0].rejectedByCooldown).toBe(false)

    expect(led[0].ts).toBe(0)

    guard.recordFailure('c1', new Error('token 失效'))

    expect(guard.ledger()[1].cooldownArmed).toBe(true)

    expect(guard.ledger()[1].cooldownRemainingMs).toBe(60_000)

  })



  it('ChunkSendError → 台账携带部分失败信息(sentChunks/totalChunks)', () => {

    const guard = new ChannelSendGuard()

    const err = new ChunkSendError('ChunkSendError: 1/2 chunks sent before failure: boom', 1, 2)

    guard.recordFailure('c1', err)

    const rec = guard.ledger()[0]

    expect(rec.partial).toBe(true)

    expect(rec.sentChunks).toBe(1)

    expect(rec.totalChunks).toBe(2)

    expect(isChunkSendError(err)).toBe(true)

    expect(isChunkSendError(new Error('plain'))).toBe(false)

  })



  it('冷却拒绝入台账(rejectedByCooldown)且不延长冷却', () => {

    let t = 0

    const guard = new ChannelSendGuard({ failureThreshold: 2, cooldownMs: 60_000, now: () => t })

    guard.recordFailure('c1')

    guard.recordFailure('c1')

    guard.recordCooldownRejection('c1', 60_000)

    t += 59_000

    // 拒绝发生在 t=0, 若拒绝延长冷却则此处仍拒绝; 实际冷却止于 t=60000 → 仍拒绝但剩余 1s

    expect(guard.canAttempt('c1')).toEqual({ allowed: false, retryAfterMs: 1_000 })

    const rec = guard.ledger().find((r) => r.rejectedByCooldown)

    expect(rec).toBeDefined()

    expect(rec?.error).toContain('cooldown')

    t += 1_000

    expect(guard.canAttempt('c1').allowed).toBe(true) // 冷却按自身计时器有界, 未被拒绝延长

  })



  it('台账 FIFO 上限: 超出上限丢最旧', () => {

    const guard = new ChannelSendGuard({ maxLedgerEntries: 3 })

    for (let i = 1; i <= 5; i++) guard.recordFailure('c1', new Error('e' + i))

    const led = guard.ledger()

    expect(led).toHaveLength(3)

    expect(led.map((r) => r.error)).toEqual(['e3', 'e4', 'e5'])

  })



  it('ledgerFor 按通道过滤; reset 清空', () => {

    const guard = new ChannelSendGuard()

    guard.recordFailure('c1', new Error('a'))

    guard.recordFailure('c2', new Error('b'))

    expect(guard.ledgerFor('c1')).toHaveLength(1)

    expect(guard.ledgerFor('c1')[0].error).toBe('a')

    guard.reset()

    expect(guard.ledger()).toHaveLength(0)

    expect(guard.canAttempt('c1').allowed).toBe(true)

  })

})



describe('sendChunksSequentially: 部分失败语义', () => {

  it('全部块按序发送(顺序保真)', async () => {

    const order: number[] = []

    await sendChunksSequentially(['a', 'b', 'c'], async (chunk, i) => {

      order.push(i)

      expect(chunk).toBe(['a', 'b', 'c'][i])

    })

    expect(order).toEqual([0, 1, 2])

  })



  it('首块失败 → sentChunks=0, message 含原文与块计数', async () => {

    await expect(

      sendChunksSequentially(['a', 'b'], async () => {

        throw new Error('网络超时')

      }),

    ).rejects.toMatchObject({ name: 'ChunkSendError', sentChunks: 0, totalChunks: 2 })

    try {

      await sendChunksSequentially(['a'], async () => {

        throw new Error('网络超时')

      })

    } catch (e) {

      expect((e as Error).message).toContain('网络超时')

      expect((e as Error).message).toContain('0/1')

      expect((e as ChunkSendError).cause).toBeInstanceOf(Error)

    }

  })



  it('中间块失败 → sentChunks=已发块数', async () => {

    let n = 0

    await expect(

      sendChunksSequentially(['a', 'b', 'c'], async () => {

        n++

        if (n === 3) throw new Error('HTTP 500')

      }),

    ).rejects.toMatchObject({ sentChunks: 2, totalChunks: 3 })

  })



  it('sendOne 抛 ChunkSendError → 原样重抛(同一实例)', async () => {

    const inner = new ChunkSendError('inner', 1, 3)

    let caught: unknown

    try {

      await sendChunksSequentially(['a', 'b', 'c'], async (_chunk, i) => {

        if (i === 1) throw inner

      })

    } catch (e) {

      caught = e

    }

    expect(caught).toBe(inner)

  })



  it('空块数组 → 0 次调用', async () => {

    let calls = 0

    await sendChunksSequentially([], async () => {

      calls++

    })

    expect(calls).toBe(0)

  })

})



describe('ChannelRouter 集成: 冷却 fail-fast + 部分失败事件 + recordSuccess 重置', () => {

  function makeStubChannel(id: string, sendImpl: (msg: ChannelMessage) => Promise<ChannelSendReceipt | undefined>): Channel {

    return {

      id,

      send: sendImpl,

      onMessage: () => ({ dispose: () => {} }),

      healthCheck: async () => ({ healthy: true }),

    }

  }



  function makeMeta(id: string, kind: ChannelKind = 'im-feishu'): Omit<ChannelMetadata, 'createdAt'> {

    return { id, kind, displayName: id, enabled: true, priority: 50, configRef: 'cfg-' + id }

  }



  beforeEach(() => {

    ;(ChannelRouter as unknown as { instance: ChannelRouter | null }).instance = null

    ;(IMConfigStore as unknown as { instance: unknown }).instance = null

    EventBus.getInstance().clear()

  })



  afterEach(() => {

    vi.unstubAllGlobals()

  })



  it('连续失败达阈值 → 下次发送 fail-fast(0 请求) + send:fail 携带 cooldown + 拒绝入台账', async () => {

    const router = ChannelRouter.getInstance()

    let sends = 0

    router.register(

      makeStubChannel('im-x-1', async () => {

        sends++

        throw new Error('broken channel')

      }),

      makeMeta('im-x-1'),

    )

    // 预臂冷却: 直接经 guard 记满阈值(避免真实重试等待)

    router.sendGuard.recordFailure('im-x-1', new Error('pre-1'))

    router.sendGuard.recordFailure('im-x-1', new Error('pre-2'))

    router.sendGuard.recordFailure('im-x-1', new Error('pre-3'))

    const busSpy = vi.fn()

    EventBus.getInstance().subscribe('im:channel:send:fail', busSpy)

    const result = await router.send('im-x-1', { to: 'u', text: 'hi' })

    expect(result.ok).toBe(false)

    expect(result.error).toContain('cooldown')

    expect(sends).toBe(0) // fail-fast: channel.send 完全未调

    await new Promise((r) => setTimeout(r, 0))

    const arg = busSpy.mock.calls[0][0] as { channelId: string; cooldown: boolean; retryAfterMs: number }

    expect(arg.channelId).toBe('im-x-1')

    expect(arg.cooldown).toBe(true)

    expect(arg.retryAfterMs).toBeGreaterThan(0)

    expect(router.sendGuard.ledgerFor('im-x-1').some((r) => r.rejectedByCooldown)).toBe(true)

  })



  it('成功发送 → guard 计数重置(recordSuccess 接线证据)', async () => {

    const router = ChannelRouter.getInstance()

    router.register(makeStubChannel('im-x-2', async () => {}), makeMeta('im-x-2'))

    router.sendGuard.recordFailure('im-x-2', new Error('a'))

    router.sendGuard.recordFailure('im-x-2', new Error('b'))

    expect(router.sendGuard.getCooldownState('im-x-2').consecutiveFailures).toBe(2)

    const result = await router.send('im-x-2', { to: 'u', text: 'hi' })

    expect(result.ok).toBe(true)

    expect(router.sendGuard.getCooldownState('im-x-2').consecutiveFailures).toBe(0)

  })



  it('ChunkSendError → send:fail 事件携带 partial 信息 + 台账 partial 记录', async () => {

    const router = ChannelRouter.getInstance()

    router.register(

      makeStubChannel('im-x-3', async () => {

        throw new ChunkSendError('ChunkSendError: 1/2 chunks sent before failure: boom', 1, 2)

      }),

      makeMeta('im-x-3'),

    )

    const busSpy = vi.fn()

    EventBus.getInstance().subscribe('im:channel:send:fail', busSpy)

    const result = await router.send('im-x-3', { to: 'u', text: 'hi' })

    expect(result.ok).toBe(false)

    expect(result.error).toContain('1/2')

    await new Promise((r) => setTimeout(r, 0))

    const arg = busSpy.mock.calls[0][0] as { partial?: { sentChunks: number; totalChunks: number } }

    expect(arg.partial).toEqual({ sentChunks: 1, totalChunks: 2 })

    const rec = router.sendGuard.ledgerFor('im-x-3')[0]

    expect(rec.partial).toBe(true)

    expect(rec.sentChunks).toBe(1)

  })

})



describe('inc-236: Slack 分块中途失败 → ChunkSendError 部分信息(真实通道 + fetch 桩)', () => {

  it('9000 字符两块, 第二块平台拒绝 → sentChunks=1/totalChunks=2, 2 次发送 + 1 次对账扫描', async () => {

    IMConfigStore.getInstance().set('im-slack' as never, { enabled: true, botToken: 'xoxb-t' } as never)

    let n = 0

    const mockFetch = vi.fn(async () => {

      n++

      if (n === 1) {

        return {

          ok: true,

          status: 200,

          json: vi.fn().mockResolvedValue({ ok: true, ts: '1700000000.000100' }),

          text: vi.fn().mockResolvedValue(JSON.stringify({ ok: true })),

        } as unknown as Response

      }

      return {

        ok: true,

        status: 200,

        json: vi.fn().mockResolvedValue({ ok: false, error: 'rate_limited' }),

        text: vi.fn().mockResolvedValue(JSON.stringify({ ok: false, error: 'rate_limited' })),

      } as unknown as Response

    })

    vi.stubGlobal('fetch', mockFetch)

    let caught: unknown

    try {

      await new SlackChannel('slack-test').send({ id: 'm1', text: 's'.repeat(9000), channel: 'slack', from: 'u', to: 'C123', ts: 0 } as any)

    } catch (e) {

      caught = e

    }

    expect(isChunkSendError(caught)).toBe(true)

    const err = caught as ChunkSendError

    expect(err.sentChunks).toBe(1)

    expect(err.totalChunks).toBe(2)

    expect(err.message).toContain('SlackChannel: rate_limited')

    expect(n).toBe(3) // 第一块已发 + 第二块失败 + inc-280 歧义失败对账历史扫描一次(无标记 → 原错误保留)

  })

})



describe('inc-239: 台账持久层挂接与重投语义', () => {

  const NOW = 1733999999000



  function recOf(id: string, ts: number): SendFailureRecord {

    return {

      id,

      channelId: 'im-qq',

      ts,

      error: `boom ${id}`,

      partial: false,

      cooldownArmed: false,

      rejectedByCooldown: false,

      cooldownRemainingMs: 0,

      attempts: 1,

    }

  }



  function makeSink(initial: SendFailureRecord[] = []) {

    const sink = {

      initial,

      saved: [] as SendFailureRecord[][],

      saveThrows: false,

      load(_now?: number) {

        return sink.initial.map((r) => ({ ...r }))

      },

      save(records: readonly SendFailureRecord[]) {

        if (sink.saveThrows) throw new Error('disk on fire')

        sink.saved.push(records.map((r) => ({ ...r })))

      },

    }

    return sink

  }



  it('recordFailure 携带待重投载荷且 attempts=1; 挂接持久层后变更即快照', () => {

    const t = NOW

    const guard = new ChannelSendGuard({ now: () => t })

    const sink = makeSink()

    guard.attachLedger(sink)

    guard.recordFailure('im-qq', new Error('HTTP 401: unauthorized'), { to: 'u1', from: 'bot', text: 'hi' })

    const ledger = guard.ledger()

    expect(ledger).toHaveLength(1)

    expect(ledger[0]?.attempts).toBe(1)

    expect(ledger[0]?.payload).toEqual({ to: 'u1', from: 'bot', text: 'hi' })

    expect(sink.saved.length).toBe(1)

    expect(sink.saved[0]).toHaveLength(1)

  })



  it('attachLedger 水合既有快照(按 id 去重、按 ts 排序)并回写快照', () => {

    const t = NOW

    const guard = new ChannelSendGuard({ now: () => t })

    // 磁盘顺序打乱: 新条目在前 —— 水合后必须按 ts 排序

    const sink = makeSink([recOf('fresh', NOW), recOf('old', NOW - 1000)])

    guard.attachLedger(sink)

    expect(guard.ledger().map((r) => r.id)).toEqual(['old', 'fresh'])

    const last = sink.saved[sink.saved.length - 1]

    expect(last.map((r) => r.id)).toEqual(['old', 'fresh'])

  })



  it('removeLedgerEntry 移除并快照空表; 不存在 id 返回 false 且不落盘', () => {

    const t = NOW

    const guard = new ChannelSendGuard({ now: () => t })

    const sink = makeSink()

    guard.attachLedger(sink)

    guard.recordFailure('im-qq', new Error('boom'), { to: 'u', text: 't' })

    const id = guard.ledger()[0]?.id ?? ''

    expect(guard.removeLedgerEntry(id)).toBe(true)

    expect(guard.ledger()).toHaveLength(0)

    expect(sink.saved[sink.saved.length - 1]).toHaveLength(0)

    const savesBefore = sink.saved.length

    expect(guard.removeLedgerEntry('ghost')).toBe(false)

    expect(sink.saved.length).toBe(savesBefore)

  })



  it('markResubmitAttempt 原条目 attempts+1 并刷新错误/时刻(轨迹连续, 不产生新条目)', () => {

    let t = NOW

    const guard = new ChannelSendGuard({ now: () => t })

    const sink = makeSink()

    guard.attachLedger(sink)

    guard.recordFailure('im-qq', new Error('first'), { to: 'u', text: 't' })

    const id = guard.ledger()[0]?.id ?? ''

    t = NOW + 5000

    expect(guard.markResubmitAttempt(id, 'second')).toBe(true)

    const rec = guard.ledger()[0]

    expect(rec?.attempts).toBe(2)

    expect(rec?.error).toBe('second')

    expect(rec?.ts).toBe(NOW + 5000)

    expect(guard.ledger()).toHaveLength(1)

    expect(guard.markResubmitAttempt('ghost')).toBe(false)

  })



  it('reset 清空台账并快照空表; sink 落盘异常不拖垮发送路径(非致命)', () => {

    const t = NOW

    const guard = new ChannelSendGuard({ now: () => t })

    const sink = makeSink()

    guard.attachLedger(sink)

    guard.recordFailure('im-qq', new Error('x'), { to: 'u', text: 't' })

    guard.reset()

    expect(guard.ledger()).toHaveLength(0)

    expect(sink.saved[sink.saved.length - 1]).toHaveLength(0)

    sink.saveThrows = true

    expect(() => guard.recordFailure('im-qq', new Error('y'), { to: 'u', text: 't' })).not.toThrow()

    expect(guard.ledger()).toHaveLength(1)

  })

})


describe('inc-240: snapshotAll 冷却状态快照(UI 可视化真源)', () => {
  const NOW = 1733999999000

  it('无失败历史 → 空快照(不编造健康通道)', () => {
    const guard = new ChannelSendGuard({ now: () => NOW })
    expect(guard.snapshotAll()).toEqual([])
  })

  it('未达阈值 → 行驻留, inCooldown=false, consecutiveFailures 准确', () => {
    const guard = new ChannelSendGuard({ now: () => NOW })
    guard.recordFailure('im-qq', new Error('e1'))
    guard.recordFailure('im-qq', new Error('e2'))
    const snap = guard.snapshotAll()
    expect(snap).toHaveLength(1)
    expect(snap[0]).toMatchObject({ channelId: 'im-qq', inCooldown: false, remainingMs: 0, consecutiveFailures: 2 })
    expect(snap[0]?.cooldownUntil).toBeUndefined()
  })

  it('达阈值臂冷却 → inCooldown + cooldownUntil + remainingMs(注入时钟确定性); 期满行仍驻留', () => {
    let t = NOW
    const guard = new ChannelSendGuard({ now: () => t })
    for (let i = 0; i < 3; i++) {
      guard.recordFailure('im-qq', new Error('e'))
    }
    const snap = guard.snapshotAll()
    expect(snap[0]).toMatchObject({ channelId: 'im-qq', inCooldown: true, remainingMs: 60000, consecutiveFailures: 3 })
    expect(snap[0]?.cooldownUntil).toBe(NOW + 60000)
    // 冷却期满 → inCooldown=false 但行驻留(absence is unknown never fine —— 成功/reset 才清)
    t = NOW + 60000
    const after = guard.snapshotAll()
    expect(after[0]?.inCooldown).toBe(false)
    expect(after[0]?.remainingMs).toBe(0)
    expect(after[0]?.consecutiveFailures).toBe(3)
  })

  it('recordSuccess 清零 → 快照回空; 多通道按 channelId 排序', () => {
    const guard = new ChannelSendGuard({ now: () => NOW })
    guard.recordFailure('im-zoom', new Error('e'))
    guard.recordFailure('im-feishu', new Error('e'))
    expect(guard.snapshotAll().map((s) => s.channelId)).toEqual(['im-feishu', 'im-zoom'])
    guard.recordSuccess('im-feishu')
    expect(guard.snapshotAll().map((s) => s.channelId)).toEqual(['im-zoom'])
  })
})

describe('inc-241: 台账投递确定性接线', () => {
  it('recordFailure HTTP 4xx → definitely-not-delivered; 5xx → possibly-delivered; 平台业务错误 → unknown', () => {
    const guard = new ChannelSendGuard()
    guard.recordFailure('im-qq', new Error('HTTP 401: unauthorized'))
    guard.recordFailure('im-qq', new Error('HTTP 500: server error'))
    guard.recordFailure('im-qq', new Error('WeChatChannel: invalid credential'))
    const l = guard.ledger()
    expect(l[0]?.certainty).toBe('definitely-not-delivered')
    expect(l[1]?.certainty).toBe('possibly-delivered')
    expect(l[2]?.certainty).toBe('unknown')
  })

  it('recordCooldownRejection → definitely-not-delivered(冷却门拒绝, 请求从未发出)', () => {
    const guard = new ChannelSendGuard()
    guard.recordCooldownRejection('im-qq', 30000)
    expect(guard.ledger()[0]?.certainty).toBe('definitely-not-delivered')
  })

  it('ChunkSendError 部分投递 → possibly-delivered; 0 块已发按底层错误分类', () => {
    const guard = new ChannelSendGuard()
    guard.recordFailure('im-slack', new ChunkSendError('partial fail', 1, 2))
    guard.recordFailure('im-slack', new ChunkSendError('HTTP 401: x', 0, 2))
    expect(guard.ledger()[0]?.certainty).toBe('possibly-delivered')
    expect(guard.ledger()[1]?.certainty).toBe('definitely-not-delivered')
  })
})

describe('inc-261: 配置化失败治理(每通道策略 + normalizeSendGovernance)', () => {
  it('normalizeSendGovernance: 合法字段原样通过(边界值 1/100 与 0/3_600_000 含)', () => {
    expect(normalizeSendGovernance({ failureThreshold: 5, cooldownMs: 30_000 })).toEqual({ failureThreshold: 5, cooldownMs: 30_000 })
    expect(normalizeSendGovernance({ failureThreshold: 100, cooldownMs: 0 })).toEqual({ failureThreshold: 100, cooldownMs: 0 })
  })

  it('normalizeSendGovernance: 非法字段逐项丢弃(非整数/越界/非数字), 部分合法保留合法项', () => {
    expect(normalizeSendGovernance({ failureThreshold: 1.5, cooldownMs: Number.NaN })).toBeUndefined()
    expect(normalizeSendGovernance({ failureThreshold: 0, cooldownMs: -1 })).toBeUndefined()
    expect(normalizeSendGovernance({ failureThreshold: 101 })).toBeUndefined()
    expect(normalizeSendGovernance({ cooldownMs: 3_600_001 })).toBeUndefined()
    expect(normalizeSendGovernance({ failureThreshold: 2, cooldownMs: '60000' })).toEqual({ failureThreshold: 2 })
    expect(normalizeSendGovernance({})).toBeUndefined()
  })

  it('normalizeSendGovernance: 非对象输入诚实 undefined', () => {
    expect(normalizeSendGovernance(null)).toBeUndefined()
    expect(normalizeSendGovernance('sendGovernance')).toBeUndefined()
    expect(normalizeSendGovernance([1, 2])).toBeUndefined()
    expect(normalizeSendGovernance(42)).toBeUndefined()
    expect(normalizeSendGovernance(undefined)).toBeUndefined()
  })

  it('每通道策略: 阈值覆盖只影响本通道(未配置通道保持缺省 3 次)', () => {
    const t = 0
    const guard = new ChannelSendGuard({ now: () => t })
    guard.setChannelPolicy('im-a', { failureThreshold: 1 })
    const a = guard.recordFailure('im-a', new Error('e1'))
    expect(a.cooldownArmed).toBe(true)
    expect(guard.getCooldownState('im-a').inCooldown).toBe(true)
    const b = guard.recordFailure('im-b', new Error('e1'))
    expect(b.cooldownArmed).toBe(false)
    expect(guard.getCooldownState('im-b').inCooldown).toBe(false)
  })

  it('每通道策略: 冷却时长覆盖 + 期满放行探测(half-open)', () => {
    let t = 1_000
    const guard = new ChannelSendGuard({ now: () => t })
    guard.setChannelPolicy('im-a', { failureThreshold: 1, cooldownMs: 500 })
    guard.recordFailure('im-a', new Error('e1'))
    expect(guard.canAttempt('im-a')).toEqual({ allowed: false, retryAfterMs: 500 })
    t += 500
    expect(guard.canAttempt('im-a').allowed).toBe(true)
  })

  it('clearChannelPolicy: 清除后回落缺省(3 次 / 60s)', () => {
    const guard = new ChannelSendGuard()
    guard.setChannelPolicy('im-a', { failureThreshold: 1, cooldownMs: 1_000 })
    expect(guard.getEffectivePolicy('im-a')).toEqual({ failureThreshold: 1, cooldownMs: 1_000 })
    guard.clearChannelPolicy('im-a')
    expect(guard.getEffectivePolicy('im-a')).toEqual({ failureThreshold: 3, cooldownMs: 60_000 })
    expect(guard.recordFailure('im-a', new Error('e')).cooldownArmed).toBe(false)
    expect(guard.recordFailure('im-a', new Error('e')).cooldownArmed).toBe(false)
    expect(guard.recordFailure('im-a', new Error('e')).cooldownArmed).toBe(true)
  })

  it('setChannelPolicy 严格校验: 非法值即抛(与构造器同纪律)', () => {
    const guard = new ChannelSendGuard()
    expect(() => guard.setChannelPolicy('im-a', { failureThreshold: 0 })).toThrow()
    expect(() => guard.setChannelPolicy('im-a', { failureThreshold: 1.5 })).toThrow()
    expect(() => guard.setChannelPolicy('im-a', { cooldownMs: -1 })).toThrow()
    expect(() => guard.setChannelPolicy('im-a', { cooldownMs: Number.NaN })).toThrow()
    expect(() => guard.setChannelPolicy('im-a', { failureThreshold: 5 })).not.toThrow()
  })

  it('getEffectivePolicy: 部分覆盖只改覆盖项(其余回落缺省)', () => {
    const guard = new ChannelSendGuard()
    expect(guard.getEffectivePolicy('im-x')).toEqual({ failureThreshold: 3, cooldownMs: 60_000 })
    guard.setChannelPolicy('im-x', { cooldownMs: 5_000 })
    expect(guard.getEffectivePolicy('im-x')).toEqual({ failureThreshold: 3, cooldownMs: 5_000 })
  })

  it('reset: 全量复位含策略覆盖(运行面策略随下次 register 重新应用)', () => {
    const guard = new ChannelSendGuard()
    guard.setChannelPolicy('im-a', { failureThreshold: 1 })
    guard.recordFailure('im-a', new Error('e'))
    guard.reset()
    expect(guard.getEffectivePolicy('im-a')).toEqual({ failureThreshold: 3, cooldownMs: 60_000 })
    expect(guard.getCooldownState('im-a').consecutiveFailures).toBe(0)
  })
})

describe('inc-270: 调度终端核算接线(dispatch accounting wiring)', () => {
  it('recordFailure: 4xx 失败 → dispatch failed/platform_send(与确定性协同)', () => {
    const guard = new ChannelSendGuard()
    guard.recordFailure('im-a', new Error('SlackChannel: HTTP 401 rejected'))
    const entry = guard.ledger()[0]
    expect(entry?.certainty).toBe('definitely-not-delivered')
    expect(entry?.dispatch).toEqual({ outcome: 'failed', stage: 'platform_send', sentBeforeError: false })
  })

  it('recordFailure: 分块部分投递 → dispatch sentBeforeError true(本端事实)', () => {
    const guard = new ChannelSendGuard()
    guard.recordFailure('im-b', new ChunkSendError('partial fail', 1, 2))
    expect(guard.ledger()[0]?.dispatch).toEqual({ outcome: 'unknown', stage: 'platform_send', sentBeforeError: true })
  })

  it('recordFailure: preflight 失败 → dispatch failed/queue(请求从未离开本机)', () => {
    const guard = new ChannelSendGuard()
    guard.recordFailure('im-c', new Error('DingTalkChannel: 通道未启用或未配置'))
    expect(guard.ledger()[0]?.dispatch).toEqual({ outcome: 'failed', stage: 'queue', sentBeforeError: false })
  })

  it('recordCooldownRejection: 冷却门拒绝 → dispatch suppressed/cooldown-gate', () => {
    const guard = new ChannelSendGuard()
    guard.recordCooldownRejection('im-d', 5000)
    const entry = guard.ledger()[0]
    expect(entry?.rejectedByCooldown).toBe(true)
    expect(entry?.dispatch).toEqual({ outcome: 'suppressed', reason: 'cooldown-gate' })
  })

  it('recordNotDispatched: 未派发终端入台账; 不臂冷却; 载荷保留可重投', () => {
    const guard = new ChannelSendGuard({ failureThreshold: 1 })
    const err = new PlatformMessageNotDispatchedError('channel im-e not found before dispatch')
    guard.recordNotDispatched('im-e', err, { to: 'u1', text: 'hi' })
    const entry = guard.ledger()[0]
    expect(entry?.certainty).toBe('definitely-not-delivered')
    expect(entry?.dispatch).toEqual({ outcome: 'failed', stage: 'queue', sentBeforeError: false })
    expect(entry?.payload).toEqual({ to: 'u1', text: 'hi' })
    // 不臂冷却: 无真实通道可保护(与 recordFailure 阈值语义区分)
    expect(guard.getCooldownState('im-e').consecutiveFailures).toBe(0)
    expect(guard.canAttempt('im-e').allowed).toBe(true)
  })
})

describe('inc-282: recordFailure deliveryIdentity 附挂 + payload threadId 透传', () => {
  it('错误对象携带 deliveryIdentity → 台账记录携带(跨尝试对账门数据源)', () => {
    const guard = new ChannelSendGuard()
    const err = Object.assign(new Error('HTTP 500: oops'), { deliveryIdentity: 'inc282-identity-1' })
    guard.recordFailure('im-x', err)
    expect(guard.ledger()[0]?.deliveryIdentity).toBe('inc282-identity-1')
  })

  it('错误无 deliveryIdentity → 字段缺位(旧语义不变)', () => {
    const guard = new ChannelSendGuard()
    guard.recordFailure('im-y', new Error('HTTP 500: oops'))
    expect(guard.ledger()[0]?.deliveryIdentity).toBeUndefined()
  })

  it('recordFailure 无错误参数 → 不崩溃且无身份(防御)', () => {
    const guard = new ChannelSendGuard()
    guard.recordFailure('im-y2')
    expect(guard.ledger()[0]?.deliveryIdentity).toBeUndefined()
  })

  it('payload threadId 透传(重投保留原线程锚点)', () => {
    const guard = new ChannelSendGuard()
    guard.recordFailure('im-z', new Error('HTTP 500: oops'), { to: 'C1', text: 'hi', threadId: '100.1' })
    expect(guard.ledger()[0]?.payload).toEqual({ to: 'C1', text: 'hi', threadId: '100.1' })
  })
})

describe('inc-291: sentChunkIds 部分失败证据(收集 + 台账入记)', () => {
  it('sendOne 返回块 id → ChunkSendError.sentChunkIds 按序收集(sentBeforeError id 全集)', async () => {
    let n = 0
    const err = await sendChunksSequentially(['a', 'b', 'c'], async (_chunk, i) => {
      n++
      if (n === 3) throw new Error('HTTP 500')
      return 'id-' + i
    }).catch((e: unknown) => e)
    expect(isChunkSendError(err)).toBe(true)
    if (isChunkSendError(err)) {
      expect(err.sentChunks).toBe(2)
      expect(err.totalChunks).toBe(3)
      expect(err.sentChunkIds).toEqual(['id-0', 'id-1'])
    }
  })

  it('sendOne void 返回(旧行为兼容) → sentChunkIds 空数组(诚实缺位)', async () => {
    let n = 0
    const err = await sendChunksSequentially(['a', 'b'], async () => {
      n++
      if (n === 2) throw new Error('boom')
    }).catch((e: unknown) => e)
    expect(isChunkSendError(err)).toBe(true)
    if (isChunkSendError(err)) {
      expect(err.sentChunks).toBe(1)
      expect(err.sentChunkIds).toEqual([])
    }
  })

  it('空/空白 id 返回 → 诚实过滤(不编造)', async () => {
    let n = 0
    const err = await sendChunksSequentially(['a', 'b', 'c'], async () => {
      n++
      if (n === 3) throw new Error('boom')
      if (n === 2) return '   '
      return ''
    }).catch((e: unknown) => e)
    expect(isChunkSendError(err)).toBe(true)
    if (isChunkSendError(err)) {
      expect(err.sentChunks).toBe(2)
      expect(err.sentChunkIds).toEqual([])
    }
  })

  it('ChunkSendError 重抛保留 sentChunkIds(同一实例不重建)', async () => {
    const inner = new ChunkSendError('inner', 1, 3, { sentChunkIds: ['x1'] })
    let caught: unknown
    try {
      await sendChunksSequentially(['a', 'b', 'c'], async (_chunk, i) => {
        if (i === 1) throw inner
      })
    } catch (e) {
      caught = e
    }
    expect(caught).toBe(inner)
    expect((caught as ChunkSendError).sentChunkIds).toEqual(['x1'])
  })

  it('recordFailure: ChunkSendError 携带 sentChunkIds → 台账条目入记(拷贝, 不随错误对象数组变异)', () => {
    const guard = new ChannelSendGuard()
    const err = new ChunkSendError('ChunkSendError: 1/2 chunks sent before failure: boom', 1, 2, { sentChunkIds: ['111', '222'] })
    guard.recordFailure('im-slack', err)
    expect(guard.ledger()[0]?.sentChunkIds).toEqual(['111', '222'])
    ;(err.sentChunkIds as string[]).push('333')
    expect(guard.ledger()[0]?.sentChunkIds).toEqual(['111', '222'])
  })

  it('recordFailure: sentChunkIds 空数组 / 非分块错误 → 字段缺位(旧快照语义)', () => {
    const guard = new ChannelSendGuard()
    guard.recordFailure('im-slack', new ChunkSendError('partial fail', 1, 2))
    expect(guard.ledger()[0]?.sentChunkIds).toBeUndefined()
    guard.recordFailure('im-slack', new Error('HTTP 500: oops'))
    expect(guard.ledger()[1]?.sentChunkIds).toBeUndefined()
  })
})

describe('inc-293: 永久投递错误标记入记(recordFailure / markResubmitAttempt)', () => {
  it('平台明确拒绝错误 → 台账条目 permanentError=true', () => {
    const guard = new ChannelSendGuard()
    guard.recordFailure('im-tg', new Error('Telegram sendMessage: API 400 Bad Request: chat not found'), { to: 'u1', text: 'hi' })
    const entry = guard.ledger()[0]
    expect(entry?.permanentError).toBe(true)
  })

  it('瞬态错误 → 字段缺位(诚实缺位不编造)', () => {
    const guard = new ChannelSendGuard()
    guard.recordFailure('im-tg', new Error('Telegram sendMessage: HTTP 502 Bad Gateway'), { to: 'u1', text: 'hi' })
    const entry = guard.ledger()[0]
    expect(entry?.permanentError).toBeUndefined()
  })

  it('markResubmitAttempt 重投失败命中永久模式 → 标记升级(只升不降)', () => {
    const guard = new ChannelSendGuard()
    guard.recordFailure('im-tg', new Error('HTTP 502 boom'), { to: 'u1', text: 'hi' })
    const entry = guard.ledger()[0]
    expect(entry?.permanentError).toBeUndefined()
    guard.markResubmitAttempt(entry!.id, new Error('Bad Request: bot was blocked by the user'))
    const after = guard.ledger().find((r) => r.id === entry!.id)
    expect(after?.permanentError).toBe(true)
    // 后续瞬态重投失败不抹除既有永久标记(历史证明不被单次结果抹除)
    guard.markResubmitAttempt(entry!.id, new Error('HTTP 502 again'))
    const after2 = guard.ledger().find((r) => r.id === entry!.id)
    expect(after2?.permanentError).toBe(true)
  })
})
