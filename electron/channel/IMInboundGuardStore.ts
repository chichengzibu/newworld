import * as fs from 'node:fs'
import * as path from 'node:path'
import { getHost, hasHost } from '../platform/runtime'
import {
  preserveJsonFile,
  readVersionedJson,
  writeVersionedJson,
} from '../core/persistedJson'

export const IM_INBOUND_GUARD_SCHEMA_VERSION = 1
const MAX_STATE_FILE_BYTES = 4 * 1024 * 1024
const HASH_KEY = /^[a-f0-9]{64}$/

export interface StoredSenderBucket {
  key: string
  tokens: number
  lastRefillMs: number
  lastSeenMs: number
}

export interface StoredReplayEntry {
  key: string
  expiresAt: number
}

export interface IMInboundGuardState {
  senderBuckets: StoredSenderBucket[]
  replayEntries: StoredReplayEntry[]
}

export type IMInboundGuardStoreStatus =
  | 'missing'
  | 'loaded'
  | 'recovered'
  | 'protected'
  | 'error'

export interface IMInboundGuardStoreLoadResult {
  status: IMInboundGuardStoreStatus
  state?: IMInboundGuardState
  error?: string
}

export interface IMInboundGuardPersistence {
  load(): IMInboundGuardStoreLoadResult
  save(state: IMInboundGuardState): void
}

function isSafeTimestamp(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function parseSenderBuckets(value: unknown): StoredSenderBucket[] | null {
  if (!Array.isArray(value)) return null
  const entries = new Map<string, StoredSenderBucket>()
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const record = item as Record<string, unknown>
    if (
      typeof record.key !== 'string' ||
      !HASH_KEY.test(record.key) ||
      typeof record.tokens !== 'number' ||
      !Number.isFinite(record.tokens) ||
      !isSafeTimestamp(record.lastRefillMs) ||
      !isSafeTimestamp(record.lastSeenMs)
    ) {
      continue
    }
    entries.set(record.key, {
      key: record.key,
      tokens: Math.max(0, record.tokens),
      lastRefillMs: record.lastRefillMs,
      lastSeenMs: record.lastSeenMs,
    })
  }
  return [...entries.values()]
}

function parseReplayEntries(value: unknown): StoredReplayEntry[] | null {
  if (!Array.isArray(value)) return null
  const entries = new Map<string, StoredReplayEntry>()
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const record = item as Record<string, unknown>
    if (
      typeof record.key !== 'string' ||
      !HASH_KEY.test(record.key) ||
      !isSafeTimestamp(record.expiresAt)
    ) {
      continue
    }
    entries.set(record.key, {
      key: record.key,
      expiresAt: record.expiresAt,
    })
  }
  return [...entries.values()]
}

export function defaultIMInboundGuardStatePath(): string | null {
  if (process.env.VITEST) return null
  if (!hasHost()) return null
  return path.join(getHost().getPath('userData'), 'im-inbound-guard.json')
}

export class FileIMInboundGuardPersistence implements IMInboundGuardPersistence {
  private writeBlocked = false

  constructor(private readonly filePath: string) {}

  load(): IMInboundGuardStoreLoadResult {
    if (!fs.existsSync(this.filePath)) return { status: 'missing' }

    try {
      const stat = fs.statSync(this.filePath)
      if (stat.size > MAX_STATE_FILE_BYTES) {
        this.writeBlocked = true
        return {
          status: 'protected',
          error: `入站防重放状态超过 ${MAX_STATE_FILE_BYTES} bytes`,
        }
      }
    } catch (error) {
      return {
        status: 'error',
        error: error instanceof Error ? error.message : String(error),
      }
    }

    const result = readVersionedJson(
      this.filePath,
      IM_INBOUND_GUARD_SCHEMA_VERSION,
    )
    if (result.kind === 'missing') return { status: 'missing' }
    if (result.kind === 'future-schema') {
      this.writeBlocked = true
      return { status: 'protected', error: result.error }
    }
    if (result.kind === 'corrupt') {
      return { status: 'recovered', error: result.error }
    }

    const senderBuckets = parseSenderBuckets(result.value?.senderBuckets)
    const replayEntries = parseReplayEntries(result.value?.replayEntries)
    if (!senderBuckets || !replayEntries) {
      try {
        preserveJsonFile(this.filePath, 'corrupt')
      } catch {
        // A malformed array is still recoverable by starting from an empty state.
      }
      return { status: 'recovered', error: '入站防重放状态数组格式非法' }
    }

    return {
      status: result.kind === 'legacy' ? 'recovered' : 'loaded',
      state: { senderBuckets, replayEntries },
    }
  }

  save(state: IMInboundGuardState): void {
    if (this.writeBlocked) {
      throw new Error('入站防重放状态来自更高 schema，拒绝覆盖')
    }
    writeVersionedJson(
      this.filePath,
      IM_INBOUND_GUARD_SCHEMA_VERSION,
      {
        senderBuckets: state.senderBuckets,
        replayEntries: state.replayEntries,
      },
    )
  }
}
