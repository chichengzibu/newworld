import * as fs from 'node:fs'
import { safeStorage } from 'electron'
import { writeFileAtomic } from './atomicWrite'
import {
  isPlainRecord,
  preserveJsonFile,
  sanitizeJsonValue,
  type PersistenceHealth,
} from './persistedJson'

export const SECURE_STORE_SCHEMA_VERSION = 2

export type SecureJsonReadKind =
  | 'missing'
  | 'loaded'
  | 'legacy'
  | 'plaintext-legacy'
  | 'corrupt'
  | 'future-schema'
  | 'unreadable'

export interface SecureJsonReadResult {
  kind: SecureJsonReadKind
  value?: unknown[]
  sourceSchemaVersion?: number
  preservedPath?: string
  error?: string
}

export function isSecureStorageAvailable(): boolean {
  try {
    return safeStorage?.isEncryptionAvailable?.() === true
  } catch {
    return false
  }
}

function preserveSafely(
  filePath: string,
  reason: 'corrupt' | 'future-schema',
  schemaVersion?: number,
): string | undefined {
  try {
    return preserveJsonFile(filePath, reason, schemaVersion, false)
  } catch {
    return undefined
  }
}

function parseStoredPayload(
  filePath: string,
  text: string,
  itemKey: string,
  currentSchemaVersion: number,
  plaintextLegacy: boolean,
): SecureJsonReadResult {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    return {
      kind: 'corrupt',
      preservedPath: preserveSafely(filePath, 'corrupt'),
      error: error instanceof Error ? error.message : String(error),
    }
  }

  if (Array.isArray(parsed)) {
    return {
      kind: plaintextLegacy ? 'plaintext-legacy' : 'legacy',
      value: parsed,
      sourceSchemaVersion: 1,
    }
  }
  if (!isPlainRecord(parsed)) {
    return {
      kind: 'corrupt',
      preservedPath: preserveSafely(filePath, 'corrupt'),
      error: '根节点必须是数组或 JSON 对象',
    }
  }

  const rawVersion = parsed.schemaVersion
  const items = parsed[itemKey]
  if (rawVersion === undefined && Array.isArray(items)) {
    return {
      kind: plaintextLegacy ? 'plaintext-legacy' : 'legacy',
      value: items,
      sourceSchemaVersion: 1,
    }
  }
  if (
    typeof rawVersion !== 'number' ||
    !Number.isInteger(rawVersion) ||
    rawVersion < 1 ||
    !Array.isArray(items)
  ) {
    return {
      kind: 'corrupt',
      preservedPath: preserveSafely(filePath, 'corrupt'),
      error: '加密配置的 schemaVersion 或条目数组非法',
    }
  }
  if (rawVersion > currentSchemaVersion) {
    return {
      kind: 'future-schema',
      value: items,
      sourceSchemaVersion: rawVersion,
      preservedPath: preserveSafely(filePath, 'future-schema', rawVersion),
      error: `数据 schemaVersion=${rawVersion} 高于当前支持的 ${currentSchemaVersion}`,
    }
  }
  return {
    kind: plaintextLegacy ? 'plaintext-legacy' : 'loaded',
    value: items,
    sourceSchemaVersion: rawVersion,
  }
}

export function readSecureJson(
  filePath: string,
  currentSchemaVersion: number,
  itemKey: string,
): SecureJsonReadResult {
  if (!fs.existsSync(filePath)) return { kind: 'missing' }
  const buf = fs.readFileSync(filePath)

  if (isSecureStorageAvailable()) {
    try {
      const plain = safeStorage.decryptString(buf)
      return parseStoredPayload(filePath, plain, itemKey, currentSchemaVersion, false)
    } catch (decryptError) {
      // Older builds could write plaintext when OS secure storage was
      // temporarily unavailable. Migrate that data instead of discarding it.
      const plaintext = buf.toString('utf-8')
      try {
        JSON.parse(plaintext)
        return parseStoredPayload(filePath, plaintext, itemKey, currentSchemaVersion, true)
      } catch {
        return {
          kind: 'corrupt',
          preservedPath: preserveSafely(filePath, 'corrupt'),
          error: decryptError instanceof Error ? decryptError.message : String(decryptError),
        }
      }
    }
  }

  const plaintext = buf.toString('utf-8')
  try {
    JSON.parse(plaintext)
  } catch (error) {
    return {
      kind: 'unreadable',
      error: error instanceof Error ? error.message : String(error),
    }
  }
  return parseStoredPayload(filePath, plaintext, itemKey, currentSchemaVersion, true)
}

export function writeSecureJson(
  filePath: string,
  currentSchemaVersion: number,
  itemKey: string,
  items: unknown[],
): void {
  const payload = sanitizeJsonValue({
    schemaVersion: currentSchemaVersion,
    [itemKey]: items,
  }, '加密配置')
  const plain = JSON.stringify(payload, null, 2)
  const buf = isSecureStorageAvailable()
    ? safeStorage.encryptString(plain)
    : Buffer.from(plain, 'utf-8')
  writeFileAtomic(filePath, buf)
}

export function healthForSecureRead(
  filePath: string,
  currentSchemaVersion: number,
  result: SecureJsonReadResult,
): PersistenceHealth {
  const detectedAt = Date.now()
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
  if (result.kind === 'unreadable') {
    return {
      status: 'protected',
      filePath,
      schemaVersion: currentSchemaVersion,
      error: result.error ?? '当前环境无法解密该配置文件',
      detectedAt,
    }
  }
  if (result.kind === 'legacy' || result.kind === 'plaintext-legacy') {
    return {
      status: 'migrated',
      filePath,
      schemaVersion: currentSchemaVersion,
      sourceSchemaVersion: result.sourceSchemaVersion,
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

