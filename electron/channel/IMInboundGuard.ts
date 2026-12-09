/**
 * New World - Channel / IMInboundGuard
 *
 * 入站安全边界：对每个"通道 + 发送者"执行 token bucket 限流，并按平台
 * 消息 ID（subject）做短时间窗重放去重。
 *
 * 该组件位于权限判定和消息落盘之前。两个 Map 都有容量上限与过期清理，
 * 避免安全机制自身成为长期内存增长点。
 */

import { createHash } from 'node:crypto'
import { LogManager } from '../core/LogManager'
import type { ChannelMessage } from '../contracts/types'
import type { ChannelKind } from './ChannelTypes'
import {
  defaultIMInboundGuardStatePath,
  FileIMInboundGuardPersistence,
  type IMInboundGuardPersistence,
} from './IMInboundGuardStore'

export type IMInboundGuardReason = 'rate-limited' | 'replay' | 'storage-error'

export interface IMInboundGuardDecision {
  allowed: boolean
  reason?: IMInboundGuardReason
  retryAfterMs?: number
}

export interface IMInboundGuardOptions {
  /** 注入时钟，便于确定性测试 */
  now?: () => number
  /** 每个发送者在 `rateWindowMs` 内可持续消费的消息数 */
  ratePerWindow?: number
  rateWindowMs?: number
  /** 瞬时突发容量 */
  burstCapacity?: number
  /** 重放去重时间窗；0 表示不启用 */
  replayWindowMs?: number
  maxSenderBuckets?: number
  maxReplayEntries?: number
  /** 过期清理周期 */
  cleanupIntervalMs?: number
  /** 持久化文件路径；测试可注入临时目录 */
  statePath?: string
  /** 测试或嵌入方注入存储实现 */
  persistence?: IMInboundGuardPersistence
  /** 显式关闭持久化，仅用于纯内存测试或受限嵌入 */
  persistenceDisabled?: boolean
}

interface SenderBucket {
  tokens: number
  lastRefillMs: number
  lastSeenMs: number
}

const DEFAULTS = {
  ratePerWindow: 20,
  rateWindowMs: 60_000,
  burstCapacity: 5,
  replayWindowMs: 10 * 60_000,
  maxSenderBuckets: 2_048,
  maxReplayEntries: 4_096,
  cleanupIntervalMs: 30_000,
} as const

function positiveInt(value: number | undefined, fallback: number): number {
  if (!Number.isFinite(value) || value === undefined) return fallback
  return Math.max(1, Math.floor(value))
}

export class IMInboundGuard {
  private static instance: IMInboundGuard | null = null

  private readonly now: () => number
  private readonly ratePerWindow: number
  private readonly rateWindowMs: number
  private readonly burstCapacity: number
  private readonly replayWindowMs: number
  private readonly maxSenderBuckets: number
  private readonly maxReplayEntries: number
  private readonly cleanupIntervalMs: number

  private senderBuckets = new Map<string, SenderBucket>()
  private replayEntries = new Map<string, number>()
  private lastCleanupMs = 0
  private readonly log = LogManager.getInstance()
  private readonly explicitPersistence?: IMInboundGuardPersistence
  private readonly explicitStatePath?: string
  private readonly persistenceDisabled: boolean
  private persistence: IMInboundGuardPersistence | null = null
  private persistenceChecked = false
  private persistenceBlocked = false

  constructor(options: IMInboundGuardOptions = {}) {
    this.now = options.now ?? Date.now
    this.ratePerWindow = positiveInt(options.ratePerWindow, DEFAULTS.ratePerWindow)
    this.rateWindowMs = positiveInt(options.rateWindowMs, DEFAULTS.rateWindowMs)
    this.burstCapacity = positiveInt(options.burstCapacity, DEFAULTS.burstCapacity)
    this.replayWindowMs = Math.max(0, Math.floor(options.replayWindowMs ?? DEFAULTS.replayWindowMs))
    this.maxSenderBuckets = positiveInt(options.maxSenderBuckets, DEFAULTS.maxSenderBuckets)
    this.maxReplayEntries = positiveInt(options.maxReplayEntries, DEFAULTS.maxReplayEntries)
    this.cleanupIntervalMs = positiveInt(options.cleanupIntervalMs, DEFAULTS.cleanupIntervalMs)
    this.explicitPersistence = options.persistence
    this.explicitStatePath = options.statePath
    this.persistenceDisabled = options.persistenceDisabled === true
  }

  static getInstance(): IMInboundGuard {
    if (!IMInboundGuard.instance) IMInboundGuard.instance = new IMInboundGuard()
    return IMInboundGuard.instance
  }

  /** 仅供单测隔离状态 */
  static reset(): void {
    IMInboundGuard.instance = null
  }

