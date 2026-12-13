import { describe, it, expect, vi } from 'vitest'

vi.mock('electron-log', () => ({
  default: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, transports: { file: { resolvePathFn: () => {}, maxSize: 0, format: '' }, console: { level: 'info' } } },
}))

/**
 * inc-270: 调度核算 —— 发送终端态结构化分类单元测试。
 * 对标 openclaw deliver-types.ts(PlatformMessageNotDispatchedError + OutboundAuditTerminal 四终端
 * + sentBeforeError 派生)与 audit-event-types.ts 失败阶段枚举; 取证归档 .tmp-build-logs/inc270-research-raw2.json。
 */
import {
  PLATFORM_MESSAGE_NOT_DISPATCHED_CODE,
  PlatformMessageNotDispatchedError,
  isPlatformMessageNotDispatchedError,
  isPlatformMessageRejectedError,
  classifyDispatchTerminal,
  deriveSentBeforeError,
  isDispatchTerminal,
} from '../../electron/channel/DispatchAccounting'
import { ChunkSendError } from '../../electron/channel/MessageChunker'

describe('DA-1: PlatformMessageNotDispatchedError(openclaw 未派发错误等价)', () => {
  it('缺省 retryable true; name/code/cause 如实', () => {
    const cause = new Error('socket died')
    const e = new PlatformMessageNotDispatchedError('sender retired before dispatch', { cause })
    expect(e.retryable).toBe(true)
    expect(e.name).toBe('PlatformMessageNotDispatchedError')
    expect(e.code).toBe(PLATFORM_MESSAGE_NOT_DISPATCHED_CODE)
    expect(e.cause).toBe(cause)
    expect(e).toBeInstanceOf(Error)
  })

  it('retryable false = 平台派发前拒绝; 空消息回落缺省文案', () => {
    const e = new PlatformMessageNotDispatchedError('platform rejected', { retryable: false })
    expect(e.retryable).toBe(false)
    expect(e.message).toBe('platform rejected')
    const empty = new PlatformMessageNotDispatchedError('   ', { retryable: false })
    expect(empty.message).toBe('Platform rejected the message before dispatch')
  })

  it('类型守卫: not-dispatched 与 rejected 判定如实', () => {
    const e = new PlatformMessageNotDispatchedError('x', { retryable: false })
    expect(isPlatformMessageNotDispatchedError(e)).toBe(true)
    expect(isPlatformMessageRejectedError(e)).toBe(true)
    const retryable = new PlatformMessageNotDispatchedError('y')
    expect(isPlatformMessageNotDispatchedError(retryable)).toBe(true)
    expect(isPlatformMessageRejectedError(retryable)).toBe(false)
    expect(isPlatformMessageNotDispatchedError(new Error('plain'))).toBe(false)
    expect(isPlatformMessageRejectedError(undefined)).toBe(false)
  })
})

describe('DA-2: classifyDispatchTerminal 抑制与未派发', () => {
  it('冷却门拒绝 → suppressed/cooldown-gate(即使错误文本为 5xx —— 门判定优先)', () => {
    const t = classifyDispatchTerminal(new Error('HTTP 500 upstream'), { rejectedByCooldown: true })
    expect(t).toEqual({ outcome: 'suppressed', reason: 'cooldown-gate' })
  })

  it('通道缺位 → suppressed/channel-missing', () => {
    const t = classifyDispatchTerminal(new Error('channel x not found'), { channelMissing: true })
    expect(t).toEqual({ outcome: 'suppressed', reason: 'channel-missing' })
  })

  it('冷却门与通道缺位同时给出时冷却门优先(判定顺序钉住)', () => {
    const t = classifyDispatchTerminal(undefined, { rejectedByCooldown: true, channelMissing: true })
    expect((t as { reason?: string }).reason).toBe('cooldown-gate')
  })

  it('not-dispatched 错误 → failed/queue/sentBeforeError false(retryable 留在错误自身)', () => {
    const e = new PlatformMessageNotDispatchedError('sender retired before request dispatch')
    expect(classifyDispatchTerminal(e)).toEqual({ outcome: 'failed', stage: 'queue', sentBeforeError: false })
    const rejected = new PlatformMessageNotDispatchedError('platform rejected', { retryable: false })
    expect(classifyDispatchTerminal(rejected)).toEqual({ outcome: 'failed', stage: 'queue', sentBeforeError: false })
  })
})

