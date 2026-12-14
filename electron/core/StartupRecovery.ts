/**
 * New World - startup recovery ledger
 *
 * Tracks whether the previous process reached a minimal healthy boot. Repeated
 * unclean starts switch the next launch into safe mode, where optional
 * subsystems are skipped while user data and configuration remain available.
 *
 * inc-203: a boot that completes - healthy or safe-mode - breaks the
 * unclean-start chain, so safe mode is a one-boot reprieve instead of a
 * state that silently re-arms on every later launch.
 */

import fs from 'node:fs'
import { cleanupStaleTempFiles, writeFileAtomicSafe } from './atomicWrite'

export const STARTUP_SAFE_MODE_SKIP_TARGETS = [
  'user-skills',
  'built-in-skills',
  'mcp-auto-start',
  'im-channels',
  'gateway',
  'memory-curator',
  'network-attribution',
  'auto-update',
] as const

export type StartupSafeModeSkipTarget = (typeof STARTUP_SAFE_MODE_SKIP_TARGETS)[number]

export type StartupSafeModeReason =
  | 'explicit'
  | 'requested'
  | 'crash-loop'
  | 'fatal-error'

export interface StartupRecoveryDecision {
  safeMode: boolean
  reason: StartupSafeModeReason | null
  consecutiveUncleanStarts: number
  skipped: readonly StartupSafeModeSkipTarget[]
  startedAt: number
}

export interface StartupRecoveryRuntimeInfo extends StartupRecoveryDecision {
  lastHealthyAt: number | null
  lastFailureAt: number | null
  lastFailureReason: string | null
  // inc-373: 安全模式请求状态可见面 —— 一次性请求挂起态透出(持久化既有字段; 取消面对应面)
  safeModeRequested: boolean
  safeModeRequestReason: string | null
}

interface PersistedStartupRecoveryState {
  schemaVersion: 2
  bootInProgress: boolean
  consecutiveUncleanStarts: number
  lastBootStartedAt: number | null
  lastHealthyAt: number | null
  lastFailureAt: number | null
  lastFailureReason: string | null
  safeModeRequested: boolean
  safeModeRequestReason: string | null
}

export interface StartupRecoveryOptions {
  filePath: string
  explicitSafeMode?: boolean
  crashLoopThreshold?: number
  maxConsecutiveUncleanStarts?: number
  now?: () => number
}

const DEFAULT_STATE: PersistedStartupRecoveryState = {
  schemaVersion: 2,
  bootInProgress: false,
  consecutiveUncleanStarts: 0,
  lastBootStartedAt: null,
  lastHealthyAt: null,
  lastFailureAt: null,
  lastFailureReason: null,
  safeModeRequested: false,
  safeModeRequestReason: null,
}

function toSafeCount(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0
  return Math.max(0, Math.floor(value))
}

function normalizeState(raw: unknown): PersistedStartupRecoveryState {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ...DEFAULT_STATE }
  // inc-203 schema v2: legacy v1 ledgers migrate to a clean chain instead of
  // inheriting their crash counter, which would otherwise re-arm safe mode on
  // every launch long after the original failures stopped repeating.
  if ((raw as { schemaVersion?: unknown }).schemaVersion !== 2) return { ...DEFAULT_STATE }
  const candidate = raw as Partial<PersistedStartupRecoveryState>
  return {
    schemaVersion: 2,
    bootInProgress: candidate.bootInProgress === true,
    consecutiveUncleanStarts: toSafeCount(candidate.consecutiveUncleanStarts),
    lastBootStartedAt:
      typeof candidate.lastBootStartedAt === 'number' ? candidate.lastBootStartedAt : null,
    lastHealthyAt:
      typeof candidate.lastHealthyAt === 'number' ? candidate.lastHealthyAt : null,
    lastFailureAt:
      typeof candidate.lastFailureAt === 'number' ? candidate.lastFailureAt : null,
    lastFailureReason:
      typeof candidate.lastFailureReason === 'string' ? candidate.lastFailureReason : null,
    safeModeRequested: candidate.safeModeRequested === true,
    safeModeRequestReason:
      typeof candidate.safeModeRequestReason === 'string'
        ? candidate.safeModeRequestReason
        : null,
  }
}

