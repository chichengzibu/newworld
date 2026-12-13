/**
 * IM 真连通 · TelegramPoller 入站真往返测试
 *
 * 本机 mock server 充当 getUpdates / deleteWebhook，验证：
 *  - Update → ChannelMessage 映射（to=chat_id / from=user_id / text）
 *  - nextOffset 按最后 update_id+1 推进并持久化，重启不重复消费
 *  - 请求带 offset / timeout / allowed_updates
 *  - 忽略 bot 自身消息与非文本消息（防自回复循环）
 *  - API 错误可被捕获、stop() 能中断后台循环
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import * as os from 'node:os'
import * as path from 'node:path'
import * as fs from 'node:fs'
import { IMConfigStore } from '../../electron/channel/IMConfigStore'
import { TelegramPoller } from '../../electron/channel/TelegramPoller'
import type { ChannelMessage } from '../../electron/contracts/types'

interface Seen { url: string; body: Record<string, unknown> }

let server: Server
let baseUrl = ''
let seen: Seen[] = []
let updates: unknown[] = []
let forcedPayload: unknown = null
let forcedStatus = 200
let forcedMe: unknown = null
let offsetPath = ''

const makeUpdate = (updateId: number, text: string, opts: { isBot?: boolean; chatId?: number; date?: number; type?: string; entities?: unknown[]; replyTo?: unknown } = {}) => ({
  update_id: updateId,
  message: {
    message_id: 1000 + updateId,
    from: { id: 555, is_bot: opts.isBot ?? false, first_name: 'Ada' },
    chat: { id: opts.chatId ?? -100123, type: opts.type ?? 'private' },
    text,
    date: opts.date,
    entities: opts.entities,
    reply_to_message: opts.replyTo,
  },
})

beforeAll(async () => {
  server = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (c) => chunks.push(Buffer.from(c)))
    req.on('end', () => {
      let body: Record<string, unknown> = {}
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf-8') || '{}') } catch { body = {} }
      seen.push({ url: req.url || '', body })
      let out: { status: number; payload: unknown }
      if ((req.url || '').includes('/deleteWebhook')) {
        out = { status: 200, payload: { ok: true, result: true } }
      } else if ((req.url || '').includes('/getMe')) {
        out = { status: 200, payload: forcedMe !== null ? forcedMe : { ok: true, result: { id: 555001, username: 'nw_test_bot', first_name: 'NW Test' } } }
      } else if (forcedPayload !== null) {
        out = { status: forcedStatus, payload: forcedPayload }
      } else {
        out = { status: 200, payload: { ok: true, result: updates } }
      }
      res.writeHead(out.status, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(out.payload))
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()))
})

beforeEach(() => {
  seen = []
  updates = []
  forcedPayload = null
  forcedStatus = 200
  forcedMe = null
  offsetPath = path.join(os.tmpdir(), `nw-tg-offset-${process.pid}-${Math.random().toString(36).slice(2)}.json`)
  try { fs.unlinkSync(offsetPath) } catch { /* noop */ }
  IMConfigStore.getInstance().set('im-telegram', {
    botToken: '123456:ABC-DEF',
    apiBaseUrl: baseUrl,
    enabled: true,
  })
})

