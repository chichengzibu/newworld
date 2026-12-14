import { afterEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  STARTUP_SAFE_MODE_SKIP_TARGETS,
  StartupRecoveryLedger,
} from '../../electron/core/StartupRecovery'

const tempDirs: string[] = []

function createLedgerFile(): string {
  const dir = mkdtempSync(join(tmpdir(), 'nw-startup-recovery-'))
  tempDirs.push(dir)
  return join(dir, 'startup-recovery.json')
}

afterEach(() => {
  StartupRecoveryLedger.setActive(null)
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

describe('StartupRecoveryLedger', () => {
  it('first clean start is normal and persists an in-progress boot marker', () => {
    const filePath = createLedgerFile()
    const ledger = new StartupRecoveryLedger({ filePath, now: () => 1000 })

    const decision = ledger.beginBoot()

    expect(decision).toMatchObject({
      safeMode: false,
      reason: null,
      consecutiveUncleanStarts: 0,
      startedAt: 1000,
    })
    expect(decision.skipped).toEqual([])
    const persisted = JSON.parse(readFileSync(filePath, 'utf8'))
    expect(persisted).toMatchObject({
      bootInProgress: true,
      consecutiveUncleanStarts: 0,
      lastBootStartedAt: 1000,
    })
  })

  it('enters safe mode after two consecutive unclean starts', () => {
    const filePath = createLedgerFile()
    const first = new StartupRecoveryLedger({ filePath, now: () => 1000 })
    expect(first.beginBoot().safeMode).toBe(false)

    const second = new StartupRecoveryLedger({ filePath, now: () => 2000 })
    const secondDecision = second.beginBoot()
    expect(secondDecision.safeMode).toBe(false)
    expect(secondDecision.consecutiveUncleanStarts).toBe(1)

    const third = new StartupRecoveryLedger({ filePath, now: () => 3000 })
    const thirdDecision = third.beginBoot()
    expect(thirdDecision.safeMode).toBe(true)
    expect(thirdDecision.reason).toBe('crash-loop')
    expect(thirdDecision.consecutiveUncleanStarts).toBe(2)
    expect(thirdDecision.skipped).toEqual([...STARTUP_SAFE_MODE_SKIP_TARGETS])
  })

  it('a healthy boot resets the crash-loop counter', () => {
    const filePath = createLedgerFile()
    const first = new StartupRecoveryLedger({ filePath, now: () => 1000 })
    first.beginBoot()

    const second = new StartupRecoveryLedger({ filePath, now: () => 2000 })
    second.beginBoot()
    second.markHealthy()

    const third = new StartupRecoveryLedger({ filePath, now: () => 3000 })
    const decision = third.beginBoot()
    expect(decision.safeMode).toBe(false)
    expect(decision.consecutiveUncleanStarts).toBe(0)
  })

  it('explicit safe mode bypasses optional subsystems without affecting the next healthy launch', () => {
    const filePath = createLedgerFile()
    const ledger = new StartupRecoveryLedger({
      filePath,
      explicitSafeMode: true,
      now: () => 1000,
    })

    const decision = ledger.beginBoot()
    expect(decision.safeMode).toBe(true)
    expect(decision.reason).toBe('explicit')
    expect(ledger.isSkipped('mcp-auto-start')).toBe(true)
    expect(ledger.isSkipped('gateway')).toBe(true)

    ledger.markHealthy()
    const next = new StartupRecoveryLedger({ filePath, now: () => 2000 })
    expect(next.beginBoot().safeMode).toBe(false)
  })

  it('a requested safe-mode restart is consumed once', () => {
    const filePath = createLedgerFile()
    const ledger = new StartupRecoveryLedger({ filePath, now: () => 1000 })
    ledger.requestSafeMode('plugin failed repeatedly')

    const next = new StartupRecoveryLedger({ filePath, now: () => 2000 })
    const decision = next.beginBoot()
    expect(decision.safeMode).toBe(true)
    expect(decision.reason).toBe('requested')
    next.markHealthy()

    const after = new StartupRecoveryLedger({ filePath, now: () => 3000 })
    expect(after.beginBoot().reason).toBeNull()
  })

  it('fatal errors increment failures and can force the current process into safe mode', () => {
    const filePath = createLedgerFile()
    const ledger = new StartupRecoveryLedger({ filePath, now: () => 1000 })
    ledger.beginBoot()
    ledger.markFailed(new Error('bad configuration'))
    expect(ledger.getRuntimeInfo()).toMatchObject({
      safeMode: false,
      consecutiveUncleanStarts: 1,
      lastFailureReason: 'bad configuration',
    })

    const decision = ledger.enterSafeMode(new Error('fallback boot failed'))
    expect(decision.safeMode).toBe(true)
    expect(decision.reason).toBe('fatal-error')
    expect(ledger.isSafeMode()).toBe(true)
    expect(ledger.getRuntimeInfo().lastFailureReason).toBe('fallback boot failed')

    const next = new StartupRecoveryLedger({ filePath, now: () => 2000 })
    expect(next.beginBoot()).toMatchObject({
      safeMode: true,
      reason: 'requested',
    })
  })

  it('markSafeModeReady clears the in-progress marker and breaks the unclean chain', () => {
    const filePath = createLedgerFile()
    const ledger = new StartupRecoveryLedger({
      filePath,
      explicitSafeMode: true,
      now: () => 1000,
    })
    ledger.beginBoot()
    ledger.markFailed('core init failed')
    ledger.markSafeModeReady()

    const persisted = JSON.parse(readFileSync(filePath, 'utf8'))
    expect(persisted.bootInProgress).toBe(false)
    expect(persisted.consecutiveUncleanStarts).toBe(0)

    // A completed safe-mode boot must not re-arm safe mode on the next launch.
    const next = new StartupRecoveryLedger({ filePath, now: () => 2000 })
    expect(next.beginBoot().safeMode).toBe(false)
  })

  it('legacy v1 ledger state migrates to a clean chain instead of re-arming safe mode', () => {
    const filePath = createLedgerFile()
    writeFileSync(
      filePath,
      JSON.stringify({
        schemaVersion: 1,
        bootInProgress: false,
        consecutiveUncleanStarts: 5,
        lastBootStartedAt: 900,
        lastHealthyAt: null,
        lastFailureAt: 950,
        lastFailureReason: 'old crash loop',
        safeModeRequested: false,
        safeModeRequestReason: null,
      }),
      'utf8',
    )
    const ledger = new StartupRecoveryLedger({ filePath, now: () => 1000 })
    const decision = ledger.beginBoot()
    expect(decision.safeMode).toBe(false)
    expect(decision.consecutiveUncleanStarts).toBe(0)
  })

  it('corrupt or missing state falls back to a clean normal start without throwing', () => {
    const filePath = createLedgerFile()
    writeFileSync(filePath, '{not-json', 'utf8')

    const ledger = new StartupRecoveryLedger({ filePath, now: () => 1000 })
    expect(() => ledger.beginBoot()).not.toThrow()
    expect(ledger.getDecision().safeMode).toBe(false)
    expect(existsSync(filePath)).toBe(true)
  })

  it('resetForNormalBoot clears recovery state for an intentional relaunch', () => {
    const filePath = createLedgerFile()
    const ledger = new StartupRecoveryLedger({
      filePath,
      explicitSafeMode: true,
      now: () => 1000,
    })
    ledger.beginBoot()
    ledger.markFailed('broken optional config')
    ledger.resetForNormalBoot()

    const next = new StartupRecoveryLedger({ filePath, now: () => 2000 })
    const decision = next.beginBoot()
    expect(decision.safeMode).toBe(false)
    expect(decision.consecutiveUncleanStarts).toBe(0)
  })
})

describe('StartupRecoveryLedger cancelSafeModeRequest (inc-372)', () => {
  it('cancels a pending request and persists the cleared flag', () => {
    const filePath = createLedgerFile()
    const ledger = new StartupRecoveryLedger({ filePath, now: () => 1000 })
    ledger.requestSafeMode('user-requested safe mode restart (settings)')

    expect(ledger.cancelSafeModeRequest()).toBe(true)

    const persisted = JSON.parse(readFileSync(filePath, 'utf8'))
    expect(persisted.safeModeRequested).toBe(false)
    expect(persisted.safeModeRequestReason).toBeNull()
    expect(ledger.cancelSafeModeRequest()).toBe(false)
  })

  it('is a no-op when no request is pending (idempotent)', () => {
    const filePath = createLedgerFile()
    const ledger = new StartupRecoveryLedger({ filePath, now: () => 1000 })

    expect(ledger.cancelSafeModeRequest()).toBe(false)
    expect(ledger.cancelSafeModeRequest()).toBe(false)
  })

  it('a cancelled request is not consumed by the next boot', () => {
    const filePath = createLedgerFile()
    const ledger = new StartupRecoveryLedger({ filePath, now: () => 1000 })
    ledger.requestSafeMode('user-requested safe mode restart (settings)')
    expect(ledger.cancelSafeModeRequest()).toBe(true)

    const next = new StartupRecoveryLedger({ filePath, now: () => 2000 })
    const decision = next.beginBoot()
    expect(decision.safeMode).toBe(false)
    expect(decision.reason).toBeNull()
  })

  it('control: an uncancelled request still enters safe mode on the next boot', () => {
    const filePath = createLedgerFile()
    const ledger = new StartupRecoveryLedger({ filePath, now: () => 1000 })
    ledger.requestSafeMode('user-requested safe mode restart (settings)')

    const next = new StartupRecoveryLedger({ filePath, now: () => 2000 })
    const decision = next.beginBoot()
    expect(decision.safeMode).toBe(true)
    expect(decision.reason).toBe('requested')
  })
})

describe('StartupRecoveryLedger getRuntimeInfo safe-mode request visibility (inc-373)', () => {
  it('exposes the pending one-shot request state after requestSafeMode', () => {
    const filePath = createLedgerFile()
    const ledger = new StartupRecoveryLedger({ filePath, now: () => 1000 })
    ledger.requestSafeMode('user-requested safe mode restart (settings)')

    expect(ledger.getRuntimeInfo()).toMatchObject({
      safeModeRequested: true,
      safeModeRequestReason: 'user-requested safe mode restart (settings)',
    })
  })

  it('shows the cleared state after cancelSafeModeRequest', () => {
    const filePath = createLedgerFile()
    const ledger = new StartupRecoveryLedger({ filePath, now: () => 1000 })
    ledger.requestSafeMode('user-requested safe mode restart (settings)')
    expect(ledger.cancelSafeModeRequest()).toBe(true)

    expect(ledger.getRuntimeInfo()).toMatchObject({
      safeModeRequested: false,
      safeModeRequestReason: null,
    })
  })

  it('reports no pending request on a clean ledger', () => {
    const filePath = createLedgerFile()
    const ledger = new StartupRecoveryLedger({ filePath, now: () => 1000 })

    expect(ledger.getRuntimeInfo()).toMatchObject({
      safeModeRequested: false,
      safeModeRequestReason: null,
    })
  })
})
