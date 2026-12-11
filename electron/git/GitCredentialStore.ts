import * as fs from 'node:fs'
import * as path from 'node:path'
import { randomBytes } from 'node:crypto'
import { getHost } from '../platform/runtime'
import { withFileLock } from '../core/fileLock'
import {
  SECURE_STORE_SCHEMA_VERSION,
  healthForSecureRead,
  isSecureStorageAvailable,
  readSecureJson,
  writeSecureJson,
} from '../core/secureJsonStore'
import {
  isPlainRecord,
  sanitizeJsonValue,
  type PersistenceHealth,
} from '../core/persistedJson'

export const GIT_CREDENTIAL_ITEM_KEY = 'credentials'
export const MAX_GIT_CREDENTIALS = 32
const MAX_USERNAME_LENGTH = 256
const MAX_SECRET_LENGTH = 8192
const MAX_PATH_PREFIX_LENGTH = 512
const MAX_LABEL_LENGTH = 128
const ID_PATTERN = /^git_[A-Za-z0-9_-]{8,80}$/

function hasControlCharacters(value: string): boolean {
  return [...value].some((character) => {
    const code = character.codePointAt(0) ?? 0
    return code < 0x20 || code === 0x7f
  })
}

export interface GitCredentialRecord {
  id: string
  origin: string
  pathPrefix: string
  username: string
  secret: string
  label?: string
  createdAt: number
  updatedAt: number
}

export interface GitCredentialInput {
  id?: string
  origin: string
  pathPrefix?: string
  username: string
  secret: string
  label?: string
}

export interface GitCredentialView {
  id: string
  origin: string
  pathPrefix: string
  username: string
  label?: string
  hasSecret: true
  createdAt: number
  updatedAt: number
}

function safeTimestamp(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function normalizeOrigin(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error('Git credential origin is required')
  }
  let parsed: URL
  try {
    parsed = new URL(value.trim())
  } catch {
    throw new Error('Git credential origin must be an absolute HTTPS origin')
  }
  if (parsed.protocol !== 'https:') {
    throw new Error('Git credential origin must use HTTPS')
  }
  if (parsed.username || parsed.password) {
    throw new Error('Git credential origin must not contain user information')
  }
  if (parsed.pathname !== '/' || parsed.search || parsed.hash) {
    throw new Error('Git credential origin must not contain a path, query or fragment')
  }
  return parsed.origin
}

function normalizePathPrefix(value: unknown): string {
  if (value === undefined || value === null || value === '') return '/'
  if (typeof value !== 'string') throw new Error('Git credential path prefix is invalid')
  const prefix = value.trim()
  if (
    prefix.length > MAX_PATH_PREFIX_LENGTH ||
    !prefix.startsWith('/') ||
    prefix.includes('?') ||
    prefix.includes('#') ||
    prefix.includes('\\') ||
    prefix.split('/').some((segment) => segment === '..')
  ) {
    throw new Error('Git credential path prefix is invalid')
  }
  return prefix.length > 1 ? prefix.replace(/\/+$/, '') : '/'
}

function normalizeLabel(value: unknown): string | undefined {
  if (value === undefined || value === null || value === '') return undefined
  if (typeof value !== 'string') throw new Error('Git credential label is invalid')
  const label = value.trim()
  if (!label || label.length > MAX_LABEL_LENGTH || hasControlCharacters(label)) {
    throw new Error('Git credential label is invalid')
  }
  return label
}

function normalizeUsername(value: unknown): string {
  if (typeof value !== 'string') throw new Error('Git credential username is required')
  const username = value.trim()
  if (
    !username ||
    username.length > MAX_USERNAME_LENGTH ||
    username.includes(':') ||
    hasControlCharacters(username)
  ) {
    throw new Error('Git credential username is invalid')
  }
  return username
}

function normalizeSecret(value: unknown): string {
  if (typeof value !== 'string' || !value) {
    throw new Error('Git credential secret is required')
  }
  if (value.length > MAX_SECRET_LENGTH || hasControlCharacters(value)) {
    throw new Error('Git credential secret is invalid')
  }
  return value
}

