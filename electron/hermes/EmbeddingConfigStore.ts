import * as fs from 'node:fs'
import * as path from 'node:path'
import { LogManager } from '../core/LogManager'
import { ConfigStore } from '../core/ConfigStore'
import { getHost } from '../platform/runtime'
import {
  SECURE_STORE_SCHEMA_VERSION,
  healthForSecureRead,
  isSecureStorageAvailable,
  readSecureJson,
  writeSecureJson,
} from '../core/secureJsonStore'
import type { PersistenceHealth } from '../core/persistedJson'
import type { EmbeddingConfig } from './EmbeddingService'

const ITEM_KEY = 'embeddingConfig'

/**
 * Embedding credentials belong in the encrypted store, not the general
 * plaintext config.json. The legacy key is migrated and then scrubbed.
 */
export class EmbeddingConfigStore {
  private static instance: EmbeddingConfigStore
  private log = LogManager.getInstance()
  private storePath: string
  private config: EmbeddingConfig = {}
  private writeBlocked = false
  private health: PersistenceHealth | null = null

  private constructor() {
    this.storePath = path.join(getHost().getPath('userData'), 'embedding-config.json.enc')
    this.loadFromDisk()
  }

  public static getInstance(): EmbeddingConfigStore {
    if (!EmbeddingConfigStore.instance) EmbeddingConfigStore.instance = new EmbeddingConfigStore()
    return EmbeddingConfigStore.instance
  }

  public get(): EmbeddingConfig {
    return { ...this.config }
  }

  public set(config: EmbeddingConfig): void {
    this.config = normalizeEmbeddingConfig(config)
    this.persistToDisk()
  }

  public getPersistenceHealth(): PersistenceHealth | null {
    return this.health ? { ...this.health } : null
  }

  private loadFromDisk(): void {
    if (!isSecureStorageAvailable()) {
      this.log.warn('EmbeddingConfigStore: safeStorage unavailable, using plaintext fallback')
    }
    const result = readSecureJson(this.storePath, SECURE_STORE_SCHEMA_VERSION, ITEM_KEY)
    this.health = healthForSecureRead(this.storePath, SECURE_STORE_SCHEMA_VERSION, result)

    if (result.kind === 'missing') {
      this.migrateLegacyPlaintext()
      return
    }
    if (result.kind === 'future-schema' || result.kind === 'unreadable') {
      this.writeBlocked = true
      this.log.error('EmbeddingConfigStore: configuration is protected', this.health)
      return
    }
    if (result.kind === 'corrupt') {
      this.log.error('EmbeddingConfigStore: corrupt configuration was preserved', this.health)
      return
    }

    try {
      const items = result.value ?? []
      if (items.length > 1) throw new Error('嵌入配置只能包含一个条目')
      this.config = normalizeEmbeddingConfig(items[0] ?? {})
      this.adoptLegacySecret()
      if (result.kind === 'legacy' || result.kind === 'plaintext-legacy') {
        this.persistToDisk()
      }
      this.scrubLegacyPlaintext()
    } catch (error) {
      this.config = {}
      this.writeBlocked = true
      this.health = {
        status: 'protected',
        filePath: this.storePath,
        schemaVersion: SECURE_STORE_SCHEMA_VERSION,
        error: error instanceof Error ? error.message : String(error),
        detectedAt: Date.now(),
      }
      this.log.error('EmbeddingConfigStore: invalid configuration was protected', error)
    }
  }

  private migrateLegacyPlaintext(): void {
    const legacy = readLegacyConfig()
    if (!legacy) return
    try {
      this.config = normalizeEmbeddingConfig(legacy)
      this.persistToDisk()
      this.scrubLegacyPlaintext()
      this.health = {
        status: 'migrated',
        filePath: this.storePath,
        schemaVersion: SECURE_STORE_SCHEMA_VERSION,
        sourceSchemaVersion: 1,
        detectedAt: Date.now(),
      }
      this.log.info('EmbeddingConfigStore: migrated legacy embedding config')
    } catch (error) {
      this.log.warn('EmbeddingConfigStore: legacy migration failed; plaintext retained', error)
    }
  }

  private adoptLegacySecret(): void {
    if (this.config.apiKey) return
    const legacy = readLegacyConfig()
    if (!legacy?.apiKey) return
    try {
      const normalized = normalizeEmbeddingConfig(legacy)
      if (!normalized.apiKey) return
      if (this.config.provider && normalized.provider !== this.config.provider) return
      this.config = {
        ...normalized,
        ...this.config,
        apiKey: normalized.apiKey,
      }
      this.persistToDisk()
    } catch (error) {
      this.log.warn('EmbeddingConfigStore: failed to adopt legacy plaintext secret', error)
    }
  }

  /** Remove an old plaintext API key only after a successful secure write. */
  private scrubLegacyPlaintext(): void {
    const legacy = readLegacyConfig()
    if (!legacy || !Object.prototype.hasOwnProperty.call(legacy, 'apiKey')) return
    const { apiKey: _apiKey, ...rest } = legacy
    try {
      const store = ConfigStore.getInstance()
      if (Object.keys(rest).length > 0) store.set('hermes.embedding', rest)
      else store.delete('hermes.embedding')
    } catch (error) {
      this.log.warn('EmbeddingConfigStore: failed to scrub legacy plaintext API key', error)
    }
  }

  private persistToDisk(): void {
    if (this.writeBlocked) {
      throw new Error('嵌入配置由更高版本或不可读环境保护，当前版本不会覆盖该文件')
    }
    try {
      fs.mkdirSync(path.dirname(this.storePath), { recursive: true })
      writeSecureJson(
        this.storePath,
        SECURE_STORE_SCHEMA_VERSION,
        ITEM_KEY,
        Object.keys(this.config).length > 0 ? [this.config] : [],
      )
    } catch (error) {
      this.health = {
        status: 'write-error',
        filePath: this.storePath,
        schemaVersion: SECURE_STORE_SCHEMA_VERSION,
        error: error instanceof Error ? error.message : String(error),
        detectedAt: Date.now(),
      }
      this.log.warn('EmbeddingConfigStore: persist failed', error)
      throw error
    }
  }
}

function readLegacyConfig(): Record<string, unknown> | null {
  const value = ConfigStore.getInstance().get('hermes.embedding')
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

function normalizeEmbeddingConfig(value: unknown): EmbeddingConfig {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('嵌入配置必须是对象')
  }
  const raw = value as Record<string, unknown>
  const provider = raw.provider
  if (provider !== undefined && provider !== 'ollama' && provider !== 'openai' && provider !== 'zhipu') {
    throw new Error('嵌入 provider 非法')
  }
  const config: EmbeddingConfig = {}
  if (provider) config.provider = provider
  for (const key of ['apiKey', 'baseUrl', 'model'] as const) {
    const field = raw[key]
    if (field !== undefined && typeof field !== 'string') {
      throw new Error(`嵌入配置 ${key} 必须是字符串`)
    }
    if (typeof field === 'string' && field.trim()) config[key] = field.trim()
  }
  return config
}
