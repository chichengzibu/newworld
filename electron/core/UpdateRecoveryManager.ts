/**
 * New World - application update recovery
 *
 * Keeps a complete side-by-side snapshot of the currently installed app before
 * electron-updater replaces it. The snapshot is only considered successful
 * after the new version reaches a healthy application boot.
 */

import { spawn, spawnSync, type SpawnOptions } from 'node:child_process'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { cleanupStaleTempFiles, writeFileAtomic } from './atomicWrite'
import { LogManager } from './LogManager'

const STATE_SCHEMA_VERSION = 1
const SNAPSHOT_MARKER = 'snapshot.json'

interface UpdateLogger {
  info(message: string, ...args: unknown[]): void
  warn(message: string, ...args: unknown[]): void
  error(message: string, ...args: unknown[]): void
}

interface PendingUpdate {
  fromVersion: string
  toVersion: string
  snapshotDir: string
  executableRelativePath: string
  createdAt: number
  healthyBootAt: number | null
}

interface PersistedUpdateRecoveryState {
  schemaVersion: 1
  pending: PendingUpdate | null
  lastHealthyVersion: string | null
  lastHealthyAt: number | null
  lastRollbackAt: number | null
  lastRollbackFromVersion: string | null
  lastRollbackToVersion: string | null
  autoRollbackAttemptedTarget: string | null
  suppressedVersions: string[]
}

interface SnapshotMarker {
  schemaVersion: 1
  version: string
  executableRelativePath: string
  createdAt: number
}

export interface UpdateRecoveryRuntimeInfo {
  updatePending: boolean
  currentVersion: string
  rollbackAvailable: boolean
  rollbackTargetVersion: string | null
  pendingTargetVersion: string | null
  lastHealthyVersion: string | null
  lastRollbackAt: number | null
}

export interface PrepareUpdateSnapshotOptions {
  fromVersion: string
  toVersion: string
  installDir: string
  executableName: string
}

export interface UpdateRecoveryManagerOptions {
  baseDir: string
  userDataDir?: string
  logger?: UpdateLogger
  now?: () => number
  maxSnapshots?: number
  spawnImpl?: (command: string, args: readonly string[], options: SpawnOptions) => ChildProcessLike
}

interface ChildProcessLike {
  once(event: 'spawn', listener: () => void): this
  once(event: 'error', listener: (error: Error) => void): this
  unref(): void
}

const DEFAULT_STATE: PersistedUpdateRecoveryState = {
  schemaVersion: STATE_SCHEMA_VERSION,
  pending: null,
  lastHealthyVersion: null,
  lastHealthyAt: null,
  lastRollbackAt: null,
  lastRollbackFromVersion: null,
  lastRollbackToVersion: null,
  autoRollbackAttemptedTarget: null,
  suppressedVersions: [],
}

function createDefaultState(): PersistedUpdateRecoveryState {
  return {
    ...DEFAULT_STATE,
    suppressedVersions: [],
  }
}

function cleanVersion(value: unknown): string {
  return typeof value === 'string' ? value.trim().slice(0, 80) : ''
}

function cleanPathValue(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function cleanVersionList(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return [...new Set(value.map(cleanVersion).filter(Boolean))].slice(-20)
}

function safeVersionSegment(version: string): string {
  return version.replace(/[^a-zA-Z0-9._-]/g, '_').replace(/^\.+$/, '_') || 'unknown'
}

function isWithin(parent: string, child: string): boolean {
  const relative = path.relative(path.resolve(parent), path.resolve(child))
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))
}

function toFsPath(value: string): string {
  const resolved = path.resolve(value)
  if (process.platform !== 'win32' || resolved.startsWith('\\\\?\\')) return resolved
  if (resolved.startsWith('\\\\')) return `\\\\?\\UNC\\${resolved.slice(2)}`
  return `\\\\?\\${resolved}`
}

let snapshotFsImpl: typeof fs | null = null

function snapshotFs(): typeof fs {
  if (snapshotFsImpl) return snapshotFsImpl
  if (process.versions.electron) {
    try {
      snapshotFsImpl = require('original-fs') as typeof fs
      return snapshotFsImpl
    } catch {
      /* Tests and non-Electron hosts fall back to the normal fs module. */
    }
  }
  snapshotFsImpl = fs
  return snapshotFsImpl
}