function normalizeRecord(value: unknown, index = 0): GitCredentialRecord {
  if (!isPlainRecord(value)) {
    throw new Error(`Git credential[${index}] must be an object`)
  }
  const id = typeof value.id === 'string' ? value.id.trim() : ''
  if (!ID_PATTERN.test(id)) throw new Error(`Git credential[${index}].id is invalid`)
  if (!safeTimestamp(value.createdAt)) {
    throw new Error(`Git credential[${index}].createdAt is invalid`)
  }
  if (!safeTimestamp(value.updatedAt)) {
    throw new Error(`Git credential[${index}].updatedAt is invalid`)
  }
  const label = normalizeLabel(value.label)
  return {
    id,
    origin: normalizeOrigin(value.origin),
    pathPrefix: normalizePathPrefix(value.pathPrefix),
    username: normalizeUsername(value.username),
    secret: normalizeSecret(value.secret),
    ...(label ? { label } : {}),
    createdAt: value.createdAt,
    updatedAt: value.updatedAt,
  }
}

function cloneRecord(record: GitCredentialRecord): GitCredentialRecord {
  return { ...record }
}

function cloneView(record: GitCredentialRecord): GitCredentialView {
  return {
    id: record.id,
    origin: record.origin,
    pathPrefix: record.pathPrefix,
    username: record.username,
    ...(record.label ? { label: record.label } : {}),
    hasSecret: true,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  }
}

function pathMatches(pathname: string, prefix: string): boolean {
  if (prefix === '/') return true
  return pathname === prefix || pathname.startsWith(`${prefix}/`)
}

export class GitCredentialStore {
  private records: GitCredentialRecord[] = []
  private writeBlocked = false
  private health: PersistenceHealth | null = null
  private readonly storePath: string
  private readonly lockPath: string

  constructor(storePath?: string) {
    this.storePath = storePath ??
      path.join(getHost().getPath('userData'), 'git-credentials.json.enc')
    this.lockPath = `${this.storePath}.lock`
    this.reloadFromDisk()
  }

  list(): GitCredentialView[] {
    return this.records.map(cloneView)
  }

  async save(input: GitCredentialInput): Promise<GitCredentialView> {
    if (!isSecureStorageAvailable()) {
      throw new Error('Git credential storage requires OS encryption support')
    }

    let saved: GitCredentialRecord | undefined
    await withFileLock(this.lockPath, async () => {
      this.reloadFromDisk()
      if (this.writeBlocked) {
        throw new Error('Git credential storage is protected from writes')
      }
      const now = Date.now()
      const existing = input.id
        ? this.records.find((record) => record.id === input.id)
        : undefined
      if (input.id && !existing) throw new Error('Git credential does not exist')
      const id = existing?.id ??
        `git_${Date.now().toString(36)}_${randomBytes(8).toString('base64url')}`
      const origin = normalizeOrigin(input.origin)
      const pathPrefix = normalizePathPrefix(input.pathPrefix)
      const duplicate = this.records.find((record) =>
        record.id !== id &&
        record.origin === origin &&
        record.pathPrefix === pathPrefix,
      )
      if (duplicate) {
        throw new Error('A Git credential already exists for this origin and path')
      }
      const record: GitCredentialRecord = {
        id,
        origin,
        pathPrefix,
        username: normalizeUsername(input.username),
        secret: normalizeSecret(input.secret),
        ...(normalizeLabel(input.label) ? { label: normalizeLabel(input.label) } : {}),
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      }
      const next = existing
        ? this.records.map((candidate) => candidate.id === id ? record : candidate)
        : [...this.records, record]
      if (next.length > MAX_GIT_CREDENTIALS) {
        throw new Error(`Git credential limit exceeded (max ${MAX_GIT_CREDENTIALS})`)
      }
      this.records = next
      this.persistUnlocked()
      saved = record
    })

    return cloneView(saved as GitCredentialRecord)
  }

