import * as fs from 'node:fs'
import * as path from 'node:path'
import { writeFileAtomic } from './atomicWrite'
import { isPlainRecord, sanitizeJsonValue } from './persistedJson'

export const LEGACY_USER_DATA_DIR_NAME = 'pipiclaw'
export const USER_DATA_MIGRATION_MARKER = 'legacy-userdata-migration.json'
export const LEGACY_USER_DATA_MIGRATION_VERSION = 1

const BLOCKED_JSON_KEYS = new Set(['__proto__', 'prototype', 'constructor'])
const MAX_JSON_MERGE_BYTES = 64 * 1024 * 1024
const STALE_LOCK_MS = 10 * 60_000

const EXCLUDED_TOP_LEVEL = new Set([
  'Cache',
  'Code Cache',
  'GPUCache',
  'DawnCache',
  'DawnGraphiteCache',
  'DawnWebGPUCache',
  'GrShaderCache',
  'ShaderCache',
  'blob_storage',
  'Crashpad',
  'Network',
  'Session Storage',
  'Shared Dictionary',
  'Dictionaries',
  'DevToolsActivePort',
  'SingletonLock',
  'SingletonCookie',
  'SingletonSocket',
  'lockfile',
  'legacy-migration',
  USER_DATA_MIGRATION_MARKER,
])

export type LegacyUserDataMigrationStatus =
  | 'migrated'
  | 'merged'
  | 'already-migrated'
  | 'not-needed'
  | 'skipped-explicit-user-data'
  | 'locked'
  | 'failed'

export interface LegacyUserDataMigrationResult {
  status: LegacyUserDataMigrationStatus
  sourceDir: string
  targetDir: string
  markerPath: string
  fallbackUserDataDir?: string
  backupDir?: string
  copiedFiles: number
  copiedBytes: number
  preservedConflicts: number
  skippedSymlinks: number
  error?: string
}

export interface LegacyUserDataMigrationOptions {
  appDataDir: string
  currentUserDataDir: string
  explicitUserDataDir?: boolean
  now?: () => Date
}

interface MigrationStats {
  copiedFiles: number
  copiedBytes: number
  preservedConflicts: number
  skippedSymlinks: number
}

interface ConflictIndex {
  count: number
  entries: string[]
  truncated: boolean
}

const MAX_CONFLICT_ENTRIES = 5_000

function resolvePath(value: string): string {
  return path.resolve(value)
}

function samePath(left: string, right: string): boolean {
  const a = path.normalize(left)
  const b = path.normalize(right)
  return process.platform === 'win32'
    ? a.toLowerCase() === b.toLowerCase()
    : a === b
}

function timestamp(now: Date): string {
  return now.toISOString().replace(/[:.]/g, '-')
}

function isDirectory(dir: string): boolean {
  try {
    return fs.statSync(dir).isDirectory()
  } catch {
    return false
  }
}

function markerIsComplete(markerPath: string): boolean {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(markerPath, 'utf-8'))
    return isPlainRecord(parsed)
      && parsed.schemaVersion === LEGACY_USER_DATA_MIGRATION_VERSION
      && parsed.status === 'complete'
  } catch {
    return false
  }
}

function shouldCopy(relativePath: string): boolean {
  if (!relativePath) return true
  const parts = relativePath.split(path.sep)
  if (EXCLUDED_TOP_LEVEL.has(parts[0])) return false
  const base = parts[parts.length - 1]
  if (base.endsWith('.lock') || base === 'LOCK') return false
  return true
}

function ensureParent(filePath: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
}

function copyFileExclusive(source: string, target: string): number {
  ensureParent(target)
  fs.copyFileSync(source, target, fs.constants.COPYFILE_EXCL)
  return fs.statSync(target).size
}

