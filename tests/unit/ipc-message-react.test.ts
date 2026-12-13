/**
 * inc-294: IPC channel:message-react handler 测试(electron/ipc/channel.ts)
 *
 * 背景: 消息反应原语(inc-244, Telegram setMessageReaction / Discord PUT reactions/@me / Slack reactions.add)
 * 此前仅 ack 句柄自动消费, 无人工操作面。openclaw message action react 为通道动作一等面;
 * 本矩阵钉住 handler 纪律:
 *   A 合法 add → 原语收到 (action, {chatRef, messageRef, emoji}) 且 success;
 *   B remove 透传(平台原语语义差异由通道声明, handler 不改写);
 *   C 必填参照缺位 → 诚实拒绝(不制造假成功);
 *   D emoji 有界(空/超 64 码点拒绝);
 *   E 通道缺位 / 无反应原语 → 诚实拒绝;
 *   F 原语抛错 → 错误透传(平台事实如实);
 *   H 纯数字 emoji(custom_emoji_id)原样透传(通道侧判别 custom payload, inc-296)。
 * electron 模块走全局 mock(tests/unit/electron-setup.ts);ChannelRouter/bootstrap 模块级 mock。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ipcMain } from 'electron'
import { registerChannelIpc } from '../../electron/ipc/channel'
import { channelChannels } from '../../electron/ipc/channelRegistry'

const reactionSpy = vi.fn(async () => {})
let fakeChannel: Record<string, unknown> | undefined

vi.mock('../../electron/channel/ChannelRouter', () => ({
  ChannelRouter: {
    getInstance: () => ({
      get: () => fakeChannel,
      send: vi.fn(),
      getMetadata: () => ({}),
    }),
  },
}))
vi.mock('../../electron/channel/bootstrap', () => ({
  getInboundStatus: () => ({}),
  getTelegramPollerStatus: () => ({}),
}))

const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }

function invokeMessageReact(req: unknown): Promise<unknown> {
  const call = vi.mocked(ipcMain.handle).mock.calls.find(([name]) => name === channelChannels.messageReact)
  if (!call) throw new Error('missing IPC handler: channel:message-react')
  return (call[1] as (event: unknown, req: unknown) => Promise<unknown>)({}, req)
}

const VALID = { channelId: 'tg-main', chatRef: 'chat-1', messageRef: '42', emoji: '👍' }

beforeEach(() => {
  vi.clearAllMocks()
  reactionSpy.mockClear()
  fakeChannel = {
    id: 'tg-main',
    reaction: reactionSpy,
    send: vi.fn(),
    onMessage: () => ({ dispose: () => {} }),
    healthCheck: async () => ({ healthy: true }),
  }
  registerChannelIpc({ log } as never)
})

describe('inc-294 message-react handler', () => {
  it('A 合法 add → 原语收到参照全集且 success', async () => {
    const res = await invokeMessageReact(VALID) as { success: boolean; data?: { ok: boolean } }
    expect(res.success).toBe(true)
    expect(res.data?.ok).toBe(true)
    expect(reactionSpy).toHaveBeenCalledTimes(1)
    expect(reactionSpy.mock.calls[0][0]).toBe('add')
    expect(reactionSpy.mock.calls[0][1]).toEqual({ chatRef: 'chat-1', messageRef: '42', emoji: '👍' })
  })

  it('B remove 透传(action 不改写)', async () => {
    const res = await invokeMessageReact({ ...VALID, action: 'remove' }) as { success: boolean }
    expect(res.success).toBe(true)
    expect(reactionSpy.mock.calls[0][0]).toBe('remove')
  })

  it('B2 非法 action 值回落 add(诚实归一, 不猜)', async () => {
    await invokeMessageReact({ ...VALID, action: 'sideways' })
    expect(reactionSpy.mock.calls[0][0]).toBe('add')
  })

  it('C 必填参照缺位 → 诚实拒绝', async () => {
    const res = await invokeMessageReact({ channelId: 'tg-main', chatRef: '', messageRef: '42', emoji: '👍' }) as { success: boolean; error?: string }
    expect(res.success).toBe(false)
    expect(res.error).toContain('required')
    expect(reactionSpy).not.toHaveBeenCalled()
  })

  it('D emoji 空/超界 → 拒绝(1-64 码点有界)', async () => {
    const empty = await invokeMessageReact({ ...VALID, emoji: '   ' }) as { success: boolean; error?: string }
    expect(empty.success).toBe(false)
    const huge = await invokeMessageReact({ ...VALID, emoji: 'x'.repeat(65) }) as { success: boolean; error?: string }
    expect(huge.success).toBe(false)
    expect(reactionSpy).not.toHaveBeenCalled()
  })

  it('E 通道缺位 / 无反应原语 → 诚实拒绝', async () => {
    fakeChannel = undefined
    const missing = await invokeMessageReact(VALID) as { success: boolean; error?: string }
    expect(missing.success).toBe(false)
    expect(missing.error).toContain('not found')
    fakeChannel = { id: 'tg-main', send: vi.fn(), onMessage: () => ({ dispose: () => {} }), healthCheck: async () => ({ healthy: true }) }
    const noPrimitive = await invokeMessageReact(VALID) as { success: boolean; error?: string }
    expect(noPrimitive.success).toBe(false)
    expect(noPrimitive.error).toContain('no reaction primitive')
  })

  it('F 原语抛错 → 平台事实错误透传', async () => {
    reactionSpy.mockRejectedValueOnce(new Error('Not modified: emoji is not allowed'))
    const res = await invokeMessageReact(VALID) as { success: boolean; error?: string }
    expect(res.success).toBe(false)
    expect(res.error).toContain('Not modified')
  })

  it('G 参照两端空白 trim 后传原语(归一纪律)', async () => {
    await invokeMessageReact({ channelId: ' tg-main ', chatRef: ' chat-1 ', messageRef: ' 42 ', emoji: ' 👍 ' })
    expect(reactionSpy.mock.calls[0][1]).toEqual({ chatRef: 'chat-1', messageRef: '42', emoji: '👍' })
  })

  it('H 纯数字 emoji(custom_emoji_id)原样透传(inc-296, 通道侧判别 custom payload)', async () => {
    const res = await invokeMessageReact({ ...VALID, emoji: '5368324173794760822' }) as { success: boolean }
    expect(res.success).toBe(true)
    expect(reactionSpy.mock.calls[0][1]).toEqual({ chatRef: 'chat-1', messageRef: '42', emoji: '5368324173794760822' })
  })
})