describe('DA-3: classifyDispatchTerminal 经投递确定性映射', () => {
  it('HTTP 4xx → failed/platform_send(可证失败)', () => {
    expect(classifyDispatchTerminal(new Error('XChannel: HTTP 401 rejected'))).toEqual({ outcome: 'failed', stage: 'platform_send', sentBeforeError: false })
  })

  it('HTTP 5xx → unknown/platform_send(请求可能已被平台处理, 不猜)', () => {
    expect(classifyDispatchTerminal(new Error('HTTP 500 internal'))).toEqual({ outcome: 'unknown', stage: 'platform_send', sentBeforeError: false })
  })

  it('preflight 失败(通道未启用或未配置) → failed/queue(请求从未离开本机)', () => {
    expect(classifyDispatchTerminal(new Error('DiscordChannel: 通道未启用或未配置'))).toEqual({ outcome: 'failed', stage: 'queue', sentBeforeError: false })
  })

  it('连接未建立 → failed/platform_send; 歧义网络失败 → unknown', () => {
    expect(classifyDispatchTerminal(new Error('ECONNREFUSED 127.0.0.1:443'))).toEqual({ outcome: 'failed', stage: 'platform_send', sentBeforeError: false })
    expect(classifyDispatchTerminal(new Error('fetch failed'))).toEqual({ outcome: 'unknown', stage: 'platform_send', sentBeforeError: false })
  })

  it('无证据错误 → unknown/platform_send(如实不猜)', () => {
    expect(classifyDispatchTerminal(new Error('boom'))).toEqual({ outcome: 'unknown', stage: 'platform_send', sentBeforeError: false })
    expect(classifyDispatchTerminal(undefined)).toEqual({ outcome: 'unknown', stage: 'platform_send', sentBeforeError: false })
  })

  it('分块部分投递 → unknown/platform_send + sentBeforeError true(本端事实)', () => {
    const t = classifyDispatchTerminal(new ChunkSendError('partial fail', 1, 2))
    expect(t).toEqual({ outcome: 'unknown', stage: 'platform_send', sentBeforeError: true })
  })

  it('分块 0 块已发 + 4xx → failed/platform_send(sentBeforeError false)', () => {
    expect(classifyDispatchTerminal(new ChunkSendError('SlackChannel: HTTP 401 x', 0, 2))).toEqual({ outcome: 'failed', stage: 'platform_send', sentBeforeError: false })
  })

  it('facts.sentChunks 优先于错误自身事实(注入面单点)', () => {
    expect(classifyDispatchTerminal(new Error('boom'), { sentChunks: 2 })).toEqual({ outcome: 'unknown', stage: 'platform_send', sentBeforeError: true })
    expect(classifyDispatchTerminal(new ChunkSendError('x', 1, 2), { sentChunks: 0 })).toEqual({ outcome: 'unknown', stage: 'platform_send', sentBeforeError: false })
  })
})

describe('DA-4: deriveSentBeforeError 与 isDispatchTerminal', () => {
  it('deriveSentBeforeError: 分块部分投递为 true, 其余 false; facts 优先', () => {
    expect(deriveSentBeforeError(new ChunkSendError('x', 2, 3))).toBe(true)
    expect(deriveSentBeforeError(new ChunkSendError('x', 0, 3))).toBe(false)
    expect(deriveSentBeforeError(new Error('boom'))).toBe(false)
    expect(deriveSentBeforeError(new Error('boom'), { sentChunks: 1 })).toBe(true)
  })

  it('isDispatchTerminal: 合法四终端形态放行', () => {
    expect(isDispatchTerminal({ outcome: 'sent' })).toBe(true)
    expect(isDispatchTerminal({ outcome: 'suppressed', reason: 'cooldown-gate' })).toBe(true)
    expect(isDispatchTerminal({ outcome: 'suppressed', reason: 'channel-missing' })).toBe(true)
    expect(isDispatchTerminal({ outcome: 'failed', stage: 'platform_send', sentBeforeError: false })).toBe(true)
    expect(isDispatchTerminal({ outcome: 'unknown', stage: 'queue', sentBeforeError: true })).toBe(true)
  })

  it('isDispatchTerminal: 非法形态丢弃(磁盘数据不可信纪律)', () => {
    expect(isDispatchTerminal(null)).toBe(false)
    expect(isDispatchTerminal('sent')).toBe(false)
    expect(isDispatchTerminal([])).toBe(false)
    expect(isDispatchTerminal({ outcome: 'sent-ish' })).toBe(false)
    expect(isDispatchTerminal({ outcome: 'suppressed', reason: 'hook-cancelled' })).toBe(false)
    expect(isDispatchTerminal({ outcome: 'failed', stage: 'dispatch', sentBeforeError: false })).toBe(false)
    expect(isDispatchTerminal({ outcome: 'unknown', stage: 'queue', sentBeforeError: 'yes' })).toBe(false)
  })
})