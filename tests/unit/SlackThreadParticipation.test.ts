/**
 * inc-260: SlackThreadParticipation 线程参与缓存单测(openclaw sent-thread-cache.ts 等价)。
 *
 * 验证:
 *  - record + has 往返; 未参与线程 → false;
 *  - 空参诚实忽略(record 不记 / has false);
 *  - 有界淘汰: 超上限后最旧未触达条目被逐出, 上限恒定;
 *  - clear 清空; size 计数。
 */
import { describe, it, expect, beforeEach } from 'vitest'
import {
  recordSlackThreadParticipation,
  hasSlackThreadParticipation,
  clearSlackThreadParticipationCache,
  slackThreadParticipationSize,
  SLACK_THREAD_PARTICIPATION_MAX_ENTRIES,
} from '../../electron/channel/SlackThreadParticipation'

beforeEach(() => {
  clearSlackThreadParticipationCache()
})

describe('STP-1: 参与记录与查询', () => {
  it('record + has 往返', () => {
    recordSlackThreadParticipation('C1', '100.1')
    expect(hasSlackThreadParticipation('C1', '100.1')).toBe(true)
  })

  it('未参与线程 → false', () => {
    recordSlackThreadParticipation('C1', '100.1')
    expect(hasSlackThreadParticipation('C1', '200.1')).toBe(false)
    expect(hasSlackThreadParticipation('C2', '100.1')).toBe(false)
  })

  it('空参诚实忽略: record 不记 / has false', () => {
    recordSlackThreadParticipation('', '100.1')
    recordSlackThreadParticipation('C1', '')
    expect(slackThreadParticipationSize()).toBe(0)
    expect(hasSlackThreadParticipation('', '100.1')).toBe(false)
    expect(hasSlackThreadParticipation('C1', '')).toBe(false)
  })

  it('clear 清空 + size 计数', () => {
    recordSlackThreadParticipation('C1', '100.1')
    recordSlackThreadParticipation('C2', '200.1')
    expect(slackThreadParticipationSize()).toBe(2)
    clearSlackThreadParticipationCache()
    expect(slackThreadParticipationSize()).toBe(0)
    expect(hasSlackThreadParticipation('C1', '100.1')).toBe(false)
  })
})

describe('STP-2: 有界淘汰(LRU)', () => {
  it('超上限 → 最旧未触达条目被逐出, 上限恒定', () => {
    for (let i = 0; i <= SLACK_THREAD_PARTICIPATION_MAX_ENTRIES; i++) {
      recordSlackThreadParticipation('C', 'ts.' + i)
    }
    expect(slackThreadParticipationSize()).toBe(SLACK_THREAD_PARTICIPATION_MAX_ENTRIES)
    expect(hasSlackThreadParticipation('C', 'ts.0')).toBe(false)
    expect(hasSlackThreadParticipation('C', 'ts.1')).toBe(true)
    expect(hasSlackThreadParticipation('C', 'ts.' + SLACK_THREAD_PARTICIPATION_MAX_ENTRIES)).toBe(true)
  })

  it('重复 record 同键不增长 + 移尾保活', () => {
    for (let i = 0; i < SLACK_THREAD_PARTICIPATION_MAX_ENTRIES; i++) {
      recordSlackThreadParticipation('C', 'ts.' + i)
    }
    recordSlackThreadParticipation('C', 'ts.0')
    expect(slackThreadParticipationSize()).toBe(SLACK_THREAD_PARTICIPATION_MAX_ENTRIES)
    recordSlackThreadParticipation('C', 'ts.new')
    expect(slackThreadParticipationSize()).toBe(SLACK_THREAD_PARTICIPATION_MAX_ENTRIES)
    expect(hasSlackThreadParticipation('C', 'ts.0')).toBe(true)
    expect(hasSlackThreadParticipation('C', 'ts.1')).toBe(false)
  })
})
