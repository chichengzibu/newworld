/**
 * IM 入站时间信封测试(inc-230) —— openclaw 消息信封纪律等价适配。
 *
 * 【守的是什么】
 *   ① 信封纯函数: 固定时刻格式(通道/发送者/星期/日期/时间/偏移)、发送者缺位、
 *      发送者净化(方括号/控制字符/换行/超长)、通道显示名映射与未知 kind 透传、
 *      非法 receivedAt 回落;
 *   ② ChannelRouter 到达时刻单点收口盖印(缺位盖印/合法保留/非法重盖);
 *   ③ InboundBridge 信封进 ReplyContext;
 *   ④ LlmReplyGenerator 信封拼进用户消息 + 系统提示声明(在 llm-reply-generator.test.ts)。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => '/tmp/newworld-inbound-envelope-test') },
}))
vi.mock('electron-log', () => ({
  default: {
    info: () => {}, warn: () => {}, error: () => {}, debug: () => {},
    transports: { file: { resolvePathFn: () => {}, maxSize: 0, format: '' }, console: { level: 'info' } },
  },
}))

import { formatInboundEnvelope, sanitizeEnvelopeToken, displayChannelName, normalizeProviderTimestamp, deriveSnowflakeTimestamp, extractProviderUtcOffsetMinutes } from '../../electron/channel/InboundEnvelope'
import { ChannelRouter } from '../../electron/channel/ChannelRouter'
import { InboundBridge } from '../../electron/channel/InboundBridge'
import { EventBus } from '../../electron/runtime/bridge/EventBus'
import { IMMessageStore } from '../../electron/channel/IMMessageStore'
import type { Channel, ChannelMessage, ChannelHealth } from '../../electron/contracts/types'
import type { ChannelKind, ChannelMetadata } from '../../electron/channel/ChannelTypes'

/** 固定时刻: 2026-12-12 06:20:31 本地(周六), 与 temporal-anchor 测试同源样本 */
const FIXED = new Date(2026, 11, 12, 6, 20, 31).getTime()

function meta(id: string, kind: ChannelKind): Omit<ChannelMetadata, 'createdAt'> {
  return { id, kind, displayName: id, enabled: true, priority: 1, configRef: id }
}

function capturingChannel(id: string) {
  let handler: ((msg: ChannelMessage) => void | Promise<void>) | null = null
  const channel: Channel = {
    id,
    send: async () => {},
    onMessage: (h) => { handler = h; return { dispose: () => {} } },
    healthCheck: async (): Promise<ChannelHealth> => ({ healthy: true }),
  }
  return { channel, fire: (msg: ChannelMessage) => handler ? handler(msg) : undefined }
}

beforeEach(() => {
  ;(ChannelRouter as unknown as { instance: ChannelRouter | null }).instance = null
  InboundBridge.reset()
  EventBus.getInstance().clear()
  IMMessageStore.getInstance().clear()
})

describe('甲 信封纯函数: formatInboundEnvelope', () => {
  it('固定时刻: 通道/发送者/星期/日期/时间/偏移全要素', () => {
    const env = formatInboundEnvelope({ channelKind: 'im-telegram', sender: 'user-555', receivedAt: FIXED })
    expect(env).toContain('Telegram')
    expect(env).toContain('user-555')
    expect(env).toContain('2026-12-12')
    expect(env).toContain('06:20:31')
    expect(env).toContain('周六')
    expect(env).toMatch(/^\[Telegram user-555 周六 \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} UTC([+-]\d{1,2}(:\d{2})?)?\]$/)
  })

  it('偏移标签与宿主时区重算对照(非同源自证)', () => {
    const now = FIXED
    const off = -new Date(now).getTimezoneOffset()
    let expectLabel: string
    if (off === 0) {
      expectLabel = 'UTC'
    } else {
      const sign = off > 0 ? '+' : '-'
      const abs = Math.abs(off)
      const h = Math.floor(abs / 60)
      const m = abs % 60
      expectLabel = `UTC${sign}${h}${m > 0 ? `:${String(m).padStart(2, '0')}` : ''}`
    }
    const env = formatInboundEnvelope({ channelKind: 'im-telegram', receivedAt: now })
    expect(env.endsWith(expectLabel + ']')).toBe(true)
  })

  it('发送者缺位: 省略发送者 token, 不产生双空格', () => {
    const env = formatInboundEnvelope({ channelKind: 'im-telegram', receivedAt: FIXED })
    expect(env).toMatch(/^\[Telegram 周六 /)
    expect(env).not.toContain('  ')
  })
})