describe('PL-1: getUpdates → ChannelMessage 映射', () => {
  it('文本消息映射为 to=chat_id / from=user_id / text，并带 tg- 审计 subject', async () => {
    updates = [makeUpdate(10, '你好，帮我查一下日程')]
    const received: ChannelMessage[] = []
    const poller = new TelegramPoller({
      onMessage: (m) => { received.push(m) },
      offsetPath,
      pollTimeoutSec: 0,
      skipDeleteWebhook: true,
    })

    const handled = await poller.pollOnce()
    expect(handled).toBe(1)
    expect(received).toHaveLength(1)
    expect(received[0]).toMatchObject({
      to: '-100123',
      from: '555',
      text: '你好，帮我查一下日程',
      subject: 'tg-1010',
    })
  })

  it('【inc-244】message_id → providerMessageId; private → conversationType direct(ack 门控元数据)', async () => {
    updates = [makeUpdate(21, 'ack 反应接线')]
    const received: ChannelMessage[] = []
    const poller = new TelegramPoller({
      onMessage: (m) => { received.push(m) },
      offsetPath,
      pollTimeoutSec: 0,
      skipDeleteWebhook: true,
    })
    const handled = await poller.pollOnce()
    expect(handled).toBe(1)
    expect(received[0].providerMessageId).toBe('1021') // String(message_id), message_id = 1000 + update_id
    expect(received[0].conversationType).toBe('direct') // chat.type = private
  })

  it('【inc-244】supergroup → conversationType group(群会话如实标注, 不猜)', async () => {
    updates = [makeUpdate(22, '群里的消息', { type: 'supergroup', chatId: -100999 })]
    const received: ChannelMessage[] = []
    const poller = new TelegramPoller({
      onMessage: (m) => { received.push(m) },
      offsetPath,
      pollTimeoutSec: 0,
      skipDeleteWebhook: true,
    })
    const handled = await poller.pollOnce()
    expect(handled).toBe(1)
    expect(received[0].providerMessageId).toBe('1022')
    expect(received[0].conversationType).toBe('group') // chat.type = supergroup
    expect(received[0].to).toBe('-100999')
  })

  it('【inc-245】群消息 + getMe 身份 + mention entity → wasMentioned/canDetectMention true', async () => {
    updates = [makeUpdate(31, 'hey @nw_test_bot help', { type: 'supergroup', entities: [{ type: 'mention', offset: 4, length: 12 }] })]
    const received: ChannelMessage[] = []
    const poller = new TelegramPoller({ onMessage: (m) => { received.push(m) }, offsetPath, pollTimeoutSec: 0, skipDeleteWebhook: true })
    const handled = await poller.pollOnce()
    expect(handled).toBe(1)
    expect(received[0].conversationType).toBe('group')
    expect(received[0].canDetectMention).toBe(true) // getMe 返回 nw_test_bot 身份
    expect(received[0].wasMentioned).toBe(true) // mention entity 切片 @nw_test_bot 与身份匹配
  })

  it('【inc-245】群消息无提及 → wasMentioned false(canDetectMention 仍 true, 身份已具备)', async () => {
    updates = [makeUpdate(32, '群聊没提机器人', { type: 'supergroup' })]
    const received: ChannelMessage[] = []
    const poller = new TelegramPoller({ onMessage: (m) => { received.push(m) }, offsetPath, pollTimeoutSec: 0, skipDeleteWebhook: true })
    expect(await poller.pollOnce()).toBe(1)
    expect(received[0].wasMentioned).toBe(false)
    expect(received[0].canDetectMention).toBe(true)
  })

  it('【inc-245】getMe 失败 → 非致命: canDetectMention false, 消息照常派发', async () => {
    forcedMe = { ok: false, error_code: 400, description: 'Bad Request: getMe failed' }
    updates = [makeUpdate(33, '群消息', { type: 'supergroup' })]
    const received: ChannelMessage[] = []
    const poller = new TelegramPoller({ onMessage: (m) => { received.push(m) }, offsetPath, pollTimeoutSec: 0, skipDeleteWebhook: true })
    expect(await poller.pollOnce()).toBe(1)
    expect(received[0].text).toBe('群消息')
    expect(received[0].canDetectMention).toBe(false)
    expect(received[0].wasMentioned).toBe(false)
  })

  it('【inc-245】纯私聊批次 → 不发 getMe(身份惰性, 纯私聊 bot 零额外请求)', async () => {
    updates = [makeUpdate(34, '私聊消息')]
    const received: ChannelMessage[] = []
    const poller = new TelegramPoller({ onMessage: (m) => { received.push(m) }, offsetPath, pollTimeoutSec: 0, skipDeleteWebhook: true })
    expect(await poller.pollOnce()).toBe(1)
    expect(received[0].canDetectMention).toBe(false) // 身份未取(无需取)
    expect(seen.some((s) => s.url.includes('/getMe'))).toBe(false)
  })

  it('message.date → receivedAt 毫秒(provider 原生时间, Unix 秒 ×1000)', async () => {
    updates = [makeUpdate(11, '今天几号', { date: 1733999999 })]
    const received: ChannelMessage[] = []
    const poller = new TelegramPoller({
      onMessage: (m) => { received.push(m) },
      offsetPath,
      pollTimeoutSec: 0,
      skipDeleteWebhook: true,
    })

    const handled = await poller.pollOnce()
    expect(handled).toBe(1)
    expect(received[0].receivedAt).toBe(1733999999000)
  })

  it('message.date 缺位 → receivedAt undefined(路由收口盖印到达时刻)', async () => {
    updates = [makeUpdate(12, '在吗')]
    const received: ChannelMessage[] = []
    const poller = new TelegramPoller({
      onMessage: (m) => { received.push(m) },
      offsetPath,
      pollTimeoutSec: 0,
      skipDeleteWebhook: true,
    })

    const handled = await poller.pollOnce()
    expect(handled).toBe(1)
    expect(received[0].receivedAt).toBeUndefined()
  })

  it('请求带 offset / timeout / allowed_updates', async () => {
    updates = []
    await new TelegramPoller({ onMessage: () => {}, offsetPath, pollTimeoutSec: 7, skipDeleteWebhook: true }).pollOnce()
    expect(seen[0].url).toContain('/getUpdates')
    expect(seen[0].body).toMatchObject({ offset: 0, timeout: 7, allowed_updates: ['message', 'message_reaction'] })
  })

  it('忽略 bot 自身消息、非文本消息与 caption 之外的空内容', async () => {
    updates = [
      makeUpdate(1, 'bot 自己发的', { isBot: true }),
      makeUpdate(2, ''),
      { update_id: 3, message: { message_id: 4, chat: { id: 9 }, from: { id: 7 } } },
      makeUpdate(4, '真实用户消息'),
    ]
    const received: ChannelMessage[] = []
    const poller = new TelegramPoller({ onMessage: (m) => received.push(m), offsetPath, pollTimeoutSec: 0, skipDeleteWebhook: true })
    expect(await poller.pollOnce()).toBe(1)
    expect(received[0].text).toBe('真实用户消息')
    // 即便被过滤，offset 仍推进到最后一条，避免重复拉同一批
    expect(poller.getOffset()).toBe(5)
  })
})

