/**
 * MCP server configuration, including HTTP Authorization headers.
 *
 * The generic ConfigStore is intentionally plain JSON for user-editable
 * settings. MCP headers routinely contain bearer tokens, so they live in a
 * separate safeStorage-backed file and are written atomically.
 */

import * as path from 'node:path'
import { ConfigStore } from '../core/ConfigStore'
import { LogManager } from '../core/LogManager'
import { getHost } from '../platform/runtime'
import type { McpServerConfig } from './types'
import { validateMcpServerName } from './serverNamePolicy'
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

type StoredMcpServerConfig = McpServerConfig & { id?: string }

interface InvalidServerConfig {
  index: number
  name?: string
  error: string
}

export class McpConfigStore {
  private static instance: McpConfigStore
  private log = LogManager.getInstance()
  private storePath: string
  private servers: StoredMcpServerConfig[] = []
  private writeBlocked = false
  private health: PersistenceHealth | null = null

  private constructor() {
    this.storePath = path.join(getHost().getPath('userData'), 'mcp-config.json.enc')
    this.loadFromDisk()
  }

  public static getInstance(): McpConfigStore {
    if (!McpConfigStore.instance) McpConfigStore.instance = new McpConfigStore()
    return McpConfigStore.instance
  }

  list(): StoredMcpServerConfig[] {
    return this.servers.map(server => this.clone(server))
  }

  add(server: McpServerConfig & { id?: string }): StoredMcpServerConfig {
    // 【inc-147】配置入口 fail-closed:禁 `__`(qualified name 分隔符)与保留插件
    // 命名空间 —— server 名是 qualified name 的第一段,不受约束会造成命名空间歧义
    // 与插件工具冒名(见 serverNamePolicy.ts)。
    validateMcpServerName(server.name)
    if (this.servers.some(existing => existing.name === server.name)) {
      throw new Error(`MCP Server 名称已存在: ${server.name}`)
    }
    const next = { ...this.clone(server), id: server.id ?? `mcp_${Date.now()}` }
    this.servers.push(next)
    this.persistToDisk()
    return this.clone(next)
  }

  update(name: string, patch: Partial<McpServerConfig>): StoredMcpServerConfig {
    const index = this.servers.findIndex(server => server.name === name)
    if (index === -1) throw new Error(`MCP Server 不存在: ${name}`)
    this.servers[index] = { ...this.servers[index], ...this.clone(patch), name }
    this.persistToDisk()
    return this.clone(this.servers[index])
  }

  setEnabled(name: string, enabled: boolean): StoredMcpServerConfig {
    return this.update(name, { enabled })
  }

  remove(name: string): boolean {
    const next = this.servers.filter(server => server.name !== name)
    if (next.length === this.servers.length) return false
    this.servers = next
    this.persistToDisk()
    return true
  }

  private clone<T>(value: T): T {
    return JSON.parse(JSON.stringify(value)) as T
  }

  private loadFromDisk(): void {
    if (!isSecureStorageAvailable()) {
      this.log.warn('McpConfigStore: safeStorage encryption unavailable; using plaintext file fallback')
    }

    const result = readSecureJson(this.storePath, SECURE_STORE_SCHEMA_VERSION, 'servers')
    this.health = healthForSecureRead(this.storePath, SECURE_STORE_SCHEMA_VERSION, result)
    if (result.kind === 'missing') {
      this.migrateFromPlainConfig()
      return
    }
    if (result.kind === 'future-schema' || result.kind === 'unreadable') {
      this.writeBlocked = true
      this.log.error('McpConfigStore: configuration is protected and will not be overwritten', this.health)
      return
    }
    if (result.kind === 'corrupt') {
      this.servers = []
      this.log.error('McpConfigStore: corrupt configuration was preserved; starting empty', this.health)
      return
    }

    try {
      const normalized = this.normalizeServers(result.value, 'MCP Server 配置')
      this.servers = normalized.servers
      if (normalized.invalid.length > 0) {
        this.protectInvalidEntries(normalized.invalid, 'MCP Server 配置')
        return
      }
      if (result.kind === 'legacy' || result.kind === 'plaintext-legacy') {
        this.persistToDisk()
      }
    } catch (error) {
      this.servers = []
      this.writeBlocked = true
      this.health = {
        status: 'protected',
        filePath: this.storePath,
        schemaVersion: SECURE_STORE_SCHEMA_VERSION,
        error: error instanceof Error ? error.message : String(error),
        detectedAt: Date.now(),
      }
      this.log.error('McpConfigStore: invalid configuration was protected', error)
    }
  }