function copySnapshotTree(sourceDir: string, targetDir: string, excludedRoot: string): void {
  const source = path.resolve(sourceDir)
  if (isWithin(excludedRoot, source)) return
  const sourceFsPath = toFsPath(source)
  const nativeFs = snapshotFs()

  let stat: fs.Stats
  try {
    stat = nativeFs.lstatSync(sourceFsPath)
  } catch (error) {
    throw new Error(`无法读取更新快照源路径：${source} (${String(error)})`)
  }

  if (stat.isSymbolicLink()) {
    throw new Error(`更新快照拒绝符号链接：${source}`)
  }
  if (stat.isDirectory()) {
    try {
      nativeFs.mkdirSync(toFsPath(targetDir), { recursive: true })
    } catch (error) {
      throw new Error(`无法创建更新快照目录：${targetDir} (${String(error)})`)
    }
    for (const entry of nativeFs.readdirSync(sourceFsPath, { withFileTypes: true })) {
      copySnapshotTree(
        path.join(source, entry.name),
        path.join(targetDir, entry.name),
        excludedRoot,
      )
    }
    return
  }
  if (!stat.isFile()) {
    throw new Error(`更新快照不支持的文件类型：${source}`)
  }

  nativeFs.mkdirSync(toFsPath(path.dirname(targetDir)), { recursive: true })
  try {
    nativeFs.copyFileSync(sourceFsPath, toFsPath(targetDir))
  } catch (error) {
    throw new Error(`无法复制更新快照文件：${source} (${String(error)})`)
  }
}

function ensureWindowsSnapshotRuntimeAccess(snapshotDir: string): void {
  if (process.platform !== 'win32') return
  const result = spawnSync(
    'icacls.exe',
    [
      snapshotDir,
      '/grant',
      '*S-1-15-2-1:(OI)(CI)(RX)',
      '/T',
      '/C',
      '/Q',
    ],
    {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 120_000,
    },
  )
  if (result.error || result.status !== 0) {
    const detail = [result.error?.message, result.stderr, result.stdout]
      .filter(Boolean)
      .join(' ')
      .trim()
    throw new Error(`无法授予回滚快照的打包运行时读取权限：${snapshotDir}${detail ? ` (${detail})` : ''}`)
  }
}

export class UpdateRecoveryManager {
  private static active: UpdateRecoveryManager | null = null

  private readonly baseDir: string
  private readonly userDataDir: string | null
  private readonly statePath: string
  private readonly snapshotsDir: string
  private readonly logger: UpdateLogger
  private readonly now: () => number
  private readonly maxSnapshots: number
  private readonly spawnImpl: NonNullable<UpdateRecoveryManagerOptions['spawnImpl']>
  private state: PersistedUpdateRecoveryState

  constructor(options: UpdateRecoveryManagerOptions) {
    this.baseDir = path.resolve(options.baseDir)
    this.userDataDir = options.userDataDir ? path.resolve(options.userDataDir) : null
    this.statePath = path.join(this.baseDir, 'state.json')
    this.snapshotsDir = path.join(this.baseDir, 'snapshots')
    this.logger = options.logger ?? LogManager.getInstance()
    this.now = options.now ?? (() => Date.now())
    this.maxSnapshots = Math.max(1, Math.floor(options.maxSnapshots ?? 2))
    this.spawnImpl =
      options.spawnImpl ??
      ((command, args, spawnOptions) => spawn(command, [...args], spawnOptions))
    this.state = this.loadState()
    this.removeIncompleteSnapshots()
  }

  static setActive(manager: UpdateRecoveryManager | null): void {
    UpdateRecoveryManager.active = manager
  }

  static getActive(): UpdateRecoveryManager | null {
    return UpdateRecoveryManager.active
  }