function normalizeReason(value: string | null | undefined): string | null {
  if (!value) return null
  return value.replace(/\s+/g, ' ').trim().slice(0, 500) || null
}

export class StartupRecoveryLedger {
  private static active: StartupRecoveryLedger | null = null

  private readonly filePath: string
  private readonly explicitSafeMode: boolean
  private readonly crashLoopThreshold: number
  private readonly maxConsecutiveUncleanStarts: number
  private readonly now: () => number
  private state: PersistedStartupRecoveryState
  private decision: StartupRecoveryDecision

  constructor(options: StartupRecoveryOptions) {
    this.filePath = options.filePath
    this.explicitSafeMode = options.explicitSafeMode === true
    this.crashLoopThreshold = Math.max(1, Math.floor(options.crashLoopThreshold ?? 2))
    this.maxConsecutiveUncleanStarts = Math.max(
      this.crashLoopThreshold,
      Math.floor(options.maxConsecutiveUncleanStarts ?? 20),
    )
    this.now = options.now ?? (() => Date.now())
    this.state = this.loadState()
    this.decision = this.normalDecision(this.now())
  }

  static setActive(ledger: StartupRecoveryLedger | null): void {
    StartupRecoveryLedger.active = ledger
  }

  static getActive(): StartupRecoveryLedger | null {
    return StartupRecoveryLedger.active
  }

  static isSafeModeActive(): boolean {
    return StartupRecoveryLedger.active?.isSafeMode() === true
  }

  beginBoot(): StartupRecoveryDecision {
    const now = this.now()

    if (this.state.bootInProgress) {
      this.state.consecutiveUncleanStarts = Math.min(
        this.maxConsecutiveUncleanStarts,
        this.state.consecutiveUncleanStarts + 1,
      )
      this.state.lastFailureAt = now
      this.state.lastFailureReason ??= 'Previous startup did not reach the healthy state'
    }

    let reason: StartupSafeModeReason | null = null
    if (this.explicitSafeMode) {
      reason = 'explicit'
    } else if (this.state.safeModeRequested) {
      reason = 'requested'
      this.state.safeModeRequested = false
      this.state.safeModeRequestReason = null
    } else if (this.state.consecutiveUncleanStarts >= this.crashLoopThreshold) {
      reason = 'crash-loop'
    }

    this.state.bootInProgress = true
    this.state.lastBootStartedAt = now
    this.decision = {
      safeMode: reason !== null,
      reason,
      consecutiveUncleanStarts: this.state.consecutiveUncleanStarts,
      skipped: reason ? [...STARTUP_SAFE_MODE_SKIP_TARGETS] : [],
      startedAt: now,
    }
    this.saveState()
    return this.copyDecision()
  }

  markHealthy(): void {
    const now = this.now()
    this.state.bootInProgress = false
    this.state.consecutiveUncleanStarts = 0
    this.state.lastHealthyAt = now
    this.state.lastFailureAt = null
    this.state.lastFailureReason = null
    this.state.safeModeRequested = false
    this.state.safeModeRequestReason = null
    this.decision = this.normalDecision(now)
    this.saveState()
  }

  markSafeModeReady(): void {
    const now = this.now()
    this.state.bootInProgress = false
    this.state.lastHealthyAt = now
    // inc-203: a completed safe-mode boot also ends the unclean chain; the
    // next launch must start from a normal boot, not re-enter safe mode.
    this.state.consecutiveUncleanStarts = 0
    this.decision = {
      ...this.decision,
      startedAt: now,
    }
    this.saveState()
  }

