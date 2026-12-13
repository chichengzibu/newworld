/**
 * inc-302: IPC channel:message-action handler 测试(electron/ipc/channel.ts)
 *
 * 背景: 消息动作面(PROVIDER_WRITE 治理, openclaw editChannelMessage/deleteChannelMessage/
 * pinChannelMessage 融合消费面)。本矩阵钉住 handler 纪律:
 *   A edit 分派(text 透传不 trim 内容); B delete/pin/unpin 分派(pinned 布尔映射);
 *   C 通道无对应原语 / 通道缺位 → supported=false(诚实缺位, 非错误);
 *   D 参照缺位 / 非法 action / edit 空 text → 诚实拒绝(不制造假成功);
 *   E 原语抛错 → 平台事实错误透传; F 参照 trim 归一。
 * electron 模块走全局 mock(tests/unit/electron-setup.ts);ChannelRouter/bootstrap 模块级 mock。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ipcMain } from 'electron'
import { registerChannelIpc } from '../../electron/ipc/channel'
import { channelChannels } from '../../electron/ipc/channelRegistry'

const editSpy = vi.fn()
const deleteSpy = vi.fn()
const pinSpy = vi.fn()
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

function invokeAction(req: unknown): Promise<unknown> {
  const call = vi.mocked(ipcMain.handle).mock.calls.find(([name]) => name === channelChannels.messageAction)
  if (!call) throw new Error('missing IPC handler: channel:message-action')
  return (call[1] as (event: unknown, req: unknown) => Promise<unknown>)({}, req)
}

const VALID = { channelId: 'dc-main', chatRef: 'ch-42', messageRef: '9007199254740993' }

beforeEach(() => {
  vi.clearAllMocks()
  fakeChannel = {
    id: 'dc-main',
    editMessage: editSpy,
    deleteMessage: deleteSpy,
    setPinned: pinSpy,
    send: vi.fn(),
    onMessage: () => ({ dispose: () => {} }),
    healthCheck: async () => ({ healthy: true }),
  }
  registerChannelIpc({ log } as never)
})

describe('inc-302 message-action handler', () => {
  it('A edit → editMessage 分派(text 透传不 trim 内容)', async () => {
    editSpy.mockResolvedValue(undefined)
    const res = await invokeAction({ ...VALID, action: 'edit', text: ' 新内容 ' }) as { success: boolean; data?: { supported: boolean } }
    expect(res.success).toBe(true)
    expect(res.data?.supported).toBe(true)
    expect(editSpy).toHaveBeenCalledWith({ chatRef: 'ch-42', messageRef: '9007199254740993', text: ' 新内容 ' })
  })

  it('B delete/pin/unpin 分派(pinned 布尔映射)', async () => {
    deleteSpy.mockResolvedValue(undefined)
    pinSpy.mockResolvedValue(undefined)
    await invokeAction({ ...VALID, action: 'delete' })
    expect(deleteSpy).toHaveBeenCalledWith({ chatRef: 'ch-42', messageRef: '9007199254740993' })
    await invokeAction({ ...VALID, action: 'pin' })
    expect(pinSpy).toHaveBeenCalledWith({ chatRef: 'ch-42', messageRef: '9007199254740993', pinned: true })
    await invokeAction({ ...VALID, action: 'unpin' })
    expect(pinSpy).toHaveBeenCalledWith({ chatRef: 'ch-42', messageRef: '9007199254740993', pinned: false })
  })

  it('C 通道无对应原语 → supported=false(诚实缺位); 通道缺位同', async () => {
    delete fakeChannel!.editMessage
    const res1 = await invokeAction({ ...VALID, action: 'edit', text: 'x' }) as { success: boolean; data?: { supported: boolean } }
    expect(res1.success).toBe(true)
    expect(res1.data?.supported).toBe(false)
    fakeChannel = undefined
    const res2 = await invokeAction({ ...VALID, action: 'delete' }) as { success: boolean; data?: { supported: boolean } }
    expect(res2.success).toBe(true)
    expect(res2.data?.supported).toBe(false)
  })

  it('D 参照缺位/非法 action/edit 空 text → 诚实拒绝', async () => {
    const r1 = await invokeAction({ channelId: 'dc-main', chatRef: ' ', messageRef: '1' }) as { success: boolean; error?: string }
    expect(r1.success).toBe(false)
    expect(r1.error).toContain('required')
    const r2 = await invokeAction({ ...VALID, action: 'nuke' }) as { success: boolean; error?: string }
    expect(r2.success).toBe(false)
    expect(r2.error).toContain('action')
    const r3 = await invokeAction({ ...VALID, action: 'edit', text: '   ' }) as { success: boolean; error?: string }
    expect(r3.success).toBe(false)
    expect(r3.error).toContain('text')
    expect(editSpy).not.toHaveBeenCalled()
  })

  it('E 原语抛错 → 平台事实错误透传', async () => {
    deleteSpy.mockRejectedValue(new Error('HTTP 403'))
    const res = await invokeAction({ ...VALID, action: 'delete' }) as { success: boolean; error?: string }
    expect(res.success).toBe(false)
    expect(res.error).toContain('HTTP 403')
  })

  it('F 参照 trim 归一纪律', async () => {
    editSpy.mockResolvedValue(undefined)
    await invokeAction({ channelId: ' dc-main ', chatRef: ' ch-42 ', messageRef: ' 1 ', action: 'edit', text: 'x' })
    expect(editSpy).toHaveBeenCalledWith({ chatRef: 'ch-42', messageRef: '1', text: 'x' })
  })
})

describe('inc-306 pinned-messages handler', () => {
  const pinnedSpy = vi.fn()
  function invokePinned(req: unknown): Promise<unknown> {
    const call = vi.mocked(ipcMain.handle).mock.calls.find(([name]) => name === channelChannels.pinnedMessages)
    if (!call) throw new Error('missing IPC handler: channel:pinned-messages')
    return (call[1] as (event: unknown, req: unknown) => Promise<unknown>)({}, req)
  }

  beforeEach(() => {
    fakeChannel = {
      id: 'dc-main',
      listPinnedMessages: pinnedSpy,
      send: vi.fn(),
      onMessage: () => ({ dispose: () => {} }),
      healthCheck: async () => ({ healthy: true }),
    }
    registerChannelIpc({ log } as never)
  })

  it('A 有原语 → pinned 拷贝透传(缺位不造键)', async () => {
    pinnedSpy.mockResolvedValue([
      { messageRef: 'om_1', pinnedBy: 'ou_1', pinnedAtMs: 1733999999000 },
      { messageRef: 'om_2' },
    ])
    const res = await invokePinned({ channelId: 'dc-main', chatRef: 'oc_1' }) as { success: boolean; data?: { supported: boolean; pinned?: unknown[] } }
    expect(res.success).toBe(true)
    expect(res.data?.supported).toBe(true)
    expect(res.data?.pinned).toEqual([
      { messageRef: 'om_1', pinnedBy: 'ou_1', pinnedAtMs: 1733999999000 },
      { messageRef: 'om_2' },
    ])
    const rows = res.data?.pinned as Array<Record<string, unknown>>
    expect('pinnedBy' in rows[1]).toBe(false)
    expect(pinnedSpy).toHaveBeenCalledWith({ chatRef: 'oc_1' })
  })

  it('B 空数组 → supported=true + pinned=[](诚实空集)', async () => {
    pinnedSpy.mockResolvedValue([])
    const res = await invokePinned({ channelId: 'dc-main', chatRef: 'oc_1' }) as { data?: { supported: boolean; pinned?: unknown[] } }
    expect(res.data?.supported).toBe(true)
    expect(res.data?.pinned).toEqual([])
  })

  it('C 通道无原语 → supported=false(诚实缺位); 通道缺位同', async () => {
    delete fakeChannel!.listPinnedMessages
    const res1 = await invokePinned({ channelId: 'dc-main', chatRef: 'oc_1' }) as { success: boolean; data?: { supported: boolean } }
    expect(res1.success).toBe(true)
    expect(res1.data?.supported).toBe(false)
    fakeChannel = undefined
    const res2 = await invokePinned({ channelId: 'dc-main', chatRef: 'oc_1' }) as { success: boolean; data?: { supported: boolean } }
    expect(res2.success).toBe(true)
    expect(res2.data?.supported).toBe(false)
  })

  it('D 参照缺位 → 诚实拒绝(不制造假成功)', async () => {
    const res = await invokePinned({ channelId: 'dc-main', chatRef: ' ' }) as { success: boolean; error?: string }
    expect(res.success).toBe(false)
    expect(res.error).toContain('required')
  })

  it('E 原语抛错 → 平台事实错误透传', async () => {
    pinnedSpy.mockRejectedValue(new Error('HTTP 500'))
    const res = await invokePinned({ channelId: 'dc-main', chatRef: 'oc_1' }) as { success: boolean; error?: string }
    expect(res.success).toBe(false)
    expect(res.error).toContain('HTTP 500')
  })

  it('F trim 归一纪律', async () => {
    pinnedSpy.mockResolvedValue([])
    await invokePinned({ channelId: ' dc-main ', chatRef: ' oc_1 ' })
    expect(pinnedSpy).toHaveBeenCalledWith({ chatRef: 'oc_1' })
  })
})

describe('inc-307 reaction-events handler', () => {
  const eventsSpy = vi.fn()
  function invokeEvents(req: unknown): Promise<unknown> {
    const call = vi.mocked(ipcMain.handle).mock.calls.find(([name]) => name === channelChannels.reactionEvents)
    if (!call) throw new Error('missing IPC handler: channel:reaction-events')
    return (call[1] as (event: unknown, req: unknown) => Promise<unknown>)({}, req)
  }

  beforeEach(() => {
    fakeChannel = {
      id: 'tg-main',
      recentReactionEvents: eventsSpy,
      send: vi.fn(),
      onMessage: () => ({ dispose: () => {} }),
      healthCheck: async () => ({ healthy: true }),
    }
    registerChannelIpc({ log } as never)
  })

  it('A 有原语 → events 拷贝透传(缺位字段不造键) + limit 透传', async () => {
    eventsSpy.mockReturnValue([
      { chatRef: '-100', messageRef: '42', operatorId: '777', added: ['\u{1F44D}'], removed: [], atMs: 1733999999000 },
      { chatRef: '-100', messageRef: '43', added: [], removed: ['\u{2764}'] },
    ])
    const res = await invokeEvents({ channelId: ' tg-main ', limit: 5 }) as { success: boolean; data?: { supported: boolean; events?: unknown[] } }
    expect(res.success).toBe(true)
    expect(res.data?.supported).toBe(true)
    expect(eventsSpy).toHaveBeenCalledWith(5)
    const rows = res.data?.events as Array<Record<string, unknown>>
    expect(rows).toHaveLength(2)
    expect(rows[0]).toEqual({ chatRef: '-100', messageRef: '42', operatorId: '777', added: ['\u{1F44D}'], removed: [], atMs: 1733999999000 })
    expect('operatorId' in rows[1]).toBe(false)
    expect('atMs' in rows[1]).toBe(false)
  })

  it('B 通道无原语 → supported=false(诚实缺位); 通道缺位同', async () => {
    delete fakeChannel!.recentReactionEvents
    const res1 = await invokeEvents({ channelId: 'tg-main' }) as { success: boolean; data?: { supported: boolean } }
    expect(res1.success).toBe(true)
    expect(res1.data?.supported).toBe(false)
    fakeChannel = undefined
    const res2 = await invokeEvents({ channelId: 'tg-main' }) as { success: boolean; data?: { supported: false } }
    expect(res2.success).toBe(true)
    expect(res2.data?.supported).toBe(false)
  })

  it('C channelId 缺位/空白 → 诚实拒绝(不制造假成功)', async () => {
    const res = await invokeEvents({ channelId: '  ' }) as { success: boolean; error?: string }
    expect(res.success).toBe(false)
    expect(res.error).toContain('required')
    expect(eventsSpy).not.toHaveBeenCalled()
  })

  it('D 原语抛错 → 平台事实错误透传', async () => {
    eventsSpy.mockImplementation(() => { throw new Error('ledger boom') })
    const res = await invokeEvents({ channelId: 'tg-main' }) as { success: boolean; error?: string }
    expect(res.success).toBe(false)
    expect(res.error).toContain('ledger boom')
  })
})

describe('inc-316 pin-events handler', () => {
  const eventsSpy = vi.fn()
  function invokePinEvents(req: unknown): Promise<unknown> {
    const call = vi.mocked(ipcMain.handle).mock.calls.find(([name]) => name === channelChannels.pinEvents)
    if (!call) throw new Error('missing IPC handler: channel:pin-events')
    return (call[1] as (event: unknown, req: unknown) => Promise<unknown>)({}, req)
  }

  beforeEach(() => {
    fakeChannel = {
      id: 'sl-main',
      recentPinEvents: eventsSpy,
      send: vi.fn(),
      onMessage: () => ({ dispose: () => {} }),
      healthCheck: async () => ({ healthy: true }),
    }
    registerChannelIpc({ log } as never)
  })

  it('A 有原语 → events 拷贝透传(缺位字段不造键) + limit 透传', async () => {
    eventsSpy.mockReturnValue([
      { chatRef: 'C555', messageRef: '1733999998.000100', operatorId: 'U777', action: 'pinned', itemType: 'message', atMs: 1733999999000 },
      { chatRef: 'C555', messageRef: '1733999997.000100', action: 'unpinned' },
    ])
    const res = await invokePinEvents({ channelId: ' sl-main ', limit: 5 }) as { success: boolean; data?: { supported: boolean; events?: unknown[] } }
    expect(res.success).toBe(true)
    expect(res.data?.supported).toBe(true)
    expect(eventsSpy).toHaveBeenCalledWith(5)
    const rows = res.data?.events as Array<Record<string, unknown>>
    expect(rows).toHaveLength(2)
    expect(rows[0]).toEqual({ chatRef: 'C555', messageRef: '1733999998.000100', operatorId: 'U777', action: 'pinned', itemType: 'message', atMs: 1733999999000 })
    expect('operatorId' in rows[1]).toBe(false)
    expect('itemType' in rows[1]).toBe(false)
    expect('atMs' in rows[1]).toBe(false)
  })

  it('B 通道无原语 → supported=false(诚实缺位); 通道缺位同', async () => {
    delete fakeChannel!.recentPinEvents
    const res1 = await invokePinEvents({ channelId: 'sl-main' }) as { success: boolean; data?: { supported: boolean } }
    expect(res1.success).toBe(true)
    expect(res1.data?.supported).toBe(false)
    fakeChannel = undefined
    const res2 = await invokePinEvents({ channelId: 'sl-main' }) as { success: boolean; data?: { supported: false } }
    expect(res2.success).toBe(true)
    expect(res2.data?.supported).toBe(false)
  })

  it('C channelId 缺位/空白 → 诚实拒绝(不制造假成功)', async () => {
    const res = await invokePinEvents({ channelId: '  ' }) as { success: boolean; error?: string }
    expect(res.success).toBe(false)
    expect(res.error).toContain('required')
    expect(eventsSpy).not.toHaveBeenCalled()
  })

  it('D 原语抛错 → 平台事实错误透传', async () => {
    eventsSpy.mockImplementation(() => { throw new Error('pin ledger boom') })
    const res = await invokePinEvents({ channelId: 'sl-main' }) as { success: boolean; error?: string }
    expect(res.success).toBe(false)
    expect(res.error).toContain('pin ledger boom')
  })
})
