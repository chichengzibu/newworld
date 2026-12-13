/**
 * inc-274: BotThreadOwnership 本地出站跟踪测试(openclaw resolveBotThreadMentionPolicy 所有权事实面等价)。
 *
 * 锁住红线:
 *  ① record → owned 往返; 未知 (通道, 会话, 线程) → false(不猜);
 *  ② 会话/线程维度隔离(同会话不同线程、同线程不同会话互不串);
 *  ③ 空参诚实忽略/ false;
 *  ④ 有界 LRU: 超界淘汰最旧未触达条目, 重记录触达移尾(SlackThreadParticipation 同纪律);
 *  ⑤ clear 诚实清除(测试隔离)。
 */
import { describe, it, expect, beforeEach } from 'vitest'
import {
  recordBotThreadOwnership,
  isBotThreadOwned,
  clearBotThreadOwnership,
  BOT_THREAD_OWNERSHIP_MAX_ENTRIES,
} from '../../electron/channel/BotThreadOwnership'

beforeEach(() => {
  clearBotThreadOwnership()
})

describe('BTO-1: 所有权往返与维度隔离', () => {
  it('record → owned; 未知组合 → false(不猜)', () => {
    recordBotThreadOwnership('im-feishu', 'oc_group_1', 'om_root_1')
    expect(isBotThreadOwned('im-feishu', 'oc_group_1', 'om_root_1')).toBe(true)
    expect(isBotThreadOwned('im-feishu', 'oc_group_1', 'om_root_2')).toBe(false)
    expect(isBotThreadOwned('im-feishu', 'oc_group_2', 'om_root_1')).toBe(false)
    expect(isBotThreadOwned('im-telegram', 'oc_group_1', 'om_root_1')).toBe(false)
  })

  it('空参诚实忽略与 false(不抛不猜)', () => {
    recordBotThreadOwnership('', 'oc_group_1', 'om_root_1')
    recordBotThreadOwnership('im-feishu', '', 'om_root_1')
    recordBotThreadOwnership('im-feishu', 'oc_group_1', '')
    expect(isBotThreadOwned('', 'oc_group_1', 'om_root_1')).toBe(false)
    expect(isBotThreadOwned('im-feishu', 'oc_group_1', '')).toBe(false)
  })
})

describe('BTO-2: 有界 LRU 纪律', () => {
  it('超界淘汰最旧未触达条目', () => {
    for (let i = 0; i <= BOT_THREAD_OWNERSHIP_MAX_ENTRIES; i += 1) {
      recordBotThreadOwnership('im-telegram', 'chat', 't' + i)
    }
    expect(isBotThreadOwned('im-telegram', 'chat', 't0')).toBe(false)
    expect(isBotThreadOwned('im-telegram', 'chat', 't1')).toBe(true)
    expect(isBotThreadOwned('im-telegram', 'chat', 't' + BOT_THREAD_OWNERSHIP_MAX_ENTRIES)).toBe(true)
  })

  it('重记录触达移尾 —— 淘汰的是最旧未触达而非最早记录', () => {
    for (let i = 0; i < BOT_THREAD_OWNERSHIP_MAX_ENTRIES; i += 1) {
      recordBotThreadOwnership('im-slack', 'chat', 't' + i)
    }
    recordBotThreadOwnership('im-slack', 'chat', 't0'); // 触达 t0(移尾), t1 成为最旧未触达
    recordBotThreadOwnership('im-slack', 'chat', 't-overflow')
    expect(isBotThreadOwned('im-slack', 'chat', 't0')).toBe(true)
    expect(isBotThreadOwned('im-slack', 'chat', 't1')).toBe(false)
    expect(isBotThreadOwned('im-slack', 'chat', 't-overflow')).toBe(true)
  })
})

describe('BTO-3: 诚实清除', () => {
  it('clear 后全部失权(测试隔离 + 诚实清除语义)', () => {
    recordBotThreadOwnership('im-telegram', 'chat-a', 't-a')
    recordBotThreadOwnership('im-feishu', 'chat-b', 't-b')
    clearBotThreadOwnership()
    expect(isBotThreadOwned('im-telegram', 'chat-a', 't-a')).toBe(false)
    expect(isBotThreadOwned('im-feishu', 'chat-b', 't-b')).toBe(false)
  })
})
