/**
 * inc-278: 群消息待处理历史窗口 —— ChannelHistoryWindow 纯函数语义测试
 * (openclaw recordChannelHistoryEntryIfEnabled / buildHistoryContext / resolvePromptHistoryLimit /
 * MAX_HISTORY_KEYS 键界等价; limit <= 0 = 禁用; 空历史原样返回当前消息; 键级 LRU delete+set 移尾)。
 */
import { describe, it, expect, beforeEach } from 'vitest'
import {
  HISTORY_CONTEXT_MARKER,
  CURRENT_MESSAGE_MARKER,
  CHANNEL_HISTORY_MAX_KEYS,
  DEFAULT_GROUP_HISTORY_LIMIT,
  MAX_PROMPT_HISTORY_LIMIT,
  resolvePromptHistoryLimit,
  recordGroupHistoryEntry,
  readGroupHistory,
  buildGroupHistoryContext,
  clearGroupHistory,
  resetGroupHistory,
  groupHistoryKeyCount,
} from '../../electron/channel/ChannelHistoryWindow'

beforeEach(() => {
  resetGroupHistory()
})

describe('CHW-1: resolvePromptHistoryLimit 归一(openclaw 同名函数等价)', () => {
  it('缺位 / 非有限 → 回落缺省 50', () => {
    expect(resolvePromptHistoryLimit(undefined)).toBe(DEFAULT_GROUP_HISTORY_LIMIT)
    expect(resolvePromptHistoryLimit('x')).toBe(DEFAULT_GROUP_HISTORY_LIMIT)
    expect(resolvePromptHistoryLimit(null)).toBe(DEFAULT_GROUP_HISTORY_LIMIT)
    expect(resolvePromptHistoryLimit(Number.NaN)).toBe(DEFAULT_GROUP_HISTORY_LIMIT)
  })

  it('夹取 [0, 200] + trunc; 0 = 禁用', () => {
    expect(resolvePromptHistoryLimit(500)).toBe(MAX_PROMPT_HISTORY_LIMIT)
    expect(resolvePromptHistoryLimit(-5)).toBe(0)
    expect(resolvePromptHistoryLimit(12.7)).toBe(12)
    expect(resolvePromptHistoryLimit(0)).toBe(0)
  })

  it('MAX_SAFE_INTEGER schema 哨兵 → 回落缺省', () => {
    expect(resolvePromptHistoryLimit(Number.MAX_SAFE_INTEGER)).toBe(DEFAULT_GROUP_HISTORY_LIMIT)
  })
})

describe('CHW-2: record / read 纪律', () => {
  it('record → read 往返(sender/body/timestamp/messageId 保真)', () => {
    expect(recordGroupHistoryEntry('im-feishu', 'oc_g1', { sender: 'user-1', body: '你好', timestamp: 1000, messageId: 'om_1' }, 50)).toBe(true)
    expect(readGroupHistory('im-feishu', 'oc_g1', 50)).toEqual([{ sender: 'user-1', body: '你好', timestamp: 1000, messageId: 'om_1' }])
  })

  it('溢出头部裁剪: limit 3 录 5 条 → 留最近 3 条', () => {
    for (let i = 0; i < 5; i++) recordGroupHistoryEntry('im-telegram', 'chat-1', { sender: 'u', body: 'm' + i }, 3)
    const entries = readGroupHistory('im-telegram', 'chat-1', 3)
    expect(entries.map((e) => e.body)).toEqual(['m2', 'm3', 'm4'])
  })

  it('limit <= 0 禁用: record false, read 空', () => {
    expect(recordGroupHistoryEntry('im-telegram', 'chat-1', { sender: 'u', body: 'm' }, 0)).toBe(false)
    expect(readGroupHistory('im-telegram', 'chat-1', 0)).toEqual([])
    expect(groupHistoryKeyCount()).toBe(0)
  })

  it('条目缺位 / 空会话 ID → 诚实忽略', () => {
    expect(recordGroupHistoryEntry('im-telegram', 'chat-1', null, 50)).toBe(false)
    expect(recordGroupHistoryEntry('im-telegram', '', { sender: 'u', body: 'm' }, 50)).toBe(false)
    expect(recordGroupHistoryEntry('', 'chat-1', { sender: 'u', body: 'm' }, 50)).toBe(false)
    expect(groupHistoryKeyCount()).toBe(0)
  })

  it('read slice(-limit): 录 5 条读 2 → 最近 2 条', () => {
    for (let i = 0; i < 5; i++) recordGroupHistoryEntry('im-telegram', 'chat-2', { sender: 'u', body: 'm' + i }, 50)
    expect(readGroupHistory('im-telegram', 'chat-2', 2).map((e) => e.body)).toEqual(['m3', 'm4'])
  })
})