  /**
   * 检查并消费一次入站额度。
   *
   * 重放消息不会消耗限流 token；只有准备进入后续权限检查的唯一消息才消费。
   */
  check(
    channelKind: ChannelKind,
    message: ChannelMessage,
    channelId: string = channelKind,
  ): IMInboundGuardDecision {
    const now = this.now()
    if (!this.ensurePersistence(now)) {
      return { allowed: false, reason: 'storage-error' }
    }
    this.maybeCleanup(now)

    const sender = (message.from ?? '').trim()
    const replaySubject = (message.subject ?? '').trim()
    const replayKey = replaySubject
      ? this.stableKey(
          'replay',
          channelId,
          channelKind,
          sender,
          message.to,
          replaySubject,
        )
      : ''

    if (replayKey && this.replayWindowMs > 0) {
      const expiresAt = this.replayEntries.get(replayKey)
      if (expiresAt !== undefined) {
        if (expiresAt > now) return { allowed: false, reason: 'replay' }
        this.replayEntries.delete(replayKey)
      }
    }

    const senderKey = this.stableKey('sender', channelKind, sender)
    const bucket = this.senderBuckets.get(senderKey) ?? {
      tokens: this.burstCapacity,
      lastRefillMs: now,
      lastSeenMs: now,
    }
    const elapsedMs = Math.max(0, now - bucket.lastRefillMs)
    const refillPerMs = this.ratePerWindow / this.rateWindowMs
    bucket.tokens = Math.min(
      this.burstCapacity,
      bucket.tokens + elapsedMs * refillPerMs,
    )
    bucket.lastRefillMs = now
    bucket.lastSeenMs = now

    // 刷新 Map 顺序，容量满时优先淘汰最久未活动的项。
    this.senderBuckets.delete(senderKey)

    if (bucket.tokens < 1) {
      this.senderBuckets.set(senderKey, bucket)
      this.enforceCapacity(this.senderBuckets, this.maxSenderBuckets)
      const retryAfterMs = Math.ceil((1 - bucket.tokens) / refillPerMs)
      return { allowed: false, reason: 'rate-limited', retryAfterMs }
    }

    bucket.tokens -= 1
    this.senderBuckets.set(senderKey, bucket)
    this.enforceCapacity(this.senderBuckets, this.maxSenderBuckets)

    if (replayKey && this.replayWindowMs > 0) {
      this.replayEntries.delete(replayKey)
      this.replayEntries.set(replayKey, now + this.replayWindowMs)
      this.enforceCapacity(this.replayEntries, this.maxReplayEntries)
    }

    if (this.persistence) {
      try {
        this.persistState()
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        this.log.warn('[IMInboundGuard] 状态持久化失败，拒绝本次入站消息', { error: message })
        return { allowed: false, reason: 'storage-error' }
      }
    }

    return { allowed: true }
  }

  /** 可观测性 / 单测用；不包含任何原始用户标识。 */
  getStats(): { senderBuckets: number; replayEntries: number } {
    return {
      senderBuckets: this.senderBuckets.size,
      replayEntries: this.replayEntries.size,
    }
  }

  getPersistenceInfo(): {
    enabled: boolean
    blocked: boolean
    restorable: boolean
  } {
    return {
      enabled: this.persistence !== null,
      blocked: this.persistenceBlocked,
      restorable: this.explicitPersistence !== undefined ||
        this.explicitStatePath !== undefined ||
        defaultIMInboundGuardStatePath() !== null,
    }
  }

  private ensurePersistence(now: number): boolean {
    if (this.persistenceChecked) return !this.persistenceBlocked
    this.persistenceChecked = true
    if (this.persistenceDisabled) return true

    this.persistence = this.explicitPersistence ??
      (this.explicitStatePath
        ? new FileIMInboundGuardPersistence(this.explicitStatePath)
        : this.defaultPersistence())
    if (!this.persistence) return true

    const loaded = this.persistence.load()
    if (loaded.status === 'protected' || loaded.status === 'error') {
      this.persistenceBlocked = true
      this.log.warn('[IMInboundGuard] 持久化状态不可安全写入，入站将 fail-closed', {
        status: loaded.status,
        error: loaded.error,
      })
      return false
    }
    if (loaded.state) {
      for (const entry of loaded.state.senderBuckets) {
        this.senderBuckets.set(entry.key, {
          tokens: Math.min(this.burstCapacity, entry.tokens),
          lastRefillMs: Math.min(now, entry.lastRefillMs),
          lastSeenMs: Math.min(now, entry.lastSeenMs),
        })
      }
      for (const entry of loaded.state.replayEntries) {
        if (entry.expiresAt > now) this.replayEntries.set(entry.key, entry.expiresAt)
      }
      this.enforceCapacity(this.senderBuckets, this.maxSenderBuckets)
      this.enforceCapacity(this.replayEntries, this.maxReplayEntries)
    }
    if (loaded.status === 'recovered') {
      this.log.warn('[IMInboundGuard] 持久化状态已恢复为空状态', {
        error: loaded.error,
      })
    }
    return true
  }

  private defaultPersistence(): IMInboundGuardPersistence | null {
    const statePath = defaultIMInboundGuardStatePath()
    return statePath ? new FileIMInboundGuardPersistence(statePath) : null
  }

  private persistState(): void {
    if (!this.persistence) return
    this.persistence.save({
      senderBuckets: [...this.senderBuckets.entries()].map(([key, bucket]) => ({
        key,
        tokens: bucket.tokens,
        lastRefillMs: bucket.lastRefillMs,
        lastSeenMs: bucket.lastSeenMs,
      })),
      replayEntries: [...this.replayEntries.entries()].map(([key, expiresAt]) => ({
        key,
        expiresAt,
      })),
    })
  }

  private maybeCleanup(now: number): void {
    if (now - this.lastCleanupMs < this.cleanupIntervalMs) return
    this.lastCleanupMs = now

    const senderStaleBefore = now - this.rateWindowMs
    for (const [key, bucket] of this.senderBuckets) {
      if (bucket.lastSeenMs < senderStaleBefore) this.senderBuckets.delete(key)
    }
    for (const [key, expiresAt] of this.replayEntries) {
      if (expiresAt <= now) this.replayEntries.delete(key)
    }
  }

  private enforceCapacity<T>(map: Map<string, T>, maxEntries: number): void {
    while (map.size > maxEntries) {
      const oldest = map.keys().next()
      if (oldest.done) break
      map.delete(oldest.value)
    }
  }

  private stableKey(...parts: string[]): string {
    const hash = createHash('sha256')
    for (const part of parts) {
      hash.update(String(part).slice(0, 1_024))
      hash.update('\0')
    }
    return hash.digest('hex')
  }
}
