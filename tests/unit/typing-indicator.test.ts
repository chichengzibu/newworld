/**
 * inc-243: 输入状态指示器生命周期(DeadLetterAutoRetry 同族纪律) —— TypingIndicator 控制器单测。
 *
 * 锁住红线(openclaw typing.ts + typing-lifecycle.ts 等价):
 *  ① keepalive 刷新按间隔续期(平台指示器自然过期);
 *  ② 单 in-flight 门 + tick 抑制 —— 停摆的平台请求不扇出无界并发;
 *  ③ 连续失败跳闸(默认 2 次) —— 停摆通道不被无界猛敲;
 *  ④ 安全 TTL 自动停 —— 指示器不得活过回复窗口;
 *  ⑤ stop 等待 in-flight start 完成(晚到的平台请求不得在清理后留下可见指示器);
 *  ⑥ 生命周期失败一律非致命(回调上报, 永不向外抛)。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => '/tmp/newworld-typing-test') },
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

import {
  createTypingController,
  TYPING_KEEPALIVE_INTERVAL_MS,
  TYPING_MAX_CONSECUTIVE_FAILURES,
  TYPING_MAX_DURATION_MS,
} from '../../electron/channel/TypingIndicator'

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('inc-243: TypingIndicator 输入状态指示器生命周期', () => {
  it('常量纪律: keepalive 3s / 失败跳闸 2 次 / TTL 90s(对齐 IM 生成窗口)', () => {
    expect(TYPING_KEEPALIVE_INTERVAL_MS).toBe(3000)
    expect(TYPING_MAX_CONSECUTIVE_FAILURES).toBe(2)
    expect(TYPING_MAX_DURATION_MS).toBe(90000)
  })

  it('onReplyStart 触发 start, keepalive 按间隔续期', async () => {
    const start = vi.fn(async () => {})
    const c = createTypingController({ start, keepaliveIntervalMs: 1000, maxDurationMs: 0 })
    await c.onReplyStart()
    expect(start).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(0) // 微任务冲刷: 首次 start 的 .then 启动 keepalive(openclaw 同, 不阻塞调用方)
    expect(c.isRunning()).toBe(true)
    await vi.advanceTimersByTimeAsync(2500)
    expect(start).toHaveBeenCalledTimes(3) // 1000ms 与 2000ms 各一轮刷新
  })

  it('单 in-flight 门 + tick 抑制: 停摆的 start 不扇出并发, 恢复后续期', async () => {
    let calls = 0
    let release2: (() => void) | null = null
    const start = vi.fn(async () => {
      calls += 1
      if (calls === 2) await new Promise<void>((res) => { release2 = res })
    })
    const c = createTypingController({ start, keepaliveIntervalMs: 1000, maxDurationMs: 0 })
    await c.onReplyStart() // start#1 立即成功 → keepalive 启动
    await vi.advanceTimersByTimeAsync(1000) // tick → start#2 挂起(release2 未释放)
    expect(start).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(3000) // 挂起期间的 tick 全部抑制
    expect(start).toHaveBeenCalledTimes(2)
    if (release2) release2()
    await vi.advanceTimersByTimeAsync(1000) // 恢复后下一轮 tick 正常续期
    expect(start).toHaveBeenCalledTimes(3)
  })

  it('连续失败跳闸: 默认 2 次后停循环, 不再猛敲; 新周期复位', async () => {
    const start = vi.fn(async () => { throw new Error('platform down') })
    const errs: unknown[] = []
    const c = createTypingController({
      start,
      onStartError: (e) => { errs.push(e) },
      keepaliveIntervalMs: 1000,
      maxDurationMs: 0,
    })
    await c.onReplyStart() // start#1 失败 → failures=1 未跳闸 → keepalive 启动
    expect(start).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(0) // 微任务冲刷: 首次 start 的 .then 启动 keepalive(openclaw 同, 不阻塞调用方)
    expect(c.isRunning()).toBe(true)
    await vi.advanceTimersByTimeAsync(1000) // tick → start#2 失败 → failures=2 跳闸
    expect(start).toHaveBeenCalledTimes(2)
    expect(errs).toHaveLength(2)
    expect(c.isRunning()).toBe(false)
    await vi.advanceTimersByTimeAsync(5000)
    expect(start).toHaveBeenCalledTimes(2) // 跳闸后不再猛敲
    await c.onReplyStart() // 新周期: 复位跳闸与失败计数
    expect(start).toHaveBeenCalledTimes(3)
    await vi.advanceTimersByTimeAsync(0) // 微任务冲刷: 首次 start 的 .then 启动 keepalive(openclaw 同, 不阻塞调用方)
    expect(c.isRunning()).toBe(true)
  })

  it('安全 TTL: 到期自动停(指示器不得活过回复窗口)', async () => {
    const start = vi.fn(async () => {})
    const stop = vi.fn(async () => {})
    const c = createTypingController({ start, stop, keepaliveIntervalMs: 1000, maxDurationMs: 5000 })
    await c.onReplyStart()
    await vi.advanceTimersByTimeAsync(0) // 微任务冲刷: 首次 start 的 .then 启动 keepalive(openclaw 同, 不阻塞调用方)
    expect(c.isRunning()).toBe(true)
    await vi.advanceTimersByTimeAsync(5000)
    expect(stop).toHaveBeenCalledTimes(1)
    expect(c.isRunning()).toBe(false)
    const callsAtStop = start.mock.calls.length
    await vi.advanceTimersByTimeAsync(5000)
    expect(start).toHaveBeenCalledTimes(callsAtStop) // stop 后不再刷新
  })

  it('onIdle 幂等; stop 等待 in-flight start 完成(晚到请求不留可见指示器)', async () => {
    const order: string[] = []
    let release: (() => void) | null = null
    const start = vi.fn(() => {
      order.push('start-fired')
      return new Promise<void>((res) => { release = res })
    })
    const stop = vi.fn(async () => { order.push('stop-fired') })
    const c = createTypingController({ start, stop, keepaliveIntervalMs: 1000, maxDurationMs: 0 })
    await c.onReplyStart() // start 挂起
    c.onIdle() // 排队 stop 在 in-flight start 之后
    expect(stop).not.toHaveBeenCalled()
    if (release) release()
    await vi.advanceTimersByTimeAsync(0)
    expect(order).toEqual(['start-fired', 'stop-fired'])
    c.onIdle() // 幂等
    expect(stop).toHaveBeenCalledTimes(1)
  })

  it('stop 失败经回调上报, 永不向外抛(非致命纪律)', async () => {
    const stop = vi.fn(async () => { throw new Error('stop failed') })
    const errs: unknown[] = []
    const c = createTypingController({
      start: async () => {},
      stop,
      onStopError: (e) => { errs.push(e) },
      maxDurationMs: 0,
    })
    await c.onReplyStart()
    c.onIdle()
    await vi.advanceTimersByTimeAsync(0)
    expect(errs).toHaveLength(1)
  })

  it('keepaliveIntervalMs <= 0 无刷新循环; maxDurationMs <= 0 无 TTL', async () => {
    const start = vi.fn(async () => {})
    const c = createTypingController({ start, keepaliveIntervalMs: 0, maxDurationMs: 0 })
    await c.onReplyStart()
    expect(c.isRunning()).toBe(false)
    await vi.advanceTimersByTimeAsync(10000)
    expect(start).toHaveBeenCalledTimes(1)
  })

  it('onCleanup 与 onIdle 同语义: 停循环并触发 stop', async () => {
    const start = vi.fn(async () => {})
    const stop = vi.fn(async () => {})
    const c = createTypingController({ start, stop, keepaliveIntervalMs: 1000, maxDurationMs: 0 })
    await c.onReplyStart()
    c.onCleanup()
    expect(c.isRunning()).toBe(false)
    await vi.advanceTimersByTimeAsync(0)
    expect(stop).toHaveBeenCalledTimes(1)
  })
})
