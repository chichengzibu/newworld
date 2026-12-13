/**
 * New World - tests/unit/message-chunker.test.ts (inc-234)
 *
 * MessageChunker 通道长度限制分块纪律单测。
 * 覆盖：限内不切 / 恰达上限 / 行优先分块保序 / 单行超限按码点拆分 /
 * 围栏闭合-重开平衡 / CRLF 归一化 / 裸 CR 归一 / 空文本 / 参数校验 /
 * 软行数上限 / emoji 代理对不劈开 / 通道上限常量与调研证据一致。
 */
import { describe, it, expect } from 'vitest'
import {
  chunkForChannelLimit,
  TELEGRAM_TEXT_CHUNK_LIMIT,
  DISCORD_TEXT_CHUNK_LIMIT,
  DISCORD_SOFT_MAX_LINES,
  SLACK_TEXT_CHUNK_LIMIT,
  WHATSAPP_TEXT_CHUNK_LIMIT,
  WECHAT_WORK_TEXT_CHUNK_LIMIT_BYTES,
  WECHAT_MP_TEXT_CHUNK_LIMIT_BYTES,
  sendChunksSequentially,
  isChunkSendError,
  normalizeResumeAfterChunks,
} from '../../electron/channel/MessageChunker'

const FENCE_RE = /^( {0,3})(`{3,}|~{3,})(.*)$/

/** 所有块的通用断言：码点数不超限、不含裸 CR。 */
function assertChunksValid(chunks: string[], maxChars: number): void {
  expect(chunks.length).toBeGreaterThan(0)
  for (const c of chunks) {
    expect(Array.from(c).length).toBeLessThanOrEqual(maxChars)
    expect(c).not.toContain('\r')
  }
}

describe('MC-1: 基本行为与参数校验', () => {
  it('限内文本原样单块返回', () => {
    expect(chunkForChannelLimit('hello', 2000)).toEqual(['hello'])
  })

  it('恰达上限不切分', () => {
    const t = 'x'.repeat(2000)
    expect(chunkForChannelLimit(t, 2000)).toEqual([t])
  })

  it('空文本与纯空白返回空数组（调用方不应发送空消息）', () => {
    expect(chunkForChannelLimit('', 2000)).toEqual([])
    expect(chunkForChannelLimit('   \n\t\n  ', 2000)).toEqual([])
  })

  it('非法 maxChars 抛错（0 / 负数 / 非整数 / NaN）', () => {
    expect(() => chunkForChannelLimit('x', 0)).toThrow(/maxChars/)
    expect(() => chunkForChannelLimit('x', -1)).toThrow(/maxChars/)
    expect(() => chunkForChannelLimit('x', 2.5)).toThrow(/maxChars/)
    expect(() => chunkForChannelLimit('x', Number.NaN)).toThrow(/maxChars/)
  })

  it('通道上限常量与调研证据一致（Telegram 4000 / Discord 2000 / 软行数 17）', () => {
    expect(TELEGRAM_TEXT_CHUNK_LIMIT).toBe(4000)
    expect(DISCORD_TEXT_CHUNK_LIMIT).toBe(2000)
    expect(DISCORD_SOFT_MAX_LINES).toBe(17)
  })
})

describe('MC-2: 行优先分块', () => {
  it('多行超限文本按行切块：保序、每行完整、join 无损', () => {
    const lines = Array.from({ length: 500 }, (_, i) => `line-${i}-padding-padding-padding`)
    const text = lines.join('\n')
    const chunks = chunkForChannelLimit(text, 200)
    expect(chunks.length).toBeGreaterThan(1)
    assertChunksValid(chunks, 200)
    expect(chunks.join('\n')).toBe(text)
    // 行优先铁证：每块拆出的每一行都是原文完整行（无半行切分）
    const originalSet = new Set(lines)
    for (const c of chunks) {
      for (const ln of c.split('\n')) expect(originalSet.has(ln)).toBe(true)
    }
  })

  it('单行自身超限按码点拆分：逐块达限、拼接无损', () => {
    const t = 'y'.repeat(4500)
    const chunks = chunkForChannelLimit(t, 2000)
    expect(chunks).toHaveLength(3)
    assertChunksValid(chunks, 2000)
    expect(chunks.join('')).toBe(t)
  })

  it('emoji（代理对）不被劈开：码点计数准确、块尾无落单高位代理', () => {
    const t = String.fromCodePoint(0x1f600).repeat(1500)
    const chunks = chunkForChannelLimit(t, 1000)
    expect(chunks).toHaveLength(2)
    for (const c of chunks) {
      expect(Array.from(c).length).toBeLessThanOrEqual(1000)
      expect(/[\uD800-\uDBFF]$/.test(c)).toBe(false)
    }
    expect(chunks.join('')).toBe(t)
  })
})

describe('MC-3: CRLF / 裸 CR 边界纪律', () => {
  it('CRLF 输入归一为 LF，块内不含裸 CR', () => {
    const text = ['alpha', 'beta', 'gamma'].join('\r\n') + '\r\n' + 'z'.repeat(250)
    const chunks = chunkForChannelLimit(text, 50)
    assertChunksValid(chunks, 50)
    // 归一后 join('\n') 应还原为 LF 文本（含被拆分的 z 行按 '' 拼接语义）
    const joined = chunks.join('\n')
    expect(joined).not.toContain('\r')
    expect(joined.replace(/\n/g, '')).toBe(text.replace(/\r\n/g, '').replace(/\n/g, ''))
  })

  it('裸 CR 视同换行归一，不产生裸 CR 残留', () => {
    const text = 'a\rb\rc' + '\n' + 'w'.repeat(120)
    const chunks = chunkForChannelLimit(text, 50)
    for (const c of chunks) expect(c).not.toContain('\r')
  })
})

describe('MC-4: 代码围栏闭合-重开平衡', () => {
  it('块边界落在未闭合围栏内：当前块补闭合行、下一块重开、每块围栏行成对', () => {
    const body = Array.from({ length: 120 }, (_, i) => 'c'.repeat(30) + ' ' + i)
    const text = ['\u0060\u0060\u0060js', ...body, '\u0060\u0060\u0060'].join('\n')
    const chunks = chunkForChannelLimit(text, 120)
    expect(chunks.length).toBeGreaterThan(2)
    assertChunksValid(chunks, 120)
    for (const c of chunks) {
      const fenceCount = c.split('\n').filter((l) => FENCE_RE.test(l)).length
      // 每块围栏行数为偶数（开+闭成对，或重开+闭合成对）
      expect(fenceCount % 2).toBe(0)
    }
    // 首块以开启行起，且以闭合行收尾（边界落在围栏内时补闭合）
    expect(chunks[0].startsWith('\u0060\u0060\u0060js')).toBe(true)
    expect(chunks[0].endsWith('\u0060\u0060\u0060')).toBe(true)
    // 中间块以重开行起（含 info），以闭合行收
    for (const c of chunks.slice(1, -1)) {
      expect(c.startsWith('\u0060\u0060\u0060js')).toBe(true)
      expect(c.endsWith('\u0060\u0060\u0060')).toBe(true)
    }
  })

  it('围栏在块内自然闭合时不产生多余重开', () => {
    const text = ['\u0060\u0060\u0060', 'short', '\u0060\u0060\u0060'].join('\n')
    const chunks = chunkForChannelLimit(text, 2000)
    expect(chunks).toEqual([text])
  })
})

describe('MC-5: 软行数上限（Discord 17 行纪律）', () => {
  it('超过软行数上限提前换块，字符未超限也切', () => {
    const lines = Array.from({ length: 40 }, (_, i) => 'row-' + i)
    const text = lines.join('\n')
    const chunks = chunkForChannelLimit(text, 2000, { softMaxLines: DISCORD_SOFT_MAX_LINES })
    expect(chunks.length).toBeGreaterThan(1)
    for (const c of chunks) {
      expect(c.split('\n').length).toBeLessThanOrEqual(DISCORD_SOFT_MAX_LINES)
    }
    expect(chunks.join('\n')).toBe(text)
  })

  it('未超软行数上限不因行数切分', () => {
    const lines = Array.from({ length: 10 }, (_, i) => 'row-' + i)
    const text = lines.join('\n')
    const chunks = chunkForChannelLimit(text, 2000, { softMaxLines: DISCORD_SOFT_MAX_LINES })
    expect(chunks).toEqual([text])
  })
})

describe('MC-6: UTF-8 字节模式（企微/公众号字节上限通道,inc-235）', () => {
  it('CJK 文本按字节累积:每块 ≤ maxBytes 且 join 无损', () => {
    const text = Array.from({ length: 1000 }, (_, i) => `行${i}内容内容内容`).join('\n')
    const chunks = chunkForChannelLimit(text, 2048, { unit: 'utf8bytes' })
    expect(chunks.length).toBeGreaterThan(1)
    for (const c of chunks) {
      expect(Buffer.byteLength(c, 'utf8')).toBeLessThanOrEqual(2048)
    }
    expect(chunks.join('\n')).toBe(text)
  })

  it('无半字符拆分:每块 UTF-8 往返自洽,拼接无损', () => {
    const text = '中文测试abc123\u{1F600}\u{1F389}'.repeat(300)
    const chunks = chunkForChannelLimit(text, 500, { unit: 'utf8bytes' })
    expect(chunks.length).toBeGreaterThan(1)
    for (const c of chunks) {
      expect(Buffer.from(c, 'utf8').toString('utf8')).toBe(c)
    }
    expect(chunks.join('')).toBe(text)
  })

  it('ASCII/CJK 混合字节贪心装箱不超限', () => {
    const text = ('a'.repeat(50) + '中').repeat(100)
    const chunks = chunkForChannelLimit(text, 100, { unit: 'utf8bytes' })
    for (const c of chunks) expect(Buffer.byteLength(c, 'utf8')).toBeLessThanOrEqual(100)
    expect(chunks.join('')).toBe(text)
  })

  it('围栏 + 字节模式:每块围栏行成对且字节达限内', () => {
    const body = Array.from({ length: 100 }, (_, i) => `代码行${i}内容内容内容`)
    const text = ['\u0060\u0060\u0060python', ...body, '\u0060\u0060\u0060'].join('\n')
    const chunks = chunkForChannelLimit(text, 300, { unit: 'utf8bytes' })
    expect(chunks.length).toBeGreaterThan(2)
    for (const c of chunks) {
      expect(Buffer.byteLength(c, 'utf8')).toBeLessThanOrEqual(300)
      const fenceCount = c.split('\n').filter((l) => FENCE_RE.test(l)).length
      expect(fenceCount % 2).toBe(0)
    }
    expect(chunks[0].startsWith('\u0060\u0060\u0060python')).toBe(true)
  })

  it('极小 maxChars 终止性:围栏 + 超长行不死循环(回归守卫)', () => {
    const text = ['\u0060\u0060\u0060js', 'x'.repeat(50), '\u0060\u0060\u0060'].join('\n')
    // maxChars=5 字节:capacity = 5 - (3+1) = 1,重开行放不下 → 跳过重开 + 强制取码点,必须终止
    const chunks = chunkForChannelLimit(text, 5, { unit: 'utf8bytes' })
    expect(chunks.length).toBeGreaterThan(0)
    // 内容保全断言:50 个 x 全部在场(极小上限下每块会带闭合行,x 不连续属预期)
    expect((chunks.join('\n').match(/x/g) || []).length).toBe(50)
  })

  it('非法 unit 抛错', () => {
    expect(() => chunkForChannelLimit('x', 100, { unit: 'bogus' as never })).toThrow(/unit/)
  })

  it('inc-235 新通道常量与调研证据一致', () => {
    expect(SLACK_TEXT_CHUNK_LIMIT).toBe(8000)
    expect(WHATSAPP_TEXT_CHUNK_LIMIT).toBe(4000)
    expect(WECHAT_WORK_TEXT_CHUNK_LIMIT_BYTES).toBe(2048)
    expect(WECHAT_MP_TEXT_CHUNK_LIMIT_BYTES).toBe(2048)
  })
})

describe('inc-292: 逐块断点续投 resumeAfterChunks', () => {
  it('normalizeResumeAfterChunks 仅正整数可信, 其余归一 0', () => {
    expect(normalizeResumeAfterChunks(3)).toBe(3)
    expect(normalizeResumeAfterChunks(0)).toBe(0)
    expect(normalizeResumeAfterChunks(-2)).toBe(0)
    expect(normalizeResumeAfterChunks(1.5)).toBe(0)
    expect(normalizeResumeAfterChunks(NaN)).toBe(0)
    expect(normalizeResumeAfterChunks('2')).toBe(0)
    expect(normalizeResumeAfterChunks(undefined)).toBe(0)
  })

  it('跳过前 N 块不调用 sendOne, 索引仍按原始位置', async () => {
    const seen: Array<[string, number]> = []
    await sendChunksSequentially(['a', 'b', 'c', 'd'], async (chunk, index) => { seen.push([chunk, index]) }, { resumeAfterChunks: 2 })
    expect(seen).toEqual([['c', 2], ['d', 3]])
  })

  it('N >= 总块数 → 零次调用(无剩余可发, 按成功返回)', async () => {
    let calls = 0
    await sendChunksSequentially(['a', 'b'], async () => { calls += 1 }, { resumeAfterChunks: 5 })
    expect(calls).toBe(0)
  })

  it('非法 N → 归一 0 全量发送(诚实回落)', async () => {
    const seen: number[] = []
    await sendChunksSequentially(['a', 'b'], async (_chunk, index) => { seen.push(index) }, { resumeAfterChunks: -1 })
    expect(seen).toEqual([0, 1])
  })

  it('续投中途失败 → sentChunks 为绝对前缀位置(跳过块计入), sentChunkIds 仅含本次已发块', async () => {
    // 前 1 块已由上次尝试投递(跳过); 本次 'b' 成功回报 id, 'c' 失败 ——
    // sentChunks = 2(绝对位置: 跳过 1 + 本次成功 1), 下轮重投据此跳过前 2 块。
    const err = await sendChunksSequentially(['a', 'b', 'c', 'd'], async (chunk) => {
      if (chunk === 'c') throw new Error('boom')
      return 'id-' + chunk
    }, { resumeAfterChunks: 1 }).catch((e: unknown) => e)
    expect(isChunkSendError(err)).toBe(true)
    if (isChunkSendError(err)) {
      expect(err.sentChunks).toBe(2)
      expect(err.totalChunks).toBe(4)
      expect(err.sentChunkIds).toEqual(['id-b'])
      expect(err.message).toContain('2/4')
    }
  })
})
