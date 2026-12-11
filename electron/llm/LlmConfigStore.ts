import { LogManager } from '../core/LogManager'
import { getHost } from '../platform/runtime'
import * as fs from 'node:fs'
import * as path from 'node:path'
import type { LlmConfig, LlmProvider } from './types'
import {
  SECURE_STORE_SCHEMA_VERSION,
  healthForSecureRead,
  isSecureStorageAvailable,
  readSecureJson,
  writeSecureJson,
} from '../core/secureJsonStore'
import {
  assertPlainRecord,
  sanitizeJsonValue,
  type PersistenceHealth,
} from '../core/persistedJson'
import { migrateLegacyPlaintextFile } from '../core/legacyConfigMigration'
import { isProviderReadyForRequest } from './providerCredentials'

/** 备份里的 API Key 占位符：导出时默认写这个，导入时保留本机现有密钥不覆盖 */
export const BACKUP_REDACTED_KEY = '__NW_REDACTED__'

export class LlmConfigStore {
  private static instance: LlmConfigStore
  private log = LogManager.getInstance()
  private storePath: string
  private configs: Map<string, LlmConfig> = new Map()
  private writeBlocked = false
  private health: PersistenceHealth | null = null

  private constructor() {
    this.storePath = path.join(getHost().getPath('userData'), 'llm-config.json.enc')
    this.loadFromDisk()
  }

  public static getInstance(): LlmConfigStore {
    if (!LlmConfigStore.instance) LlmConfigStore.instance = new LlmConfigStore()
    return LlmConfigStore.instance
  }

  get(provider: LlmProvider): LlmConfig | undefined {
    return this.configs.get(provider)
  }

  set(provider: LlmProvider, patch: Partial<LlmConfig>): void {
    const existing = this.configs.get(provider) ?? { provider, apiKey: '', enabled: false, updatedAt: Date.now() }
    const next: LlmConfig = { ...existing, ...patch, provider, updatedAt: Date.now() }
    this.configs.set(provider, next)
    this.persistToDisk()
    this.log.info(`LlmConfigStore: ${provider} updated (enabled=${next.enabled})`)
  }

  list(): LlmConfig[] {
    return [...this.configs.values()]
  }

  /**
   * 【本地备份】从备份恢复模型配置。
   * 占位符 apiKey 一律不覆盖本机现有值 —— 用户没勾选"包含密钥"时，换机恢复后
   * 仍需自己填 Key，但在同一台机器恢复不会把已填的 Key 清空。
   */
  importAll(configs: unknown, preserveRedacted = true): { total: number; redacted: number } {
    const normalized = this.normalizeConfigs(configs, '备份模型配置')
    let redacted = 0
    for (const c of normalized) {
      let apiKey = c.apiKey
      if (preserveRedacted && apiKey === BACKUP_REDACTED_KEY) {
        apiKey = this.configs.get(c.provider)?.apiKey ?? ''
        redacted++
      }
      this.configs.set(c.provider, { ...c, apiKey, updatedAt: Date.now() })
    }
    this.persistToDisk()
    return { total: normalized.length, redacted }
  }

  /** Exact snapshot used by transactional restore rollback. */
  snapshot(): LlmConfig[] {
    return sanitizeJsonValue([...this.configs.values()], '模型配置快照')
  }

  restoreSnapshot(configs: LlmConfig[]): void {
    const previous = new Map(this.configs)
    try {
      this.configs = new Map()
      for (const config of this.normalizeConfigs(configs, '模型配置快照')) {
        this.configs.set(config.provider, config)
      }
      this.persistToDisk()
    } catch (error) {
      this.configs = previous
      throw error
    }
  }

  private normalizeConfigs(configs: unknown, label: string): LlmConfig[] {
    if (!Array.isArray(configs)) throw new Error(`${label}必须是数组`)
    const providers = new Set<string>()
    return configs.map((raw, index) => {
      assertPlainRecord(raw, `${label}[${index}]`)
      if (typeof raw.provider !== 'string' || !raw.provider.trim()) {
        throw new Error(`${label}[${index}].provider 非法`)
      }
      if (providers.has(raw.provider)) {
        throw new Error(`${label}包含重复 provider: ${raw.provider}`)
      }
      providers.add(raw.provider)
      if (raw.apiKey !== undefined && typeof raw.apiKey !== 'string') {
        throw new Error(`${label}[${index}].apiKey 必须是字符串`)
      }
      return sanitizeJsonValue(raw, `${label}[${index}]`) as unknown as LlmConfig
    })
  }

