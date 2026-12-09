import * as fs from 'node:fs'
import * as path from 'node:path'
import { writeFileAtomic } from './atomicWrite'

const BLOCKED_KEYS = new Set(['__proto__', 'prototype', 'constructor'])

export type JsonReadKind =
  | 'missing'
  | 'loaded'
  | 'legacy'
  | 'corrupt'
  | 'future-schema'

export interface JsonReadResult {
  kind: JsonReadKind
  value?: Record<string, unknown>
  sourceSchemaVersion?: number
  preservedPath?: string
  error?: string
}

export interface PersistenceHealth {
  status: 'healthy' | 'migrated' | 'recovered' | 'protected' | 'write-error'
  filePath: string
  schemaVersion: number
  sourceSchemaVersion?: number
  preservedPath?: string
  error?: string
  detectedAt: number
}

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

export function assertPlainRecord(
  value: unknown,
  label: string,
): asserts value is Record<string, unknown> {
  if (!isPlainRecord(value)) throw new Error(`${label}必须是 JSON 对象`)
}

function isBlockedKey(key: string): boolean {
  return BLOCKED_KEYS.has(key)
}

/**
 * Clones JSON-compatible data while rejecting prototype-pollution keys.
 * Unknown fields are intentionally preserved for forward compatibility.
 */
export function sanitizeJsonValue<T>(value: T, label = '数据'): T {
  if (value === undefined) return value
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error(`${label}包含非有限数字`)
    return value
  }
  if (Array.isArray(value)) {
    return value.map((item, index) => sanitizeJsonValue(item, `${label}[${index}]`)) as T
  }
  if (!isPlainRecord(value)) throw new Error(`${label}包含不可持久化的值`)

  const out: Record<string, unknown> = {}
  for (const [key, child] of Object.entries(value)) {
    if (isBlockedKey(key)) continue
    if (child === undefined) continue
    out[key] = sanitizeJsonValue(child, `${label}.${key}`)
  }
  return out as T
}

/**
 * Deep-merges defaults without discarding user/forward-version fields.
 * Arrays are treated as atomic values and replaced by the incoming value.
 */
export function mergeWithDefaults<T>(
  defaults: T,
  incoming: unknown,
  label = '配置',
): T {
  if (incoming === undefined) return sanitizeJsonValue(defaults, label)
  if (Array.isArray(defaults) || !isPlainRecord(defaults) || !isPlainRecord(incoming)) {
    return sanitizeJsonValue(incoming as T, label)
  }

  const out: Record<string, unknown> = {}
  const safeIncoming = sanitizeJsonValue(incoming, label)
  for (const [key, value] of Object.entries(defaults)) {
    if (isBlockedKey(key)) continue
    out[key] = mergeWithDefaults(value, safeIncoming[key], `${label}.${key}`)
  }
  for (const [key, value] of Object.entries(safeIncoming)) {
    if (isBlockedKey(key) || Object.prototype.hasOwnProperty.call(out, key)) continue
    out[key] = value
  }
  return out as T
}

function timestamp(): string {
  return new Date().toISOString().replace(/[:.]/g, '-')
}

function uniqueSibling(filePath: string, suffix: string): string {
  const dir = path.dirname(filePath)
  const base = path.basename(filePath)
  let candidate = path.join(dir, `${base}.${suffix}`)
  let seq = 2
  while (fs.existsSync(candidate)) {
    candidate = path.join(dir, `${base}.${suffix}-${seq}`)
    seq++
  }
  return candidate
}

/**
 * Preserves a copy for diagnosis. Corrupt files are moved away so a clean
 * default can be written; future-version files are copied and left in place.
 */
export function preserveJsonFile(
  filePath: string,
  reason: 'corrupt' | 'future-schema' | 'pre-migration',
  schemaVersion?: number,
  move = reason === 'corrupt',
): string {
  if (!fs.existsSync(filePath)) throw new Error(`待保留文件不存在: ${filePath}`)
  const tag = reason === 'future-schema' && schemaVersion !== undefined
    ? `future-v${schemaVersion}`
    : reason
  const target = uniqueSibling(filePath, `${tag}.${timestamp()}`)
  fs.mkdirSync(path.dirname(target), { recursive: true })
  if (move) {
    try {
      fs.renameSync(filePath, target)
      return target
    } catch {
      // A locked source file can still be preserved as a copy.
    }
  }
  fs.copyFileSync(filePath, target, fs.constants.COPYFILE_EXCL)
  return target
}