  async remove(id: string): Promise<boolean> {
    const targetId = typeof id === 'string' ? id.trim() : ''
    if (!ID_PATTERN.test(targetId)) return false
    if (!isSecureStorageAvailable()) {
      throw new Error('Git credential storage requires OS encryption support')
    }
    let removed = false
    await withFileLock(this.lockPath, async () => {
      this.reloadFromDisk()
      if (this.writeBlocked) {
        throw new Error('Git credential storage is protected from writes')
      }
      const next = this.records.filter((record) => record.id !== targetId)
      if (next.length === this.records.length) return
      this.records = next
      this.persistUnlocked()
      removed = true
    })
    return removed
  }

  async findByUrl(rawUrl: string): Promise<GitCredentialRecord | undefined> {
    let parsed: URL
    try {
      parsed = new URL(rawUrl)
    } catch {
      return undefined
    }
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return undefined
    this.reloadFromDisk()
    const matches = this.records
      .filter((record) =>
        record.origin === parsed.origin &&
        pathMatches(parsed.pathname, record.pathPrefix),
      )
      .sort((left, right) =>
        right.pathPrefix.length - left.pathPrefix.length ||
        right.updatedAt - left.updatedAt,
      )
    return matches[0] ? cloneRecord(matches[0]) : undefined
  }

  findById(id: string): GitCredentialRecord | undefined {
    const match = this.records.find((record) => record.id === id)
    return match ? cloneRecord(match) : undefined
  }

  reloadFromDisk(): void {
    const result = readSecureJson(
      this.storePath,
      SECURE_STORE_SCHEMA_VERSION,
      GIT_CREDENTIAL_ITEM_KEY,
    )
    this.health = healthForSecureRead(
      this.storePath,
      SECURE_STORE_SCHEMA_VERSION,
      result,
    )
    this.records = []
    this.writeBlocked = false

    if (result.kind === 'missing') return
    if (
      result.kind === 'future-schema' ||
      result.kind === 'unreadable' ||
      result.kind === 'corrupt' ||
      result.kind === 'plaintext-legacy'
    ) {
      this.writeBlocked = true
      this.health = {
        status: 'protected',
        filePath: this.storePath,
        schemaVersion: SECURE_STORE_SCHEMA_VERSION,
        sourceSchemaVersion: result.sourceSchemaVersion,
        ...(result.preservedPath ? { preservedPath: result.preservedPath } : {}),
        error: result.kind === 'plaintext-legacy'
          ? 'Plaintext Git credentials are not accepted'
          : result.error,
        detectedAt: Date.now(),
      }
      return
    }

    try {
      if (!Array.isArray(result.value)) throw new Error('Git credential list is invalid')
      const ids = new Set<string>()
      const scopes = new Set<string>()
      const records = result.value.map((value, index) => {
        const record = normalizeRecord(value, index)
        if (ids.has(record.id)) throw new Error('Duplicate Git credential id')
        const scope = `${record.origin}\n${record.pathPrefix}`
        if (scopes.has(scope)) throw new Error('Duplicate Git credential scope')
        ids.add(record.id)
        scopes.add(scope)
        return record
      })
      this.records = records
      if (result.kind === 'legacy') this.persistUnlocked()
    } catch (error) {
      this.records = []
      this.writeBlocked = true
      this.health = {
        status: 'protected',
        filePath: this.storePath,
        schemaVersion: SECURE_STORE_SCHEMA_VERSION,
        error: error instanceof Error ? error.message : String(error),
        detectedAt: Date.now(),
      }
    }
  }

  getPersistenceHealth(): PersistenceHealth | null {
    return this.health ? { ...this.health } : null
  }

  private persistUnlocked(): void {
    if (this.writeBlocked) {
      throw new Error('Git credential storage is protected from writes')
    }
    if (!isSecureStorageAvailable()) {
      this.writeBlocked = true
      throw new Error('Git credential storage requires OS encryption support')
    }
    fs.mkdirSync(path.dirname(this.storePath), { recursive: true })
    writeSecureJson(
      this.storePath,
      SECURE_STORE_SCHEMA_VERSION,
      GIT_CREDENTIAL_ITEM_KEY,
      sanitizeJsonValue(this.records, 'Git credentials') as unknown[],
    )
    this.health = {
      status: 'healthy',
      filePath: this.storePath,
      schemaVersion: SECURE_STORE_SCHEMA_VERSION,
      detectedAt: Date.now(),
    }
  }
}
