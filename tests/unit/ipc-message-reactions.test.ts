/**
 * inc-299: IPC channel:message-reactions handler 测试(electron/ipc/channel.ts)
 *
 * 背景: 消息反应读取面(审计留痕, openclaw fetchReactionsDiscord/listReactionsFeishu
 * 读取原语消费面)。本矩阵钉住 handler 纪律:
 *   A 通道有原语且回报数组 → reactions 逐条透传(拷贝不改引用);
 *   B 通道无原语 / 通道缺位 → supported=false(诚实缺位, 非错误);
 *   C 参照缺位 → 诚实拒绝; C2 参照 trim 归一;
 *   D 原语回报空数组 → supported=true + reactions=[](诚实空集);
 *   E 原语抛错 → 平台事实错误透传。
 * electron 模块走全局 mock(tests/unit/electron-setup.ts);ChannelRouter/bootstrap 模块级 mock。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ipcMain } from 'electron'
import { registerChannelIpc } from '../../electron/ipc/channel'
import { channelChannels } from '../../electron/ipc/channelRegistry'

const listSpy = vi.fn()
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

function invokeMessageReactions(req: unknown): Promise<unknown> {
  const call = vi.mocked(ipcMain.handle).mock.calls.find(([name]) => name === channelChannels.messageReactions)
  if (!call) throw new Error('missing IPC handler: channel:message-reactions')
  return (call[1] as (event: unknown, req: unknown) => Promise<unknown>)({}, req)
}

const VALID = { channelId: 'fs-main', chatRef: 'oc_1', messageRef: 'om_1' }

beforeEach(() => {
  vi.clearAllMocks()
  listSpy.mockReset()
  fakeChannel = {
    id: 'fs-main',
    listMessageReactions: listSpy,
    send: vi.fn(),
    onMessage: () => ({ dispose: () => {} }),
    healthCheck: async () => ({ healthy: true }),
  }
  registerChannelIpc({ log } as never)
})

describe('inc-299 message-reactions handler', () => {
  it('A 通道有原语且回报数组 → reactions 逐条透传', async () => {
    listSpy.mockResolvedValue([{ emoji: 'THUMBSUP', count: 2, operators: [{ id: 'ou_1', kind: 'user' }] }])
    const res = await invokeMessageReactions(VALID) as { success: boolean; data?: { supported: boolean; reactions?: unknown[] } }
    expect(res.success).toBe(true)
    expect(res.data?.supported).toBe(true)
    expect(res.data?.reactions).toEqual([{ emoji: 'THUMBSUP', count: 2, operators: [{ id: 'ou_1', kind: 'user' }] }])
    expect(listSpy).toHaveBeenCalledWith({ chatRef: 'oc_1', messageRef: 'om_1' })
  })

  it('A2 拷贝纪律: 回报数组为新拷贝(不改原语引用)', async () => {
    const source = [{ emoji: 'OK', count: 1 }]
    listSpy.mockResolvedValue(source)
    const res = await invokeMessageReactions(VALID) as { data?: { reactions?: unknown[] } }
    expect(res.data?.reactions).not.toBe(source)
    expect(res.data?.reactions?.[0]).not.toBe(source[0])
  })

  it('B 通道无读取原语 → supported=false(诚实缺位, 非错误)', async () => {
    delete fakeChannel!.listMessageReactions
    const res = await invokeMessageReactions(VALID) as { success: boolean; data?: { supported: boolean } }
    expect(res.success).toBe(true)
    expect(res.data?.supported).toBe(false)
  })

  it('B2 通道缺位 → supported=false', async () => {
    fakeChannel = undefined
    const res = await invokeMessageReactions(VALID) as { success: boolean; data?: { supported: boolean } }
    expect(res.success).toBe(true)
    expect(res.data?.supported).toBe(false)
  })

  it('C 参照缺位 → 诚实拒绝(不制造假成功)', async () => {
    const res = await invokeMessageReactions({ channelId: 'fs-main', chatRef: '  ', messageRef: 'om_1' }) as { success: boolean; error?: string }
    expect(res.success).toBe(false)
    expect(res.error).toContain('required')
  })

  it('C2 参照两端空白 trim 后传原语(归一纪律)', async () => {
    listSpy.mockResolvedValue([])
    await invokeMessageReactions({ channelId: ' fs-main ', chatRef: ' oc_1 ', messageRef: ' om_1 ' })
    expect(listSpy).toHaveBeenCalledWith({ chatRef: 'oc_1', messageRef: 'om_1' })
  })

  it('D 原语回报空数组 → supported=true + reactions=[](诚实空集)', async () => {
    listSpy.mockResolvedValue([])
    const res = await invokeMessageReactions(VALID) as { success: boolean; data?: { supported: boolean; reactions?: unknown[] } }
    expect(res.data?.supported).toBe(true)
    expect(res.data?.reactions).toEqual([])
  })

  it('E 原语抛错 → 平台事实错误透传', async () => {
    listSpy.mockRejectedValue(new Error('HTTP 403'))
    const res = await invokeMessageReactions(VALID) as { success: boolean; error?: string }
    expect(res.success).toBe(false)
    expect(res.error).toContain('HTTP 403')
  })

  it('F inc-300 includeOperators true → 透传原语(opt-in 明细)', async () => {
    listSpy.mockResolvedValue([])
    await invokeMessageReactions({ ...VALID, includeOperators: true })
    expect(listSpy).toHaveBeenCalledWith({ chatRef: 'oc_1', messageRef: 'om_1', includeOperators: true })
  })

  it('F2 inc-300 includeOperators 非严格 true → 不透传(缺省存量盘点口径不变)', async () => {
    listSpy.mockResolvedValue([])
    await invokeMessageReactions({ ...VALID, includeOperators: 'yes' })
    expect(listSpy).toHaveBeenCalledWith({ chatRef: 'oc_1', messageRef: 'om_1' })
  })

  it('G inc-300 operators name 拷贝纪律(有则透传, 无则不造 key)', async () => {
    listSpy.mockResolvedValue([
      { emoji: '👀', count: 1, operators: [{ id: 'u1', kind: 'user', name: 'alice' }] },
      { emoji: '🎉', count: 1, operators: [{ id: 'ou_2', kind: 'app' }] },
    ])
    const res = await invokeMessageReactions(VALID) as { data?: { reactions?: unknown[] } }
    expect(res.data?.reactions).toEqual([
      { emoji: '👀', count: 1, operators: [{ id: 'u1', kind: 'user', name: 'alice' }] },
      { emoji: '🎉', count: 1, operators: [{ id: 'ou_2', kind: 'app' }] },
    ])
    const rows = res.data?.reactions as Array<{ operators: Array<Record<string, unknown>> }>
    expect('name' in rows[1].operators[0]).toBe(false)
  })
})

describe('inc-301 reaction-remove-own handler', () => {
  const removeSpy = vi.fn()
  function invokeRemoveOwn(req: unknown): Promise<unknown> {
    const call = vi.mocked(ipcMain.handle).mock.calls.find(([name]) => name === channelChannels.reactionRemoveOwn)
    if (!call) throw new Error('missing IPC handler: channel:reaction-remove-own')
    return (call[1] as (event: unknown, req: unknown) => Promise<unknown>)({}, req)
  }

  beforeEach(() => {
    fakeChannel = {
      id: 'dc-main',
      removeOwnMessageReactions: removeSpy,
      send: vi.fn(),
      onMessage: () => ({ dispose: () => {} }),
      healthCheck: async () => ({ healthy: true }),
    }
    registerChannelIpc({ log } as never)
  })

  it('A 通道有原语 → removed 拷贝透传', async () => {
    removeSpy.mockResolvedValue(['👀', 'party:1'])
    const res = await invokeRemoveOwn({ channelId: 'dc-main', chatRef: 'ch-42', messageRef: 'msg-7' }) as { success: boolean; data?: { supported: boolean; removed?: unknown } }
    expect(res.success).toBe(true)
    expect(res.data?.supported).toBe(true)
    expect(res.data?.removed).toEqual(['👀', 'party:1'])
    expect(removeSpy).toHaveBeenCalledWith({ chatRef: 'ch-42', messageRef: 'msg-7' })
  })

  it('A2 原语回报空数组 → supported=true + removed=[](诚实空集)', async () => {
    removeSpy.mockResolvedValue([])
    const res = await invokeRemoveOwn({ channelId: 'dc-main', chatRef: 'ch-42', messageRef: 'msg-7' }) as { data?: { supported: boolean; removed?: unknown[] } }
    expect(res.data?.supported).toBe(true)
    expect(res.data?.removed).toEqual([])
  })

  it('B 通道无组合原语 → supported=false(诚实缺位); B2 通道缺位同', async () => {
    delete fakeChannel!.removeOwnMessageReactions
    const res1 = await invokeRemoveOwn({ channelId: 'dc-main', chatRef: 'ch-42', messageRef: 'msg-7' }) as { success: boolean; data?: { supported: boolean } }
    expect(res1.success).toBe(true)
    expect(res1.data?.supported).toBe(false)
    fakeChannel = undefined
    const res2 = await invokeRemoveOwn({ channelId: 'dc-main', chatRef: 'ch-42', messageRef: 'msg-7' }) as { success: boolean; data?: { supported: boolean } }
    expect(res2.success).toBe(true)
    expect(res2.data?.supported).toBe(false)
  })

  it('C 参照缺位 → 诚实拒绝; C2 trim 归一', async () => {
    const res = await invokeRemoveOwn({ channelId: 'dc-main', chatRef: ' ', messageRef: 'msg-7' }) as { success: boolean; error?: string }
    expect(res.success).toBe(false)
    expect(res.error).toContain('required')
    removeSpy.mockResolvedValue([])
    await invokeRemoveOwn({ channelId: ' dc-main ', chatRef: ' ch-42 ', messageRef: ' msg-7 ' })
    expect(removeSpy).toHaveBeenCalledWith({ chatRef: 'ch-42', messageRef: 'msg-7' })
  })

  it('D 原语抛错 → 平台事实错误透传', async () => {
    removeSpy.mockRejectedValue(new Error('HTTP 500'))
    const res = await invokeRemoveOwn({ channelId: 'dc-main', chatRef: 'ch-42', messageRef: 'msg-7' }) as { success: boolean; error?: string }
    expect(res.success).toBe(false)
    expect(res.error).toContain('HTTP 500')
  })
})