function copyRawTree(source: string, target: string): void {
  const stat = fs.lstatSync(source)
  if (stat.isSymbolicLink()) return
  if (stat.isDirectory()) {
    fs.mkdirSync(target, { recursive: true })
    for (const name of fs.readdirSync(source)) {
      copyRawTree(path.join(source, name), path.join(target, name))
    }
    return
  }
  if (stat.isFile()) {
    try {
      copyFileExclusive(source, target)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
  }
}

function mergeTree(
  sourceRoot: string,
  targetRoot: string,
  stats: MigrationStats,
  conflicts: ConflictIndex,
  relativePath = '',
): void {
  if (relativePath && !shouldCopy(relativePath)) return

  const source = relativePath ? path.join(sourceRoot, relativePath) : sourceRoot
  const target = relativePath ? path.join(targetRoot, relativePath) : targetRoot
  const stat = fs.lstatSync(source)

  if (stat.isSymbolicLink()) {
    stats.skippedSymlinks += 1
    return
  }

  if (stat.isDirectory()) {
    if (fs.existsSync(target) && !fs.statSync(target).isDirectory()) {
      addConflict(conflicts, relativePath)
      stats.preservedConflicts += 1
      return
    }
    fs.mkdirSync(target, { recursive: true })
    for (const name of fs.readdirSync(source)) {
      mergeTree(
        sourceRoot,
        targetRoot,
        stats,
        conflicts,
        relativePath ? path.join(relativePath, name) : name,
      )
    }
    return
  }

  if (!stat.isFile()) return

  if (fs.existsSync(target)) {
    addConflict(conflicts, relativePath)
    stats.preservedConflicts += 1
    return
  }

  stats.copiedBytes += copyFileExclusive(source, target)
  stats.copiedFiles += 1
}

function addConflict(conflicts: ConflictIndex, relativePath: string): void {
  conflicts.count += 1
  if (conflicts.entries.length < MAX_CONFLICT_ENTRIES) {
    conflicts.entries.push(relativePath)
  } else {
    conflicts.truncated = true
  }
}

function parseJsonFile(filePath: string): Record<string, unknown> | null {
  try {
    const stat = fs.statSync(filePath)
    if (!stat.isFile() || stat.size > MAX_JSON_MERGE_BYTES) return null
    const parsed: unknown = JSON.parse(fs.readFileSync(filePath, 'utf-8'))
    return isPlainRecord(parsed) ? parsed : null
  } catch {
    return null
  }
}

function mergeMissing(
  current: unknown,
  legacy: unknown,
): unknown {
  if (current === undefined) return legacy
  if (isPlainRecord(current) && isPlainRecord(legacy)) {
    const merged: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(current)) {
      if (!BLOCKED_JSON_KEYS.has(key)) merged[key] = value
    }
    for (const [key, value] of Object.entries(legacy)) {
      if (BLOCKED_JSON_KEYS.has(key) || Object.prototype.hasOwnProperty.call(merged, key)) {
        continue
      }
      merged[key] = value
    }
    return merged
  }
  return current
}

function conversationKey(value: unknown): string {
  if (isPlainRecord(value) && typeof value.id === 'string' && value.id) {
    return `id:${value.id}`
  }
  try {
    return `json:${JSON.stringify(value)}`
  } catch {
    return `value:${String(value)}`
  }
}

function mergeConversations(
  current: unknown,
  legacy: unknown,
): unknown[] {
  const output: unknown[] = []
  const seen = new Set<string>()
  for (const list of [current, legacy]) {
    if (!Array.isArray(list)) continue
    for (const conversation of list) {
      const key = conversationKey(conversation)
      if (seen.has(key)) continue
      seen.add(key)
      output.push(conversation)
    }
  }
  return output
}

function backupTargetFile(target: string, backupRoot: string, relativePath: string): void {
  if (!fs.existsSync(target)) return
  copyRawTree(target, path.join(backupRoot, 'target', relativePath))
}

function mergeStructuredJson(
  sourceRoot: string,
  targetRoot: string,
  backupRoot: string,
  relativePath: string,
  merge: (current: Record<string, unknown>, legacy: Record<string, unknown>) => Record<string, unknown>,
): boolean {
  const source = path.join(sourceRoot, relativePath)
  const target = path.join(targetRoot, relativePath)
  if (!fs.existsSync(source) || !fs.existsSync(target)) return false

  const legacy = parseJsonFile(source)
  const current = parseJsonFile(target)
  if (!legacy || !current) return false

  const merged = sanitizeJsonValue(merge(current, legacy), 'legacy userData JSON')
  backupTargetFile(target, backupRoot, relativePath)
  writeFileAtomic(target, `${JSON.stringify(merged, null, 2)}\n`)
  return true
}

function mergeChatJson(
  sourceRoot: string,
  targetRoot: string,
  backupRoot: string,
): boolean {
  return mergeStructuredJson(sourceRoot, targetRoot, backupRoot, 'chat.json', (current, legacy) => {
    const merged = mergeMissing(current, legacy) as Record<string, unknown>
    const conversations = mergeConversations(current.conversations, legacy.conversations)
    if (conversations.length > 0) merged.conversations = conversations
    if (isPlainRecord(current.settings) && isPlainRecord(legacy.settings)) {
      merged.settings = mergeMissing(current.settings, legacy.settings)
    }
    return merged
  })
}

function mergeConfigJson(
  sourceRoot: string,
  targetRoot: string,
  backupRoot: string,
): boolean {
  return mergeStructuredJson(sourceRoot, targetRoot, backupRoot, 'config.json', (current, legacy) => (
    mergeMissing(current, legacy) as Record<string, unknown>
  ))
}

function writeConflictIndex(
  backupDir: string,
  sourceDir: string,
  targetDir: string,
  conflicts: ConflictIndex,
  now: Date,
): void {
  if (conflicts.count === 0) return
  writeFileAtomic(path.join(backupDir, 'conflicts.json'), `${JSON.stringify({
    schemaVersion: 1,
    sourceDir,
    targetDir,
    createdAt: now.toISOString(),
    total: conflicts.count,
    listed: conflicts.entries.length,
    truncated: conflicts.truncated,
    conflicts: conflicts.entries,
  }, null, 2)}\n`)
}