  /**
   * Snapshot the complete installed app before handing control to NSIS.
   * A failed snapshot throws, and the caller must abort the update rather than
   * installing without a rollback path.
   */
  prepareUpdateSnapshot(options: PrepareUpdateSnapshotOptions): PendingUpdate {
    const fromVersion = cleanVersion(options.fromVersion)
    const toVersion = cleanVersion(options.toVersion)
    const executableName = path.basename(options.executableName)
    const installDir = path.resolve(options.installDir)

    if (!fromVersion || !toVersion) throw new Error('更新快照缺少版本信息')
    if (!executableName || executableName === '.' || executableName === '..') {
      throw new Error('更新快照缺少有效的可执行文件名')
    }
    if (!fs.existsSync(installDir) || !fs.statSync(installDir).isDirectory()) {
      throw new Error(`安装目录不存在：${installDir}`)
    }

    const sourceExecutable = path.join(installDir, executableName)
    if (!fs.existsSync(sourceExecutable)) {
      throw new Error(`安装目录缺少应用可执行文件：${executableName}`)
    }

    fs.mkdirSync(this.snapshotsDir, { recursive: true })
    const snapshotDir = path.join(this.snapshotsDir, `v-${safeVersionSegment(fromVersion)}`)
    this.assertWithin(this.snapshotsDir, snapshotDir)

    if (!this.isCompleteSnapshot(snapshotDir, executableName)) {
      if (fs.existsSync(snapshotDir)) {
        this.assertWithin(this.snapshotsDir, snapshotDir)
        snapshotFs().rmSync(toFsPath(snapshotDir), { recursive: true, force: true })
      }

      const partialDir = fs.mkdtempSync(path.join(this.snapshotsDir, '.partial-'))
      const partialAppDir = path.join(partialDir, 'app')
      try {
        copySnapshotTree(installDir, partialAppDir, this.baseDir)
        const marker: SnapshotMarker = {
          schemaVersion: STATE_SCHEMA_VERSION,
          version: fromVersion,
          executableRelativePath: path.posix.join('app', executableName),
          createdAt: this.now(),
        }
        writeFileAtomic(path.join(partialDir, SNAPSHOT_MARKER), JSON.stringify(marker, null, 2))
        fs.renameSync(partialDir, snapshotDir)
      } catch (error) {
        try {
          snapshotFs().rmSync(toFsPath(partialDir), { recursive: true, force: true })
        } catch {
          /* incomplete snapshot is removed on the next startup */
        }
        throw error
      }
    }
    ensureWindowsSnapshotRuntimeAccess(path.join(snapshotDir, 'app'))

    const pending: PendingUpdate = {
      fromVersion,
      toVersion,
      snapshotDir,
      executableRelativePath: path.posix.join('app', executableName),
      createdAt: this.now(),
      healthyBootAt: null,
    }
    this.state.pending = pending
    this.saveState()
    this.logger.info('[UpdateRecovery] 已保留更新前应用快照', {
      fromVersion,
      toVersion,
      snapshotDir,
    })
    return { ...pending }
  }

  /** A normal boot starts the stability window for the new version. */
  markHealthy(currentVersion: string): void {
    const version = cleanVersion(currentVersion)
    const pending = this.state.pending
    if (!pending) return

    if (version !== pending.fromVersion && version !== pending.toVersion) {
      this.logger.warn('[UpdateRecovery] 当前版本与待确认更新不一致，清理过期状态', {
        currentVersion: version,
        pending,
      })
      this.state.pending = null
      this.saveState()
      this.pruneSnapshots()
      return
    }

    if (version === pending.toVersion) {
      pending.healthyBootAt = this.now()
      this.saveState()
      this.logger.info('[UpdateRecovery] 新版本已完成启动，等待稳定运行窗口', {
        version,
      })
      return
    }

    // The previous version booting normally means the install did not happen
    // or the user already rolled back.
    this.state.pending = null
    this.state.lastHealthyVersion = version
    this.state.lastHealthyAt = this.now()
    this.saveState()
    this.pruneSnapshots()
    this.logger.info('[UpdateRecovery] 更新后健康启动已确认', {
      version,
      rolledBack: true,
    })
  }

  /** Close a pending update only after the caller's stability window. */
  confirmHealthy(currentVersion: string): void {
    const version = cleanVersion(currentVersion)
    const pending = this.state.pending
    if (
      !pending ||
      version !== pending.toVersion ||
      pending.healthyBootAt === null
    ) {
      return
    }

    this.state.pending = null
    this.state.lastHealthyVersion = version
    this.state.lastHealthyAt = this.now()
    this.state.suppressedVersions = this.state.suppressedVersions.filter((item) => item !== version)
    this.saveState()
    this.pruneSnapshots()
    this.logger.info('[UpdateRecovery] 更新稳定性窗口通过', { version })
  }

  getRuntimeInfo(currentVersion: string): UpdateRecoveryRuntimeInfo {
    const version = cleanVersion(currentVersion)
    const pending = this.state.pending
    const executablePath = pending
      ? path.resolve(pending.snapshotDir, ...pending.executableRelativePath.split('/'))
      : null
    const rollbackAvailable =
      pending !== null &&
      version === pending.toVersion &&
      executablePath !== null &&
      isWithin(pending.snapshotDir, executablePath) &&
      this.isCompletePendingSnapshot(pending)

    return {
      updatePending: pending !== null,
      currentVersion: version,
      rollbackAvailable,
      rollbackTargetVersion: rollbackAvailable ? pending.fromVersion : null,
      pendingTargetVersion: pending?.toVersion ?? null,
      lastHealthyVersion: this.state.lastHealthyVersion,
      lastRollbackAt: this.state.lastRollbackAt,
    }
  }

