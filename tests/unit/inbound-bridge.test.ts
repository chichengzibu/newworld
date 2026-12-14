/**
 * IM 真连通 · InboundBridge 入站 → 回复 → 出站闭环测试
 *
 * 验证：
 *  - allowed + sanitized 的消息会经 ReplyGenerator 生成回复并 ChannelRouter.send 发回原通道
 *  - 无匹配路由规则（allowed/sanitized 仍 true）默认回原通道，不静默丢弃
 *  - matchedRule 指向其它通道时按 targetChannel/targetUserId 转发
 *  - 目标通道未注册时回退原通道原会话
 *  - 被拒绝 / 空内容 / 生成失败 的行为（失败回明确提示，不编造回答）
 *  - 出站消息进 IMMessageStore('out')，消息查看器能看到完整来回
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ChannelRouter } from '../../electron/channel/ChannelRouter'
import { InboundBridge } from '../../electron/channel/InboundBridge'
import type { InboundEvent, ReplyContext } from '../../electron/channel/InboundBridge'
import { readGroupHistory, resetGroupHistory, HISTORY_CONTEXT_MARKER, CURRENT_MESSAGE_MARKER } from '../../electron/channel/ChannelHistoryWindow'
import { IMMessageStore } from '../../electron/channel/IMMessageStore'
import { IMConfigStore } from '../../electron/channel/IMConfigStore'
import { EventBus } from '../../electron/runtime/bridge/EventBus'
import type { Channel, ChannelMessage, ChannelHealth, ChannelSendReceipt } from '../../electron/contracts/types'
import type { ChannelMetadata, ChannelKind } from '../../electron/channel/ChannelTypes'

function stubChannel(id: string, sendImpl?: (msg: ChannelMessage) => Promise<ChannelSendReceipt | undefined>): Channel {
  return {
    id,
    send: sendImpl ?? (async () => {}),
    onMessage: () => ({ dispose: () => {} }),
    healthCheck: async (): Promise<ChannelHealth> => ({ healthy: true }),
  }
}

function meta(id: string, kind: ChannelKind): Omit<ChannelMetadata, 'createdAt'> {
  return { id, kind, displayName: id, enabled: true, priority: 1, configRef: id }
}

function inbound(overrides: Partial<InboundEvent> = {}): InboundEvent {
  return {
    channelId: 'im-telegram',
    channelKind: 'im-telegram',
    message: { to: 'chat-777', from: 'user-555', text: '帮我总结一下' },
    allowed: true,
    sanitized: true,
    cleanContent: '帮我总结一下',
    ...overrides,
  }
}

beforeEach(() => {
  ;(IMConfigStore as unknown as { instance: unknown }).instance = null
  ;(ChannelRouter as unknown as { instance: ChannelRouter | null }).instance = null
  InboundBridge.reset()
  EventBus.getInstance().clear()
  IMMessageStore.getInstance().clear()
  resetGroupHistory()
})

describe('IB-1: 基本闭环', () => {
  it('入站 → generator → ChannelRouter.send 回原通道原会话', async () => {
    const sendSpy = vi.fn(async () => {})
    const router = ChannelRouter.getInstance()
    router.register(stubChannel('im-telegram', sendSpy), meta('im-telegram', 'im-telegram'))

    const generator = vi.fn(async () => '这是模型生成的回复')
    const bridge = InboundBridge.getInstance({ replyGenerator: generator })
    await bridge.handle(inbound())

    expect(generator).toHaveBeenCalledOnce()
    expect(generator.mock.calls[0][0]).toMatchObject({
      channelId: 'im-telegram',
      to: 'chat-777',
      from: 'user-555',
      cleanContent: '帮我总结一下',
    })
    expect(sendSpy).toHaveBeenCalledOnce()
    expect(sendSpy.mock.calls[0][0]).toMatchObject({
      to: 'chat-777',
      from: 'new-world',
      text: '这是模型生成的回复',
    })
  })

  it('出站消息进 IMMessageStore(out)，与入站构成完整来回', async () => {
    const router = ChannelRouter.getInstance()
    router.register(stubChannel('im-telegram'), meta('im-telegram', 'im-telegram'))
    IMMessageStore.getInstance().record('im-telegram', 'in', { to: 'chat-777', text: 'hi' })

    await InboundBridge.getInstance({ replyGenerator: async () => 'reply' }).handle(inbound())
    const all = IMMessageStore.getInstance().query({ channelId: 'im-telegram' })
    expect(all).toHaveLength(2)
    expect(all[0].direction).toBe('in')
    expect(all[1].direction).toBe('out')
    expect(all[1].message.text).toBe('reply')
  })

  it('start() 后经 EventBus 发布事件也能触发闭环', async () => {
    const sendSpy = vi.fn(async () => {})
    ChannelRouter.getInstance().register(stubChannel('im-telegram', sendSpy), meta('im-telegram', 'im-telegram'))
    const bridge = InboundBridge.getInstance({ replyGenerator: async () => 'via bus' })
    bridge.start()
    expect(bridge.isStarted()).toBe(true)

    await EventBus.getInstance().publish('im:channel:incoming', inbound())
    expect(sendSpy).toHaveBeenCalledOnce()
    expect(sendSpy.mock.calls[0][0].text).toBe('via bus')
    bridge.stop()
    expect(bridge.isStarted()).toBe(false)
  })

  it('未 start 时不消费事件（stop 幂等）', async () => {
    const sendSpy = vi.fn(async () => {})
    ChannelRouter.getInstance().register(stubChannel('im-telegram', sendSpy), meta('im-telegram', 'im-telegram'))
    InboundBridge.getInstance({ replyGenerator: async () => 'x' })
    await EventBus.getInstance().publish('im:channel:incoming', inbound())
    expect(sendSpy).not.toHaveBeenCalled()
  })
})

describe('IB-2: 路由规则消费', () => {
  it('无匹配规则但 allowed+sanitized → 仍回原通道（不静默丢弃）', async () => {
    const sendSpy = vi.fn(async () => {})
    ChannelRouter.getInstance().register(stubChannel('im-telegram', sendSpy), meta('im-telegram', 'im-telegram'))
    await InboundBridge.getInstance({ replyGenerator: async () => 'ok' }).handle(
      inbound({ rejectReason: 'no matching route rule' }),
    )
    expect(sendSpy).toHaveBeenCalledOnce()
  })

  it('matchedRule 指向其它通道 → 按 targetChannel + targetUserId 转发', async () => {
    const tgSend = vi.fn(async () => {})
    const fsSend = vi.fn(async () => {})
    const router = ChannelRouter.getInstance()
    router.register(stubChannel('im-telegram', tgSend), meta('im-telegram', 'im-telegram'))
    router.register(stubChannel('im-feishu', fsSend), meta('im-feishu', 'im-feishu'))

    await InboundBridge.getInstance({ replyGenerator: async () => 'forwarded' }).handle(
      inbound({
        matchedRule: {
          id: 'r1', trigger: '日程', targetChannel: 'im-feishu',
          targetUserId: 'ou-123', priority: 50, enabled: true,
        },
      }),
    )
    expect(tgSend).not.toHaveBeenCalled()
    expect(fsSend).toHaveBeenCalledOnce()
    expect(fsSend.mock.calls[0][0]).toMatchObject({ to: 'ou-123', text: 'forwarded' })
  })

  it('目标通道未注册 → 回退原通道原会话，不发到错误的人', async () => {
    const tgSend = vi.fn(async () => {})
    ChannelRouter.getInstance().register(stubChannel('im-telegram', tgSend), meta('im-telegram', 'im-telegram'))
    await InboundBridge.getInstance({ replyGenerator: async () => 'fallback' }).handle(
      inbound({
        matchedRule: {
          id: 'r2', trigger: '.*', targetChannel: 'im-slack',
          targetUserId: 'wrong-user', priority: 1, enabled: true,
        },
      }),
    )
    expect(tgSend).toHaveBeenCalledOnce()
    expect(tgSend.mock.calls[0][0].to).toBe('chat-777')
  })
})

describe('IB-3: 拒绝 / 失败 / 边界', () => {
  it('allowed=false 或 sanitized=false → 不生成、不发送', async () => {
    const sendSpy = vi.fn(async () => {})
    ChannelRouter.getInstance().register(stubChannel('im-telegram', sendSpy), meta('im-telegram', 'im-telegram'))
    const generator = vi.fn(async () => 'should not run')
    const bridge = InboundBridge.getInstance({ replyGenerator: generator })
    await bridge.handle(inbound({ allowed: false, rejectReason: 'permission denied' }))
    await bridge.handle(inbound({ sanitized: false, rejectReason: 'dangerous pattern' }))
    expect(generator).not.toHaveBeenCalled()
    expect(sendSpy).not.toHaveBeenCalled()
  })

  it('cleanContent 为空 → 跳过', async () => {
    const sendSpy = vi.fn(async () => {})
    ChannelRouter.getInstance().register(stubChannel('im-telegram', sendSpy), meta('im-telegram', 'im-telegram'))
    await InboundBridge.getInstance({ replyGenerator: async () => 'x' }).handle(inbound({ cleanContent: '   ' }))
    expect(sendSpy).not.toHaveBeenCalled()
  })

  it('generator 抛错 → 回明确提示 + 发布 reply:failed，不伪造回答', async () => {
    const sendSpy = vi.fn(async () => {})
    ChannelRouter.getInstance().register(stubChannel('im-telegram', sendSpy), meta('im-telegram', 'im-telegram'))
    const failSpy = vi.fn()
    EventBus.getInstance().subscribe('im:channel:reply:failed', failSpy)
    const bridge = InboundBridge.getInstance({
      replyGenerator: async () => { throw new Error('未配置可用的 LLM 模型') },
    })
    await bridge.handle(inbound())
    expect(sendSpy).toHaveBeenCalledOnce()
    expect(sendSpy.mock.calls[0][0].text).toContain('未配置可用的 LLM 模型')
    await Promise.resolve()
    expect(failSpy).toHaveBeenCalled()
  })

  it('超长回复按 maxReplyLength 截断（Telegram 4096 上限）', async () => {
    const sendSpy = vi.fn(async () => {})
    ChannelRouter.getInstance().register(stubChannel('im-telegram', sendSpy), meta('im-telegram', 'im-telegram'))
    const bridge = InboundBridge.getInstance({
      replyGenerator: async () => 'x'.repeat(5000),
      maxReplyLength: 100,
    })
    await bridge.handle(inbound())
    expect(sendSpy.mock.calls[0][0].text).toHaveLength(100)
  })

  it('send 失败 → 发布 reply:failed（stage=send）', async () => {
    const router = ChannelRouter.getInstance()
    router.register(
      stubChannel('im-telegram', async () => { throw new Error('network down') }),
      meta('im-telegram', 'im-telegram'),
    )
    const failSpy = vi.fn()
    const sendFailSpy = vi.fn()
    EventBus.getInstance().subscribe('im:channel:reply:failed', failSpy)
    EventBus.getInstance().subscribe('im:channel:send:fail', sendFailSpy)
    await InboundBridge.getInstance({ replyGenerator: async () => 'hi' }).handle(inbound())
    await Promise.resolve()
    expect(failSpy).toHaveBeenCalledOnce()
    expect(failSpy.mock.calls[0][0]).toMatchObject({ stage: 'send' })
    expect(sendFailSpy).toHaveBeenCalled()
  }, 20_000)
})

describe('IB-4: 引用回复目标(inc-253)', () => {
  it('入站带 providerMessageId → outbound replyToMessageId 携带入站消息 id(同通道回复)', async () => {
    const sendSpy = vi.fn(async () => {})
    const router = ChannelRouter.getInstance()
    router.register(stubChannel('im-telegram', sendSpy), meta('im-telegram', 'im-telegram'))
    await InboundBridge.getInstance({ replyGenerator: async () => 'r' }).handle(
      inbound({ message: { to: 'chat-777', from: 'user-555', text: 'hi', providerMessageId: 'msg-42' } }),
    )
    expect(sendSpy).toHaveBeenCalledOnce()
    expect(sendSpy.mock.calls[0][0]).toMatchObject({
      to: 'chat-777',
      replyToMessageId: 'msg-42',
    })
  })

  it('入站无 providerMessageId → outbound 不携带 replyToMessageId(诚实缺位)', async () => {
    const sendSpy = vi.fn(async () => {})
    const router = ChannelRouter.getInstance()
    router.register(stubChannel('im-telegram', sendSpy), meta('im-telegram', 'im-telegram'))
    await InboundBridge.getInstance({ replyGenerator: async () => 'r' }).handle(inbound())
    expect(sendSpy).toHaveBeenCalledOnce()
    expect(sendSpy.mock.calls[0][0].replyToMessageId).toBeUndefined()
  })
})

describe('IB-5: 群聊回复门控(inc-254)', () => {
  it('requireMention=true + 群消息未提及 → 门控静默(不生成不发送)', async () => {
    const sendSpy = vi.fn(async () => {})
    ChannelRouter.getInstance().register(stubChannel('im-telegram', sendSpy), meta('im-telegram', 'im-telegram'))
    IMConfigStore.getInstance().set('im-telegram', { enabled: true, requireMention: true })
    const generator = vi.fn(async () => '不应生成')
    await InboundBridge.getInstance({ replyGenerator: generator }).handle(
      inbound({
        message: {
          to: 'chat-group-1', from: 'user-1', text: '群里随便聊聊',
          conversationType: 'group', canDetectMention: true, wasMentioned: false,
        },
      }),
    )
    expect(generator).not.toHaveBeenCalled()
    expect(sendSpy).not.toHaveBeenCalled()
  })

  it('requireMention=true + 群消息提及 → 正常回复(门控放行)', async () => {
    const sendSpy = vi.fn(async () => {})
    ChannelRouter.getInstance().register(stubChannel('im-telegram', sendSpy), meta('im-telegram', 'im-telegram'))
    IMConfigStore.getInstance().set('im-telegram', { enabled: true, requireMention: true })
    await InboundBridge.getInstance({ replyGenerator: async () => '提及了就答' }).handle(
      inbound({
        message: {
          to: 'chat-group-1', from: 'user-1', text: '帮我总结',
          conversationType: 'group', canDetectMention: true, wasMentioned: true,
        },
      }),
    )
    expect(sendSpy).toHaveBeenCalledOnce()
    expect(sendSpy.mock.calls[0][0].text).toBe('提及了就答')
  })

  it('配置缺位(缺省关) + 群消息未提及 → 正常回复(保持既有行为)', async () => {
    const sendSpy = vi.fn(async () => {})
    ChannelRouter.getInstance().register(stubChannel('im-telegram', sendSpy), meta('im-telegram', 'im-telegram'))
    await InboundBridge.getInstance({ replyGenerator: async () => '缺省回复' }).handle(
      inbound({
        message: {
          to: 'chat-group-1', from: 'user-1', text: '群消息',
          conversationType: 'group', canDetectMention: true, wasMentioned: false,
        },
      }),
    )
    expect(sendSpy).toHaveBeenCalledOnce()
  })

  it('requireMention=true + 直聊未提及 → 正常回复(直聊永不门控)', async () => {
    const sendSpy = vi.fn(async () => {})
    ChannelRouter.getInstance().register(stubChannel('im-telegram', sendSpy), meta('im-telegram', 'im-telegram'))
    IMConfigStore.getInstance().set('im-telegram', { enabled: true, requireMention: true })
    await InboundBridge.getInstance({ replyGenerator: async () => '直聊回复' }).handle(
      inbound({
        message: {
          to: 'chat-dm-1', from: 'user-1', text: '私聊消息',
          conversationType: 'direct', canDetectMention: true, wasMentioned: false,
        },
      }),
    )
    expect(sendSpy).toHaveBeenCalledOnce()
  })

  it('requireMention=true + 群消息但平台无法检测提及 → 不静默(保持可响应)', async () => {
    const sendSpy = vi.fn(async () => {})
    ChannelRouter.getInstance().register(stubChannel('im-telegram', sendSpy), meta('im-telegram', 'im-telegram'))
    IMConfigStore.getInstance().set('im-telegram', { enabled: true, requireMention: true })
    await InboundBridge.getInstance({ replyGenerator: async () => '仍然回复' }).handle(
      inbound({
        message: {
          to: 'chat-group-1', from: 'user-1', text: '群消息',
          conversationType: 'group', canDetectMention: false,
        },
      }),
    )
    expect(sendSpy).toHaveBeenCalledOnce()
  })
})


describe('IB-6: 线程锚点接线(inc-256)', () => {
  it('同通道: 入站 providerMessageId + threadId → outbound 两者都携带', async () => {
    const sendSpy = vi.fn(async () => {})
    ChannelRouter.getInstance().register(stubChannel('im-feishu', sendSpy), meta('im-feishu', 'im-feishu'))
    await InboundBridge.getInstance({ replyGenerator: async () => 'r' }).handle(
      inbound({
        channelId: 'im-feishu',
        channelKind: 'im-feishu',
        message: { to: 'oc_1', from: 'ou_1', text: 'hi', providerMessageId: 'om_9', threadId: 'omt_1' },
      }),
    )
    expect(sendSpy).toHaveBeenCalledOnce()
    expect(sendSpy.mock.calls[0][0]).toMatchObject({ replyToMessageId: 'om_9', threadId: 'omt_1' })
  })

  it('跨通道改道: replyToMessageId/threadId 不携带(源平台消息 id 在目标通道无意义)', async () => {
    const tgSend = vi.fn(async () => {})
    const fsSend = vi.fn(async () => {})
    const router = ChannelRouter.getInstance()
    router.register(stubChannel('im-telegram', tgSend), meta('im-telegram', 'im-telegram'))
    router.register(stubChannel('im-feishu', fsSend), meta('im-feishu', 'im-feishu'))
    await InboundBridge.getInstance({ replyGenerator: async () => 'fwd' }).handle(
      inbound({
        message: { to: 'chat-777', from: 'user-555', text: 'hi', providerMessageId: 'msg-9', threadId: 'omt_1' },
        matchedRule: {
          id: 'r6', trigger: '.*', targetChannel: 'im-feishu',
          targetUserId: 'ou-9', priority: 50, enabled: true,
        },
      }),
    )
    expect(tgSend).not.toHaveBeenCalled()
    expect(fsSend).toHaveBeenCalledOnce()
    expect(fsSend.mock.calls[0][0].replyToMessageId).toBeUndefined()
    expect(fsSend.mock.calls[0][0].threadId).toBeUndefined()
  })
})


describe('IB-7: 话题根锚点接线(inc-257)', () => {
  it('同通道: 入站 rootMessageId → outbound 携带(与 replyToMessageId/threadId 并存)', async () => {
    const sendSpy = vi.fn(async () => {})
    ChannelRouter.getInstance().register(stubChannel('im-feishu', sendSpy), meta('im-feishu', 'im-feishu'))
    await InboundBridge.getInstance({ replyGenerator: async () => 'r' }).handle(
      inbound({
        channelId: 'im-feishu',
        channelKind: 'im-feishu',
        message: { to: 'oc_1', from: 'ou_1', text: 'hi', providerMessageId: 'om_9', threadId: 'omt_1', rootMessageId: 'om_root_9' },
      }),
    )
    expect(sendSpy).toHaveBeenCalledOnce()
    expect(sendSpy.mock.calls[0][0]).toMatchObject({ replyToMessageId: 'om_9', threadId: 'omt_1', rootMessageId: 'om_root_9' })
  })

  it('跨通道改道: rootMessageId 不携带(源平台话题根在目标通道无意义)', async () => {
    const tgSend = vi.fn(async () => {})
    const fsSend = vi.fn(async () => {})
    const router = ChannelRouter.getInstance()
    router.register(stubChannel('im-telegram', tgSend), meta('im-telegram', 'im-telegram'))
    router.register(stubChannel('im-feishu', fsSend), meta('im-feishu', 'im-feishu'))
    await InboundBridge.getInstance({ replyGenerator: async () => 'fwd' }).handle(
      inbound({
        message: { to: 'chat-777', from: 'user-555', text: 'hi', rootMessageId: 'om_root_9' },
        matchedRule: {
          id: 'r7', trigger: '.*', targetChannel: 'im-feishu',
          targetUserId: 'ou-9', priority: 50, enabled: true,
        },
      }),
    )
    expect(fsSend).toHaveBeenCalledOnce()
    expect(fsSend.mock.calls[0][0].rootMessageId).toBeUndefined()
  })
})


describe('IB-9: replyToMode 治理(inc-258)', () => {
  it('replyToMode=off → 出站剥离回复元数据(顶层发送), 入站三字段全在也不携带', async () => {
    const sendSpy = vi.fn(async () => {})
    ChannelRouter.getInstance().register(stubChannel('im-feishu', sendSpy), meta('im-feishu', 'im-feishu'))
    IMConfigStore.getInstance().set('im-feishu', { enabled: true, replyToMode: 'off' })
    await InboundBridge.getInstance({ replyGenerator: async () => 'r' }).handle(
      inbound({
        channelId: 'im-feishu',
        channelKind: 'im-feishu',
        message: { to: 'oc_1', from: 'ou_1', text: 'hi', providerMessageId: 'om_9', threadId: 'omt_1', rootMessageId: 'om_root_9' },
      }),
    )
    expect(sendSpy).toHaveBeenCalledOnce()
    expect(sendSpy.mock.calls[0][0].replyToMessageId).toBeUndefined()
    expect(sendSpy.mock.calls[0][0].threadId).toBeUndefined()
    expect(sendSpy.mock.calls[0][0].rootMessageId).toBeUndefined()
  })

  it('replyToModeByChatType.group=off + 群会话 → 剥离', async () => {
    const sendSpy = vi.fn(async () => {})
    ChannelRouter.getInstance().register(stubChannel('im-feishu', sendSpy), meta('im-feishu', 'im-feishu'))
    IMConfigStore.getInstance().set('im-feishu', { enabled: true, replyToModeByChatType: { group: 'off' } })
    await InboundBridge.getInstance({ replyGenerator: async () => 'r' }).handle(
      inbound({
        channelId: 'im-feishu',
        channelKind: 'im-feishu',
        message: { to: 'oc_1', from: 'ou_1', text: 'hi', providerMessageId: 'om_9', conversationType: 'group' },
      }),
    )
    expect(sendSpy).toHaveBeenCalledOnce()
    expect(sendSpy.mock.calls[0][0].replyToMessageId).toBeUndefined()
  })

  it('replyToModeByChatType.group=off + 非群会话 → 照常携带(覆盖不越界)', async () => {
    const sendSpy = vi.fn(async () => {})
    ChannelRouter.getInstance().register(stubChannel('im-feishu', sendSpy), meta('im-feishu', 'im-feishu'))
    IMConfigStore.getInstance().set('im-feishu', { enabled: true, replyToModeByChatType: { group: 'off' } })
    await InboundBridge.getInstance({ replyGenerator: async () => 'r' }).handle(
      inbound({
        channelId: 'im-feishu',
        channelKind: 'im-feishu',
        message: { to: 'ou_1', from: 'ou_1', text: 'hi', providerMessageId: 'om_9' },
      }),
    )
    expect(sendSpy).toHaveBeenCalledOnce()
    expect(sendSpy.mock.calls[0][0].replyToMessageId).toBe('om_9')
  })
})

describe('IB-9b: replyToMode 全集单次模式折叠(inc-284)', () => {
  it('replyToMode=first → 出站照常携带回复参照(每回合唯一回复即首个回复, 单次折叠)', async () => {
    const sendSpy = vi.fn(async () => {})
    ChannelRouter.getInstance().register(stubChannel('im-feishu', sendSpy), meta('im-feishu', 'im-feishu'))
    IMConfigStore.getInstance().set('im-feishu', { enabled: true, replyToMode: 'first', replyToModeByChatType: undefined })
    await InboundBridge.getInstance({ replyGenerator: async () => 'r' }).handle(
      inbound({
        channelId: 'im-feishu',
        channelKind: 'im-feishu',
        message: { to: 'oc_1', from: 'ou_1', text: 'hi', providerMessageId: 'om_9', threadId: 'omt_1' },
      }),
    )
    expect(sendSpy).toHaveBeenCalledOnce()
    expect(sendSpy.mock.calls[0][0].replyToMessageId).toBe('om_9')
    expect(sendSpy.mock.calls[0][0].threadId).toBe('omt_1')
  })

  it('replyToMode=batched → 出站照常携带(同上折叠)', async () => {
    const sendSpy = vi.fn(async () => {})
    ChannelRouter.getInstance().register(stubChannel('im-feishu', sendSpy), meta('im-feishu', 'im-feishu'))
    IMConfigStore.getInstance().set('im-feishu', { enabled: true, replyToMode: 'batched', replyToModeByChatType: undefined })
    await InboundBridge.getInstance({ replyGenerator: async () => 'r' }).handle(
      inbound({
        channelId: 'im-feishu',
        channelKind: 'im-feishu',
        message: { to: 'oc_1', from: 'ou_1', text: 'hi', providerMessageId: 'om_9' },
      }),
    )
    expect(sendSpy).toHaveBeenCalledOnce()
    expect(sendSpy.mock.calls[0][0].replyToMessageId).toBe('om_9')
  })

  it('replyToModeByChatType.group=first + 群会话 → 携带(全集覆盖生效)', async () => {
    const sendSpy = vi.fn(async () => {})
    ChannelRouter.getInstance().register(stubChannel('im-feishu', sendSpy), meta('im-feishu', 'im-feishu'))
    IMConfigStore.getInstance().set('im-feishu', { enabled: true, replyToMode: undefined, replyToModeByChatType: { group: 'first' } })
    await InboundBridge.getInstance({ replyGenerator: async () => 'r' }).handle(
      inbound({
        channelId: 'im-feishu',
        channelKind: 'im-feishu',
        message: { to: 'oc_1', from: 'ou_1', text: 'hi', providerMessageId: 'om_9', conversationType: 'group' },
      }),
    )
    expect(sendSpy).toHaveBeenCalledOnce()
    expect(sendSpy.mock.calls[0][0].replyToMessageId).toBe('om_9')
  })
})

describe('IB-10: bot 线程提及策略(inc-274, openclaw resolveBotThreadMentionPolicy 等价)', () => {
  it('免提及(false) + 本机发送过的线程 + 无提及 → 正常回复(覆盖放宽)', async () => {
    const sendSpy = vi.fn(async () => {})
    ChannelRouter.getInstance().register(stubChannel('im-telegram', sendSpy), meta('im-telegram', 'im-telegram'))
    await ChannelRouter.getInstance().send('im-telegram', { to: 'chat-bt1', from: 'new-world', text: 'bot 先前回复', threadId: 't1' })
    sendSpy.mockClear() // 预发送记录所有权非断言对象, 清零后只计桥接回复
    IMConfigStore.getInstance().set('im-telegram', { enabled: true, requireMention: true, requireMentionInBotThreads: false })
    await InboundBridge.getInstance({ replyGenerator: async () => '线程内回复' }).handle(
      inbound({
        message: {
          to: 'chat-bt1', from: 'user-1', text: '话题里继续聊', conversationType: 'group', canDetectMention: true, wasMentioned: false, threadId: 't1',
        },
      }),
    )
    expect(sendSpy).toHaveBeenCalledOnce()
    expect(sendSpy.mock.calls[0][0].text).toBe('线程内回复')
  })

  it('免提及(false) + 未发送过的线程 + 无提及 → 门控静默(无所有权事实不覆盖)', async () => {
    const sendSpy = vi.fn(async () => {})
    ChannelRouter.getInstance().register(stubChannel('im-telegram', sendSpy), meta('im-telegram', 'im-telegram'))
    IMConfigStore.getInstance().set('im-telegram', { enabled: true, requireMention: true, requireMentionInBotThreads: false })
    await InboundBridge.getInstance({ replyGenerator: async () => '不应生成' }).handle(
      inbound({
        message: {
          to: 'chat-bt2', from: 'user-1', text: '没参与过的线程', conversationType: 'group', canDetectMention: true, wasMentioned: false, threadId: 't2',
        },
      }),
    )
    expect(sendSpy).not.toHaveBeenCalled()
  })

  it('要求提及(true) + 所有权线程 + 隐式提及 → 门控静默(隐式失效)', async () => {
    const sendSpy = vi.fn(async () => {})
    ChannelRouter.getInstance().register(stubChannel('im-telegram', sendSpy), meta('im-telegram', 'im-telegram'))
    await ChannelRouter.getInstance().send('im-telegram', { to: 'chat-bt3', from: 'new-world', text: 'bot 先前回复', threadId: 't3' })
    sendSpy.mockClear() // 预发送记录所有权非断言对象, 清零后只计桥接回复
    IMConfigStore.getInstance().set('im-telegram', { enabled: true, requireMention: true, requireMentionInBotThreads: true })
    await InboundBridge.getInstance({ replyGenerator: async () => '不应生成' }).handle(
      inbound({
        message: {
          to: 'chat-bt3', from: 'user-1', text: '隐式提及', conversationType: 'group', canDetectMention: true, wasMentioned: false, threadId: 't3', implicitMentionKinds: ['reply_to_bot'],
        },
      }),
    )
    expect(sendSpy).not.toHaveBeenCalled()
  })

  it('要求提及(true) + 未发送过的线程 + 隐式提及 → 正常回复(对照: 隐式有效)', async () => {
    const sendSpy = vi.fn(async () => {})
    ChannelRouter.getInstance().register(stubChannel('im-telegram', sendSpy), meta('im-telegram', 'im-telegram'))
    IMConfigStore.getInstance().set('im-telegram', { enabled: true, requireMention: true, requireMentionInBotThreads: true })
    await InboundBridge.getInstance({ replyGenerator: async () => '隐式提及也答' }).handle(
      inbound({
        message: {
          to: 'chat-bt4', from: 'user-1', text: '隐式提及', conversationType: 'group', canDetectMention: true, wasMentioned: false, threadId: 't4', implicitMentionKinds: ['reply_to_bot'],
        },
      }),
    )
    expect(sendSpy).toHaveBeenCalledOnce()
    expect(sendSpy.mock.calls[0][0].text).toBe('隐式提及也答')
  })

  it('要求提及(true) + 所有权线程 + 显式提及 → 正常回复(显式不受覆盖影响)', async () => {
    const sendSpy = vi.fn(async () => {})
    ChannelRouter.getInstance().register(stubChannel('im-telegram', sendSpy), meta('im-telegram', 'im-telegram'))
    await ChannelRouter.getInstance().send('im-telegram', { to: 'chat-bt5', from: 'new-world', text: 'bot 先前回复', threadId: 't5' })
    sendSpy.mockClear() // 预发送记录所有权非断言对象, 清零后只计桥接回复
    IMConfigStore.getInstance().set('im-telegram', { enabled: true, requireMention: true, requireMentionInBotThreads: true })
    await InboundBridge.getInstance({ replyGenerator: async () => '显式提及答' }).handle(
      inbound({
        message: {
          to: 'chat-bt5', from: 'user-1', text: '@bot 帮我总结', conversationType: 'group', canDetectMention: true, wasMentioned: true, threadId: 't5',
        },
      }),
    )
    expect(sendSpy).toHaveBeenCalledOnce()
    expect(sendSpy.mock.calls[0][0].text).toBe('显式提及答')
  })

  it('无 threadId → 无覆盖作用面, 通道级门控原样生效', async () => {
    const sendSpy = vi.fn(async () => {})
    ChannelRouter.getInstance().register(stubChannel('im-telegram', sendSpy), meta('im-telegram', 'im-telegram'))
    IMConfigStore.getInstance().set('im-telegram', { enabled: true, requireMention: true, requireMentionInBotThreads: false })
    await InboundBridge.getInstance({ replyGenerator: async () => '不应生成' }).handle(
      inbound({
        message: {
          to: 'chat-bt6', from: 'user-1', text: '无线程群消息', conversationType: 'group', canDetectMention: true, wasMentioned: false,
        },
      }),
    )
    expect(sendSpy).not.toHaveBeenCalled()
  })
})

describe('IB-11: 每群提及策略覆盖(inc-275, openclaw groups.<chatId> 等价)', () => {
  it('每群要求提及 + 通道门控关 + 群无提及 → 静默(通道关闭时单群启用门控, 超集面)', async () => {
    const sendSpy = vi.fn(async () => {})
    ChannelRouter.getInstance().register(stubChannel('im-telegram', sendSpy), meta('im-telegram', 'im-telegram'))
    IMConfigStore.getInstance().set('im-telegram', { enabled: true, requireMention: false, groupMentions: { 'chat-gm1': { requireMention: true } } })
    await InboundBridge.getInstance({ replyGenerator: async () => '回复' }).handle(
      inbound({
        message: { to: 'chat-gm1', from: 'user-1', text: '随便聊聊', conversationType: 'group', canDetectMention: true, wasMentioned: false },
      }),
    )
    expect(sendSpy).not.toHaveBeenCalled()
  })

  it('每群免提及 + 通道门控开 + 群无提及 → 正常回复(每群豁免覆盖通道门控)', async () => {
    const sendSpy = vi.fn(async () => {})
    ChannelRouter.getInstance().register(stubChannel('im-telegram', sendSpy), meta('im-telegram', 'im-telegram'))
    IMConfigStore.getInstance().set('im-telegram', { enabled: true, requireMention: true, groupMentions: { 'chat-gm2': { requireMention: false } } })
    await InboundBridge.getInstance({ replyGenerator: async () => '回复' }).handle(
      inbound({
        message: { to: 'chat-gm2', from: 'user-1', text: '继续聊', conversationType: 'group', canDetectMention: true, wasMentioned: false },
      }),
    )
    expect(sendSpy).toHaveBeenCalledOnce()
  })

  it('每群覆盖不影响直聊(直聊永不门控)', async () => {
    const sendSpy = vi.fn(async () => {})
    ChannelRouter.getInstance().register(stubChannel('im-telegram', sendSpy), meta('im-telegram', 'im-telegram'))
    IMConfigStore.getInstance().set('im-telegram', { enabled: true, requireMention: true, groupMentions: { 'chat-gm3': { requireMention: true } } })
    await InboundBridge.getInstance({ replyGenerator: async () => '回复' }).handle(
      inbound({
        message: { to: 'chat-gm3', from: 'user-1', text: '私聊', conversationType: 'direct', canDetectMention: true, wasMentioned: false },
      }),
    )
    expect(sendSpy).toHaveBeenCalledOnce()
  })

  it('通配 '*' 作用于未单配的群(无精确键 → 通配生效)', async () => {
    const sendSpy = vi.fn(async () => {})
    ChannelRouter.getInstance().register(stubChannel('im-telegram', sendSpy), meta('im-telegram', 'im-telegram'))
    IMConfigStore.getInstance().set('im-telegram', { enabled: true, requireMention: false, groupMentions: { '*': { requireMention: true } } })
    await InboundBridge.getInstance({ replyGenerator: async () => '回复' }).handle(
      inbound({
        message: { to: 'chat-gm4', from: 'user-1', text: '新群消息', conversationType: 'group', canDetectMention: true, wasMentioned: false },
      }),
    )
    expect(sendSpy).not.toHaveBeenCalled()
  })

  it('无每群配置 → 通道级原值(回归钉住: 通道门控开 + 无提及 → 静默)', async () => {
    const sendSpy = vi.fn(async () => {})
    ChannelRouter.getInstance().register(stubChannel('im-telegram', sendSpy), meta('im-telegram', 'im-telegram'))
    IMConfigStore.getInstance().set('im-telegram', { enabled: true, requireMention: true })
    await InboundBridge.getInstance({ replyGenerator: async () => '回复' }).handle(
      inbound({
        message: { to: 'chat-gm5', from: 'user-1', text: '群消息', conversationType: 'group', canDetectMention: true, wasMentioned: false },
      }),
    )
    expect(sendSpy).not.toHaveBeenCalled()
  })

  it('每群覆盖进入 bot 线程策略基值: 免提及 + 通道门控开 + 所有权线程 + bot 线程缺位 → 分派', async () => {
    const sendSpy = vi.fn(async () => {})
    ChannelRouter.getInstance().register(stubChannel('im-telegram', sendSpy), meta('im-telegram', 'im-telegram'))
    // 预发送记录线程所有权(IB-10 纪律: 真实 router.send 后 mockClear 再断言)
    await ChannelRouter.getInstance().send('im-telegram', { to: 'chat-gm6', from: 'new-world', text: 'bot 先前回复', threadId: 't-gm6' })
    sendSpy.mockClear()
    IMConfigStore.getInstance().set('im-telegram', { enabled: true, requireMention: true, groupMentions: { 'chat-gm6': { requireMention: false } } })
    await InboundBridge.getInstance({ replyGenerator: async () => '线程内回复' }).handle(
      inbound({
        message: { to: 'chat-gm6', from: 'user-1', text: '线程里继续', conversationType: 'group', canDetectMention: true, wasMentioned: false, threadId: 't-gm6' },
      }),
    )
    expect(sendSpy).toHaveBeenCalledOnce()
  })
})

describe('IB-12: 每群 bot 线程提及继承(inc-276, openclaw group ?? account 继承等价)', () => {
  it('每群 bot 线程要求提及 + 所有权线程 + 隐式提及 → 静默(每群启用隐式失效)', async () => {
    const sendSpy = vi.fn(async () => {})
    ChannelRouter.getInstance().register(stubChannel('im-telegram', sendSpy), meta('im-telegram', 'im-telegram'))
    await ChannelRouter.getInstance().send('im-telegram', { to: 'chat-gb1', from: 'new-world', text: 'bot 先前回复', threadId: 't-gb1' })
    sendSpy.mockClear() // 预发送记录所有权非断言对象, 清零后只计桥接回复
    IMConfigStore.getInstance().set('im-telegram', { enabled: true, requireMention: true, groupMentions: { 'chat-gb1': { requireMentionInBotThreads: true } } })
    await InboundBridge.getInstance({ replyGenerator: async () => '不应生成' }).handle(
      inbound({
        message: {
          to: 'chat-gb1', from: 'user-1', text: '隐式提及', conversationType: 'group', canDetectMention: true, wasMentioned: false, threadId: 't-gb1', implicitMentionKinds: ['reply_to_bot'],
        },
      }),
    )
    expect(sendSpy).not.toHaveBeenCalled()
  })

  it('无每群 bot 线程配置 + 所有权线程 + 隐式提及 → 正常回复(对照: 缺位跟随通道级, 隐式有效)', async () => {
    const sendSpy = vi.fn(async () => {})
    ChannelRouter.getInstance().register(stubChannel('im-telegram', sendSpy), meta('im-telegram', 'im-telegram'))
    await ChannelRouter.getInstance().send('im-telegram', { to: 'chat-gb2', from: 'new-world', text: 'bot 先前回复', threadId: 't-gb2' })
    sendSpy.mockClear() // 预发送记录所有权非断言对象, 清零后只计桥接回复
    IMConfigStore.getInstance().set('im-telegram', { enabled: true, requireMention: true })
    await InboundBridge.getInstance({ replyGenerator: async () => '隐式提及也答' }).handle(
      inbound({
        message: {
          to: 'chat-gb2', from: 'user-1', text: '隐式提及', conversationType: 'group', canDetectMention: true, wasMentioned: false, threadId: 't-gb2', implicitMentionKinds: ['reply_to_bot'],
        },
      }),
    )
    expect(sendSpy).toHaveBeenCalledOnce()
    expect(sendSpy.mock.calls[0][0].text).toBe('隐式提及也答')
  })

  it('每群 bot 线程免提及 + 通道门控开 + 所有权线程 + 无提及 → 分派(每群豁免覆盖通道门控)', async () => {
    const sendSpy = vi.fn(async () => {})
    ChannelRouter.getInstance().register(stubChannel('im-telegram', sendSpy), meta('im-telegram', 'im-telegram'))
    await ChannelRouter.getInstance().send('im-telegram', { to: 'chat-gb3', from: 'new-world', text: 'bot 先前回复', threadId: 't-gb3' })
    sendSpy.mockClear() // 预发送记录所有权非断言对象, 清零后只计桥接回复
    IMConfigStore.getInstance().set('im-telegram', { enabled: true, requireMention: true, groupMentions: { 'chat-gb3': { requireMentionInBotThreads: false } } })
    await InboundBridge.getInstance({ replyGenerator: async () => '线程内回复' }).handle(
      inbound({
        message: {
          to: 'chat-gb3', from: 'user-1', text: '线程里继续', conversationType: 'group', canDetectMention: true, wasMentioned: false, threadId: 't-gb3',
        },
      }),
    )
    expect(sendSpy).toHaveBeenCalledOnce()
  })

  it('通配键 bot 线程要求提及 + 所有权线程 + 隐式提及 → 静默(通配作用于未单配的群)', async () => {
    const sendSpy = vi.fn(async () => {})
    ChannelRouter.getInstance().register(stubChannel('im-telegram', sendSpy), meta('im-telegram', 'im-telegram'))
    await ChannelRouter.getInstance().send('im-telegram', { to: 'chat-gb4', from: 'new-world', text: 'bot 先前回复', threadId: 't-gb4' })
    sendSpy.mockClear() // 预发送记录所有权非断言对象, 清零后只计桥接回复
    IMConfigStore.getInstance().set('im-telegram', { enabled: true, requireMention: true, groupMentions: { '*': { requireMentionInBotThreads: true } } })
    await InboundBridge.getInstance({ replyGenerator: async () => '不应生成' }).handle(
      inbound({
        message: {
          to: 'chat-gb4', from: 'user-1', text: '隐式提及', conversationType: 'group', canDetectMention: true, wasMentioned: false, threadId: 't-gb4', implicitMentionKinds: ['reply_to_bot'],
        },
      }),
    )
    expect(sendSpy).not.toHaveBeenCalled()
  })

  it('每群免提及 + 每群 bot 线程要求提及 + 所有权线程 + 隐式提及 → 静默(bot 线程三态覆盖每群豁免)', async () => {
    const sendSpy = vi.fn(async () => {})
    ChannelRouter.getInstance().register(stubChannel('im-telegram', sendSpy), meta('im-telegram', 'im-telegram'))
    await ChannelRouter.getInstance().send('im-telegram', { to: 'chat-gb5', from: 'new-world', text: 'bot 先前回复', threadId: 't-gb5' })
    sendSpy.mockClear() // 预发送记录所有权非断言对象, 清零后只计桥接回复
    IMConfigStore.getInstance().set('im-telegram', { enabled: true, requireMention: true, groupMentions: { 'chat-gb5': { requireMention: false, requireMentionInBotThreads: true } } })
    await InboundBridge.getInstance({ replyGenerator: async () => '不应生成' }).handle(
      inbound({
        message: {
          to: 'chat-gb5', from: 'user-1', text: '隐式提及', conversationType: 'group', canDetectMention: true, wasMentioned: false, threadId: 't-gb5', implicitMentionKinds: ['reply_to_bot'],
        },
      }),
    )
    expect(sendSpy).not.toHaveBeenCalled()
  })
})

describe('IB-13: 群消息待处理历史(inc-278, openclaw chatHistories 等价)', () => {
  it('门控静默消息 → 记入待处理历史(openclaw bot.ts 门控记录等价)', async () => {
    const sendSpy = vi.fn(async () => {})
    ChannelRouter.getInstance().register(stubChannel('im-telegram', sendSpy), meta('im-telegram', 'im-telegram'))
    IMConfigStore.getInstance().set('im-telegram', { enabled: true, requireMention: true })
    await InboundBridge.getInstance({ replyGenerator: async () => '不应生成' }).handle(
      inbound({
        message: { to: 'chat-gh1', from: 'user-1', text: '静默期间闲聊', conversationType: 'group', canDetectMention: true, wasMentioned: false },
        cleanContent: '静默期间闲聊',
      }),
    )
    expect(sendSpy).not.toHaveBeenCalled()
    const entries = readGroupHistory('im-telegram', 'chat-gh1', 50)
    expect(entries).toHaveLength(1)
    expect(entries[0].sender).toBe('user-1')
    expect(entries[0].body).toBe('静默期间闲聊')
  })

  it('门控消息 + 后续提及 → historyContext 含静默期内容(核心价值)', async () => {
    const sendSpy = vi.fn(async () => {})
    ChannelRouter.getInstance().register(stubChannel('im-telegram', sendSpy), meta('im-telegram', 'im-telegram'))
    IMConfigStore.getInstance().set('im-telegram', { enabled: true, requireMention: true })
    await InboundBridge.getInstance({ replyGenerator: async () => '不应生成' }).handle(
      inbound({
        message: { to: 'chat-gh2', from: 'user-1', text: '静默期间闲聊', conversationType: 'group', canDetectMention: true, wasMentioned: false },
        cleanContent: '静默期间闲聊',
      }),
    )
    let captured: ReplyContext | undefined
    sendSpy.mockClear()
    await InboundBridge.getInstance({ replyGenerator: async (c) => { captured = c; return '提及回复' } }).handle(
      inbound({
        message: { to: 'chat-gh2', from: 'user-2', text: '@bot 总结一下', conversationType: 'group', canDetectMention: true, wasMentioned: true },
      }),
    )
    expect(sendSpy).toHaveBeenCalledOnce()
    expect(captured).toBeDefined()
    expect(captured!.historyContext).toContain(HISTORY_CONTEXT_MARKER)
    expect(captured!.historyContext).toContain('静默期间闲聊')
    expect(captured!.historyContext).toContain(CURRENT_MESSAGE_MARKER)
  })

  it('分派消息 → 记入待处理历史(openclaw turn 管线记录等价)', async () => {
    const sendSpy = vi.fn(async () => {})
    ChannelRouter.getInstance().register(stubChannel('im-telegram', sendSpy), meta('im-telegram', 'im-telegram'))
    IMConfigStore.getInstance().set('im-telegram', { enabled: true })
    await InboundBridge.getInstance({ replyGenerator: async () => '回复' }).handle(
      inbound({
        message: { to: 'chat-gh3', from: 'user-1', text: '普通群消息', conversationType: 'group', canDetectMention: true, wasMentioned: false },
        cleanContent: '普通群消息',
      }),
    )
    expect(sendSpy).toHaveBeenCalledOnce()
    const entries = readGroupHistory('im-telegram', 'chat-gh3', 50)
    expect(entries).toHaveLength(1)
    expect(entries[0].body).toBe('普通群消息')
  })

  it('groupHistoryLimit 0 → 历史禁用(不记录, 无上下文)', async () => {
    const sendSpy = vi.fn(async () => {})
    ChannelRouter.getInstance().register(stubChannel('im-telegram', sendSpy), meta('im-telegram', 'im-telegram'))
    IMConfigStore.getInstance().set('im-telegram', { enabled: true, requireMention: true, groupHistoryLimit: 0 })
    await InboundBridge.getInstance({ replyGenerator: async () => '不应生成' }).handle(
      inbound({
        message: { to: 'chat-gh4', from: 'user-1', text: '静默消息', conversationType: 'group', canDetectMention: true, wasMentioned: false },
      }),
    )
    expect(readGroupHistory('im-telegram', 'chat-gh4', 50)).toEqual([])
    let captured: ReplyContext | undefined
    IMConfigStore.getInstance().set('im-telegram', { enabled: true, requireMention: false, groupHistoryLimit: 0 })
    await InboundBridge.getInstance({ replyGenerator: async (c) => { captured = c; return '回复' } }).handle(
      inbound({
        message: { to: 'chat-gh4', from: 'user-2', text: '普通消息', conversationType: 'group', canDetectMention: true, wasMentioned: false },
      }),
    )
    expect(sendSpy).toHaveBeenCalledOnce()
    expect(captured!.historyContext).toBeUndefined()
    expect(readGroupHistory('im-telegram', 'chat-gh4', 50)).toEqual([])
  })

  it('会话隔离: 其它会话条目不进入上下文', async () => {
    const sendSpy = vi.fn(async () => {})
    ChannelRouter.getInstance().register(stubChannel('im-telegram', sendSpy), meta('im-telegram', 'im-telegram'))
    IMConfigStore.getInstance().set('im-telegram', { enabled: true, requireMention: true })
    await InboundBridge.getInstance({ replyGenerator: async () => '不应生成' }).handle(
      inbound({
        message: { to: 'chat-gh5a', from: 'user-1', text: '其它会话的消息', conversationType: 'group', canDetectMention: true, wasMentioned: false },
      }),
    )
    let captured: ReplyContext | undefined
    IMConfigStore.getInstance().set('im-telegram', { enabled: true, requireMention: false })
    await InboundBridge.getInstance({ replyGenerator: async (c) => { captured = c; return '回复' } }).handle(
      inbound({
        message: { to: 'chat-gh5b', from: 'user-1', text: '普通消息', conversationType: 'group', canDetectMention: true, wasMentioned: false },
      }),
    )
    expect(sendSpy).toHaveBeenCalledOnce()
    expect(captured!.historyContext).toBeUndefined()
  })

  it('直聊 → 不记历史(历史面仅群消息)', async () => {
    const sendSpy = vi.fn(async () => {})
    ChannelRouter.getInstance().register(stubChannel('im-telegram', sendSpy), meta('im-telegram', 'im-telegram'))
    IMConfigStore.getInstance().set('im-telegram', { enabled: true })
    await InboundBridge.getInstance({ replyGenerator: async () => '私聊回复' }).handle(
      inbound({
        message: { to: 'chat-gh6', from: 'user-1', text: '私聊', conversationType: 'direct', canDetectMention: true, wasMentioned: false },
      }),
    )
    expect(sendSpy).toHaveBeenCalledOnce()
    expect(readGroupHistory('im-telegram', 'chat-gh6', 50)).toEqual([])
  })
})

describe('IB-14: 原生引用生产者(inc-279, openclaw native-quote 等价)', () => {
  it('providerMessageId 存在 → 出站携带引用文本候选 + position 0', async () => {
    const sendSpy = vi.fn(async () => {})
    ChannelRouter.getInstance().register(stubChannel('im-telegram', sendSpy), meta('im-telegram', 'im-telegram'))
    IMConfigStore.getInstance().set('im-telegram', { enabled: true })
    const text = '静默期间讨论的内容'
    await InboundBridge.getInstance({ replyGenerator: async () => '回复' }).handle(
      inbound({
        message: { to: 'chat-quote1', from: 'user-1', text, providerMessageId: '777', conversationType: 'group', canDetectMention: true, wasMentioned: false },
        cleanContent: text,
      }),
    )
    expect(sendSpy).toHaveBeenCalledOnce()
    expect(sendSpy.mock.calls[0][0]).toMatchObject({
      replyToMessageId: '777',
      replyQuoteText: text,
      replyQuotePosition: 0,
    })
  })

  it('入站文本超 1024 → 引用为 1024 前缀(截断纪律)', async () => {
    const sendSpy = vi.fn(async () => {})
    ChannelRouter.getInstance().register(stubChannel('im-telegram', sendSpy), meta('im-telegram', 'im-telegram'))
    IMConfigStore.getInstance().set('im-telegram', { enabled: true })
    const text = 'x'.repeat(1500)
    await InboundBridge.getInstance({ replyGenerator: async () => '回复' }).handle(
      inbound({
        message: { to: 'chat-quote2', from: 'user-1', text, providerMessageId: '778', conversationType: 'group', canDetectMention: true, wasMentioned: false },
        cleanContent: text,
      }),
    )
    const outbound = sendSpy.mock.calls[0][0]
    expect(outbound.replyQuoteText.length).toBe(1024)
    expect(outbound.replyQuoteText).toBe(text.slice(0, 1024))
  })

  it('replyToMode off → 引用与参照一并剥离', async () => {
    const sendSpy = vi.fn(async () => {})
    ChannelRouter.getInstance().register(stubChannel('im-telegram', sendSpy), meta('im-telegram', 'im-telegram'))
    IMConfigStore.getInstance().set('im-telegram', { enabled: true, replyToMode: 'off' })
    await InboundBridge.getInstance({ replyGenerator: async () => '回复' }).handle(
      inbound({
        message: { to: 'chat-quote3', from: 'user-1', text: '内容', providerMessageId: '779', conversationType: 'group', canDetectMention: true, wasMentioned: false },
        cleanContent: '内容',
      }),
    )
    expect(sendSpy).toHaveBeenCalledOnce()
    const outbound = sendSpy.mock.calls[0][0]
    expect(outbound).not.toHaveProperty('replyToMessageId')
    expect(outbound).not.toHaveProperty('replyQuoteText')
  })

  it('providerMessageId 缺位 → 无引用字段(无回复目标)', async () => {
    const sendSpy = vi.fn(async () => {})
    ChannelRouter.getInstance().register(stubChannel('im-telegram', sendSpy), meta('im-telegram', 'im-telegram'))
    IMConfigStore.getInstance().set('im-telegram', { enabled: true })
    await InboundBridge.getInstance({ replyGenerator: async () => '回复' }).handle(inbound())
    expect(sendSpy).toHaveBeenCalledOnce()
    const outbound = sendSpy.mock.calls[0][0]
    expect(outbound).not.toHaveProperty('replyToMessageId')
    expect(outbound).not.toHaveProperty('replyQuoteText')
  })
})

describe('IB-15: 回复指令标签(inc-286, openclaw reply directive tag 融合等价)', () => {
  it('[[reply_to_current]] → 标签剥离, 正文发送, 缺省参照保持', async () => {
    const sendSpy = vi.fn(async () => {})
    ChannelRouter.getInstance().register(stubChannel('im-telegram', sendSpy), meta('im-telegram', 'im-telegram'))
    IMConfigStore.getInstance().set('im-telegram', { enabled: true })
    await InboundBridge.getInstance({ replyGenerator: async () => '[[reply_to_current]]收到' }).handle(
      inbound({
        message: { to: 'chat-rd1', from: 'user-1', text: '你好', providerMessageId: 'in-1', conversationType: 'group', canDetectMention: true, wasMentioned: false },
        cleanContent: '你好',
      }),
    )
    expect(sendSpy).toHaveBeenCalledOnce()
    expect(sendSpy.mock.calls[0][0]).toMatchObject({
      text: '收到',
      replyToMessageId: 'in-1',
    })
  })

  it('[[reply_to:<id>]] 显式 → 显式 id 优先参照(不携带原生引用)', async () => {
    const sendSpy = vi.fn(async () => {})
    ChannelRouter.getInstance().register(stubChannel('im-telegram', sendSpy), meta('im-telegram', 'im-telegram'))
    IMConfigStore.getInstance().set('im-telegram', { enabled: true })
    await InboundBridge.getInstance({ replyGenerator: async () => '[[reply_to:msg-42]]已收到' }).handle(
      inbound({
        message: { to: 'chat-rd2', from: 'user-1', text: '你好', providerMessageId: 'in-2', conversationType: 'group', canDetectMention: true, wasMentioned: false },
        cleanContent: '你好',
      }),
    )
    expect(sendSpy).toHaveBeenCalledOnce()
    const outbound = sendSpy.mock.calls[0][0]
    expect(outbound.replyToMessageId).toBe('msg-42')
    expect(outbound).not.toHaveProperty('replyQuoteText')
  })

  it('入站 providerMessageId 缺位时显式参照 → 仍生效', async () => {
    const sendSpy = vi.fn(async () => {})
    ChannelRouter.getInstance().register(stubChannel('im-telegram', sendSpy), meta('im-telegram', 'im-telegram'))
    IMConfigStore.getInstance().set('im-telegram', { enabled: true })
    await InboundBridge.getInstance({ replyGenerator: async () => '[[reply_to:msg-9]]好' }).handle(
      inbound({
        message: { to: 'chat-rd3', from: 'user-1', text: '你好', conversationType: 'group', canDetectMention: true, wasMentioned: false },
        cleanContent: '你好',
      }),
    )
    expect(sendSpy).toHaveBeenCalledOnce()
    expect(sendSpy.mock.calls[0][0].replyToMessageId).toBe('msg-9')
  })

  it('replyToMode off → 标签剥离且显式参照剥离(治理纪律)', async () => {
    const sendSpy = vi.fn(async () => {})
    ChannelRouter.getInstance().register(stubChannel('im-telegram', sendSpy), meta('im-telegram', 'im-telegram'))
    IMConfigStore.getInstance().set('im-telegram', { enabled: true, replyToMode: 'off' })
    await InboundBridge.getInstance({ replyGenerator: async () => '[[reply_to:msg-7]]收到' }).handle(
      inbound({
        message: { to: 'chat-rd4', from: 'user-1', text: '你好', providerMessageId: 'in-3', conversationType: 'group', canDetectMention: true, wasMentioned: false },
        cleanContent: '你好',
      }),
    )
    expect(sendSpy).toHaveBeenCalledOnce()
    const outbound = sendSpy.mock.calls[0][0]
    expect(outbound.text).toBe('收到')
    expect(outbound).not.toHaveProperty('replyToMessageId')
  })

  it('回复仅为指令标签 → 无可投递正文, 不发空消息', async () => {
    const sendSpy = vi.fn(async () => {})
    ChannelRouter.getInstance().register(stubChannel('im-telegram', sendSpy), meta('im-telegram', 'im-telegram'))
    IMConfigStore.getInstance().set('im-telegram', { enabled: true })
    await InboundBridge.getInstance({ replyGenerator: async () => '[[reply_to_current]]' }).handle(
      inbound({
        message: { to: 'chat-rd5', from: 'user-1', text: '你好', providerMessageId: 'in-4', conversationType: 'group', canDetectMention: true, wasMentioned: false },
        cleanContent: '你好',
      }),
    )
    expect(sendSpy).not.toHaveBeenCalled()
  })

  it('围栏块内标签 → 字面保留, 缺省参照不受影响', async () => {
    const sendSpy = vi.fn(async () => {})
    ChannelRouter.getInstance().register(stubChannel('im-telegram', sendSpy), meta('im-telegram', 'im-telegram'))
    IMConfigStore.getInstance().set('im-telegram', { enabled: true })
    const reply = '示例:\n```\n[[reply_to_current]]\n```'
    await InboundBridge.getInstance({ replyGenerator: async () => reply }).handle(
      inbound({
        message: { to: 'chat-rd6', from: 'user-1', text: '你好', providerMessageId: 'in-5', conversationType: 'group', canDetectMention: true, wasMentioned: false },
        cleanContent: '你好',
      }),
    )
    expect(sendSpy).toHaveBeenCalledOnce()
    const outbound = sendSpy.mock.calls[0][0]
    expect(outbound.text).toBe(reply)
    expect(outbound.replyToMessageId).toBe('in-5')
  })

  it('跨通道改道 → 标签剥离, 目标通道无参照', async () => {
    const tgSend = vi.fn(async () => {})
    const fsSend = vi.fn(async () => {})
    const router = ChannelRouter.getInstance()
    router.register(stubChannel('im-telegram', tgSend), meta('im-telegram', 'im-telegram'))
    router.register(stubChannel('im-feishu', fsSend), meta('im-feishu', 'im-feishu'))
    await InboundBridge.getInstance({ replyGenerator: async () => '[[reply_to_current]]已转发' }).handle(
      inbound({
        message: { to: 'chat-rd7', from: 'user-1', text: '你好', providerMessageId: 'in-6', conversationType: 'group', canDetectMention: true, wasMentioned: false },
        cleanContent: '你好',
        matchedRule: {
          id: 'r-rd', trigger: '.*', targetChannel: 'im-feishu',
          targetUserId: 'ou-rd', priority: 50, enabled: true,
        },
      }),
    )
    expect(tgSend).not.toHaveBeenCalled()
    expect(fsSend).toHaveBeenCalledOnce()
    const outbound = fsSend.mock.calls[0][0]
    expect(outbound.text).toBe('已转发')
    expect(outbound).not.toHaveProperty('replyToMessageId')
  })
})

describe('IB-M: 入站媒体消费面(inc-324)', () => {
  it('纯媒体消息(无文本)不再丢弃 → generator 收到 ctx.media 并正常回复', async () => {
    const sendSpy = vi.fn(async () => {})
    const router = ChannelRouter.getInstance()
    router.register(stubChannel('im-telegram', sendSpy), meta('im-telegram', 'im-telegram'))
    const generator = vi.fn(async () => '收到你的图片')
    const bridge = InboundBridge.getInstance({ replyGenerator: generator })
    await bridge.handle(inbound({
      message: { to: 'chat-777', from: 'user-555', media: [{ kind: 'image', fileName: 'a.png' }] },
      cleanContent: '',
    }))
    expect(generator).toHaveBeenCalledOnce()
    expect(generator.mock.calls[0][0]).toMatchObject({
      cleanContent: '',
      media: [{ kind: 'image', fileName: 'a.png' }],
    })
    expect(sendSpy).toHaveBeenCalledOnce()
  })

  it('文本 + 媒体 → cleanContent 保留, media 透传', async () => {
    const sendSpy = vi.fn(async () => {})
    const router = ChannelRouter.getInstance()
    router.register(stubChannel('im-telegram', sendSpy), meta('im-telegram', 'im-telegram'))
    const generator = vi.fn(async () => '好的')
    const bridge = InboundBridge.getInstance({ replyGenerator: generator })
    await bridge.handle(inbound({
      message: { to: 'chat-777', from: 'user-555', text: '看这张图', media: [{ kind: 'image', fileName: 'a.png', path: '/tmp/a.png' }] },
      cleanContent: '看这张图',
    }))
    expect(generator.mock.calls[0][0]).toMatchObject({
      cleanContent: '看这张图',
      media: [{ kind: 'image', fileName: 'a.png', path: '/tmp/a.png' }],
    })
  })

  it('无文本且无媒体 → 保持丢弃(不派发不编造)', async () => {
    const sendSpy = vi.fn(async () => {})
    const router = ChannelRouter.getInstance()
    router.register(stubChannel('im-telegram', sendSpy), meta('im-telegram', 'im-telegram'))
    const generator = vi.fn(async () => 'x')
    const bridge = InboundBridge.getInstance({ replyGenerator: generator })
    await bridge.handle(inbound({ message: { to: 'chat-777', from: 'user-555' }, cleanContent: '' }))
    expect(generator).not.toHaveBeenCalled()
    expect(sendSpy).not.toHaveBeenCalled()
  })

  it('群历史条目: 纯媒体消息以事实行兜底 body(不留空)', async () => {
    const sendSpy = vi.fn(async () => {})
    const router = ChannelRouter.getInstance()
    router.register(stubChannel('im-telegram', sendSpy), meta('im-telegram', 'im-telegram'))
    const generator = vi.fn(async () => '收到')
    const bridge = InboundBridge.getInstance({ replyGenerator: generator })
    await bridge.handle(inbound({
      message: {
        to: 'chat-777',
        from: 'user-555',
        conversationType: 'group',
        media: [{ kind: 'image', key: 'img_1' }],
      },
      cleanContent: '',
    }))
    const history = readGroupHistory('im-telegram', 'chat-777', 50)
    expect(history.length).toBeGreaterThan(0)
    expect(history[history.length - 1].body).toBe('[入站媒体] 图片 img_1(待下载)')
  })
})

describe('IB-A: 回复附件指令面(inc-326)', () => {
  it('正文 + 附件: 正文正常发送, 附件独立交投递面', async () => {
    const sendSpy = vi.fn(async () => {})
    const router = ChannelRouter.getInstance()
    router.register(stubChannel('im-telegram', sendSpy), meta('im-telegram', 'im-telegram'))
    const attachSpy = vi.fn(async () => [])
    const bridge = InboundBridge.getInstance({
      replyGenerator: async () => '这是附件\n[[attach:/tmp/x/photo.png]]',
      attachDelivery: attachSpy,
    })
    await bridge.handle(inbound())
    expect(sendSpy).toHaveBeenCalledTimes(1)
    const sent = sendSpy.mock.calls[0][0] as ChannelMessage
    expect(sent.text).toBe('这是附件')
    expect(attachSpy).toHaveBeenCalledTimes(1)
    expect(attachSpy).toHaveBeenCalledWith({
      channelKind: 'im-telegram',
      channelId: 'im-telegram',
      targetUserId: 'user-555',
      paths: ['/tmp/x/photo.png'],
    })
  })

  it('仅附件无正文: 不发空消息, 附件独立投递', async () => {
    const sendSpy = vi.fn(async () => {})
    const router = ChannelRouter.getInstance()
    router.register(stubChannel('im-telegram', sendSpy), meta('im-telegram', 'im-telegram'))
    const attachSpy = vi.fn(async () => [])
    const bridge = InboundBridge.getInstance({
      replyGenerator: async () => '[[attach:/a.png]]',
      attachDelivery: attachSpy,
    })
    await bridge.handle(inbound())
    expect(sendSpy).not.toHaveBeenCalled()
    expect(attachSpy).toHaveBeenCalledTimes(1)
    expect(attachSpy.mock.calls[0][0].paths).toEqual(['/a.png'])
  })

  it('投递面缺位: 附件指令诚实丢弃, 正文剥离后正常发送不崩', async () => {
    const sendSpy = vi.fn(async () => {})
    const router = ChannelRouter.getInstance()
    router.register(stubChannel('im-telegram', sendSpy), meta('im-telegram', 'im-telegram'))
    const bridge = InboundBridge.getInstance({
      replyGenerator: async () => '正文\n[[attach:/a.png]]',
    })
    await bridge.handle(inbound())
    expect(sendSpy).toHaveBeenCalledTimes(1)
    expect((sendSpy.mock.calls[0][0] as ChannelMessage).text).toBe('正文')
  })
})