describe('乙 发送者净化与通道显示名', () => {
  it('方括号剥离: 信封定界形态不可被发送者伪造', () => {
    expect(sanitizeEnvelopeToken('[Fake] evil]trust')).toBe('Fake eviltrust')
  })

  it('控制字符与换行剥离: 信封恒单行', () => {
    expect(sanitizeEnvelopeToken('a\u0000b\u001fc')).toBe('abc')
    expect(sanitizeEnvelopeToken('user\n555\r\tx')).toBe('user 555 x')
  })

  it('超长截断 32 字符', () => {
    const out = sanitizeEnvelopeToken('x'.repeat(100))
    expect(out.length).toBe(32)
  })

  it('缺位/非字符串安全: 空串不抛', () => {
    expect(sanitizeEnvelopeToken(undefined as unknown as string)).toBe('')
    expect(sanitizeEnvelopeToken(null as unknown as string)).toBe('')
  })

  it('通道显示名: 映射表优先, 未知 kind 净化透传', () => {
    expect(displayChannelName('im-telegram')).toBe('Telegram')
    expect(displayChannelName('im-whatsapp')).toBe('WhatsApp')
    expect(displayChannelName('im-wechat-work')).toBe('WeCom')
    expect(displayChannelName('im-future')).toBe('im-future')
    expect(displayChannelName('im-[x]')).toBe('im-x')
  })
})

describe('丙 非法 receivedAt 回落(锚点恒合法)', () => {
  it('NaN/越界/缺位 → 当前时刻(信封仍含今日)', () => {
    const t0 = new Date()
    const today = `${t0.getFullYear()}-${String(t0.getMonth() + 1).padStart(2, '0')}-${String(t0.getDate()).padStart(2, '0')}`
    for (const bad of [NaN, 1e20, undefined]) {
      const env = formatInboundEnvelope({ channelKind: 'im-qq', receivedAt: bad })
      expect(env, `bad=${String(bad)}`).toContain(today)
    }
  })
})

describe('丁 ChannelRouter 到达时刻单点收口', () => {
  it('缺位 receivedAt → 路由盖印当前时刻并进入站事件', async () => {
    const router = ChannelRouter.getInstance()
    const { channel, fire } = capturingChannel('im-telegram')
    router.register(channel, meta('im-telegram', 'im-telegram'))
    const events: Array<{ message: ChannelMessage }> = []
    EventBus.getInstance().subscribe('im:channel:incoming', (p) => events.push(p as any))
    const t0 = Date.now()
    await fire({ to: 'chat-1', from: 'user-1', text: 'hi' })
    expect(events.length).toBe(1)
    expect(events[0].message.receivedAt).toBeTypeOf('number')
    expect(Math.abs((events[0].message.receivedAt as number) - t0)).toBeLessThan(5000)
  })

  it('已带合法 receivedAt(未来 provider 原生时间)→ 保留原值不覆盖', async () => {
    const router = ChannelRouter.getInstance()
    const { channel, fire } = capturingChannel('im-telegram')
    router.register(channel, meta('im-telegram', 'im-telegram'))
    const events: Array<{ message: ChannelMessage }> = []
    EventBus.getInstance().subscribe('im:channel:incoming', (p) => events.push(p as any))
    await fire({ to: 'chat-1', from: 'user-1', text: 'hi', receivedAt: 1700000000000 })
    expect(events[0].message.receivedAt).toBe(1700000000000)
  })

  it('非法 receivedAt(NaN/越界)→ 重盖当前时刻(信封锚点恒合法)', async () => {
    const router = ChannelRouter.getInstance()
    const { channel, fire } = capturingChannel('im-telegram')
    router.register(channel, meta('im-telegram', 'im-telegram'))
    const events: Array<{ message: ChannelMessage }> = []
    EventBus.getInstance().subscribe('im:channel:incoming', (p) => events.push(p as any))
    const t0 = Date.now()
    await fire({ to: 'chat-1', from: 'user-1', text: 'hi', receivedAt: NaN })
    expect(Math.abs((events[0].message.receivedAt as number) - t0)).toBeLessThan(5000)
  })
})

