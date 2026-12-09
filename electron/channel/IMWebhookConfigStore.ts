import * as fs from 'node:fs'
import * as path from 'node:path'
import { randomBytes } from 'node:crypto'
import { getHost } from '../platform/runtime'
import { withFileLock } from '../core/fileLock'
import {
  SECURE_STORE_SCHEMA_VERSION,
  healthForSecureRead,
  readSecureJson,
  writeSecureJson,
} from '../core/secureJsonStore'
import {
  isPlainRecord,
  sanitizeJsonValue,
  type PersistenceHealth,
} from '../core/persistedJson'
import type { ChannelKind } from './ChannelTypes'
import {
  WEBHOOK_DEFAULT_CLOCK_SKEW_MS,
  WEBHOOK_DEFAULT_MAX_BODY_BYTES,
  WEBHOOK_DEFAULT_REPLAY_WINDOW_MS,
  webhookKeyState,
  type IMWebhookChannelSecurity,
  type IMWebhookSigningKey,
} from './IMWebhookSecurity'

export const IM_WEBHOOK_DEFAULT_HOST = '127.0.0.1'
export const IM_WEBHOOK_DEFAULT_PORT = 18790
export const IM_WEBHOOK_DEFAULT_BASE_PATH = '/hooks/im'
const MAX_CHANNELS = 16
const MAX_KEYS_PER_CHANNEL = 12
const MIN_SECRET_LENGTH = 32
const MAX_SECRET_LENGTH = 512
const KEY_ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/

const ALLOWED_CHANNEL_KINDS = new Set<ChannelKind>([
  'im-feishu',
  'im-dingtalk',
  'im-wechat-work',
  'im-wechat',
  'im-qq',
  'im-telegram',
  'im-slack',
  'im-discord',
  'im-whatsapp',
  'im-lark',
  'im-rocket',
])

export interface IMWebhookIngressConfig {
  enabled: boolean
  host: string
  port: number
  basePath: string
  tlsEnabled: boolean
  tlsCertificatePath: string
  tlsPrivateKeyPath: string
  maxBodyBytes: number
  clockSkewMs: number
  replayWindowMs: number
  channels: IMWebhookChannelSecurity[]
  updatedAt: number
}

export interface IMWebhookServerSettings {
  enabled?: boolean
  host?: string
  port?: number
  basePath?: string
  tlsEnabled?: boolean
  tlsCertificatePath?: string | null
  tlsPrivateKeyPath?: string | null
  maxBodyBytes?: number
  clockSkewMs?: number
  replayWindowMs?: number
}

export interface IMWebhookSigningKeyView {
  id: string
  state: 'active' | 'grace' | 'revoked' | 'expired'
  createdAt: number
  notAfter?: number
  revokedAt?: number
}

export interface IMWebhookChannelView {
  kind: ChannelKind
  enabled: boolean
  keys: IMWebhookSigningKeyView[]
}

export interface IMWebhookIngressView {
  enabled: boolean
  host: string
  port: number
  basePath: string
  tlsEnabled: boolean
  tlsConfigured: boolean
  maxBodyBytes: number
  clockSkewMs: number
  replayWindowMs: number
  channels: IMWebhookChannelView[]
  updatedAt: number
  persistence: PersistenceHealth | null
}

export interface RotatedIMWebhookKey {
  keyId: string
  secret: string
  notAfter?: number
  overlapUntil?: number
}

function defaultConfig(): IMWebhookIngressConfig {
  return {
    enabled: false,
    host: IM_WEBHOOK_DEFAULT_HOST,
    port: IM_WEBHOOK_DEFAULT_PORT,
    basePath: IM_WEBHOOK_DEFAULT_BASE_PATH,
    tlsEnabled: false,
    tlsCertificatePath: '',
    tlsPrivateKeyPath: '',
    maxBodyBytes: WEBHOOK_DEFAULT_MAX_BODY_BYTES,
    clockSkewMs: WEBHOOK_DEFAULT_CLOCK_SKEW_MS,
    replayWindowMs: WEBHOOK_DEFAULT_REPLAY_WINDOW_MS,
    channels: [],
    updatedAt: Date.now(),
  }
}

