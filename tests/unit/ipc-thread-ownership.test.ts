/**
 * inc-287: IPC channel:thread-ownership-list handler 测试(electron/ipc/channel.ts)
 *
 * 背景: bot 线程所有权(BotThreadOwnership inc-274 出站跟踪 + inc-277 持久化)此前无读面 ——
 * 所有权态是 bot 线程提及策略的事实依据, 却对用户不可见。openclaw 将 thread participation
 * 状态保持内部(doctor-contract 仅配置迁移面), 展示面为超出扩展; 本矩阵钉住 handler:
 *   A record → list 返回 total + ownedAt 降序 entries;
 *   B entries 封顶最近 BOT_THREAD_OWNERSHIP_LIST_LIMIT 条, total 回报全量;
 *   C 空记录 → total 0 + entries [];
 *   D clear → 归零(诚实清除语义传导到读面)。
 * electron 模块走全局 mock(tests/unit/electron-setup.ts);ChannelRouter/bootstrap 模块级 mock。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { ipcMain } from 'electron'
import { registerChannelIpc } from '../../electron/ipc/channel'
import { channelChannels } from '../../electron/ipc/channelRegistry'
import {
  recordBotThreadOwnership,
  clearBotThreadOwnership,
  BOT_THREAD_OWNERSHIP_LIST_LIMIT,
} from '../../electron/channel/BotThreadOwnership'

vi.mock('../../electron/channel/ChannelRouter', () => ({
  ChannelRouter: {
    getInstance: () => ({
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

function invokeThreadOwnershipList(): Promise<unknown> {
  const call = vi.mocked(ipcMain.handle).mock.calls.find(([name]) => name === channelChannels.threadOwnershipList)
  if (!call) throw new Error('missing IPC handler: channel:thread-ownership-list')
  return (call[1] as (event: unknown) => Promise<unknown>)({})
}

beforeEach(() => {
  vi.clearAllMocks()
  clearBotThreadOwnership()
  registerChannelIpc({ log } as never)
})

afterEach(() => {
  clearBotThreadOwnership()
})

describe('inc-287 thread-ownership-list handler', () => {
  it('A record → total + entries 按 ownedAt 降序', async () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(1000)
      recordBotThreadOwnership('im-feishu', 'oc_1', 'om_1')
      vi.setSystemTime(2000)
      recordBotThreadOwnership('im-telegram', 'chat_1', 't_1')
    } finally {
      vi.useRealTimers()
    }
    const res = await invokeThreadOwnershipList() as {
      success: boolean
      data?: { total: number; entries: Array<Record<string, unknown>> }
    }
    expect(res.success).toBe(true)
    expect(res.data?.total).toBe(2)
    expect(res.data?.entries).toHaveLength(2)
    expect(res.data?.entries[0]).toMatchObject({ channelId: 'im-telegram', conversationId: 'chat_1', threadId: 't_1', ownedAt: 2000 })
    expect(res.data?.entries[1]).toMatchObject({ channelId: 'im-feishu', conversationId: 'oc_1', threadId: 'om_1', ownedAt: 1000 })
  })

  it('B entries 封顶最近条数, total 回报全量', async () => {
    const total = BOT_THREAD_OWNERSHIP_LIST_LIMIT + 5
    for (let i = 0; i < total; i += 1) {
      recordBotThreadOwnership('im-slack', 'chat', 'thread-' + i)
    }
    const res = await invokeThreadOwnershipList() as {
      success: boolean
      data?: { total: number; entries: unknown[] }
    }
    expect(res.data?.total).toBe(total)
    expect(res.data?.entries).toHaveLength(BOT_THREAD_OWNERSHIP_LIST_LIMIT)
  })

  it('C 空记录 → total 0 + entries []', async () => {
    const res = await invokeThreadOwnershipList() as {
      success: boolean
      data?: { total: number; entries: unknown[] }
    }
    expect(res.data?.total).toBe(0)
    expect(res.data?.entries).toEqual([])
  })

  it('D clear → 归零(诚实清除语义传导到读面)', async () => {
    recordBotThreadOwnership('im-feishu', 'oc_1', 'om_1')
    clearBotThreadOwnership()
    const res = await invokeThreadOwnershipList() as {
      success: boolean
      data?: { total: number }
    }
    expect(res.data?.total).toBe(0)
  })
})