describe('CHW-3: 键级 LRU 与键界(openclaw MAX_HISTORY_KEYS = 1000 同界)', () => {
  it('超键界淘汰最旧: 1001 键 → 1000 键, 首键被淘', () => {
    for (let i = 0; i <= CHANNEL_HISTORY_MAX_KEYS; i++) {
      recordGroupHistoryEntry('im-telegram', 'k' + i, { sender: 'u', body: 'm' + i }, 10)
    }
    expect(groupHistoryKeyCount()).toBe(CHANNEL_HISTORY_MAX_KEYS)
    expect(readGroupHistory('im-telegram', 'k0', 10)).toEqual([])
    expect(readGroupHistory('im-telegram', 'k' + CHANNEL_HISTORY_MAX_KEYS, 10).map((e) => e.body)).toEqual(['m' + CHANNEL_HISTORY_MAX_KEYS])
  })

  it('同键重记录移尾(键级 LRU): 重记录后淘汰自新最旧起', () => {
    for (let i = 0; i <= CHANNEL_HISTORY_MAX_KEYS; i++) {
      recordGroupHistoryEntry('im-telegram', 'k' + i, { sender: 'u', body: 'm' + i }, 10)
    }
    recordGroupHistoryEntry('im-telegram', 'k0', { sender: 'u', body: 'touch' }, 10)
    recordGroupHistoryEntry('im-telegram', 'kX', { sender: 'u', body: 'new' }, 10)
    expect(groupHistoryKeyCount()).toBe(CHANNEL_HISTORY_MAX_KEYS)
    expect(readGroupHistory('im-telegram', 'k1', 10)).toEqual([])
    expect(readGroupHistory('im-telegram', 'k0', 10).map((e) => e.body)).toEqual(['touch'])
  })
})

describe('CHW-4: 上下文构建(openclaw buildHistoryContext 等价)', () => {
  it('空历史 → 原样返回当前消息(不注入)', () => {
    expect(buildGroupHistoryContext('im-telegram', 'chat-empty', 'current msg', 50)).toBe('current msg')
  })

  it('非空 → [MARKER + 历史 + 空行 + CURRENT_MARKER + 当前]', () => {
    recordGroupHistoryEntry('im-telegram', 'chat-ctx', { sender: 'user-1', body: 'first entry' }, 50)
    recordGroupHistoryEntry('im-telegram', 'chat-ctx', { sender: 'user-2', body: 'second entry' }, 50)
    const ctx = buildGroupHistoryContext('im-telegram', 'chat-ctx', 'current msg', 50)
    expect(ctx).toBe(
      [HISTORY_CONTEXT_MARKER, 'user-1: first entry', 'user-2: second entry', '', CURRENT_MESSAGE_MARKER, 'current msg'].join('\n'),
    )
  })

  it('clear → 历史再空(原样返回当前消息)', () => {
    recordGroupHistoryEntry('im-telegram', 'chat-clear', { sender: 'u', body: 'm' }, 50)
    clearGroupHistory('im-telegram', 'chat-clear', 50)
    expect(buildGroupHistoryContext('im-telegram', 'chat-clear', 'current', 50)).toBe('current')
  })

  it('limit 0 → 有历史亦不注入上下文(原样返回当前消息)', () => {
    recordGroupHistoryEntry('im-telegram', 'chat-off', { sender: 'u', body: 'm' }, 50)
    expect(buildGroupHistoryContext('im-telegram', 'chat-off', 'current', 0)).toBe('current')
  })
})

describe('CHW-5: 会话隔离', () => {
  it('不同会话条目互不串扰', () => {
    recordGroupHistoryEntry('im-telegram', 'chat-A', { sender: 'u', body: 'A msg' }, 50)
    expect(readGroupHistory('im-telegram', 'chat-B', 50)).toEqual([])
    expect(buildGroupHistoryContext('im-telegram', 'chat-B', 'current', 50)).toBe('current')
    expect(readGroupHistory('im-telegram', 'chat-A', 50).map((e) => e.body)).toEqual(['A msg'])
  })
})