describe('戊 InboundBridge 信封接线', () => {
  it('放行消息 → ReplyContext 携带完整信封(通道/发送者/日期)', async () => {
    const router = ChannelRouter.getInstance()
    router.register(
      { id: 'im-telegram', send: async () => {}, onMessage: () => ({ dispose: () => {} }), healthCheck: async () => ({ healthy: true }) },
      meta('im-telegram', 'im-telegram'),
    )
    const generator = vi.fn(async () => '收到')
    const bridge = InboundBridge.getInstance({ replyGenerator: generator })
    await bridge.handle({
      channelId: 'im-telegram',
      channelKind: 'im-telegram',
      message: { to: 'chat-777', from: 'user-555', text: '今天几号?', receivedAt: FIXED },
      allowed: true,
      sanitized: true,
      cleanContent: '今天几号?',
    })
    expect(generator).toHaveBeenCalledOnce()
    const ctx = generator.mock.calls[0][0]
    expect(ctx.envelope).toBeTruthy()
    expect(ctx.envelope).toContain('Telegram')
    expect(ctx.envelope).toContain('user-555')
    expect(ctx.envelope).toContain('2026-12-12')
    expect(ctx.envelope).toContain('06:20:31')
  })

  it('message.receivedAt 缺位 → 信封仍成形(回落当前时刻, 不阻塞回复)', async () => {
    const router = ChannelRouter.getInstance()
    router.register(
      { id: 'im-telegram', send: async () => {}, onMessage: () => ({ dispose: () => {} }), healthCheck: async () => ({ healthy: true }) },
      meta('im-telegram', 'im-telegram'),
    )
    const generator = vi.fn(async () => '收到')
    const bridge = InboundBridge.getInstance({ replyGenerator: generator })
    await bridge.handle({
      channelId: 'im-telegram',
      channelKind: 'im-telegram',
      message: { to: 'chat-777', from: 'user-555', text: '你好' },
      allowed: true,
      sanitized: true,
      cleanContent: '你好',
    })
    expect(generator).toHaveBeenCalledOnce()
    const ctx = generator.mock.calls[0][0]
    expect(ctx.envelope).toMatch(/^\[Telegram user-555 周[日一二三四五六] \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} UTC([+-]\d{1,2}(:\d{2})?)?\]$/)
  })
})

describe('己 Provider 时间戳归一: normalizeProviderTimestamp(openclaw normalizeTimestamp 等价)', () => {
  it('Date → getTime; 秒级数字 ×1000; 毫秒级数字原样', () => {
    const d = new Date(2026, 11, 12, 6, 20, 31)
    expect(normalizeProviderTimestamp(d)).toBe(d.getTime())
    expect(normalizeProviderTimestamp(1733999999)).toBe(1733999999000)
    expect(normalizeProviderTimestamp(1733999999000)).toBe(1733999999000)
  })

  it('1e12 边界: 小于视为秒, 不小于视为毫秒', () => {
    expect(normalizeProviderTimestamp(999999999999)).toBe(999999999999000)
    expect(normalizeProviderTimestamp(1000000000000)).toBe(1000000000000)
  })

  it('数字字符串: 含小数点或不足 13 位视为秒(Slack ts 形态), 13 位以上视为毫秒', () => {
    expect(normalizeProviderTimestamp('1733999999.000200')).toBe(1733999999000)
    expect(normalizeProviderTimestamp('1700000000000')).toBe(1700000000000)
  })

  it('非数字字符串走 Date.parse(ISO 形态)', () => {
    expect(normalizeProviderTimestamp('2026-01-01T00:00:01.000Z')).toBe(Date.parse('2026-01-01T00:00:01.000Z'))
  })

  it('垃圾/缺位/越界 → undefined(路由收口盖印兜底)', () => {
    for (const bad of [undefined, null, '', '   ', 'not-a-date', {}, [], NaN, Infinity, true, 1e16, -1e16]) {
      expect(normalizeProviderTimestamp(bad), `bad=${String(bad)}`).toBeUndefined()
    }
  })
})

describe('庚 Snowflake 推导: deriveSnowflakeTimestamp(Discord 官方规范 + openclaw team-reports 等价)', () => {
  it('官方文档示例值: 175928847299117063 → 1462015105796(2016-04-30T11:18:25.796Z)', () => {
    expect(deriveSnowflakeTimestamp('175928847299117063')).toBe(1462015105796)
  })

  it('位结构自洽: 高 41 位 >> 22 + Discord Epoch = 示例值(官方位布局)', () => {
    expect((BigInt('175928847299117063') >> 22n) + 1420070400000n).toBe(1462015105796n)
  })

  it('构造一致性: 由已知毫秒构造 id(低位为 0) → 推导还原同一毫秒', () => {
    const ms = 1765000000000
    const id = ((BigInt(ms) - 1420070400000n) << 22n).toString()
    expect(deriveSnowflakeTimestamp(id)).toBe(ms)
  })

  it('非纯数字/非字符串族 → undefined(字符串纪律; 数字类型有精度丢失风险)', () => {
    const bad = [undefined, null, '', '   ', 'abc', '12a456', '-123', '1.5', ' 175928847299117063x ', {}, [], true, false, Number('175928847299117063')]
    for (const b of bad) {
      expect(deriveSnowflakeTimestamp(b), `bad=${String(b)}`).toBeUndefined()
    }
  })

  it('推导结果越界 → undefined(±8.64e15 界与 normalizeProviderTimestamp 同界)', () => {
    expect(deriveSnowflakeTimestamp('9'.repeat(25))).toBeUndefined()
  })
})