describe('PL-2: offset 持久化与断点续传', () => {
  it('nextOffset = max(update_id)+1，写盘后新实例从该 offset 继续', async () => {
    updates = [makeUpdate(41, 'a'), makeUpdate(42, 'b')]
    const p1 = new TelegramPoller({ onMessage: () => {}, offsetPath, pollTimeoutSec: 0, skipDeleteWebhook: true })
    await p1.pollOnce()
    expect(p1.getOffset()).toBe(43)
    expect(fs.existsSync(offsetPath)).toBe(true)
    expect(JSON.parse(fs.readFileSync(offsetPath, 'utf-8')).nextOffset).toBe(43)

    seen = []
    updates = []
    const p2 = new TelegramPoller({ onMessage: () => {}, offsetPath, pollTimeoutSec: 0, skipDeleteWebhook: true })
    expect(p2.getOffset()).toBe(43)
    await p2.pollOnce()
    expect(seen[0].body.offset).toBe(43)
  })

  it('无新消息时不写盘、不重复推进', async () => {
    updates = []
    const p = new TelegramPoller({ onMessage: () => {}, offsetPath, pollTimeoutSec: 0, skipDeleteWebhook: true })
    await p.pollOnce()
    expect(p.getOffset()).toBe(0)
    expect(fs.existsSync(offsetPath)).toBe(false)
    expect(p.getPollCount()).toBe(1)
  })
})

