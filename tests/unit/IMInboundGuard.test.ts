import { afterEach, describe, expect, it } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { IMInboundGuard } from '../../electron/channel/IMInboundGuard'
import type { ChannelMessage } from '../../electron/contracts/types'

function message(from = 'user-1', subject?: string, to = 'room-1'): ChannelMessage {
  return {
    from,
    to,
    ...(subject ? { subject } : {}),
    text: 'hello',
  }
}

describe('IMInboundGuard', () => {
  const tempDirs: string[] = []

  function statePath(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-im-guard-'))
    tempDirs.push(dir)
    return path.join(dir, 'im-inbound-guard.json')
  }

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('按发送者执行 token bucket 限流，并随时间补充额度', () => {
    let now = 1_000
    const guard = new IMInboundGuard({
      now: () => now,
      ratePerWindow: 60,
      rateWindowMs: 60_000,
      burstCapacity: 2,
    })

    expect(guard.check('im-telegram', message()).allowed).toBe(true)
    expect(guard.check('im-telegram', message()).allowed).toBe(true)
    const limited = guard.check('im-telegram', message())
    expect(limited.allowed).toBe(false)
    expect(limited.reason).toBe('rate-limited')
    expect(limited.retryAfterMs).toBeGreaterThan(0)

    now += 1_000
    expect(guard.check('im-telegram', message()).allowed).toBe(true)
  })

  it('不同通道、不同发送者互不消耗额度', () => {
    const guard = new IMInboundGuard({ burstCapacity: 1 })
    expect(guard.check('im-telegram', message('u1')).allowed).toBe(true)
    expect(guard.check('im-telegram', message('u1')).allowed).toBe(false)
    expect(guard.check('im-telegram', message('u2')).allowed).toBe(true)
    expect(guard.check('im-slack', message('u1')).allowed).toBe(true)
  })

  it('同一来源与消息 ID 在时间窗内重放会被拒绝，窗口后可再次处理', () => {
    let now = 10_000
    const guard = new IMInboundGuard({
      now: () => now,
      replayWindowMs: 5_000,
      burstCapacity: 10,
    })

    expect(guard.check('im-discord', message('u1', 'dc-100'), 'bot-a').allowed).toBe(true)
    const replay = guard.check('im-discord', message('u1', 'dc-100'), 'bot-a')
    expect(replay.allowed).toBe(false)
    expect(replay.reason).toBe('replay')

    now += 5_001
    expect(guard.check('im-discord', message('u1', 'dc-100'), 'bot-a').allowed).toBe(true)
  })

  it('相同 subject 但不同发送者或会话不会被误判为重放', () => {
    const guard = new IMInboundGuard({ replayWindowMs: 10_000, burstCapacity: 10 })
    expect(guard.check('im-telegram', message('u1', 'tg-1', 'room-1')).allowed).toBe(true)
    expect(guard.check('im-telegram', message('u2', 'tg-1', 'room-1')).allowed).toBe(true)
    expect(guard.check('im-telegram', message('u1', 'tg-1', 'room-2')).allowed).toBe(true)
  })

  it('容量有上限，超量唯一发送者不会让安全 Map 无限增长', () => {
    const guard = new IMInboundGuard({
      burstCapacity: 1,
      maxSenderBuckets: 3,
      maxReplayEntries: 2,
    })

    for (let i = 0; i < 20; i++) {
      guard.check('im-slack', message(`attacker-${i}`, `slack-${i}`), `ch-${i}`)
    }

    expect(guard.getStats()).toEqual({ senderBuckets: 3, replayEntries: 2 })
    const keys = [
      ...(guard as any).senderBuckets.keys(),
      ...(guard as any).replayEntries.keys(),
    ].join(' ')
    expect(keys).not.toContain('attacker-')
  })

  it('过期清理会移除长时间不活跃的发送者与重放记录', () => {
    let now = 1_000
    const guard = new IMInboundGuard({
      now: () => now,
      rateWindowMs: 1_000,
      replayWindowMs: 1_000,
      cleanupIntervalMs: 100,
      burstCapacity: 2,
    })

    guard.check('im-rocket', message('u1', 'rc-1'))
    guard.check('im-rocket', message('u2', 'rc-2'))
    expect(guard.getStats()).toEqual({ senderBuckets: 2, replayEntries: 2 })

    now += 2_000
    guard.check('im-rocket', message('u3', 'rc-3'))
    expect(guard.getStats()).toEqual({ senderBuckets: 1, replayEntries: 1 })
  })

  it('重放状态跨实例持久化，且磁盘不保存原始发送者或消息 ID', () => {
    const filePath = statePath()
    const now = 20_000
    const options = {
      now: () => now,
      statePath: filePath,
      replayWindowMs: 10_000,
      burstCapacity: 10,
    }

    const first = new IMInboundGuard(options)
    expect(first.check(
      'im-telegram',
      message('private-user', 'telegram-private-message'),
      'private-channel',
    ).allowed).toBe(true)

    const raw = fs.readFileSync(filePath, 'utf-8')
    expect(raw).toContain('"schemaVersion": 1')
    expect(raw).not.toContain('private-user')
    expect(raw).not.toContain('telegram-private-message')
    expect(raw).not.toContain('private-channel')

    const restarted = new IMInboundGuard(options)
    const replay = restarted.check(
      'im-telegram',
      message('private-user', 'telegram-private-message'),
      'private-channel',
    )
    expect(replay.allowed).toBe(false)
    expect(replay.reason).toBe('replay')
  })

  it('限流桶跨实例恢复，重启不能立即重置发送者额度', () => {
    const filePath = statePath()
    const now = 30_000
    const options = {
      now: () => now,
      statePath: filePath,
      burstCapacity: 1,
      ratePerWindow: 1,
      rateWindowMs: 60_000,
    }

    expect(new IMInboundGuard(options).check('im-slack', message('u1')).allowed).toBe(true)
    const restarted = new IMInboundGuard(options)
    const limited = restarted.check('im-slack', message('u1'))
    expect(limited.allowed).toBe(false)
    expect(limited.reason).toBe('rate-limited')
  })

  it('未来 schema 受保护，不覆盖且入站 fail-closed', () => {
    const filePath = statePath()
    const original = JSON.stringify({
      schemaVersion: 2,
      senderBuckets: [],
      replayEntries: [],
    })
    fs.writeFileSync(filePath, original, 'utf-8')

    const guard = new IMInboundGuard({ statePath: filePath })
    const decision = guard.check('im-discord', message('u1', 'dc-1'))
    expect(decision.allowed).toBe(false)
    expect(decision.reason).toBe('storage-error')
    expect(guard.getPersistenceInfo().blocked).toBe(true)
    expect(fs.readFileSync(filePath, 'utf-8')).toBe(original)
  })

  it('损坏状态隔离后可从空状态恢复', () => {
    const filePath = statePath()
    fs.writeFileSync(filePath, '{broken-json', 'utf-8')

    const guard = new IMInboundGuard({
      statePath: filePath,
      burstCapacity: 2,
    })
    expect(guard.check('im-rocket', message('u1', 'rc-1')).allowed).toBe(true)

    const written = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as Record<string, unknown>
    expect(written.schemaVersion).toBe(1)
    expect(Array.isArray(written.senderBuckets)).toBe(true)
    expect(Array.isArray(written.replayEntries)).toBe(true)

    const names = fs.readdirSync(path.dirname(filePath))
    expect(names.some((name) => name.startsWith('im-inbound-guard.json.corrupt.'))).toBe(true)
  })

  it('持久化写入失败时拒绝放行，不静默退回纯内存模式', () => {
    const guard = new IMInboundGuard({
      persistence: {
        load: () => ({ status: 'missing' }),
        save: () => {
          throw new Error('disk unavailable')
        },
      },
    })

    const decision = guard.check('im-telegram', message('u1', 'tg-1'))
    expect(decision.allowed).toBe(false)
    expect(decision.reason).toBe('storage-error')
  })
})