describe('辛 Provider 上报发送者 UTC 偏移(inc-238, readSenderArrival 发送者时区上报等价)', () => {
  it('RFC3339 尾部偏移: +08:00 → 480; Z/z → 0; -05:30 → -330; ±HHMM 紧凑形态; ±14h 界内', () => {
    expect(extractProviderUtcOffsetMinutes('2023-11-06T13:37:18+08:00')).toBe(480)
    expect(extractProviderUtcOffsetMinutes('2023-11-06T05:37:18Z')).toBe(0)
    expect(extractProviderUtcOffsetMinutes('2023-11-06T05:37:18z')).toBe(0)
    expect(extractProviderUtcOffsetMinutes('2023-11-06T08:37:18-05:30')).toBe(-330)
    expect(extractProviderUtcOffsetMinutes('2023-11-06T08:37:18+0530')).toBe(330)
    expect(extractProviderUtcOffsetMinutes('2023-11-06T13:37:18+14:00')).toBe(840)
  })

  it('越界(>±14h)/无偏移尾部/非字符串 → undefined(信封回落宿主时区)', () => {
    expect(extractProviderUtcOffsetMinutes('2023-11-06T13:37:18+15:00')).toBeUndefined()
    expect(extractProviderUtcOffsetMinutes('2023-11-06T13:37:18')).toBeUndefined()
    expect(extractProviderUtcOffsetMinutes('2023-11-06')).toBeUndefined()
    const bad = [undefined, null, '', '   ', 'abc', {}, [], true, 480, Number('480')]
    for (const b of bad) {
      expect(extractProviderUtcOffsetMinutes(b), `bad=${String(b)}`).toBeUndefined()
    }
  })

  it('信封发送者时区渲染: 同一时刻按发送者偏移换算墙钟 + ·发送者时区 声明(宿主无关确定性)', () => {
    const epoch = Date.parse('2023-11-06T13:37:18+08:00')
    expect(formatInboundEnvelope({ channelKind: 'im-qq', sender: 'user-1', receivedAt: epoch, senderUtcOffsetMinutes: 480 }))
      .toBe('[QQ user-1 周一 2023-11-06 13:37:18 UTC+8·发送者时区]')
    expect(formatInboundEnvelope({ channelKind: 'im-qq', sender: 'user-1', receivedAt: epoch, senderUtcOffsetMinutes: -300 }))
      .toBe('[QQ user-1 周一 2023-11-06 00:37:18 UTC-5·发送者时区]')
    expect(formatInboundEnvelope({ channelKind: 'im-qq', sender: 'user-1', receivedAt: epoch, senderUtcOffsetMinutes: 0 }))
      .toBe('[QQ user-1 周一 2023-11-06 05:37:18 UTC·发送者时区]')
  })

  it('偏移缺位/非法/越界 → 宿主时区渲染不变(既有形态, 无声明后缀)', () => {
    const epoch = Date.parse('2023-11-06T13:37:18+08:00')
    const base = formatInboundEnvelope({ channelKind: 'im-qq', sender: 'user-1', receivedAt: epoch })
    expect(base).not.toContain('发送者时区')
    expect(formatInboundEnvelope({ channelKind: 'im-qq', sender: 'user-1', receivedAt: epoch, senderUtcOffsetMinutes: 999 })).toBe(base)
    expect(formatInboundEnvelope({ channelKind: 'im-qq', sender: 'user-1', receivedAt: epoch, senderUtcOffsetMinutes: 1.5 })).toBe(base)
    expect(formatInboundEnvelope({ channelKind: 'im-qq', sender: 'user-1', receivedAt: epoch, senderUtcOffsetMinutes: NaN })).toBe(base)
  })

  it('InboundBridge 接线: message 携带 senderUtcOffsetMinutes → 信封含发送者时区声明', async () => {
    const router = ChannelRouter.getInstance()
    router.register(
      { id: 'im-qq', send: async () => {}, onMessage: () => ({ dispose: () => {} }), healthCheck: async () => ({ healthy: true }) },
      meta('im-qq', 'im-qq'),
    )
    const generator = vi.fn(async () => '收到')
    const bridge = InboundBridge.getInstance({ replyGenerator: generator })
    await bridge.handle({
      channelId: 'im-qq',
      channelKind: 'im-qq',
      message: { to: 'group:g1', from: 'user-9', text: '现在几点了?', receivedAt: Date.parse('2023-11-06T13:37:18+08:00'), senderUtcOffsetMinutes: 480 },
      allowed: true,
      sanitized: true,
      cleanContent: '现在几点了?',
    })
    expect(generator).toHaveBeenCalledOnce()
    const ctx = generator.mock.calls[0][0]
    expect(ctx.envelope).toBe('[QQ user-9 周一 2023-11-06 13:37:18 UTC+8·发送者时区]')
  })
})
