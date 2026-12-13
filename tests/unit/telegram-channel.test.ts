/**
 * IM 真连通 · TelegramChannel 出站真往返测试
 *
 * 用本机 node:http server 充当 Bot API，验证：
 *  - 请求真的发出（不是 stub），且打到 config.apiBaseUrl（官方默认可覆盖）
 *  - sendMessage / getMe 的请求体与响应 envelope 校验
 *  - HTTP 200 但 ok:false / HTTP 5xx 都判失败
 *  - 带超时的 signal 能中断挂起请求
 *
 * 无需公网 / 域名 / 证书，符合本机环境约束。
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { IMConfigStore } from '../../electron/channel/IMConfigStore'
import {
  TelegramChannel,
  callTelegramApi,
  telegramMethodUrl,
  resolveTelegramApiBase,
  TELEGRAM_DEFAULT_API_BASE,
  TELEGRAM_REACTION_LEDGER_LIMIT,
} from '../../electron/channel/TelegramChannel'
import { TELEGRAM_TEXT_CHUNK_LIMIT, isChunkSendError } from '../../electron/channel/MessageChunker'
import { EventBus } from '../../electron/runtime/bridge/EventBus'

interface Seen {
  method: string
  url: string
  body: Record<string, unknown>
}
type Responder = (path: string, body: Record<string, unknown>) => { status?: number; payload: unknown }

let server: Server
let baseUrl = ''
let seen: Seen[] = []
let responder: Responder

const defaultResponder: Responder = (path) => {
  if (path.includes('/getMe')) return { payload: { ok: true, result: { username: 'nw_bot' } } }
  if (path.includes('/sendMessage')) return { payload: { ok: true, result: { message_id: 42 } } }
  return { payload: { ok: true, result: {} } }
}

beforeAll(async () => {
  server = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (c) => chunks.push(Buffer.from(c)))
    req.on('end', () => {
      let body: Record<string, unknown> = {}
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf-8') || '{}')
      } catch {
        body = {}
      }
      seen.push({ method: req.method || '', url: req.url || '', body })
      const out = responder(req.url || '', body)
      res.writeHead(out.status ?? 200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(out.payload))
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const addr = server.address() as AddressInfo
  baseUrl = `http://127.0.0.1:${addr.port}`
})

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()))
})

beforeEach(() => {
  seen = []
  responder = defaultResponder
  EventBus.getInstance().clear()
  IMConfigStore.getInstance().set('im-telegram', {
    botToken: '123456:ABC-DEF',
    apiBaseUrl: baseUrl,
    enabled: true,
  })
})

describe('TG-1: apiBaseUrl 解析与 URL 构造', () => {
  it('未配置 apiBaseUrl → 官方默认', () => {
    expect(resolveTelegramApiBase(undefined)).toBe(TELEGRAM_DEFAULT_API_BASE)
    expect(resolveTelegramApiBase({ channelKind: 'im-telegram', enabled: true, updatedAt: 0 })).toBe(
      TELEGRAM_DEFAULT_API_BASE,
    )
  })

  it('配置 apiBaseUrl → 去尾斜杠后可覆盖', () => {
    expect(resolveTelegramApiBase({
      channelKind: 'im-telegram', enabled: true, updatedAt: 0, apiBaseUrl: 'http://127.0.0.1:9999/',
    })).toBe('http://127.0.0.1:9999')
  })

  it('botToken 中的冒号不被 encodeURIComponent 破坏', () => {
    expect(telegramMethodUrl('https://api.telegram.org', '123456:ABC-DEF', 'sendMessage')).toBe(
      'https://api.telegram.org/bot123456:ABC-DEF/sendMessage',
    )
  })
})

describe('TG-2: send / healthCheck 真 HTTP 往返', () => {
  it('send 真发出 POST 到 apiBaseUrl，chat_id/text 正确', async () => {
    const channel = new TelegramChannel('tg-test')
    await channel.send({ to: 'chat-777', text: '你好 New World', from: 'user-1' })

    expect(seen).toHaveLength(1)
    expect(seen[0].method).toBe('POST')
    expect(seen[0].url).toContain('/bot123456:ABC-DEF/sendMessage')
    expect(seen[0].body).toMatchObject({ chat_id: 'chat-777', text: '你好 New World' })
    expect(channel.getApiBase()).toBe(baseUrl)
  })

  it('healthCheck 真打 getMe，返回 healthy + latencyMs', async () => {
    const channel = new TelegramChannel('tg-test')
    const health = await channel.healthCheck()
    expect(health.healthy).toBe(true)
    expect(typeof health.latencyMs).toBe('number')
    expect(seen[0].url).toContain('/getMe')
  })

  it('send 成功发布 im:channel:send:ok', async () => {
    const spy = vi.fn()
    EventBus.getInstance().subscribe('im:channel:send:ok', spy)
    await new TelegramChannel('tg-test').send({ to: 'chat-1', text: 'ping' })
    await Promise.resolve()
    expect(spy).toHaveBeenCalled()
  })

  it('HTTP 200 但 envelope ok:false → 判失败（不误报成功）', async () => {
    responder = () => ({ payload: { ok: false, error_code: 400, description: 'Bad Request: chat not found' } })
    await expect(new TelegramChannel('tg-test').send({ to: 'bad', text: 'x' })).rejects.toThrow(
      /API 400|chat not found/,
    )
  })

  it('HTTP 5xx → 判失败并带状态码', async () => {
    responder = () => ({ status: 502, payload: 'Bad Gateway' })
    await expect(new TelegramChannel('tg-test').send({ to: 'c', text: 'x' })).rejects.toThrow(/HTTP 502/)
  })

  it('healthCheck 在 HTTP 5xx 时返回 unhealthy（不抛）', async () => {
    responder = () => ({ status: 500, payload: 'oops' })
    const health = await new TelegramChannel('tg-test').healthCheck()
    expect(health.healthy).toBe(false)
    expect(health.error).toContain('HTTP 500')
  })

  it('未配置 botToken → send 抛错、healthCheck unhealthy', async () => {
    IMConfigStore.getInstance().set('im-telegram', { enabled: true, botToken: '' })
    const channel = new TelegramChannel('tg-test')
    await expect(channel.send({ to: 'c', text: 'x' })).rejects.toThrow(/缺少 botToken/)
    expect((await channel.healthCheck()).healthy).toBe(false)
    expect(seen).toHaveLength(0)
  })
})

describe('TG-3: 共享请求管线的超时与取消', () => {
  it('timeoutMs 到期会中断挂起请求', async () => {
    const slowFetch = ((_url: string, init: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        const t = setTimeout(() => reject(new Error('unexpected resolve')), 5000)
        init.signal?.addEventListener('abort', () => {
          clearTimeout(t)
          reject(new Error('aborted by timeout'))
        })
      })) as unknown as typeof fetch

    await expect(
      callTelegramApi(baseUrl, '123456:ABC-DEF', 'getMe', { fetchImpl: slowFetch, timeoutMs: 80 }),
    ).rejects.toThrow()
  })

  it('外部 AbortSignal 可取消请求', async () => {
    const ctrl = new AbortController()
    const cancellableFetch = ((_url: string, init: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        const t = setTimeout(() => reject(new Error('unexpected resolve')), 5000)
        const onAbort = () => { clearTimeout(t); reject(new Error('cancelled')) }
        init.signal?.addEventListener('abort', onAbort, { once: true })
      })) as unknown as typeof fetch

    const p = callTelegramApi(baseUrl, '123456:ABC-DEF', 'getMe', {
      fetchImpl: cancellableFetch,
      signal: ctrl.signal,
      timeoutMs: 5000,
    })
    ctrl.abort()
    await expect(p).rejects.toThrow()
  })
})

describe('TG-4: inc-234 长度限制分块发送', () => {
  it('超 4000 码点文本 → 多次 sendMessage，每块达限内且顺序保真', async () => {
    const line = 'x'.repeat(100)
    const text = Array.from({ length: 60 }, () => line).join('\n')
    await new TelegramChannel('tg-test').send({ to: 'chat-1', text })
    const sends = seen.filter((s) => s.url.includes('/sendMessage'))
    expect(sends.length).toBeGreaterThan(1)
    for (const s of sends) {
      expect(Array.from(s.body.text as string).length).toBeLessThanOrEqual(TELEGRAM_TEXT_CHUNK_LIMIT)
    }
    expect(sends.map((s) => s.body.text as string).join('\n')).toBe(text)
  })

  it('空文本不产生请求（旧行为直发空文本会被平台拒绝）', async () => {
    await new TelegramChannel('tg-test').send({ to: 'chat-1', text: '' })
    expect(seen.filter((s) => s.url.includes('/sendMessage'))).toHaveLength(0)
  })
})

describe('TG-5: inc-255 引用回复参数', () => {
  it('replyToMessageId 合法 → 携带 reply_to_message_id + allow_sending_without_reply', async () => {
    const channel = new TelegramChannel('tg-test')
    await channel.send({ to: 'chat-777', text: 'hi', from: 'user-1', replyToMessageId: '123' })
    expect(seen).toHaveLength(1)
    expect(seen[0].body).toMatchObject({
      chat_id: 'chat-777',
      text: 'hi',
      reply_to_message_id: 123,
      allow_sending_without_reply: true,
    })
  })

  it('replyToMessageId 非法 → 诚实丢弃(正常发送不带参照)', async () => {
    const channel = new TelegramChannel('tg-test')
    await channel.send({ to: 'chat-777', text: 'hi', from: 'user-1', replyToMessageId: 'abc' })
    expect(seen).toHaveLength(1)
    expect(seen[0].body).not.toHaveProperty('reply_to_message_id')
    expect(seen[0].body).not.toHaveProperty('allow_sending_without_reply')
  })

  it('多块文本 → 仅首块携带引用参照(first-chunk-only)', async () => {
    const channel = new TelegramChannel('tg-test')
    await channel.send({
      to: 'chat-777',
      text: 'x'.repeat(TELEGRAM_TEXT_CHUNK_LIMIT + 1),
      from: 'user-1',
      replyToMessageId: '456',
    })
    expect(seen).toHaveLength(2)
    expect(seen[0].body).toMatchObject({ reply_to_message_id: 456, allow_sending_without_reply: true })
    expect(seen[1].body).not.toHaveProperty('reply_to_message_id')
  })
})

describe('TG-6: inc-279 原生引用面(reply_parameters + 引用拒绝回落)', () => {
  it('引用文本存在 → reply_parameters 携带(message_id + quote + allow_sending_without_reply)', async () => {
    await new TelegramChannel('tg-test').send({
      to: 'chat-777', text: 'hi', from: 'user-1', replyToMessageId: '123', replyQuoteText: '被引用的消息',
    })
    expect(seen).toHaveLength(1)
    expect(seen[0].body).toMatchObject({
      chat_id: 'chat-777',
      text: 'hi',
      reply_parameters: { message_id: 123, quote: '被引用的消息', allow_sending_without_reply: true },
    })
    expect(seen[0].body).not.toHaveProperty('reply_to_message_id')
  })

  it('replyToMessageId 非法 → 引用与参照一并诚实丢弃', async () => {
    await new TelegramChannel('tg-test').send({ to: 'chat-777', text: 'hi', replyToMessageId: 'abc', replyQuoteText: 'q' })
    expect(seen[0].body).not.toHaveProperty('reply_parameters')
    expect(seen[0].body).not.toHaveProperty('reply_to_message_id')
  })

  it('引用被拒(quote not found) → 回落 legacy 参照重试, 发送成功', async () => {
    let calls = 0
    responder = (path) => {
      if (path.includes('/sendMessage')) {
        calls++
        if (calls === 1) return { payload: { ok: false, error_code: 400, description: 'Bad Request: quote not found' } }
      }
      return defaultResponder(path)
    }
    await new TelegramChannel('tg-test').send({
      to: 'chat-777', text: 'hi', replyToMessageId: '123', replyQuoteText: '被引用的消息',
    })
    const sends = seen.filter((s) => s.url.includes('/sendMessage'))
    expect(sends).toHaveLength(2)
    expect(sends[0].body).toMatchObject({ reply_parameters: { message_id: 123, quote: '被引用的消息' } })
    expect(sends[1].body).toMatchObject({ reply_to_message_id: 123, allow_sending_without_reply: true })
    expect(sends[1].body).not.toHaveProperty('reply_parameters')
  })

  it('引用路径非引用错误 → 原样抛出不重试', async () => {
    responder = () => ({ payload: { ok: false, error_code: 400, description: 'Bad Request: chat not found' } })
    await expect(
      new TelegramChannel('tg-test').send({ to: 'chat-777', text: 'hi', replyToMessageId: '123', replyQuoteText: 'q' }),
    ).rejects.toThrow(/chat not found/)
    expect(seen.filter((s) => s.url.includes('/sendMessage'))).toHaveLength(1)
  })

  it('多块文本 + 引用 → 仅首块携带 reply_parameters(first-chunk-only)', async () => {
    await new TelegramChannel('tg-test').send({
      to: 'chat-777',
      text: 'x'.repeat(TELEGRAM_TEXT_CHUNK_LIMIT + 1),
      replyToMessageId: '456',
      replyQuoteText: 'q',
    })
    expect(seen).toHaveLength(2)
    expect(seen[0].body).toHaveProperty('reply_parameters')
    expect(seen[1].body).not.toHaveProperty('reply_parameters')
    expect(seen[1].body).not.toHaveProperty('reply_to_message_id')
  })

  it('replyQuotePosition 有限数 → quote_position trunc 携带', async () => {
    await new TelegramChannel('tg-test').send({
      to: 'chat-777', text: 'hi', replyToMessageId: '123', replyQuoteText: 'q', replyQuotePosition: 7.9,
    })
    expect((seen[0].body.reply_parameters as { quote_position?: number }).quote_position).toBe(7)
  })
})

describe('inc-288: 平台回执全集面(send 回报逐块平台消息 id)', () => {
  it('成功发送 → 回报逐块 message_id 全集(单块, openclaw platformMessageIds 等价)', async () => {
    responder = () => ({ payload: { ok: true, result: { message_id: 4242 } } })
    const receipt = await new TelegramChannel('tg-test').send({ to: 'chat-777', text: 'hi' })
    expect(receipt).toEqual({ platformMessageIds: ['4242'] })
  })

  it('多块文本 → 回报全部块 message_id(全集面, 主 id = platformMessageIds[0] 归一后首个)', async () => {
    let n = 0
    responder = () => ({ payload: { ok: true, result: { message_id: 100 + (++n) } } })
    const receipt = await new TelegramChannel('tg-test').send({ to: 'chat-777', text: 'x'.repeat(TELEGRAM_TEXT_CHUNK_LIMIT + 1) })
    expect(seen.filter((s) => s.url.includes('/sendMessage'))).toHaveLength(2)
    expect(receipt).toEqual({ platformMessageIds: ['101', '102'] })
  })

  it('原生引用回落路径 → 同样回报 message_id 全集(回执面与回复路径独立)', async () => {
    let calls = 0
    responder = (path) => {
      if (path.includes('/sendMessage')) {
        calls++
        if (calls === 1) return { payload: { ok: false, error_code: 400, description: 'Bad Request: quote not found' } }
      }
      return defaultResponder(path)
    }
    const receipt = await new TelegramChannel('tg-test').send({ to: 'chat-777', text: 'hi', replyToMessageId: '123', replyQuoteText: '被引用的消息' })
    expect(seen.filter((s) => s.url.includes('/sendMessage'))).toHaveLength(2)
    expect(receipt).toEqual({ platformMessageIds: ['42'] }) // defaultResponder sendMessage result.message_id = 42
  })
})

describe('inc-291: 部分失败证据 sentChunkIds(已投递块 id 全集)', () => {
  it('多块文本首块成功后块失败 → ChunkSendError 携带首块平台 id', async () => {
    let calls = 0
    responder = (path) => {
      if (path.includes('/sendMessage')) {
        calls++
        if (calls === 1) return { payload: { ok: true, result: { message_id: 111 } } }
        return { payload: { ok: false, error_code: 500, description: 'Internal Server Error' } }
      }
      return defaultResponder(path)
    }
    const err = await new TelegramChannel('tg-test').send({ to: 'chat-777', text: 'x'.repeat(TELEGRAM_TEXT_CHUNK_LIMIT + 1) }).catch((e: unknown) => e)
    expect(isChunkSendError(err)).toBe(true)
    if (isChunkSendError(err)) {
      expect(err.sentChunks).toBe(1)
      expect(err.totalChunks).toBe(2)
      expect(err.sentChunkIds).toEqual(['111'])
    }
    expect(seen.filter((s) => s.url.includes('/sendMessage'))).toHaveLength(2)
  })
})

describe('inc-292: 逐块断点续投 resumeAfterChunks(Telegram)', () => {
  it('跳过前 2 块只发剩余块, 回执仅含本次发送块 id', async () => {
    const receipt = await new TelegramChannel('tg-test').send({ to: 'chat-777', text: 'x'.repeat(TELEGRAM_TEXT_CHUNK_LIMIT * 2 + 10), resumeAfterChunks: 2 })
    const sends = seen.filter((s) => s.url.includes('/sendMessage'))
    expect(sends).toHaveLength(1)
    expect(receipt).toEqual({ platformMessageIds: ['42'] })
  })

  it('非法 resumeAfterChunks → 归一 0 全量发送', async () => {
    const receipt = await new TelegramChannel('tg-test').send({ to: 'chat-777', text: 'x'.repeat(TELEGRAM_TEXT_CHUNK_LIMIT + 1), resumeAfterChunks: -5 })
    const sends = seen.filter((s) => s.url.includes('/sendMessage'))
    expect(sends).toHaveLength(2)
    expect(receipt).toEqual({ platformMessageIds: ['42', '42'] })
  })
})

describe('inc-295: allowedReactions 会话允许反应预取(Telegram getChat 真往返)', () => {
  it('getChat 回报 available_reactions → 归一后允许集(表外丢弃/变体选择符归一/去重)', async () => {
    responder = (path) => {
      if (path.includes('/getChat')) {
        return { payload: { ok: true, result: { id: 777, type: 'private', available_reactions: [{ type: 'emoji', emoji: '👍\uFE0F' }, { type: 'emoji', emoji: '🎉' }, { type: 'emoji', emoji: '🚀' }] } } }
      }
      return defaultResponder(path)
    }
    const allowed = await new TelegramChannel('tg-test').allowedReactions('777')
    expect(allowed).toEqual(['👍', '🎉'])
  })

  it('getChat 回报 custom_emoji → custom:<id> 标记(inc-296 消费面, 去重保序)', async () => {
    responder = (path) => {
      if (path.includes('/getChat')) {
        return { payload: { ok: true, result: { id: 777, type: 'private', available_reactions: [{ type: 'custom_emoji', custom_emoji_id: '5368324173794760822' }, { type: 'custom_emoji', custom_emoji_id: '5368324173794760822' }, { type: 'emoji', emoji: '👍' }] } } }
      }
      return defaultResponder(path)
    }
    const allowed = await new TelegramChannel('tg-test').allowedReactions('777')
    expect(allowed).toEqual(['custom:5368324173794760822', '👍'])
  })

  it('平台未回报 available_reactions → undefined(未知不编造)', async () => {
    responder = (path) => {
      if (path.includes('/getChat')) return { payload: { ok: true, result: { id: 777, type: 'private' } } }
      return defaultResponder(path)
    }
    const allowed = await new TelegramChannel('tg-test').allowedReactions('777')
    expect(allowed).toBeUndefined()
  })

  it('getChat 失败 → 平台事实错误抛出(调用方诚实透传)', async () => {
    responder = (path) => {
      if (path.includes('/getChat')) return { payload: { ok: false, error_code: 400, description: 'Bad Request: chat not found' } }
      return defaultResponder(path)
    }
    await expect(new TelegramChannel('tg-test').allowedReactions('999')).rejects.toThrow(/chat not found/)
  })
})
describe('inc-297: allowedReactions 进程内缓存与消息上下文快照(真往返)', () => {
  const chatWithReactions: Responder = (p) => {
    if (p.includes('/getChat')) {
      return { payload: { ok: true, result: { id: 777, type: 'private', available_reactions: [{ type: 'emoji', emoji: '👍' }, { type: 'custom_emoji', custom_emoji_id: '5368324173794760822' }] } } }
    }
    return defaultResponder(p)
  }

  it('同一会话重复预取 → getChat 仅一次(缓存命中, 不反复打平台)', async () => {
    responder = chatWithReactions
    const ch = new TelegramChannel('tg-test')
    const first = await ch.allowedReactions('777')
    const second = await ch.allowedReactions('777')
    expect(first).toEqual(['👍', 'custom:5368324173794760822'])
    expect(second).toEqual(first)
    expect(seen.filter((s) => s.url.includes('/getChat'))).toHaveLength(1)
  })

  it('平台未回报 available_reactions → 未知同样缓存(TTL 内无谓重试无意义)', async () => {
    responder = (p) => {
      if (p.includes('/getChat')) return { payload: { ok: true, result: { id: 777, type: 'private' } } }
      return defaultResponder(p)
    }
    const ch = new TelegramChannel('tg-test')
    expect(await ch.allowedReactions('777')).toBeUndefined()
    expect(await ch.allowedReactions('777')).toBeUndefined()
    expect(seen.filter((s) => s.url.includes('/getChat'))).toHaveLength(1)
  })

  it('getChat 失败 → 不缓存(平台事实如实透传, 下次调用重试)', async () => {
    responder = (p) => {
      if (p.includes('/getChat')) return { payload: { ok: false, error_code: 400, description: 'Bad Request: chat not found' } }
      return defaultResponder(p)
    }
    const ch = new TelegramChannel('tg-test')
    await expect(ch.allowedReactions('999')).rejects.toThrow(/chat not found/)
    await expect(ch.allowedReactions('999')).rejects.toThrow(/chat not found/)
    expect(seen.filter((s) => s.url.includes('/getChat'))).toHaveLength(2)
  })

  it('消息上下文快照种子 → 预取直返免 getChat(openclaw 消息上下文优先路径等价)', async () => {
    responder = (p) => {
      if (p.includes('/getChat')) return { payload: { ok: false, error_code: 400, description: 'should not be called' } }
      return defaultResponder(p)
    }
    const ch = new TelegramChannel('tg-test')
    ch.seedAllowedReactionsFromChat('777', { available_reactions: [{ type: 'emoji', emoji: '👍️' }, { type: 'custom_emoji', custom_emoji_id: '5368324173794760822' }] })
    const allowed = await ch.allowedReactions('777')
    expect(allowed).toEqual(['👍', 'custom:5368324173794760822'])
    expect(seen.filter((s) => s.url.includes('/getChat'))).toHaveLength(0)
  })

  it('快照种子平台未回报的 chat → 跳过(不编造), 预取回落 getChat', async () => {
    responder = (p) => {
      if (p.includes('/getChat')) {
        return { payload: { ok: true, result: { id: 777, type: 'private', available_reactions: [{ type: 'emoji', emoji: '👍' }] } } }
      }
      return defaultResponder(p)
    }
    const ch = new TelegramChannel('tg-test')
    ch.seedAllowedReactionsFromChat('777', { id: 777 }) // 无 available_reactions → 跳过
    const allowed = await ch.allowedReactions('777')
    expect(allowed).toEqual(['👍'])
    expect(seen.filter((s) => s.url.includes('/getChat'))).toHaveLength(1)
  })

  it('TTL 过期 → 重新拉取(陈旧度有界, 会话管理员配置变更可见)', async () => {
    responder = chatWithReactions
    const ch = new TelegramChannel('tg-test', { allowedReactionsCacheTtlMs: 40 })
    await ch.allowedReactions('777')
    await new Promise((r) => setTimeout(r, 60))
    await ch.allowedReactions('777')
    expect(seen.filter((s) => s.url.includes('/getChat'))).toHaveLength(2)
  })

  it('缓存上限逐出 → 被逐会话重新拉取(内存有界)', async () => {
    responder = chatWithReactions
    const ch = new TelegramChannel('tg-test', { allowedReactionsCacheLimit: 1 })
    await ch.allowedReactions('chat-a')
    await ch.allowedReactions('chat-b') // 上限 1 → chat-a 被逐出
    await ch.allowedReactions('chat-a') // 重新拉取
    expect(seen.filter((s) => s.url.includes('/getChat'))).toHaveLength(3)
  })
})

describe('inc-307: TelegramChannel 入站反应事件订阅面 + 有界留痕', () => {
  it('onInboundReaction 订阅 → __pushReactionEvent 派发 + 留痕; dispose 退订不影响他人', () => {
    const ch = new TelegramChannel('tg-rx')
    const seen1: unknown[] = []
    const seen2: unknown[] = []
    const d1 = ch.onInboundReaction((ev) => { seen1.push(ev) })
    ch.onInboundReaction((ev) => { seen2.push(ev) })
    ch.__pushReactionEvent({ chatRef: '-100', messageRef: '42', added: ['\u{1F44D}'], removed: [] })
    expect(seen1).toHaveLength(1)
    expect(seen2).toHaveLength(1)
    d1.dispose()
    ch.__pushReactionEvent({ chatRef: '-100', messageRef: '43', added: [], removed: ['\u{1F44D}'] })
    expect(seen1).toHaveLength(1)
    expect(seen2).toHaveLength(2)
    expect(ch.recentReactionEvents()).toHaveLength(2)
    expect(ch.recentReactionEvents()[1].messageRef).toBe('43')
  })

  it('留痕上限 FIFO 逐出最旧 + limit 取最近 N(非法 limit 回落全量)', () => {
    const ch = new TelegramChannel('tg-rx2')
    for (let i = 0; i < TELEGRAM_REACTION_LEDGER_LIMIT + 5; i++) {
      ch.__pushReactionEvent({ chatRef: 'c', messageRef: String(i), added: ['x'], removed: [] })
    }
    const all = ch.recentReactionEvents()
    expect(all).toHaveLength(TELEGRAM_REACTION_LEDGER_LIMIT)
    expect(all[0].messageRef).toBe('5')
    expect(all[all.length - 1].messageRef).toBe(String(TELEGRAM_REACTION_LEDGER_LIMIT + 4))
    expect(ch.recentReactionEvents(3)).toHaveLength(3)
    expect(ch.recentReactionEvents(3)[2].messageRef).toBe(String(TELEGRAM_REACTION_LEDGER_LIMIT + 4))
    expect(ch.recentReactionEvents(0)).toHaveLength(TELEGRAM_REACTION_LEDGER_LIMIT)
  })

  it('单订阅者抛错非致命 → 留痕与其他订阅者不受影响', () => {
    const ch = new TelegramChannel('tg-rx3')
    ch.onInboundReaction(() => { throw new Error('boom') })
    const seen: unknown[] = []
    ch.onInboundReaction((ev) => { seen.push(ev) })
    ch.__pushReactionEvent({ chatRef: 'c', messageRef: '1', added: [], removed: [] })
    expect(seen).toHaveLength(1)
    expect(ch.recentReactionEvents()).toHaveLength(1)
  })
})
