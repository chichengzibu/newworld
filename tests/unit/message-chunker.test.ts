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