describe('PL-3: 错误处理与生命周期', () => {
  it('envelope ok:false → pollOnce 抛错', async () => {
    forcedPayload = { ok: false, error_code: 409, description: 'Conflict: webhook is active' }
    const p = new TelegramPoller({ onMessage: () => {}, offsetPath, skipDeleteWebhook: true })
    await expect(p.pollOnce()).rejects.toThrow(/409|webhook/)
  })

  it('通道未启用且未注入 token → 抛明确错误、不发请求', async () => {
    IMConfigStore.getInstance().set('im-telegram', { enabled: false, botToken: '' })
    const p = new TelegramPoller({ onMessage: () => {}, offsetPath, skipDeleteWebhook: true })
    await expect(p.pollOnce()).rejects.toThrow(/未启用|缺少 botToken/)
    expect(seen).toHaveLength(0)
  })

  it('start → 后台循环运行 → stop 能中断并置为未运行', async () => {
    // 让 getUpdates 恒失败，loop 进入长退避 sleep；stop() 应立刻打断
    forcedPayload = { ok: false, error_code: 500, description: 'mock down' }
    const p = new TelegramPoller({
      onMessage: () => {},
      offsetPath,
      skipDeleteWebhook: true,
      backoffBaseMs: 60_000,
      backoffMaxMs: 60_000,
      pollTimeoutSec: 0,
    })
    p.start()
    expect(p.isRunning()).toBe(true)
    await Promise.resolve()
    await p.stop()
    expect(p.isRunning()).toBe(false)
  })
})