  private normalizeServers(
    value: unknown,
    label: string,
  ): { servers: StoredMcpServerConfig[]; invalid: InvalidServerConfig[] } {
    if (!Array.isArray(value)) throw new Error(`${label}必须是数组`)
    const names = new Set<string>()
    const servers: StoredMcpServerConfig[] = []
    const invalid: InvalidServerConfig[] = []

    value.forEach((raw, index) => {
      try {
        assertPlainRecord(raw, `${label}[${index}]`)
        if (typeof raw.name !== 'string' || !raw.name.trim()) {
          throw new Error(`${label}[${index}].name 非法`)
        }
        if (names.has(raw.name)) throw new Error(`${label}包含重复名称: ${raw.name}`)
        if (raw.transport !== undefined && !['stdio', 'http', 'sse'].includes(String(raw.transport))) {
          throw new Error(`${label}[${index}].transport 非法`)
        }
        if (raw.clientCapabilities !== undefined) {
          if (
            raw.clientCapabilities === null
            || typeof raw.clientCapabilities !== 'object'
            || Array.isArray(raw.clientCapabilities)
          ) {
            throw new Error(`${label}[${index}].clientCapabilities 非法`)
          }
          const capabilities = raw.clientCapabilities as Record<string, unknown>
          for (const key of ['roots', 'sampling', 'elicitation']) {
            const value = capabilities[key]
            if (
              value !== undefined
              && (value === null || typeof value !== 'object' || Array.isArray(value))
            ) {
              throw new Error(`${label}[${index}].clientCapabilities.${key} 非法`)
            }
          }
        }
        const sanitized = sanitizeJsonValue(raw, `${label}[${index}]`) as unknown as StoredMcpServerConfig
        names.add(raw.name)
        servers.push(sanitized)
      } catch (error) {
        invalid.push({
          index,
          name: typeof (raw as { name?: unknown })?.name === 'string'
            ? String((raw as { name?: unknown }).name)
            : undefined,
          error: error instanceof Error ? error.message : String(error),
        })
      }
    })

    return { servers, invalid }
  }

  private protectInvalidEntries(
    invalid: InvalidServerConfig[],
    label: string,
  ): void {
    this.writeBlocked = true
    const summary = invalid
      .map(entry => `[${entry.index}]${entry.name ? ` ${entry.name}` : ''}: ${entry.error}`)
      .join('; ')
    this.health = {
      status: 'protected',
      filePath: this.storePath,
      schemaVersion: SECURE_STORE_SCHEMA_VERSION,
      error: `${label}包含 ${invalid.length} 个非法条目，已隔离并保护原文件: ${summary}`,
      detectedAt: Date.now(),
    }
    this.log.error('McpConfigStore: invalid entries were isolated; healthy entries remain available', {
      invalidCount: invalid.length,
      healthyCount: this.servers.length,
      invalid,
    })
  }

  /**
   * Older builds stored mcp.servers in config.json. Encrypt first, then remove
   * the plaintext key; a failed write leaves the only copy intact.
   */
  private migrateFromPlainConfig(): void {
    const configStore = ConfigStore.getInstance()
    const legacy = configStore.get('mcp.servers')
    if (!Array.isArray(legacy) || legacy.length === 0) return
    try {
      const normalized = this.normalizeServers(legacy, '旧版 MCP Server 配置')
      this.servers = normalized.servers
      if (normalized.invalid.length > 0) {
        this.protectInvalidEntries(normalized.invalid, '旧版 MCP Server 配置')
        return
      }
      this.persistToDisk()
      configStore.delete('mcp.servers')
      this.health = {
        status: 'migrated',
        filePath: this.storePath,
        schemaVersion: SECURE_STORE_SCHEMA_VERSION,
        sourceSchemaVersion: 1,
        detectedAt: Date.now(),
      }
      this.log.info(`McpConfigStore: migrated ${this.servers.length} server(s) from plaintext config`)
    } catch (error) {
      this.servers = []
      this.writeBlocked = true
      this.health = {
        status: 'protected',
        filePath: this.storePath,
        schemaVersion: SECURE_STORE_SCHEMA_VERSION,
        error: error instanceof Error ? error.message : String(error),
        detectedAt: Date.now(),
      }
      this.log.error('McpConfigStore: legacy migration failed; writes are blocked', this.health)
    }
  }

  private persistToDisk(): void {
    if (this.writeBlocked) {
      throw new Error('MCP 配置由更高版本或不可读环境保护，当前版本不会覆盖该文件')
    }
    try {
      writeSecureJson(this.storePath, SECURE_STORE_SCHEMA_VERSION, 'servers', this.servers)
    } catch (error) {
      this.health = {
        status: 'write-error',
        filePath: this.storePath,
        schemaVersion: SECURE_STORE_SCHEMA_VERSION,
        error: error instanceof Error ? error.message : String(error),
        detectedAt: Date.now(),
      }
      throw error
    }
  }

  public getPersistenceHealth(): PersistenceHealth | null {
    return this.health ? { ...this.health } : null
  }
}
