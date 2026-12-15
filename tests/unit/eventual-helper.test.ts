// @vitest-environment node

import { describe, expect, it } from 'vitest'
import { waitFor, waitForEvent } from '../helpers/eventual'

describe('waitFor / waitForEvent 确定性等待原语', () => {
  it('waitFor: 条件已成立时立即返回 true', async () => {
    const started = Date.now()
    await expect(waitFor(() => true, 5_000, 10)).resolves.toBe(true)
    expect(Date.now() - started).toBeLessThan(1_000)
  })

  it('waitFor: 轮询至条件成立(模拟异步事件延迟到达)', async () => {
    let calls = 0
    const ok = await waitFor(() => {
      calls += 1
      return calls >= 3
    }, 5_000, 10)
    expect(ok).toBe(true)
    expect(calls).toBeGreaterThanOrEqual(3)
  })

  it('waitFor: 条件始终不成立时超时返回 false', async () => {
    const started = Date.now()
    await expect(waitFor(() => false, 60, 10)).resolves.toBe(false)
    expect(Date.now() - started).toBeGreaterThanOrEqual(50)
  })

  it('waitFor: 支持异步条件(Promise<boolean>)', async () => {
    let ready = false
    setTimeout(() => { ready = true }, 20)
    await expect(waitFor(async () => ready, 5_000, 10)).resolves.toBe(true)
  })

  it('waitForEvent: 条件成立时立即返回', async () => {
    await expect(
      waitForEvent(() => true, '事件未到达', { timeoutMs: 5_000, intervalMs: 10 }),
    ).resolves.toBeUndefined()
  })

  it('waitForEvent: 轮询至事件到达后返回(替换固定休眠的核心场景)', async () => {
    const updates: string[] = []
    // 模拟订阅回调: 20ms 后推送一条更新
    setTimeout(() => updates.push('update-1'), 20)
    await waitForEvent(() => updates.length >= 1, '资源更新通知未到达', {
      timeoutMs: 5_000,
      intervalMs: 10,
    })
    expect(updates).toEqual(['update-1'])
  })

  it('waitForEvent: 超时抛出带说明与等待上限的错误', async () => {
    await expect(
      waitForEvent(() => false, '资源更新通知未到达', { timeoutMs: 60, intervalMs: 10 }),
    ).rejects.toThrow(/资源更新通知未到达.*60ms/)
  })
})