describe('inc-247: reply_to_bot 隐式提及事实(openclaw bot-message-context.body 等价)', () => {
  it('群消息 + reply_to_message 作者 = bot(getMe 身份) → implicitMentionKinds [reply_to_bot]', async () => {
    updates = [makeUpdate(41, '谢谢', { type: 'supergroup', replyTo: { from: { id: 555001 } } })]
    const received: ChannelMessage[] = []
    const poller = new TelegramPoller({ onMessage: (m) => { received.push(m) }, offsetPath, pollTimeoutSec: 0, skipDeleteWebhook: true })
    expect(await poller.pollOnce()).toBe(1)
    expect(received[0].conversationType).toBe('group')
    expect(received[0].implicitMentionKinds).toEqual(['reply_to_bot'])
  })

  it('群消息 + 回复目标是他人的消息 → 无隐式事实', async () => {
    updates = [makeUpdate(42, '不是给你的', { type: 'supergroup', replyTo: { from: { id: 777 } } })]
    const received: ChannelMessage[] = []
    const poller = new TelegramPoller({ onMessage: (m) => { received.push(m) }, offsetPath, pollTimeoutSec: 0, skipDeleteWebhook: true })
    expect(await poller.pollOnce()).toBe(1)
    expect(received[0].implicitMentionKinds).toEqual([])
  })

  it('私聊回复 bot → 不计(仅群消息, isGroup ? kinds : [] 等价)', async () => {
    updates = [makeUpdate(43, '私聊里回复', { type: 'private', replyTo: { from: { id: 555001 } } })]
    const received: ChannelMessage[] = []
    const poller = new TelegramPoller({ onMessage: (m) => { received.push(m) }, offsetPath, pollTimeoutSec: 0, skipDeleteWebhook: true })
    expect(await poller.pollOnce()).toBe(1)
    expect(received[0].implicitMentionKinds).toEqual([])
  })

  it('群消息 + 回复目标 = bot 但为论坛服务消息 → 不计(isTelegramForumServiceMessage 守卫)', async () => {
    updates = [makeUpdate(44, '话题服务消息', { type: 'supergroup', replyTo: { from: { id: 555001 }, forum_topic_created: { name: 't' } } })]
    const received: ChannelMessage[] = []
    const poller = new TelegramPoller({ onMessage: (m) => { received.push(m) }, offsetPath, pollTimeoutSec: 0, skipDeleteWebhook: true })
    expect(await poller.pollOnce()).toBe(1)
    expect(received[0].implicitMentionKinds).toEqual([])
  })

  it('getMe 失败 + 回复 bot → 无隐式事实(身份缺位诚实不猜)', async () => {
    forcedMe = { ok: false, error_code: 400, description: 'Bad Request: getMe failed' }
    updates = [makeUpdate(45, '谢谢', { type: 'supergroup', replyTo: { from: { id: 555001 } } })]
    const received: ChannelMessage[] = []
    const poller = new TelegramPoller({ onMessage: (m) => { received.push(m) }, offsetPath, pollTimeoutSec: 0, skipDeleteWebhook: true })
    expect(await poller.pollOnce()).toBe(1)
    expect(received[0].implicitMentionKinds).toEqual([])
    expect(received[0].canDetectMention).toBe(false)
  })
})
describe('inc-297: TelegramPoller 消息上下文快照种子(onChatSnapshot)', () => {
  it('chat 回报 available_reactions → sink 收到会话参照与 chat 对象', async () => {
    const snapshots: Array<{ chatRef: string; chat: unknown }> = []
    updates = [makeUpdate(9001, 'hello')]
    ;(updates[0] as any).message.chat.available_reactions = [{ type: 'emoji', emoji: '👍' }]
    const poller = new TelegramPoller({
      onMessage: () => {},
      onChatSnapshot: (chatRef, chat) => { snapshots.push({ chatRef, chat }) },
      offsetPath, pollTimeoutSec: 0, skipDeleteWebhook: true,
    })
    const handled = await poller.pollOnce()
    expect(handled).toBe(1)
    expect(snapshots).toHaveLength(1)
    expect(snapshots[0].chatRef).toBe(String(-100123))
    expect((snapshots[0].chat as any).available_reactions).toEqual([{ type: 'emoji', emoji: '👍' }])
  })

  it('chat 未回报 available_reactions → sink 不调用(不编造)', async () => {
    const snapshots: unknown[] = []
    updates = [makeUpdate(9002, 'hello')]
    const poller = new TelegramPoller({
      onMessage: () => {},
      onChatSnapshot: (chatRef, chat) => { snapshots.push(chat) },
      offsetPath, pollTimeoutSec: 0, skipDeleteWebhook: true,
    })
    await poller.pollOnce()
    expect(snapshots).toHaveLength(0)
  })

  it('被过滤消息(bot 消息)同样种子 → 快照先于消息过滤(chat 上下文独立于消息体消费)', async () => {
    const snapshots: unknown[] = []
    updates = [makeUpdate(9003, 'hello', { isBot: true })]
    ;(updates[0] as any).message.chat.available_reactions = [{ type: 'emoji', emoji: '👀' }]
    const poller = new TelegramPoller({
      onMessage: () => {},
      onChatSnapshot: (chatRef, chat) => { snapshots.push(chat) },
      offsetPath, pollTimeoutSec: 0, skipDeleteWebhook: true,
    })
    const handled = await poller.pollOnce()
    expect(handled).toBe(0)
    expect(snapshots).toHaveLength(1)
  })
})