  markFailed(reason: unknown): void {
    const now = this.now()
    const message = normalizeReason(reason instanceof Error ? reason.message : String(reason))

    if (this.state.bootInProgress) {
      this.state.consecutiveUncleanStarts = Math.min(
        this.maxConsecutiveUncleanStarts,
        this.state.consecutiveUncleanStarts + 1,
      )
    }
    this.state.bootInProgress = false
    this.state.lastFailureAt = now
    this.state.lastFailureReason = message
    this.decision = {
      ...this.decision,
      consecutiveUncleanStarts: this.state.consecutiveUncleanStarts,
    }
    this.saveState()
  }

  enterSafeMode(reason: unknown): StartupRecoveryDecision {
    const now = this.now()
    const message = normalizeReason(reason instanceof Error ? reason.message : String(reason))
    this.state.safeModeRequested = true
    this.state.safeModeRequestReason = message
    this.decision = {
      safeMode: true,
      reason: 'fatal-error',
      consecutiveUncleanStarts: this.state.consecutiveUncleanStarts,
      skipped: [...STARTUP_SAFE_MODE_SKIP_TARGETS],
      startedAt: now,
    }
    this.state.lastFailureAt = now
    this.state.lastFailureReason = message
    this.saveState()
    return this.copyDecision()
  }

  requestSafeMode(reason: unknown): void {
    this.state.safeModeRequested = true
    this.state.safeModeRequestReason = normalizeReason(
      reason instanceof Error ? reason.message : String(reason),
    )
    this.saveState()
  }

  /** inc-372: 取消待处理的安全模式请求(一次性标志面; 诚实返回: 是否有待取消请求)。
   * 非挂起时 no-op 回 false(幂等, 不误导写); 挂起时清标志并落盘 ——
   * 下次启动 beginBoot 不再消费 reason='requested'。 */
  cancelSafeModeRequest(): boolean {
    if (!this.state.safeModeRequested) return false
    this.state.safeModeRequested = false
    this.state.safeModeRequestReason = null
    this.saveState()
    return true
  }

  resetForNormalBoot(): void {
    this.state = {
      ...DEFAULT_STATE,
      lastHealthyAt: this.state.lastHealthyAt,
    }
    this.decision = this.normalDecision(this.now())
    this.saveState()
  }

  isSafeMode(): boolean {
    return this.decision.safeMode
  }

  isSkipped(target: StartupSafeModeSkipTarget): boolean {
    return this.decision.safeMode && this.decision.skipped.includes(target)
  }

  getDecision(): StartupRecoveryDecision {
    return this.copyDecision()
  }

  getRuntimeInfo(): StartupRecoveryRuntimeInfo {
    return {
      ...this.copyDecision(),
      lastHealthyAt: this.state.lastHealthyAt,
      lastFailureAt: this.state.lastFailureAt,
      lastFailureReason: this.state.lastFailureReason,
      safeModeRequested: this.state.safeModeRequested,
      safeModeRequestReason: this.state.safeModeRequestReason,
    }
  }

  private normalDecision(startedAt: number): StartupRecoveryDecision {
    return {
      safeMode: false,
      reason: null,
      consecutiveUncleanStarts: this.state.consecutiveUncleanStarts,
      skipped: [],
      startedAt,
    }
  }

  private copyDecision(): StartupRecoveryDecision {
    return {
      ...this.decision,
      skipped: [...this.decision.skipped],
    }
  }

  private loadState(): PersistedStartupRecoveryState {
    try {
      cleanupStaleTempFiles(this.filePath)
      if (!fs.existsSync(this.filePath)) return { ...DEFAULT_STATE }
      return normalizeState(JSON.parse(fs.readFileSync(this.filePath, 'utf8')))
    } catch {
      return { ...DEFAULT_STATE }
    }
  }

  private saveState(): void {
    writeFileAtomicSafe(
      this.filePath,
      JSON.stringify(this.state, null, 2),
      { fsync: true },
    )
  }
}
