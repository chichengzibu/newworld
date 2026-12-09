import { describe, it, expect, beforeEach, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => '/tmp/newworld-router-test') },
}))

vi.mock('electron-log', () => ({
  default: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, transports: { file: { resolvePathFn: () => {}, maxSize: 0, format: '' }, console: { level: 'info' } } },
}))

/**
 * P0-04: 路由规则 matchRule
 *
 * 验证 IMMessageRouter:
 * - addRule / removeRule / listRules
 * - matchRule 按 priority 排序 + regex trigger
 * - 启用/禁用规则
 * - 非法 regex 不抛
 */

import { IMMessageRouter } from '../../electron/channel/IMMessageRouter'
import { IMInboundGuard } from '../../electron/channel/IMInboundGuard'
import { IMPermissionManager } from '../../electron/channel/IMPermissionManager'
import { IMMessageStore } from '../../electron/channel/IMMessageStore'

describe('P0-04: IMMessageRouter 路由规则', () => {
  beforeEach(() => {
    ;(IMPermissionManager as unknown as { instance: IMPermissionManager | null }).instance = null
    IMInboundGuard.reset()
    ;(IMMessageRouter as unknown as { instance: IMMessageRouter | null }).instance = null
    IMMessageStore.getInstance().clear()
    IMPermissionManager.getInstance().grant('im-feishu', 'u1')
  })

  it('singleton', () => {
    const a = IMMessageRouter.getInstance()
    const b = IMMessageRouter.getInstance()
    expect(a).toBe(b)
  })

  it('初始 listRules 为空', () => {
    const r = IMMessageRouter.getInstance()
    expect(r.listRules()).toEqual([])
  })

  it('addRule 后 listRules 包含', () => {
    const r = IMMessageRouter.getInstance()
    r.addRule({
      id: 'r1',
      trigger: '日程|schedule',
      targetChannel: 'im-feishu' as any,
      targetUserId: 'u1',
      priority: 50,
      enabled: true,
    })
    expect(r.listRules().length).toBe(1)
  })

  it('removeRule 删掉', () => {
    const r = IMMessageRouter.getInstance()
    r.addRule({ id: 'r1', trigger: 'a', targetChannel: 'im-feishu' as any, targetUserId: 'u', priority: 1, enabled: true })
    expect(r.removeRule('r1')).toBe(true)
    expect(r.removeRule('nonexistent')).toBe(false)
    expect(r.listRules().length).toBe(0)
  })

  it('matchRule 按 priority 倒序匹配', async () => {
    const r = IMMessageRouter.getInstance()
    r.addRule({ id: 'low', trigger: '.*', targetChannel: 'im-telegram' as any, targetUserId: 'tg', priority: 1, enabled: true })
    r.addRule({ id: 'high', trigger: '日程', targetChannel: 'im-feishu' as any, targetUserId: 'feishu', priority: 100, enabled: true })
    const decision = await r.handleIncoming('ch1', 'im-feishu' as any, {
      id: 'm1',
      text: '今天日程',
      channel: 'im-feishu',
      from: 'u1',
      to: 'nwWorld',
      ts: Date.now(),
    } as any)
    expect(decision.matchedRule?.id).toBe('high')
  })

  it('disabled 规则不匹配', async () => {
    const r = IMMessageRouter.getInstance()
    r.addRule({ id: 'r1', trigger: '日程', targetChannel: 'im-feishu' as any, targetUserId: 'u', priority: 50, enabled: false })
    const decision = await r.handleIncoming('ch1', 'im-feishu' as any, {
      id: 'm1', text: '今天日程', channel: 'im-feishu', from: 'u1', to: 'nwWorld', ts: Date.now(),
    } as any)
    expect(decision.matchedRule).toBeUndefined()
  })

  it('非法 regex 不抛,跳过该规则', async () => {
    const r = IMMessageRouter.getInstance()
    r.addRule({ id: 'bad', trigger: '[unclosed', targetChannel: 'im-feishu' as any, targetUserId: 'u', priority: 50, enabled: true })
    const decision = await r.handleIncoming('ch1', 'im-feishu' as any, {
      id: 'm1', text: 'hello', channel: 'im-feishu', from: 'u1', to: 'nwWorld', ts: Date.now(),
    } as any)
    expect(decision.allowed).toBe(true)
  })

  it('无匹配规则 → rejectReason no matching route rule', async () => {
    const r = IMMessageRouter.getInstance()
    const decision = await r.handleIncoming('ch1', 'im-feishu' as any, {
      id: 'm1', text: 'no trigger', channel: 'im-feishu', from: 'u1', to: 'nwWorld', ts: Date.now(),
    } as any)
    expect(decision.rejectReason).toContain('no matching route rule')
  })

  it('未授权发送者默认拒绝，拒绝原因使用 from 而不是会话 to', async () => {
    const r = IMMessageRouter.getInstance()
    const decision = await r.handleIncoming('ch1', 'im-feishu' as any, {
      id: 'm1',
      text: 'hello',
      from: 'intruder',
      to: 'group-room',
      subject: 'feishu-m1',
    } as any)

    expect(decision.allowed).toBe(false)
    expect(decision.rejectReason).toContain('sender intruder')
    expect(decision.rejectReason).not.toContain('group-room')
  })

  it('被拒绝消息不会写入消息台账', async () => {
    const r = IMMessageRouter.getInstance()
    await r.handleIncoming('ch1', 'im-feishu' as any, {
      id: 'm1',
      text: 'hello',
      from: 'intruder',
      to: 'group-room',
    } as any)
    expect(IMMessageStore.getInstance().query({ channelId: 'ch1' })).toHaveLength(0)
  })

  it('同一消息 ID 重放会被入口守卫拒绝', async () => {
    const r = IMMessageRouter.getInstance()
    const msg = {
      id: 'm1',
      text: 'hello',
      from: 'u1',
      to: 'group-room',
      subject: 'feishu-m1',
    } as any

    expect((await r.handleIncoming('ch1', 'im-feishu' as any, msg)).allowed).toBe(true)
    const replay = await r.handleIncoming('ch1', 'im-feishu' as any, msg)
    expect(replay.allowed).toBe(false)
    expect(replay.rejectReason).toContain('replay')
  })

  it('发送者突发超限时在权限与落盘前拒绝', async () => {
    const r = IMMessageRouter.getInstance()
    for (let i = 0; i < 5; i++) {
      expect((await r.handleIncoming('ch1', 'im-feishu' as any, {
        text: `message-${i}`,
        from: 'u1',
        to: 'group-room',
      } as any)).allowed).toBe(true)
    }
    const limited = await r.handleIncoming('ch1', 'im-feishu' as any, {
      text: 'message-6',
      from: 'u1',
      to: 'group-room',
    } as any)
    expect(limited.allowed).toBe(false)
    expect(limited.rejectReason).toContain('rate limit')
    expect(IMMessageStore.getInstance().query({ channelId: 'ch1' })).toHaveLength(5)
  })
})
