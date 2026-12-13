/**
 * inc-284: IPC channel:send 显式回复参照治理测试(electron/ipc/channel.ts)
 *
 * 背景:渲染层消息查看器快速回复经 channel:send 携带 replyToId(入站平台消息 id
 * providerMessageId),此前 handler 声明该字段但不消费(静默丢弃)。openclaw 纪律:
 * replyToMode off 亦禁用显式出站回复参照(含 [[reply_to_*]] 标签, threads-and-sessions.md
 * 活体取证) —— 本矩阵钉住桥接层:
 *   A 缺省携带: 配置缺位 / all → replyToMessageId = replyToId;
 *   B off 剥离: 显式参照同受治理(顶层发送);
 *   C 单次模式折叠: first/batched → 携带(每回合单回复);
 *   D 无参照/防御: 无 replyToId 或非字符串 → 不携带;
 *   E 每 chat-type 覆盖不适用: 主动发送无 conversationType, 仅通道级 ?? 缺省;
 *   F 通道未注册: 无 metadata → 配置缺位 → 缺省携带。
 * electron 模块走全局 mock(tests/unit/electron-setup.ts);ChannelRouter/bootstrap 模块级
 * mock 隔离路由单例与入站状态依赖;IMConfigStore 走真实单例(同 inbound-bridge.test.ts 模式)。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ipcMain } from 'electron'
import { registerChannelIpc } from '../../electron/ipc/channel'
import { IMConfigStore } from '../../electron/channel/IMConfigStore'
import { channelChannels } from '../../electron/ipc/channelRegistry'

const sendSpy = vi.fn()
const metadataSpy = vi.fn()
vi.mock('../../electron/channel/ChannelRouter', () => ({
  ChannelRouter: {
    getInstance: () => ({
      send: (...args: unknown[]) => sendSpy(...args),
      getMetadata: (...args: unknown[]) => metadataSpy(...args),
    }),
  },
}))
vi.mock('../../electron/channel/bootstrap', () => ({
  getInboundStatus: () => ({}),
  getTelegramPollerStatus: () => ({}),
}))

const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }

function invokeSend(msg: unknown): Promise<unknown> {
  const call = vi.mocked(ipcMain.handle).mock.calls.find(([name]) => name === channelChannels.send)
  if (!call) throw new Error('missing IPC handler: channel:send')
  return (call[1] as (event: unknown, ...rest: unknown[]) => Promise<unknown>)({}, msg)
}

function lastSentOutbound(): Record<string, unknown> {
  expect(sendSpy).toHaveBeenCalled()
  return sendSpy.mock.calls[sendSpy.mock.calls.length - 1][1] as Record<string, unknown>
}

beforeEach(() => {
  vi.clearAllMocks()
  metadataSpy.mockReturnValue({ kind: 'im-feishu', id: 'im-feishu-1' })
  sendSpy.mockResolvedValue({ ok: true })
  IMConfigStore.getInstance().set('im-feishu', {
    enabled: true,
    replyToMode: undefined,
    replyToModeByChatType: undefined,
  })
  registerChannelIpc({ log } as never)
})

describe('A 缺省携带', () => {
  it('replyToId + 配置缺位 → replyToMessageId 携带', async () => {
    const r = (await invokeSend({ channelId: 'im-feishu-1', to: 'oc_1', text: 'hi', replyToId: 'om_9' })) as any
    expect(r.success).toBe(true)
    expect(lastSentOutbound().replyToMessageId).toBe('om_9')
  })

  it('replyToId + replyToMode=all → 携带', async () => {
    IMConfigStore.getInstance().set('im-feishu', { replyToMode: 'all' })
    await invokeSend({ channelId: 'im-feishu-1', to: 'oc_1', text: 'hi', replyToId: 'om_9' })
    expect(lastSentOutbound().replyToMessageId).toBe('om_9')
  })
})

describe('B off 剥离(显式参照同受治理)', () => {
  it('replyToMode=off → replyToMessageId 不携带(顶层发送)', async () => {
    IMConfigStore.getInstance().set('im-feishu', { replyToMode: 'off' })
    const r = (await invokeSend({ channelId: 'im-feishu-1', to: 'oc_1', text: 'hi', replyToId: 'om_9' })) as any
    expect(r.success).toBe(true)
    expect(lastSentOutbound().replyToMessageId).toBeUndefined()
  })
})

describe('C 单次模式折叠(inc-284)', () => {
  it('replyToMode=first → 携带', async () => {
    IMConfigStore.getInstance().set('im-feishu', { replyToMode: 'first' })
    await invokeSend({ channelId: 'im-feishu-1', to: 'oc_1', text: 'hi', replyToId: 'om_9' })
    expect(lastSentOutbound().replyToMessageId).toBe('om_9')
  })

  it('replyToMode=batched → 携带', async () => {
    IMConfigStore.getInstance().set('im-feishu', { replyToMode: 'batched' })
    await invokeSend({ channelId: 'im-feishu-1', to: 'oc_1', text: 'hi', replyToId: 'om_9' })
    expect(lastSentOutbound().replyToMessageId).toBe('om_9')
  })
})

describe('D 无参照/防御', () => {
  it('无 replyToId → replyToMessageId 不携带', async () => {
    await invokeSend({ channelId: 'im-feishu-1', to: 'oc_1', text: 'hi' })
    expect(lastSentOutbound().replyToMessageId).toBeUndefined()
  })

  it('replyToId 非字符串 → 诚实防御不携带', async () => {
    await invokeSend({ channelId: 'im-feishu-1', to: 'oc_1', text: 'hi', replyToId: 12345 })
    expect(lastSentOutbound().replyToMessageId).toBeUndefined()
  })

  it('通道未注册(getMetadata undefined) → 配置缺位 → 缺省携带', async () => {
    metadataSpy.mockReturnValue(undefined)
    await invokeSend({ channelId: 'im-unknown', to: 'oc_1', text: 'hi', replyToId: 'om_9' })
    expect(lastSentOutbound().replyToMessageId).toBe('om_9')
  })
})

describe('E 每 chat-type 覆盖不适用(主动发送)', () => {
  it('replyToModeByChatType.group=off + 无 conversationType → 仍携带(仅通道级)', async () => {
    IMConfigStore.getInstance().set('im-feishu', { replyToModeByChatType: { group: 'off' } })
    await invokeSend({ channelId: 'im-feishu-1', to: 'oc_1', text: 'hi', replyToId: 'om_9' })
    expect(lastSentOutbound().replyToMessageId).toBe('om_9')
  })
})

describe('G inc-285 平台回执面(响应 messageId)', () => {
  it('通道回报平台消息 id → 响应 data 携带 messageId(诚实回填, 不编造)', async () => {
    sendSpy.mockResolvedValue({ ok: true, platformMessageId: 'om_ipc_42' })
    const r = (await invokeSend({ channelId: 'im-feishu-1', to: 'oc_1', text: 'hi' })) as any
    expect(r.success).toBe(true)
    expect(r.data.messageId).toBe('om_ipc_42')
  })

  it('通道无法回报 → 响应不携带 messageId(缺位不编造)', async () => {
    const r = (await invokeSend({ channelId: 'im-feishu-1', to: 'oc_1', text: 'hi' })) as any
    expect(r.data.messageId).toBeUndefined()
  })
})