function safeTimestamp(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function positiveIntInRange(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= min &&
    value <= max
}

function normalizeTlsPath(value: unknown, field: string): string {
  if (value === undefined || value === null) return ''
  if (typeof value !== 'string') throw new Error(`${field} is invalid`)
  const normalized = value.trim()
  if (!normalized) return ''
  if (normalized.length > 4_096 || normalized.includes('\0')) {
    throw new Error(`${field} is invalid`)
  }
  if (!path.isAbsolute(normalized)) {
    throw new Error(`${field} must be absolute`)
  }
  return normalized
}

function normalizeKeys(value: unknown): IMWebhookSigningKey[] {
  if (value === undefined) return []
  if (!Array.isArray(value)) throw new Error('webhook keys must be an array')
  const byId = new Map<string, IMWebhookSigningKey>()
  for (const item of value) {
    if (!isPlainRecord(item)) throw new Error('webhook key must be an object')
    const id = typeof item.id === 'string' ? item.id.trim() : ''
    const secret = typeof item.secret === 'string' ? item.secret.trim() : ''
    if (!KEY_ID_PATTERN.test(id)) throw new Error('webhook key id is invalid')
    if (secret.length < MIN_SECRET_LENGTH || secret.length > MAX_SECRET_LENGTH) {
      throw new Error('webhook key secret length is invalid')
    }
    if (!safeTimestamp(item.createdAt)) throw new Error('webhook key createdAt is invalid')
    if (item.notAfter !== undefined && !safeTimestamp(item.notAfter)) {
      throw new Error('webhook key notAfter is invalid')
    }
    if (item.revokedAt !== undefined && !safeTimestamp(item.revokedAt)) {
      throw new Error('webhook key revokedAt is invalid')
    }
    byId.set(id, {
      id,
      secret,
      createdAt: item.createdAt,
      ...(item.notAfter !== undefined ? { notAfter: item.notAfter } : {}),
      ...(item.revokedAt !== undefined ? { revokedAt: item.revokedAt } : {}),
    })
  }
  return [...byId.values()]
}

function normalizeChannels(value: unknown): IMWebhookChannelSecurity[] {
  if (value === undefined) return []
  if (!Array.isArray(value)) throw new Error('webhook channels must be an array')
  const byKind = new Map<ChannelKind, IMWebhookChannelSecurity>()
  for (const item of value) {
    if (!isPlainRecord(item)) throw new Error('webhook channel must be an object')
    if (typeof item.kind !== 'string' || !ALLOWED_CHANNEL_KINDS.has(item.kind as ChannelKind)) {
      throw new Error('webhook channel kind is invalid')
    }
    if (typeof item.enabled !== 'boolean') {
      throw new Error('webhook channel enabled must be a boolean')
    }
    const kind = item.kind as ChannelKind
    byKind.set(kind, {
      kind,
      enabled: item.enabled,
      keys: normalizeKeys(item.keys).slice(-MAX_KEYS_PER_CHANNEL),
    })
  }
  return [...byKind.values()].slice(0, MAX_CHANNELS)
}

function normalizeConfig(value: unknown): IMWebhookIngressConfig {
  if (!isPlainRecord(value)) throw new Error('webhook config must be an object')
  const defaults = defaultConfig()
  const host = typeof value.host === 'string' ? value.host.trim() : ''
  const basePath = typeof value.basePath === 'string' ? value.basePath.trim() : ''
  if (!host || host.length > 255) throw new Error('webhook host is invalid')
  if (!/^\/[A-Za-z0-9/_-]{1,127}$/.test(basePath) || basePath.endsWith('/')) {
    throw new Error('webhook basePath is invalid')
  }
  if (!positiveIntInRange(value.port, 1, 65_535)) {
    throw new Error('webhook port is invalid')
  }
  if (!positiveIntInRange(value.maxBodyBytes, 16 * 1024, 8 * 1024 * 1024)) {
    throw new Error('webhook maxBodyBytes is invalid')
  }
  if (!positiveIntInRange(value.clockSkewMs, 30_000, 15 * 60_000)) {
    throw new Error('webhook clockSkewMs is invalid')
  }
  if (!positiveIntInRange(value.replayWindowMs, 60_000, 24 * 60 * 60_000)) {
    throw new Error('webhook replayWindowMs is invalid')
  }
  if (typeof value.enabled !== 'boolean') throw new Error('webhook enabled is invalid')
  const tlsEnabled = value.tlsEnabled === undefined ? false : value.tlsEnabled
  if (typeof tlsEnabled !== 'boolean') throw new Error('webhook tlsEnabled is invalid')
  const tlsCertificatePath = normalizeTlsPath(
    value.tlsCertificatePath,
    'webhook tlsCertificatePath',
  )
  const tlsPrivateKeyPath = normalizeTlsPath(
    value.tlsPrivateKeyPath,
    'webhook tlsPrivateKeyPath',
  )
  if (tlsEnabled && (!tlsCertificatePath || !tlsPrivateKeyPath)) {
    throw new Error('webhook TLS requires certificate and private key paths')
  }
  if (!safeTimestamp(value.updatedAt)) throw new Error('webhook updatedAt is invalid')

  return {
    ...defaults,
    enabled: value.enabled,
    host,
    port: value.port,
    basePath,
    tlsEnabled,
    tlsCertificatePath,
    tlsPrivateKeyPath,
    maxBodyBytes: value.maxBodyBytes,
    clockSkewMs: value.clockSkewMs,
    replayWindowMs: value.replayWindowMs,
    channels: normalizeChannels(value.channels),
    updatedAt: value.updatedAt,
  }
}

function cloneConfig(config: IMWebhookIngressConfig): IMWebhookIngressConfig {
  return {
    ...config,
    channels: config.channels.map((channel) => ({
      ...channel,
      keys: channel.keys.map((key) => ({ ...key })),
    })),
  }
}

function activeKeyCount(channel: IMWebhookChannelSecurity): number {
  return channel.keys.filter((key) => webhookKeyState(key) === 'active').length
}

export class IMWebhookConfigStore {
  private static instance: IMWebhookConfigStore | null = null
  private state: IMWebhookIngressConfig = defaultConfig()
  private health: PersistenceHealth | null = null
  private writeBlocked = false
  private readonly storePath: string
  private readonly lockPath: string

  constructor(storePath?: string) {
    const base = storePath ?? path.join(getHost().getPath('userData'), 'im-webhook.json.enc')
    this.storePath = base
    this.lockPath = `${base}.lock`
    this.reloadFromDisk()
  }

  static getInstance(): IMWebhookConfigStore {
    if (!IMWebhookConfigStore.instance) {
      IMWebhookConfigStore.instance = new IMWebhookConfigStore()
    }
    return IMWebhookConfigStore.instance
  }

  static reset(): void {
    IMWebhookConfigStore.instance = null
  }

  reloadFromDisk(): void {
    const result = readSecureJson(
      this.storePath,
      SECURE_STORE_SCHEMA_VERSION,
      'webhook',
    )
    this.health = healthForSecureRead(
      this.storePath,
      SECURE_STORE_SCHEMA_VERSION,
      result,
    )
    if (result.kind === 'missing') {
      this.state = defaultConfig()
      this.writeBlocked = false
      return
    }
    if (result.kind === 'future-schema' || result.kind === 'unreadable') {
      this.writeBlocked = true
      this.state = defaultConfig()
      return
    }
    if (result.kind === 'corrupt') {
      this.writeBlocked = true
      this.state = defaultConfig()
      return
    }

    const value = result.value?.[0]
    if (value === undefined) {
      this.state = defaultConfig()
      this.writeBlocked = false
      return
    }
    try {
      this.state = normalizeConfig(value)
      this.writeBlocked = false
      if (result.kind === 'legacy' || result.kind === 'plaintext-legacy') {
        this.persistUnlocked()
      }
    } catch (error) {
      this.writeBlocked = true
      // Never keep an older in-memory secret set alive after the encrypted
      // source becomes unreadable or structurally invalid.
      this.state = defaultConfig()
      this.health = {
        status: 'protected',
        filePath: this.storePath,
        schemaVersion: SECURE_STORE_SCHEMA_VERSION,
        error: error instanceof Error ? error.message : String(error),
        detectedAt: Date.now(),
      }
    }
  }

  getRuntimeConfig(): IMWebhookIngressConfig {
    return cloneConfig(this.state)
  }

  getRuntimeChannel(channelKind: ChannelKind): IMWebhookChannelSecurity | undefined {
    // Re-read on each authenticated request so key revocation and rotation
    // propagate to other running instances without a restart.
    this.reloadFromDisk()
    const channel = this.state.channels.find((entry) => entry.kind === channelKind)
    return channel
      ? { ...channel, keys: channel.keys.map((key) => ({ ...key })) }
      : undefined
  }

  getRedactedConfig(): IMWebhookIngressView {
    return {
      enabled: this.state.enabled,
      host: this.state.host,
      port: this.state.port,
      basePath: this.state.basePath,
      tlsEnabled: this.state.tlsEnabled,
      tlsConfigured: Boolean(
        this.state.tlsCertificatePath && this.state.tlsPrivateKeyPath,
      ),
      maxBodyBytes: this.state.maxBodyBytes,
      clockSkewMs: this.state.clockSkewMs,
      replayWindowMs: this.state.replayWindowMs,
      updatedAt: this.state.updatedAt,
      channels: this.state.channels.map((channel) => ({
        kind: channel.kind,
        enabled: channel.enabled,
        keys: channel.keys.map((key) => ({
          id: key.id,
          state: webhookKeyState(key),
          createdAt: key.createdAt,
          ...(key.notAfter !== undefined ? { notAfter: key.notAfter } : {}),
          ...(key.revokedAt !== undefined ? { revokedAt: key.revokedAt } : {}),
        })),
      })),
      persistence: this.health ? { ...this.health } : null,
    }
  }

  async updateServerSettings(
    patch: IMWebhookServerSettings,
  ): Promise<IMWebhookIngressView> {
    await this.mutate((config) => {
      if (patch.enabled !== undefined) config.enabled = patch.enabled
      if (patch.host !== undefined) config.host = patch.host
      if (patch.port !== undefined) config.port = patch.port
      if (patch.basePath !== undefined) config.basePath = patch.basePath
      if (patch.tlsEnabled !== undefined) config.tlsEnabled = patch.tlsEnabled
      if (patch.tlsCertificatePath !== undefined) {
        config.tlsCertificatePath = patch.tlsCertificatePath ?? ''
      }
      if (patch.tlsPrivateKeyPath !== undefined) {
        config.tlsPrivateKeyPath = patch.tlsPrivateKeyPath ?? ''
      }
      if (patch.maxBodyBytes !== undefined) config.maxBodyBytes = patch.maxBodyBytes
      if (patch.clockSkewMs !== undefined) config.clockSkewMs = patch.clockSkewMs
      if (patch.replayWindowMs !== undefined) config.replayWindowMs = patch.replayWindowMs
    })
    return this.getRedactedConfig()
  }

  async setChannelEnabled(channelKind: ChannelKind, enabled: boolean): Promise<void> {
    if (!ALLOWED_CHANNEL_KINDS.has(channelKind)) {
      throw new Error(`unsupported webhook channel: ${channelKind}`)
    }
    await this.mutate((config) => {
      const existing = config.channels.find((entry) => entry.kind === channelKind)
      if (existing) {
        existing.enabled = enabled
      } else {
        config.channels.push({ kind: channelKind, enabled, keys: [] })
      }
    })
  }

  async rotateKey(
    channelKind: ChannelKind,
    overlapMs = 24 * 60 * 60_000,
  ): Promise<RotatedIMWebhookKey> {
    if (!ALLOWED_CHANNEL_KINDS.has(channelKind)) {
      throw new Error(`unsupported webhook channel: ${channelKind}`)
    }
    const now = Date.now()
    const safeOverlap = positiveIntInRange(overlapMs, 60_000, 7 * 24 * 60 * 60_000)
      ? overlapMs
      : 24 * 60 * 60_000
    const keyId = `nw_${randomBytes(12).toString('hex')}`
    const secret = randomBytes(32).toString('base64url')
    let overlapUntil: number | undefined

    await this.mutate((config) => {
      let channel = config.channels.find((entry) => entry.kind === channelKind)
      if (!channel) {
        channel = { kind: channelKind, enabled: true, keys: [] }
        config.channels.push(channel)
      }
      channel.enabled = true
      for (const key of channel.keys) {
        if (webhookKeyState(key, now) === 'active') {
          key.notAfter = now + safeOverlap
        }
      }
      channel.keys.push({ id: keyId, secret, createdAt: now })
      channel.keys = channel.keys.slice(-MAX_KEYS_PER_CHANNEL)
      overlapUntil = channel.keys.some((key) => key.notAfter === now + safeOverlap)
        ? now + safeOverlap
        : undefined
    })

    return { keyId, secret, overlapUntil }
  }

  async revokeKey(channelKind: ChannelKind, keyId: string): Promise<boolean> {
    let revoked = false
    await this.mutate((config) => {
      const channel = config.channels.find((entry) => entry.kind === channelKind)
      const key = channel?.keys.find((entry) => entry.id === keyId)
      if (!key) return
      key.revokedAt = Date.now()
      revoked = true
    })
    return revoked
  }

  hasRunnableChannel(): boolean {
    return this.state.enabled && this.state.channels.some((channel) =>
      channel.enabled && activeKeyCount(channel) > 0,
    )
  }

  private async mutate(
    update: (config: IMWebhookIngressConfig) => void,
  ): Promise<void> {
    await withFileLock(this.lockPath, async () => {
      this.reloadFromDisk()
      if (this.writeBlocked) {
        throw new Error('webhook configuration is protected from writes')
      }
      const next = cloneConfig(this.state)
      update(next)
      next.updatedAt = Date.now()
      const normalized = normalizeConfig(sanitizeJsonValue(next, 'webhook config'))
      this.state = normalized
      this.persistUnlocked()
    })
  }

  private persistUnlocked(): void {
    if (this.writeBlocked) {
      throw new Error('webhook configuration is protected from writes')
    }
    fs.mkdirSync(path.dirname(this.storePath), { recursive: true })
    writeSecureJson(
      this.storePath,
      SECURE_STORE_SCHEMA_VERSION,
      'webhook',
      [this.state],
    )
    this.health = {
      status: 'healthy',
      filePath: this.storePath,
      schemaVersion: SECURE_STORE_SCHEMA_VERSION,
      detectedAt: Date.now(),
    }
  }
}