function acquireLock(lockPath: string, now: Date): number | null {
  ensureParent(lockPath)
  try {
    return fs.openSync(lockPath, 'wx')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    try {
      const stat = fs.statSync(lockPath)
      if (now.getTime() - stat.mtimeMs >= STALE_LOCK_MS) {
        fs.unlinkSync(lockPath)
        return fs.openSync(lockPath, 'wx')
      }
    } catch {
      return null
    }
    return null
  }
}

function writeMarker(
  markerPath: string,
  sourceDir: string,
  targetDir: string,
  backupDir: string | undefined,
  stats: MigrationStats,
  now: Date,
): void {
  writeFileAtomic(markerPath, `${JSON.stringify({
    schemaVersion: LEGACY_USER_DATA_MIGRATION_VERSION,
    status: 'complete',
    sourceDir,
    targetDir,
    backupDir,
    completedAt: now.toISOString(),
    copiedFiles: stats.copiedFiles,
    copiedBytes: stats.copiedBytes,
    preservedConflicts: stats.preservedConflicts,
    skippedSymlinks: stats.skippedSymlinks,
  }, null, 2)}\n`)
}

/**
 * Copies the pre-rename `%APPDATA%\\pipiclaw` profile into the current
 * `new-world` profile before any store initializes. The legacy directory is
 * always retained. Existing target files win; missing target files are copied
 * and conflicting legacy files are preserved under `legacy-migration`.
 */
export function migrateLegacyUserData(
  options: LegacyUserDataMigrationOptions,
): LegacyUserDataMigrationResult {
  const appDataDir = resolvePath(options.appDataDir)
  const sourceDir = path.join(appDataDir, LEGACY_USER_DATA_DIR_NAME)
  const targetDir = resolvePath(options.currentUserDataDir)
  const markerPath = path.join(targetDir, USER_DATA_MIGRATION_MARKER)
  const base: LegacyUserDataMigrationResult = {
    status: 'not-needed',
    sourceDir,
    targetDir,
    markerPath,
    copiedFiles: 0,
    copiedBytes: 0,
    preservedConflicts: 0,
    skippedSymlinks: 0,
  }

  if (options.explicitUserDataDir) {
    return { ...base, status: 'skipped-explicit-user-data' }
  }
  if (samePath(sourceDir, targetDir) || !isDirectory(sourceDir)) {
    return base
  }
  if (markerIsComplete(markerPath)) {
    return { ...base, status: 'already-migrated' }
  }

  const now = (options.now ?? (() => new Date()))()
  const lockPath = path.join(appDataDir, `.${path.basename(targetDir)}.legacy-migration.lock`)
  const lock = acquireLock(lockPath, now)
  if (lock === null) {
    return {
      ...base,
      status: 'locked',
      fallbackUserDataDir: sourceDir,
    }
  }

  const stats: MigrationStats = {
    copiedFiles: 0,
    copiedBytes: 0,
    preservedConflicts: 0,
    skippedSymlinks: 0,
  }
  const conflicts: ConflictIndex = {
    count: 0,
    entries: [],
    truncated: false,
  }
  const targetExisted = isDirectory(targetDir) && fs.readdirSync(targetDir).length > 0
  const possibleBackupDir = targetExisted
    ? path.join(targetDir, 'legacy-migration', `pipiclaw-${timestamp(now)}`)
    : undefined
  let backupDir: string | undefined

  try {
    fs.mkdirSync(targetDir, { recursive: true })
    mergeTree(sourceDir, targetDir, stats, conflicts)
    if (possibleBackupDir) {
      mergeChatJson(sourceDir, targetDir, possibleBackupDir)
      mergeConfigJson(sourceDir, targetDir, possibleBackupDir)
      writeConflictIndex(possibleBackupDir, sourceDir, targetDir, conflicts, now)
    }
    backupDir = possibleBackupDir && fs.existsSync(possibleBackupDir)
      ? possibleBackupDir
      : undefined
    writeMarker(markerPath, sourceDir, targetDir, backupDir, stats, now)
    return {
      ...base,
      status: targetExisted ? 'merged' : 'migrated',
      backupDir,
      copiedFiles: stats.copiedFiles,
      copiedBytes: stats.copiedBytes,
      preservedConflicts: stats.preservedConflicts,
      skippedSymlinks: stats.skippedSymlinks,
    }
  } catch (error) {
    return {
      ...base,
      status: 'failed',
      fallbackUserDataDir: sourceDir,
      backupDir,
      copiedFiles: stats.copiedFiles,
      copiedBytes: stats.copiedBytes,
      preservedConflicts: stats.preservedConflicts,
      skippedSymlinks: stats.skippedSymlinks,
      error: error instanceof Error ? error.message : String(error),
    }
  } finally {
    try {
      fs.closeSync(lock)
    } catch {
      // The migration result is more useful than a lock cleanup error.
    }
    try {
      fs.unlinkSync(lockPath)
    } catch {
      // A stale lock is reclaimed on a later launch.
    }
  }
}