describe('inc-307: TelegramPoller message_reaction 入站反应事件', () => {
  const makeReactionUpdate = (
    updateId: number,
    opts: { oldR?: unknown[]; newR?: unknown[]; userId?: number; isBot?: boolean; date?: number; chatId?: number; messageId?: number } = {},
  ) => ({
    update_id: updateId,
    message_reaction: {
      chat: { id: opts.chatId ?? -100123 },
      message_id: opts.messageId ?? 4242,
      user: opts.isBot ? { id: 9, is_bot: true } : { id: opts.userId ?? 777, is_bot: false },
      old_reaction: opts.oldR ?? [],
      new_reaction: opts.newR ?? [],
      date: opts.date,
    },
  })

  it('old/new 快照差分 → added/removed(emoji 原字面 + custom:<id> 键) + operatorId + atMs', async () => {
    updates = [makeReactionUpdate(1, {
      oldR: [{ type: 'emoji', emoji: '\u{1F44D}' }],
      newR: [{ type: 'emoji', emoji: '\u{1F44D}' }, { type: 'custom_emoji', custom_emoji_id: '5368324173794760966' }],
      date: 1733999999,
    })]
    const events: Array<Record<string, unknown>> = []
    const poller = new TelegramPoller({
      onMessage: () => {},
      onInboundReaction: (ev) => { events.push(ev as unknown as Record<string, unknown>) },
      offsetPath, pollTimeoutSec: 0, skipDeleteWebhook: true,
    })
    await poller.pollOnce()
    expect(events).toHaveLength(1)
    expect(events[0]).toEqual({
      chatRef: '-100123',
      messageRef: '4242',
      operatorId: '777',
      added: ['custom:5368324173794760966'],
      removed: [],
      atMs: 1733999999000,
    })
  })

  it('移除方向差分 → removed 回报(added 空)', async () => {
    updates = [makeReactionUpdate(2, {
      oldR: [{ type: 'emoji', emoji: '\u{1F44D}' }, { type: 'emoji', emoji: '\u{2764}' }],
      newR: [{ type: 'emoji', emoji: '\u{1F44D}' }],
    })]
    const events: Array<Record<string, unknown>> = []
    const poller = new TelegramPoller({
      onMessage: () => {},
      onInboundReaction: (ev) => { events.push(ev as unknown as Record<string, unknown>) },
      offsetPath, pollTimeoutSec: 0, skipDeleteWebhook: true,
    })
    await poller.pollOnce()
    expect(events).toHaveLength(1)
    expect(events[0].added).toEqual([])
    expect(events[0].removed).toEqual(['\u{2764}'])
    expect(events[0].atMs).toBeUndefined()
    expect('atMs' in (events[0] as object)).toBe(false)
  })

  it('bot 反应跳过 + 无增删跳过(openclaw user.is_bot / added 空守卫等价); offset 仍推进', async () => {
    updates = [
      makeReactionUpdate(3, { isBot: true, oldR: [], newR: [{ type: 'emoji', emoji: '\u{1F44D}' }] }),
      makeReactionUpdate(4, { oldR: [{ type: 'emoji', emoji: '\u{1F44D}' }], newR: [{ type: 'emoji', emoji: '\u{1F44D}' }] }),
      makeUpdate(5, '普通消息'),
    ]
    const events: unknown[] = []
    const received: ChannelMessage[] = []
    const poller = new TelegramPoller({
      onMessage: (m) => { received.push(m) },
      onInboundReaction: (ev) => { events.push(ev) },
      offsetPath, pollTimeoutSec: 0, skipDeleteWebhook: true,
    })
    const handled = await poller.pollOnce()
    expect(events).toHaveLength(0)
    expect(handled).toBe(1)
    expect(received).toHaveLength(1)
    expect(poller.getOffset()).toBe(6)
  })

  it('未知形态条目诚实过滤(不编造键); 全未知 → 无事件', async () => {
    updates = [makeReactionUpdate(6, {
      oldR: [{ type: 'unknown_kind' }, null, 'garbage'],
      newR: [{ type: 'unknown_kind' }, { type: 'emoji' }, null],
    })]
    const events: unknown[] = []
    const poller = new TelegramPoller({
      onMessage: () => {},
      onInboundReaction: (ev) => { events.push(ev) },
      offsetPath, pollTimeoutSec: 0, skipDeleteWebhook: true,
    })
    await poller.pollOnce()
    expect(events).toHaveLength(0)
  })

  it('sink 抛错非致命 → 不阻断消息分发与 offset 推进', async () => {
    updates = [
      makeReactionUpdate(7, { oldR: [], newR: [{ type: 'emoji', emoji: '\u{1F44D}' }] }),
      makeUpdate(8, '后续消息'),
    ]
    const received: ChannelMessage[] = []
    const poller = new TelegramPoller({
      onMessage: (m) => { received.push(m) },
      onInboundReaction: () => { throw new Error('sink boom') },
      offsetPath, pollTimeoutSec: 0, skipDeleteWebhook: true,
    })
    const handled = await poller.pollOnce()
    expect(handled).toBe(1)
    expect(received).toHaveLength(1)
    expect(poller.getOffset()).toBe(9)
  })
})