  /**
   * Starts the retained previous version side-by-side. The caller owns app exit
   * and startup-ledger reset after this method confirms the child spawned.
   */
  async launchRollback(
    currentVersion: string,
    reason: 'manual' | 'automatic' = 'manual',
  ): Promise<{ targetVersion: string; executablePath: string }> {
    const runtime = this.getRuntimeInfo(currentVersion)
    const pending = this.state.pending
    if (!runtime.rollbackAvailable || !pending) {
      throw new Error('没有可用于当前版本的回滚快照')
    }

    if (reason === 'automatic') {
      // Persist the single automatic attempt before spawning. If the retained
      // executable is also broken, the next boot must fall back to the manual
      // recovery workbench instead of entering a spawn loop.
      this.state.autoRollbackAttemptedTarget = pending.toVersion
      this.saveState()
    }

    const executablePath = path.resolve(
      pending.snapshotDir,
      ...pending.executableRelativePath.split('/'),
    )
    this.assertWithin(pending.snapshotDir, executablePath)

    const rollbackArgs = [
      '--rollback-boot',
      ...(this.userDataDir ? [`--user-data-dir=${this.userDataDir}`] : []),
    ]
    const rollbackEnv: NodeJS.ProcessEnv = {
      ...process.env,
      NW_SKIP_UPDATE_CHECK: '1',
      NW_ROLLBACK_BOOT: '1',
    }
    delete rollbackEnv.NW_SAFE_MODE
    const child = this.spawnImpl(executablePath, rollbackArgs, {
      detached: true,
      stdio: 'ignore',
      windowsHide: false,
      env: rollbackEnv,
    })

    await this.waitForSpawn(child)
    child.unref()

    this.suppressVersion(pending.toVersion)
    this.state.lastRollbackAt = this.now()
    this.state.lastRollbackFromVersion = pending.toVersion
    this.state.lastRollbackToVersion = pending.fromVersion
    this.saveState()
    this.logger.warn('[UpdateRecovery] 已启动回滚版本', {
      fromVersion: pending.toVersion,
      toVersion: pending.fromVersion,
      executablePath,
    })
    return {
      targetVersion: pending.fromVersion,
      executablePath,
    }
  }

  shouldAttemptAutomaticRollback(currentVersion: string): boolean {
    const pending = this.state.pending
    const version = cleanVersion(currentVersion)
    return (
      pending !== null &&
      version === pending.toVersion &&
      this.state.autoRollbackAttemptedTarget !== pending.toVersion &&
      this.getRuntimeInfo(version).rollbackAvailable
    )
  }

  isVersionSuppressed(version: string): boolean {
    const normalized = cleanVersion(version)
    return Boolean(normalized && this.state.suppressedVersions.includes(normalized))
  }

  getSuppressedVersions(): string[] {
    return [...this.state.suppressedVersions]
  }

  getSnapshotDirs(): string[] {
    if (!fs.existsSync(this.snapshotsDir)) return []
    return fs
      .readdirSync(this.snapshotsDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && entry.name.startsWith('v-'))
      .map((entry) => path.join(this.snapshotsDir, entry.name))
      .sort()
  }

