/**
 * inc-295: IPC channel:allowed-reactions handler 测试(electron/ipc/channel.ts)
 *
 * 背景: 会话允许反应预取(openclaw resolveTelegramAllowedReactions 消费面)让反应操作前知悉
 * 会话允许集 —— 点击前已知, 而非点了才被平台拒。本矩阵钉住 handler 纪律:
 *   A 通道有原语且回报 → allowed 全集透传(拷贝不改引用);
 *   B 原语回报 undefined → supported=true 但 allowed 缺位(平台未回报, 未知不编造);
 *   C 通道无原语 / 通道缺位 → supported=false(诚实缺位, 非错误);
 *   D 参照缺位 → 诚实拒绝;
 *   E 原语抛错 → 平台事实错误透传。
 * electron 模块走全局 mock(tests/unit/electron-setup.ts);ChannelRouter/bootstrap 模块级 mock。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ipcMain } from 'electron'
import { registerChannelIpc } from '../../electron/ipc/channel'
import { channelChannels } from '../../electron/ipc/channelRegistry'

const allowedSpy = vi.fn()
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

function invokeAllowedReactions(req: unknown): Promise<unknown> {
  const call = vi.mocked(ipcMain.handle).mock.calls.find(([name]) => name === channelChannels.allowedReactions)
  if (!call) throw new Error('missing IPC handler: channel:allowed-reactions')
  return (call[1] as (event: unknown, req: unknown) => Promise<unknown>)({}, req)
}

const VALID = { channelId: 'tg-main', chatRef: '777' }

beforeEach(() => {
  vi.clearAllMocks()
  allowedSpy.mockReset()
  fakeChannel = {
    id: 'tg-main',
    allowedReactions: allowedSpy,
    send: vi.fn(),
    onMessage: () => ({ dispose: () => {} }),
    healthCheck: async () => ({ healthy: true }),
  }
  registerChannelIpc({ log } as never)
})

describe('inc-295 allowed-reactions handler', () => {
  it('A 通道有原语且回报 → allowed 全集透传', async () => {
    allowedSpy.mockResolvedValue(['👍', '🎉'])
    const res = await invokeAllowedReactions(VALID) as { success: boolean; data?: { supported: boolean; allowed?: string[] } }
    expect(res.success).toBe(true)
    expect(res.data?.supported).toBe(true)
    expect(res.data?.allowed).toEqual(['👍', '🎉'])
    expect(allowedSpy).toHaveBeenCalledWith('777')
  })

  it('B 原语回报 undefined → supported=true 但 allowed 缺位(未知不编造)', async () => {
    allowedSpy.mockResolvedValue(undefined)
    const res = await invokeAllowedReactions(VALID) as { success: boolean; data?: { supported: boolean; allowed?: string[] } }
    expect(res.success).toBe(true)
    expect(res.data?.supported).toBe(true)
    expect(res.data?.allowed).toBeUndefined()
  })

  it('C 通道无原语 / 通道缺位 → supported=false(诚实缺位, 非错误)', async () => {
    fakeChannel = { id: 'tg-main', send: vi.fn(), onMessage: () => ({ dispose: () => {} }), healthCheck: async () => ({ healthy: true }) }
    const noPrimitive = await invokeAllowedReactions(VALID) as { success: boolean; data?: { supported: boolean } }
    expect(noPrimitive.success).toBe(true)
    expect(noPrimitive.data?.supported).toBe(false)
    fakeChannel = undefined
    const missing = await invokeAllowedReactions(VALID) as { success: boolean; data?: { supported: boolean } }
    expect(missing.success).toBe(true)
    expect(missing.data?.supported).toBe(false)
  })

  it('D 参照缺位 → 诚实拒绝', async () => {
    const res = await invokeAllowedReactions({ channelId: 'tg-main', chatRef: '  ' }) as { success: boolean; error?: string }
    expect(res.success).toBe(false)
    expect(res.error).toContain('required')
    expect(allowedSpy).not.toHaveBeenCalled()
  })

  it('E 原语抛错 → 平台事实错误透传', async () => {
    allowedSpy.mockRejectedValue(new Error('Telegram getChat: API 400 Bad Request: chat not found'))
    const res = await invokeAllowedReactions(VALID) as { success: boolean; error?: string }
    expect(res.success).toBe(false)
    expect(res.error).toContain('chat not found')
  })

  it('F 参照 trim 后传原语(归一纪律)', async () => {
    allowedSpy.mockResolvedValue([])
    await invokeAllowedReactions({ channelId: ' tg-main ', chatRef: ' 777 ' })
    expect(allowedSpy).toHaveBeenCalledWith('777')
  })
})
