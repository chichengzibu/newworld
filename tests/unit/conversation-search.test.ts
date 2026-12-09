// @vitest-environment node

import { describe, expect, it } from 'vitest'
import {
  searchConversations,
} from '../../electron/chat/ConversationSearch'
import type { Conversation, ChatMessage } from '../../electron/chat/ChatTypes'

function message(id: string, role: ChatMessage['role'], content: string, timestamp: number): ChatMessage {
  return {
    id,
    role,
    content,
    timestamp,
    status: 'sent',
  } as ChatMessage
}

function conversation(id: string, title: string, messages: ChatMessage[], updatedAt: number): Conversation {
  return {
    id,
    title,
    messages,
    createdAt: updatedAt - 1000,
    updatedAt,
    status: 'active',
    pinned: false,
  } as Conversation
}

describe('searchConversations', () => {
  it('returns no hits for empty or whitespace queries', () => {
    const convos = [conversation('c1', 'Alpha', [message('m1', 'user', 'hello world', 100)], 100)]
    expect(searchConversations(convos, '')).toEqual([])
    expect(searchConversations(convos, '   ')).toEqual([])
  })

  it('matches message content case-insensitively', () => {
    const convos = [conversation('c1', 'Chat', [message('m1', 'user', 'Hello World', 100)], 100)]
    const hits = searchConversations(convos, 'hello')
    expect(hits).toHaveLength(1)
    expect(hits[0].conversationId).toBe('c1')
    expect(hits[0].snippet).toContain('Hello World')
  })

  it('matches CJK substrings', () => {
    const convos = [conversation('c1', '会话', [message('m1', 'user', '今天部署了新版本', 100)], 100)]
    const hits = searchConversations(convos, '部署')
    expect(hits).toHaveLength(1)
    expect(hits[0].snippet).toContain('部署')
  })

  it('weights title matches above body-only matches', () => {
    const convos = [
      conversation('body', '无关标题', [message('m1', 'user', '关键词在这里', 100)], 100),
      conversation('title', '关键词报告', [message('m2', 'user', '普通内容', 50)], 50),
    ]
    const hits = searchConversations(convos, '关键词')
    expect(hits.map(h => h.conversationId)).toEqual(['title', 'body'])
    expect(hits[0].score).toBeGreaterThan(hits[1].score)
  })

  it('breaks score ties by message recency', () => {
    const convos = [
      conversation('old', 'A', [message('m1', 'user', 'needle old', 100)], 100),
      conversation('new', 'B', [message('m2', 'user', 'needle new', 900)], 900),
    ]
    const hits = searchConversations(convos, 'needle')
    expect(hits.map(h => h.conversationId)).toEqual(['new', 'old'])
  })

  it('excludes conversations without any match', () => {
    const convos = [conversation('c1', 'Alpha', [message('m1', 'user', 'nothing here', 100)], 100)]
    expect(searchConversations(convos, 'zzz')).toEqual([])
  })

  it('counts title and message matches and snippets the first message hit', () => {
    const convos = [
      conversation('c1', '部署指南', [
        message('m1', 'user', '前言', 100),
        message('m2', 'assistant', '第一次提到部署的位置', 200),
        message('m3', 'user', '再次部署确认', 300),
      ], 300),
    ]
    const hits = searchConversations(convos, '部署')
    expect(hits).toHaveLength(1)
    // 标题 1 + 两条正文命中 = 3
    expect(hits[0].matchCount).toBe(3)
    expect(hits[0].snippet).toContain('第一次提到部署')
    expect(hits[0].timestamp).toBe(200)
  })

  it('uses conversation updatedAt and an empty snippet for title-only hits', () => {
    const convos = [conversation('c1', '季度报告', [message('m1', 'user', '无关', 100)], 555)]
    const hits = searchConversations(convos, '季度')
    expect(hits).toHaveLength(1)
    expect(hits[0].snippet).toBe('')
    expect(hits[0].timestamp).toBe(555)
    expect(hits[0].matchCount).toBe(1)
  })

  it('truncates long snippets with ellipses around the match', () => {
    const long = 'x'.repeat(200) + 'KEYWORD' + 'y'.repeat(200)
    const convos = [conversation('c1', 'T', [message('m1', 'user', long, 100)], 100)]
    const hits = searchConversations(convos, 'KEYWORD', { snippetChars: 20 })
    const snippet = hits[0].snippet
    expect(snippet.startsWith('…')).toBe(true)
    expect(snippet.endsWith('…')).toBe(true)
    expect(snippet).toContain('KEYWORD')
    expect(snippet.length).toBeLessThan(60)
  })

  it('respects the limit option', () => {
    const convos = Array.from({ length: 10 }, (_, i) =>
      conversation(`c${i}`, `T${i}`, [message(`m${i}`, 'user', 'common term', i)], i),
    )
    const hits = searchConversations(convos, 'common', { limit: 3 })
    expect(hits).toHaveLength(3)
  })

  it('skips messages with empty content', () => {
    const convos = [
      conversation('c1', 'T', [
        message('m1', 'user', '', 100),
        message('m2', 'assistant', 'has the term', 200),
      ], 200),
    ]
    const hits = searchConversations(convos, 'term')
    expect(hits).toHaveLength(1)
    expect(hits[0].timestamp).toBe(200)
  })
})