  private waitForSpawn(child: ChildProcessLike): Promise<void> {
    return new Promise((resolve, reject) => {
      let settled = false
      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        reject(new Error('启动回滚版本超时'))
      }, 5_000)
      timer.unref?.()

      child.once('spawn', () => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve()
      })
      child.once('error', (error) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        reject(error)
      })
    })
  }

  private isCompleteSnapshot(snapshotDir: string, executableName: string): boolean {
    try {
      const marker = JSON.parse(
        fs.readFileSync(path.join(snapshotDir, SNAPSHOT_MARKER), 'utf8'),
      ) as Partial<SnapshotMarker>
      const executablePath = path.join(snapshotDir, 'app', executableName)
      return (
        marker.schemaVersion === STATE_SCHEMA_VERSION &&
        marker.executableRelativePath === path.posix.join('app', executableName) &&
        fs.existsSync(executablePath)
      )
    } catch {
      return false
    }
  }

  private isCompletePendingSnapshot(pending: PendingUpdate): boolean {
    try {
      const marker = JSON.parse(
        fs.readFileSync(path.join(pending.snapshotDir, SNAPSHOT_MARKER), 'utf8'),
      ) as Partial<SnapshotMarker>
      const executablePath = path.resolve(
        pending.snapshotDir,
        ...pending.executableRelativePath.split('/'),
      )
      return (
        marker.schemaVersion === STATE_SCHEMA_VERSION &&
        marker.version === pending.fromVersion &&
        marker.executableRelativePath === pending.executableRelativePath &&
        isWithin(pending.snapshotDir, executablePath) &&
        fs.existsSync(executablePath)
      )
    } catch {
      return false
    }
  }

  private pruneSnapshots(): void {
    if (!fs.existsSync(this.snapshotsDir)) return
    const pendingDir = this.state.pending?.snapshotDir
      ? path.resolve(this.state.pending.snapshotDir)
      : null
    const candidates = this.getSnapshotDirs()
      .filter((dir) => path.resolve(dir) !== pendingDir)
      .map((dir) => ({
        dir,
        mtime: fs.statSync(dir).mtimeMs,
      }))
      .sort((a, b) => b.mtime - a.mtime)

    for (const candidate of candidates.slice(this.maxSnapshots)) {
      this.assertWithin(this.snapshotsDir, candidate.dir)
      try {
        snapshotFs().rmSync(toFsPath(candidate.dir), { recursive: true, force: true })
      } catch (error) {
        this.logger.warn('[UpdateRecovery] 清理旧快照失败', {
          dir: candidate.dir,
          error: String(error),
        })
      }
    }
  }

  private suppressVersion(version: string): void {
    const normalized = cleanVersion(version)
    if (!normalized) return
    this.state.suppressedVersions = [
      ...this.state.suppressedVersions.filter((item) => item !== normalized),
      normalized,
    ].slice(-20)
  }

  private removeIncompleteSnapshots(): void {
    if (!fs.existsSync(this.snapshotsDir)) return
    for (const entry of fs.readdirSync(this.snapshotsDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || !entry.name.startsWith('.partial-')) continue
      const target = path.join(this.snapshotsDir, entry.name)
      this.assertWithin(this.snapshotsDir, target)
      try {
        snapshotFs().rmSync(toFsPath(target), { recursive: true, force: true })
      } catch {
        /* best-effort cleanup */
      }
    }
  }

  private assertWithin(parent: string, child: string): void {
    if (!isWithin(parent, child)) throw new Error(`更新恢复路径越界：${child}`)
  }

  private loadState(): PersistedUpdateRecoveryState {
    try {
      cleanupStaleTempFiles(this.statePath)
      if (!fs.existsSync(this.statePath)) return createDefaultState()
      const parsed = JSON.parse(fs.readFileSync(this.statePath, 'utf8')) as Partial<PersistedUpdateRecoveryState>
      const pending = this.normalizePending(parsed.pending)
      return {
        schemaVersion: STATE_SCHEMA_VERSION,
        pending,
        lastHealthyVersion: cleanVersion(parsed.lastHealthyVersion) || null,
        lastHealthyAt: typeof parsed.lastHealthyAt === 'number' ? parsed.lastHealthyAt : null,
        lastRollbackAt: typeof parsed.lastRollbackAt === 'number' ? parsed.lastRollbackAt : null,
        lastRollbackFromVersion: cleanVersion(parsed.lastRollbackFromVersion) || null,
        lastRollbackToVersion: cleanVersion(parsed.lastRollbackToVersion) || null,
        autoRollbackAttemptedTarget:
          cleanVersion(parsed.autoRollbackAttemptedTarget) || null,
        suppressedVersions: cleanVersionList(parsed.suppressedVersions),
      }
    } catch {
      return createDefaultState()
    }
  }

  private normalizePending(value: unknown): PendingUpdate | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null
    const candidate = value as Partial<PendingUpdate>
    const fromVersion = cleanVersion(candidate.fromVersion)
    const toVersion = cleanVersion(candidate.toVersion)
    const snapshotDir = cleanPathValue(candidate.snapshotDir)
    const executableRelativePath = path.posix.normalize(
      cleanVersion(candidate.executableRelativePath).replace(/\\/g, '/'),
    )
    if (!fromVersion || !toVersion || !snapshotDir || !executableRelativePath) return null
    if (
      executableRelativePath === '..' ||
      executableRelativePath.startsWith('../') ||
      path.posix.isAbsolute(executableRelativePath)
    ) {
      return null
    }

    const resolvedSnapshot = path.resolve(snapshotDir)
    if (!isWithin(this.snapshotsDir, resolvedSnapshot)) return null
    return {
      fromVersion,
      toVersion,
      snapshotDir: resolvedSnapshot,
      executableRelativePath,
      createdAt: typeof candidate.createdAt === 'number' ? candidate.createdAt : 0,
      healthyBootAt:
        typeof candidate.healthyBootAt === 'number' ? candidate.healthyBootAt : null,
    }
  }

  private saveState(): void {
    fs.mkdirSync(this.baseDir, { recursive: true })
    writeFileAtomic(this.statePath, JSON.stringify(this.state, null, 2), { fsync: true })
  }
}
