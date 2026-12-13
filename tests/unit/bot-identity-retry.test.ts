/**
 * inc-319: bot 身份后台退避重试族测试 —— BotIdentityRetry(openclaw monitor.bot-identity.ts 融合等价)
 *
 * 锁住红线:
 *  ① 五段退避序列与 openclaw 一致 [60s,120s,300s,600s,900s];
 *  ② 逐段 sleep → probe → 成功即停(恢复回调携带尝试序号);
 *  ③ 全序列耗尽 → onExhausted(失败可见纪律, openclaw exhausted 等价);
 *  ④ probe 抛错按失败处理(探测失败非致命纪律);
 *  ⑤ 同通道活跃链去重(防热重载双链并发探测), 链终态自动释放。
 */
import { describe, it, expect, vi } from 'vitest'

vi.mock('electron-log', () => ({
  default: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, transports: { file: { resolvePathFn: () => {}, maxSize: 0, format: '' }, console: { level: 'info' } } },
}))

import { BOT_IDENTITY_RETRY_DELAYS_MS, runBotIdentityRetrySequence, scheduleBotIdentityRetry, isBotIdentityRetryActive } from '../../electron/channel/BotIdentityRetry'

describe('inc-319: BotIdentityRetry 退避重试族', () => {
  it('五段退避序列与 openclaw BOT_IDENTITY_RETRY_DELAYS_MS 一致', () => {
    expect([...BOT_IDENTITY_RETRY_DELAYS_MS]).toEqual([60_000, 120_000, 300_000, 600_000, 900_000])
  })

  it('失败后重试成功即停(恢复回调携带尝试序号, sleep 序列正确)', async () => {
    const slept: number[] = []
    const results = [false, true]
    const onRecovered = vi.fn()
    const ok = await runBotIdentityRetrySequence({
      channelId: 'im-feishu',
      delaysMs: [10, 20, 30],
      sleep: async (ms) => { slept.push(ms) },
      probe: async () => results.shift() === true,
      onRecovered,
    })
    expect(ok).toBe(true)
    expect(slept).toEqual([10, 20])
    expect(onRecovered).toHaveBeenCalledWith(2)
  })

  it('全序列耗尽 → onExhausted(openclaw exhausted 可见纪律等价)', async () => {
    const slept: number[] = []
    const onExhausted = vi.fn()
    const ok = await runBotIdentityRetrySequence({
      channelId: 'im-lark',
      delaysMs: [10, 20, 30],
      sleep: async (ms) => { slept.push(ms) },
      probe: async () => false,
      onExhausted,
    })
    expect(ok).toBe(false)
    expect(slept).toEqual([10, 20, 30])
    expect(onExhausted).toHaveBeenCalledTimes(1)
  })

  it('probe 抛错按失败处理(探测失败非致命, 链继续)', async () => {
    const onRecovered = vi.fn()
    let calls = 0
    const ok = await runBotIdentityRetrySequence({
      channelId: 'im-feishu',
      delaysMs: [10, 20],
      sleep: async () => {},
      probe: async () => {
        calls += 1
        if (calls === 1) throw new Error('network down')
        return true
      },
      onRecovered,
    })
    expect(ok).toBe(true)
    expect(onRecovered).toHaveBeenCalledWith(2)
  })

  it('同通道活跃链去重(防双链并发探测), 链终态自动释放', async () => {
    const first = scheduleBotIdentityRetry({
      channelId: 'im-feishu',
      delaysMs: [1],
      sleep: async () => {},
      probe: async () => false,
    })
    expect(first).toBe(true)
    expect(isBotIdentityRetryActive('im-feishu')).toBe(true)
    const second = scheduleBotIdentityRetry({
      channelId: 'im-feishu',
      delaysMs: [1],
      sleep: async () => {},
      probe: async () => false,
    })
    expect(second).toBe(false)
    // 链终态(耗尽)后登记释放 —— 等待链完成
    for (let i = 0; i < 200 && isBotIdentityRetryActive('im-feishu'); i++) {
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
    expect(isBotIdentityRetryActive('im-feishu')).toBe(false)
    // 不同通道互不影响
    expect(scheduleBotIdentityRetry({ channelId: 'im-lark', delaysMs: [1], sleep: async () => {}, probe: async () => true })).toBe(true)
    for (let i = 0; i < 200 && isBotIdentityRetryActive('im-lark'); i++) {
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
    expect(isBotIdentityRetryActive('im-lark')).toBe(false)
  })
})
