import * as fs from 'node:fs'
import * as path from 'node:path'
import { createHash } from 'node:crypto'
import { getHost } from '../platform/runtime'
import { withFileLock } from '../core/fileLock'
import {
  readVersionedJson,
  writeVersionedJson,
} from '../core/persistedJson'

export const IM_WEBHOOK_REPLAY_SCHEMA_VERSION = 1
const HASH_KEY = /^[a-f0-9]{64}$/
const MAX_REPLAY_FILE_BYTES = 8 * 1024 * 1024

interface StoredReplayEntry {
  key: string
  expiresAt: number
}

export type IMWebhookReplayDecision = 'accepted' | 'replay'

export class IMWebhookReplayUnavailableError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'IMWebhookReplayUnavailableError'
  }
}

function parseEntries(value: unknown): StoredReplayEntry[] {
  if (!Array.isArray(value)) {
    throw new IMWebhookReplayUnavailableError('replay entries are not an array')
  }
  const entries = new Map<string, StoredReplayEntry>()
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const record = item as Record<string, unknown>
    if (
      typeof record.key !== 'string' ||
      !HASH_KEY.test(record.key) ||
      typeof record.expiresAt !== 'number' ||
      !Number.isSafeInteger(record.expiresAt) ||
      record.expiresAt < 0
    ) {
      continue
    }
    entries.set(record.key, { key: record.key, expiresAt: record.expiresAt })
  }
  return [...entries.values()]
}

function stableKey(channelKind: string, keyId: string, nonce: string): string {
  return createHash('sha256')
    .update(channelKind)
    .update('\0')
    .update(keyId)
    .update('\0')
    .update(nonce)
    .digest('hex')
}

/**
 * Cross-process replay prevention for signed webhook requests.
 *
 * The file lock covers the check-and-append operation. If two application
 * instances receive the same nonce at the same time, only one can commit the
 * nonce and the other observes it as a replay. Raw nonces and message IDs are
 * never persisted.
 */
export class IMWebhookReplayStore {
  readonly filePath: string
  private readonly lockPath: string
  private readonly maxEntries: number
  private readonly now: () => number

  constructor(options: {
    filePath?: string
    maxEntries?: number
    now?: () => number
  } = {}) {
    this.filePath = options.filePath ?? path.join(
      getHost().getPath('userData'),
      'im-webhook-replay.json',
    )
    this.lockPath = `${this.filePath}.lock`
    this.maxEntries = Math.max(100, options.maxEntries ?? 20_000)
    this.now = options.now ?? Date.now
  }

  async consume(
    channelKind: string,
    keyId: string,
    nonce: string,
    expiresAt: number,
  ): Promise<IMWebhookReplayDecision> {
    if (!Number.isSafeInteger(expiresAt) || expiresAt <= this.now()) {
      throw new IMWebhookReplayUnavailableError('invalid replay expiry')
    }
    const key = stableKey(channelKind, keyId, nonce)

    return withFileLock(this.lockPath, async () => {
      const entries = this.readEntries()
      const now = this.now()
      const live = entries.filter((entry) => entry.expiresAt > now)
      if (live.some((entry) => entry.key === key)) return 'replay'

      live.push({ key, expiresAt })
      const bounded = live.slice(-this.maxEntries)
      this.writeEntries(bounded)
      return 'accepted'
    })
  }

  private readEntries(): StoredReplayEntry[] {
    try {
      const stat = fs.statSync(this.filePath)
      if (stat.size > MAX_REPLAY_FILE_BYTES) {
        throw new IMWebhookReplayUnavailableError('replay store exceeds size limit')
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      if (error instanceof IMWebhookReplayUnavailableError) throw error
      throw new IMWebhookReplayUnavailableError(
        error instanceof Error ? error.message : String(error),
      )
    }

    const result = readVersionedJson(
      this.filePath,
      IM_WEBHOOK_REPLAY_SCHEMA_VERSION,
    )
    if (result.kind === 'missing') return []
    if (result.kind === 'future-schema') {
      throw new IMWebhookReplayUnavailableError(
        'replay store uses a future schema',
      )
    }
    if (result.kind === 'corrupt') {
      throw new IMWebhookReplayUnavailableError(
        'replay store is corrupt and was preserved',
      )
    }
    return parseEntries(result.value?.entries)
  }

  private writeEntries(entries: StoredReplayEntry[]): void {
    writeVersionedJson(
      this.filePath,
      IM_WEBHOOK_REPLAY_SCHEMA_VERSION,
      { entries },
    )
  }
}
