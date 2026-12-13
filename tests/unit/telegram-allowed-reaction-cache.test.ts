/**
 * New World - tests/unit/telegram-allowed-reaction-cache.test.ts (inc-297)
 *
 * 会话允许反应有界 TTL 缓存单测: 命中/缺位 / TTL 过期懒删 / 未知结果缓存 /
 * 同键覆盖刷新不占新位 / 上限逐出最旧 / clear。
 */
import { describe, it, expect } from 'vitest'
import {
  TELEGRAM_ALLOWED_REACTIONS_CACHE_TTL_MS,
  TELEGRAM_ALLOWED_REACTIONS_CACHE_LIMIT,
  TelegramAllowedReactionCache,
} from '../../electron/channel/TelegramAllowedReactionCache'

describe('inc-297: TelegramAllowedReactionCache 有界 TTL 缓存', () => {
  it('默认参数: TTL 5 分钟 / 上限 64(常量可见)', () => {
    expect(TELEGRAM_ALLOWED_REACTIONS_CACHE_TTL_MS).toBe(5 * 60 * 1000)
    expect(TELEGRAM_ALLOWED_REACTIONS_CACHE_LIMIT).toBe(64)
  })

  it('命中 → 返回条目(allowed 可为 undefined = 未知, 同样缓存)', () => {
    const cache = new TelegramAllowedReactionCache()
    cache.put('chat-1', ['👍', '🎉'], 1000)
    expect(cache.get('chat-1', 1000)).toEqual({ allowed: ['👍', '🎉'], atMs: 1000 })
    cache.put('chat-2', undefined, 1000)
    expect(cache.get('chat-2', 1000)).toEqual({ allowed: undefined, atMs: 1000 })
  })

  it('缺位 → undefined; TTL 过期 → miss 且懒删', () => {
    const cache = new TelegramAllowedReactionCache(100, 8)
    cache.put('chat-1', ['👍'], 1000)
    expect(cache.get('chat-1', 1099)).toBeDefined()
    expect(cache.get('chat-1', 1101)).toBeUndefined()
    expect(cache.size).toBe(0)
  })

  it('同键覆盖重插: 值更新且时刻刷新, 不占新位', () => {
    const cache = new TelegramAllowedReactionCache(10_000, 2)
    cache.put('chat-1', ['👍'], 1000)
    cache.put('chat-2', ['🎉'], 1001)
    cache.put('chat-1', ['👍', '🔥'], 1002)
    expect(cache.size).toBe(2)
    expect(cache.get('chat-1', 2000)).toEqual({ allowed: ['👍', '🔥'], atMs: 1002 })
    expect(cache.get('chat-2', 2000)).toBeDefined()
  })

  it('上限溢出 → 按插入序逐出最旧, 新近保留', () => {
    const cache = new TelegramAllowedReactionCache(10_000, 2)
    cache.put('chat-1', ['👍'], 1000)
    cache.put('chat-2', ['🎉'], 1001)
    cache.put('chat-3', ['🔥'], 1002)
    expect(cache.size).toBe(2)
    expect(cache.get('chat-1', 2000)).toBeUndefined()
    expect(cache.get('chat-2', 2000)).toBeDefined()
    expect(cache.get('chat-3', 2000)).toBeDefined()
  })

  it('clear → 空', () => {
    const cache = new TelegramAllowedReactionCache()
    cache.put('chat-1', ['👍'], 1000)
    cache.clear()
    expect(cache.size).toBe(0)
    expect(cache.get('chat-1', 1000)).toBeUndefined()
  })
})