export function readVersionedJson(
  filePath: string,
  currentSchemaVersion: number,
): JsonReadResult {
  if (!fs.existsSync(filePath)) return { kind: 'missing' }

  let parsed: unknown
  try {
    parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8'))
  } catch (error) {
    let preservedPath: string | undefined
    try {
      preservedPath = preserveJsonFile(filePath, 'corrupt')
    } catch {
      // The original error is more useful; persistence health reports recovery.
    }
    return {
      kind: 'corrupt',
      preservedPath,
      error: error instanceof Error ? error.message : String(error),
    }
  }

  if (!isPlainRecord(parsed)) {
    let preservedPath: string | undefined
    try {
      preservedPath = preserveJsonFile(filePath, 'corrupt')
    } catch {
      // See above.
    }
    return {
      kind: 'corrupt',
      preservedPath,
      error: '根节点必须是 JSON 对象',
    }
  }

  const rawVersion = parsed.schemaVersion
  if (rawVersion === undefined) return { kind: 'legacy', value: parsed }
  if (
    typeof rawVersion !== 'number' ||
    !Number.isInteger(rawVersion) ||
    rawVersion < 1
  ) {
    let preservedPath: string | undefined
    try {
      preservedPath = preserveJsonFile(filePath, 'corrupt')
    } catch {
      // See above.
    }
    return {
      kind: 'corrupt',
      preservedPath,
      error: `schemaVersion 非法: ${String(rawVersion)}`,
    }
  }

  if (rawVersion > currentSchemaVersion) {
    let preservedPath: string | undefined
    try {
      preservedPath = preserveJsonFile(filePath, 'future-schema', rawVersion, false)
    } catch {
      // The caller still blocks writes even if the diagnostic copy fails.
    }
    return {
      kind: 'future-schema',
      value: parsed,
      sourceSchemaVersion: rawVersion,
      preservedPath,
      error: `数据 schemaVersion=${rawVersion} 高于当前支持的 ${currentSchemaVersion}`,
    }
  }

  return {
    kind: 'loaded',
    value: parsed,
    sourceSchemaVersion: rawVersion,
  }
}

export function writeVersionedJson(
  filePath: string,
  currentSchemaVersion: number,
  payload: Record<string, unknown>,
): Record<string, unknown> {
  const safePayload = sanitizeJsonValue(payload, '持久化数据')
  safePayload.schemaVersion = currentSchemaVersion
  writeFileAtomic(filePath, `${JSON.stringify(safePayload, null, 2)}\n`, { encoding: 'utf8' })
  return safePayload
}

export function healthForRead(
  filePath: string,
  currentSchemaVersion: number,
  result: JsonReadResult,
  migrationSnapshot?: string,
): PersistenceHealth {
  const detectedAt = Date.now()
  if (result.kind === 'legacy') {
    return {
      status: 'migrated',
      filePath,
      schemaVersion: currentSchemaVersion,
      sourceSchemaVersion: 1,
      preservedPath: migrationSnapshot,
      detectedAt,
    }
  }
  if (result.kind === 'corrupt') {
    return {
      status: 'recovered',
      filePath,
      schemaVersion: currentSchemaVersion,
      preservedPath: result.preservedPath,
      error: result.error,
      detectedAt,
    }
  }
  if (result.kind === 'future-schema') {
    return {
      status: 'protected',
      filePath,
      schemaVersion: currentSchemaVersion,
      sourceSchemaVersion: result.sourceSchemaVersion,
      preservedPath: result.preservedPath,
      error: result.error,
      detectedAt,
    }
  }
  return {
    status: 'healthy',
    filePath,
    schemaVersion: currentSchemaVersion,
    sourceSchemaVersion: result.sourceSchemaVersion,
    detectedAt,
  }
}