  public normalizeImport(configs: unknown): LlmConfig[] {
    return this.normalizeConfigs(configs, '备份模型配置')
  }

  /** 获取当前启用的 provider config(按 enabled 顺序,优先第一个) */
  getActive(): LlmConfig | undefined {
    return [...this.configs.values()].find(isProviderReadyForRequest)
  }

  remove(provider: LlmProvider): boolean {
    const ok = this.configs.delete(provider)
    if (ok) this.persistToDisk()
    return ok
  }

  private loadFromDisk(): void {
    if (!isSecureStorageAvailable()) {
      this.log.warn('LlmConfigStore: safeStorage encryption not available, using plaintext fallback')
    }

    const result = readSecureJson(this.storePath, SECURE_STORE_SCHEMA_VERSION, 'configs')
    this.health = healthForSecureRead(this.storePath, SECURE_STORE_SCHEMA_VERSION, result)

    if (result.kind === 'missing') {
      this.migrateFromLegacyPlaintext()
      return
    }
    if (result.kind === 'future-schema' || result.kind === 'unreadable') {
      this.writeBlocked = true
      this.log.error('LlmConfigStore: configuration is protected and will not be overwritten', this.health)
      return
    }
    if (result.kind === 'corrupt') {
      this.configs.clear()
      this.log.error('LlmConfigStore: corrupt configuration was preserved; starting empty', this.health)
      return
    }

    try {
      const arr = this.normalizeConfigs(result.value, '模型配置')
      this.configs.clear()
      for (const c of arr) this.configs.set(c.provider, c)
      if (result.kind === 'legacy' || result.kind === 'plaintext-legacy') {
        this.persistToDisk()
      }
    } catch (error) {
      this.configs.clear()
      this.writeBlocked = true
      this.health = {
        status: 'protected',
        filePath: this.storePath,
        schemaVersion: SECURE_STORE_SCHEMA_VERSION,
        error: error instanceof Error ? error.message : String(error),
        detectedAt: Date.now(),
      }
      this.log.error('LlmConfigStore: invalid configuration was protected', error)
    }
  }

  private migrateFromLegacyPlaintext(): void {
    const result = migrateLegacyPlaintextFile<LlmConfig>({
      legacyPath: path.join(getHost().getPath('userData'), 'llm-config.json'),
      storePath: this.storePath,
      schemaVersion: SECURE_STORE_SCHEMA_VERSION,
      label: 'LlmConfigStore',
      log: this.log,
      normalize: (raw) => this.normalizeConfigs(raw, '旧版模型配置'),
      apply: (items) => {
        for (const c of items) this.configs.set(c.provider, c)
      },
      persist: () => this.persistToDisk(),
    })
    if (result.kind === 'absent') return
    this.health = result.health
    if (result.kind === 'protected') this.writeBlocked = true
  }

  private persistToDisk(): void {
    if (this.writeBlocked) {
      throw new Error('模型配置由更高版本或不可读环境保护，当前版本不会覆盖该文件')
    }
    try {
      fs.mkdirSync(path.dirname(this.storePath), { recursive: true })
      writeSecureJson(
        this.storePath,
        SECURE_STORE_SCHEMA_VERSION,
        'configs',
        [...this.configs.values()],
      )
    } catch (e) {
      this.health = {
        status: 'write-error',
        filePath: this.storePath,
        schemaVersion: SECURE_STORE_SCHEMA_VERSION,
        error: e instanceof Error ? e.message : String(e),
        detectedAt: Date.now(),
      }
      this.log.warn('LlmConfigStore: persist failed', e)
      throw e
    }
  }

  public getPersistenceHealth(): PersistenceHealth | null {
    return this.health ? { ...this.health } : null
  }
}
