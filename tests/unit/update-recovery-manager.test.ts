// @vitest-environment node
import { spawnSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import * as fs from 'node:fs'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { UpdateRecoveryManager } from '../../electron/core/UpdateRecoveryManager'

class FakeChild extends EventEmitter {
  unref = vi.fn()
}

function fsPath(value: string): string {
  const resolved = path.resolve(value)
  if (process.platform !== 'win32' || resolved.startsWith('\\\\?\\')) return resolved
  return `\\\\?\\${resolved}`
}

function makeInstallDir(root: string): string {
  const installDir = path.join(root, 'install')
  fs.mkdirSync(path.join(installDir, 'resources'), { recursive: true })
  fs.writeFileSync(path.join(installDir, 'NewWorld.exe'), 'fake executable', 'utf8')
  fs.writeFileSync(path.join(installDir, 'resources', 'app.asar'), 'fake asar', 'utf8')
  return installDir
}

describe('UpdateRecoveryManager', () => {
  let root: string
  let installDir: string
  let baseDir: string
  let child: FakeChild
  let spawnImpl: ReturnType<typeof vi.fn>
  let manager: UpdateRecoveryManager

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(tmpdir(), 'nw-update-recovery-'))
    installDir = makeInstallDir(root)
    baseDir = path.join(root, 'user-data', 'update-recovery')
    child = new FakeChild()
    spawnImpl = vi.fn(() => {
      queueMicrotask(() => child.emit('spawn'))
      return child
    })
    manager = new UpdateRecoveryManager({
      baseDir,
      maxSnapshots: 2,
      spawnImpl,
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    })
  })

  afterEach(() => {
    fs.rmSync(fsPath(root), { recursive: true, force: true })
  })

  function prepare(fromVersion: string, toVersion: string): void {
    manager.prepareUpdateSnapshot({
      fromVersion,
      toVersion,
      installDir,
      executableName: 'NewWorld.exe',
    })
  }

  it('copies the complete installed app and persists the pending update', () => {
    prepare('4.5.0-alpha', '4.6.0-alpha')

    const snapshot = manager.getSnapshotDirs()[0]
    expect(fs.readFileSync(path.join(snapshot, 'app', 'NewWorld.exe'), 'utf8')).toBe('fake executable')
    expect(fs.readFileSync(path.join(snapshot, 'app', 'resources', 'app.asar'), 'utf8')).toBe('fake asar')
    expect(fs.existsSync(path.join(snapshot, 'snapshot.json'))).toBe(true)

    const reloaded = new UpdateRecoveryManager({
      baseDir,
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    })
    expect(reloaded.getRuntimeInfo('4.6.0-alpha')).toMatchObject({
      updatePending: true,
      rollbackAvailable: true,
      rollbackTargetVersion: '4.5.0-alpha',
      pendingTargetVersion: '4.6.0-alpha',
    })
  })

  it.skipIf(process.platform !== 'win32')('copies snapshot paths beyond the legacy Windows path limit', () => {
    let deepDir = installDir
    for (let index = 0; index < 7; index++) {
      deepDir = path.join(deepDir, `deep-snapshot-segment-${index}-abcdefghijklmno`)
    }
    expect(deepDir.length).toBeGreaterThan(260)
    fs.mkdirSync(fsPath(deepDir), { recursive: true })
    fs.writeFileSync(fsPath(path.join(deepDir, 'payload.txt')), 'deep payload', 'utf8')

    prepare('4.5.0-alpha', '4.6.0-alpha')

    const snapshot = manager.getSnapshotDirs()[0]
    const copiedPayload = path.join(snapshot, 'app', path.relative(installDir, deepDir), 'payload.txt')
    expect(fs.readFileSync(fsPath(copiedPayload), 'utf8')).toBe('deep payload')
  })

  it.skipIf(process.platform !== 'win32')('grants packaged runtime read access to the rollback snapshot', () => {
    prepare('4.5.0-alpha', '4.6.0-alpha')

    const snapshotApp = path.join(manager.getSnapshotDirs()[0], 'app')
    const result = spawnSync('icacls.exe', [snapshotApp], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 20_000,
    })

    expect(result.status).toBe(0)
    expect(`${result.stdout}\n${result.stderr}`).toContain('ALL APPLICATION PACKAGES')
  })

  it('offers rollback only while running the newly installed version', () => {
    prepare('4.5.0-alpha', '4.6.0-alpha')

    expect(manager.getRuntimeInfo('4.5.0-alpha').rollbackAvailable).toBe(false)
    expect(manager.getRuntimeInfo('4.6.0-alpha').rollbackAvailable).toBe(true)
  })

  it('keeps rollback available until the new version passes the stability window', () => {
    prepare('4.5.0-alpha', '4.6.0-alpha')
    manager.markHealthy('4.6.0-alpha')

    expect(manager.getRuntimeInfo('4.6.0-alpha')).toMatchObject({
      updatePending: true,
      rollbackAvailable: true,
      lastHealthyVersion: null,
    })

    manager.confirmHealthy('4.6.0-alpha')
    expect(manager.getRuntimeInfo('4.6.0-alpha')).toMatchObject({
      updatePending: false,
      rollbackAvailable: false,
      lastHealthyVersion: '4.6.0-alpha',
    })
    expect(manager.getSnapshotDirs()).toHaveLength(1)
  })

  it('a normally booted previous version closes a stale or rolled-back update', () => {
    prepare('4.5.0-alpha', '4.6.0-alpha')
    manager.markHealthy('4.5.0-alpha')

    expect(manager.getRuntimeInfo('4.5.0-alpha')).toMatchObject({
      updatePending: false,
      rollbackAvailable: false,
      lastHealthyVersion: '4.5.0-alpha',
    })
  })

  it('launches the retained executable side-by-side and records the rollback', async () => {
    prepare('4.5.0-alpha', '4.6.0-alpha')

    const result = await manager.launchRollback('4.6.0-alpha')

    expect(result.targetVersion).toBe('4.5.0-alpha')
    expect(result.executablePath).toContain(path.join('snapshots', 'v-4.5.0-alpha', 'app', 'NewWorld.exe'))
    expect(spawnImpl).toHaveBeenCalledWith(
      result.executablePath,
      ['--rollback-boot'],
      expect.objectContaining({
        detached: true,
        env: expect.objectContaining({
          NW_SKIP_UPDATE_CHECK: '1',
          NW_ROLLBACK_BOOT: '1',
        }),
      }),
    )
    expect(manager.getRuntimeInfo('4.6.0-alpha').lastRollbackAt).toBeTypeOf('number')
    expect(manager.isVersionSuppressed('4.6.0-alpha')).toBe(true)
    expect(manager.isVersionSuppressed('4.7.0-alpha')).toBe(false)
  })

  it('passes the active user-data directory to the retained app', async () => {
    const previousSafeMode = process.env.NW_SAFE_MODE
    process.env.NW_SAFE_MODE = '1'
    manager = new UpdateRecoveryManager({
      baseDir,
      userDataDir: path.join(root, 'user-data'),
      maxSnapshots: 2,
      spawnImpl,
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    })
    prepare('4.5.0-alpha', '4.6.0-alpha')

    try {
      const result = await manager.launchRollback('4.6.0-alpha')

      expect(spawnImpl).toHaveBeenCalledWith(
        result.executablePath,
        ['--rollback-boot', `--user-data-dir=${path.join(root, 'user-data')}`],
        expect.objectContaining({
          detached: true,
          env: expect.not.objectContaining({ NW_SAFE_MODE: '1' }),
        }),
      )
    } finally {
      if (previousSafeMode === undefined) {
        delete process.env.NW_SAFE_MODE
      } else {
        process.env.NW_SAFE_MODE = previousSafeMode
      }
    }
  })

  it('automatically rolls back a crash-looping target only once', async () => {
    prepare('4.5.0-alpha', '4.6.0-alpha')
    expect(manager.shouldAttemptAutomaticRollback('4.6.0-alpha')).toBe(true)
    expect(manager.shouldAttemptAutomaticRollback('4.5.0-alpha')).toBe(false)

    await manager.launchRollback('4.6.0-alpha', 'automatic')

    expect(manager.shouldAttemptAutomaticRollback('4.6.0-alpha')).toBe(false)
    expect(manager.getSuppressedVersions()).toContain('4.6.0-alpha')
  })

  it('keeps a rolled-back version suppressed after the previous version boots', async () => {
    prepare('4.5.0-alpha', '4.6.0-alpha')
    await manager.launchRollback('4.6.0-alpha')
    manager.markHealthy('4.5.0-alpha')

    const reloaded = new UpdateRecoveryManager({
      baseDir,
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    })
    expect(reloaded.getRuntimeInfo('4.5.0-alpha').updatePending).toBe(false)
    expect(reloaded.isVersionSuppressed('4.6.0-alpha')).toBe(true)
  })

  it('clears suppression when the same version later passes the stability window', async () => {
    prepare('4.5.0-alpha', '4.6.0-alpha')
    await manager.launchRollback('4.6.0-alpha')
    manager.markHealthy('4.6.0-alpha')
    manager.confirmHealthy('4.6.0-alpha')

    expect(manager.isVersionSuppressed('4.6.0-alpha')).toBe(false)
  })

  it('refuses rollback when the retained executable is missing', async () => {
    prepare('4.5.0-alpha', '4.6.0-alpha')
    const [snapshot] = manager.getSnapshotDirs()
    fs.rmSync(path.join(snapshot, 'app', 'NewWorld.exe'))

    expect(manager.getRuntimeInfo('4.6.0-alpha').rollbackAvailable).toBe(false)
    await expect(manager.launchRollback('4.6.0-alpha')).rejects.toThrow('没有可用于当前版本的回滚快照')
  })

  it('refuses rollback when the snapshot completion marker does not match', () => {
    prepare('4.5.0-alpha', '4.6.0-alpha')
    const [snapshot] = manager.getSnapshotDirs()
    const markerPath = path.join(snapshot, 'snapshot.json')
    const marker = JSON.parse(fs.readFileSync(markerPath, 'utf8'))
    fs.writeFileSync(markerPath, JSON.stringify({ ...marker, version: '9.9.9' }))

    expect(manager.getRuntimeInfo('4.6.0-alpha').rollbackAvailable).toBe(false)
  })

  it('keeps only the latest two previous-version snapshots', () => {
    const setSnapshotAge = (version: string, seconds: number) => {
      const dir = path.join(baseDir, 'snapshots', `v-${version}`)
      const stamp = new Date(1_700_000_000_000 + seconds * 1_000)
      fs.utimesSync(dir, stamp, stamp)
    }

    prepare('4.3.0-alpha', '4.4.0-alpha')
    manager.markHealthy('4.4.0-alpha')
    manager.confirmHealthy('4.4.0-alpha')
    setSnapshotAge('4.3.0-alpha', 1)

    prepare('4.4.0-alpha', '4.5.0-alpha')
    manager.markHealthy('4.5.0-alpha')
    manager.confirmHealthy('4.5.0-alpha')
    setSnapshotAge('4.4.0-alpha', 2)

    prepare('4.5.0-alpha', '4.6.0-alpha')
    manager.markHealthy('4.6.0-alpha')
    manager.confirmHealthy('4.6.0-alpha')

    expect(manager.getSnapshotDirs().map((dir) => path.basename(dir))).toEqual([
      'v-4.4.0-alpha',
      'v-4.5.0-alpha',
    ])
  })

  it('rejects a tampered state file that points outside the snapshot root', () => {
    fs.mkdirSync(baseDir, { recursive: true })
    fs.writeFileSync(path.join(baseDir, 'state.json'), JSON.stringify({
      schemaVersion: 1,
      pending: {
        fromVersion: '4.5.0-alpha',
        toVersion: '4.6.0-alpha',
        snapshotDir: root,
        executableRelativePath: 'app/NewWorld.exe',
        createdAt: Date.now(),
      },
      lastHealthyVersion: null,
      lastHealthyAt: null,
      lastRollbackAt: null,
      lastRollbackFromVersion: null,
      lastRollbackToVersion: null,
    }))

    const tampered = new UpdateRecoveryManager({
      baseDir,
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    })
    expect(tampered.getRuntimeInfo('4.6.0-alpha')).toMatchObject({
      updatePending: false,
      rollbackAvailable: false,
    })
  })
})
