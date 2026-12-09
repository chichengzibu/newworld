/**
 * New World - Connector / WebDavConfigStore（inc-44）
 *
 * 云盘（WebDAV）账号配置的持久化层。WebDAV 口令（应用密码/密码）是敏感凭据，
 * 与邮箱授权码 / 日历订阅源 / LLM 密钥同一纪律：存加密 store（safeStorage），
 * 绝不落明文 config.json —— ConfigStore 是通用明文配置，不放秘密。
 *
 * 【结构】扁平单账号：{ enabled?, serverUrl?, username?, password?, label? }
 *   · 全部为空 → 空配置（「云盘未接入」语义，与邮件/日历同型）
 *   · 任一账号字段出现 → serverUrl/username/password 三者齐备（失败关闭，
 *     拒绝保存半套配置，避免连不上时错误难归因）
 *   · serverUrl 必须是 http(s) URL（保存即校验，连接时不再猜）
 *
 * 4.5.0-alpha 未发布、无真实用户数据，故不做旧键迁移（与 inc-38/39 同）。
 */

import * as fs from 'node:fs'
import * as path from 'node:path'
import { LogManager } from '../core/LogManager'
import { getHost } from '../platform/runtime'
import {
  SECURE_STORE_SCHEMA_VERSION,
  healthForSecureRead,
  isSecureStorageAvailable,
  readSecureJson,
  writeSecureJson,
} from '../core/secureJsonStore'
import type { PersistenceHealth } from '../core/persistedJson'

const ITEM_KEY = 'webdavConfig'

export interface WebDavConfig {
  enabled?: boolean
  /** WebDAV 服务器地址（可含基础路径，如 https://dav.jianguoyun.com/dav） */
  serverUrl?: string
  username?: string
  password?: string
  label?: string
}

/** 是否为完整可用的 WebDAV 账号配置（三项必填齐备） */
export function isWebDavConfigured(config: WebDavConfig): boolean {
  return !!(config.serverUrl && config.username && config.password)
}

export class WebDavConfigStore {
  private static instance: WebDavConfigStore
  private log = LogManager.getInstance()
  private storePath: string
  private config: WebDavConfig = {}
  private writeBlocked = false
  private health: PersistenceHealth | null = null

  private constructor() {
    this.storePath = path.join(getHost().getPath('userData'), 'webdav-config.json.enc')
    this.loadFromDisk()
  }

  public static getInstance(): WebDavConfigStore {
    if (!WebDavConfigStore.instance) WebDavConfigStore.instance = new WebDavConfigStore()
    return WebDavConfigStore.instance
  }

  /** 配置副本（含口令；仅供主进程内部使用，IPC 回渲染端前必须脱敏） */
  public get(): WebDavConfig {
    return { ...this.config }
  }

  public set(config: WebDavConfig): void {
    this.config = normalizeWebDavConfig(config)
    this.persistToDisk()
  }

  /**
   * 撤销授权（inc-63）：清除全部账号凭据并落盘为空配置 —— 与 set 的「留空保留已存凭据」
   * 合并语义相反，是用户主动断开连接、彻底清除凭据的唯一入口。落盘失败（被更高版本
   * 保护或写错误）时回滚内存配置，绝不留「内存已清、磁盘仍有凭据」的不一致。
   */
  public clear(): void {
    const prev = this.config
    this.config = normalizeWebDavConfig({})
    try {
      this.persistToDisk()
    } catch (error) {
      this.config = prev
      throw error
    }
    this.log.info('WebDavConfigStore: 云盘账号已撤销，凭据已清除')
  }

  public getPersistenceHealth(): PersistenceHealth | null {
    return this.health ? { ...this.health } : null
  }

  private loadFromDisk(): void {
    if (!isSecureStorageAvailable()) {
      this.log.warn('WebDavConfigStore: safeStorage unavailable, using plaintext fallback')
    }
    const result = readSecureJson(this.storePath, SECURE_STORE_SCHEMA_VERSION, ITEM_KEY)
    this.health = healthForSecureRead(this.storePath, SECURE_STORE_SCHEMA_VERSION, result)
    if (result.kind === 'missing') return
    if (result.kind === 'future-schema' || result.kind === 'unreadable') {
      this.writeBlocked = true
      this.log.error('WebDavConfigStore: configuration is protected', this.health)
      return
    }
    if (result.kind === 'corrupt') {
      this.log.error('WebDavConfigStore: corrupt configuration was preserved', this.health)
      return
    }
    try {
      const items = result.value ?? []
      if (items.length > 1) throw new Error('WebDAV 配置只能包含一个条目')
      this.config = normalizeWebDavConfig(items[0] ?? {})
      if (result.kind === 'legacy' || result.kind === 'plaintext-legacy') this.persistToDisk()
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
      this.log.error('WebDavConfigStore: invalid configuration was protected', error)
    }
  }

  private persistToDisk(): void {
    if (this.writeBlocked) {
      throw new Error('WebDAV 配置由更高版本或不可读环境保护，当前版本不会覆盖该文件')
    }
    try {
      fs.mkdirSync(path.dirname(this.storePath), { recursive: true })
      const hasContent = Object.keys(this.config).length > 0
      writeSecureJson(this.storePath, SECURE_STORE_SCHEMA_VERSION, ITEM_KEY, hasContent ? [this.config] : [])
    } catch (error) {
      this.health = {
        status: 'write-error',
        filePath: this.storePath,
        schemaVersion: SECURE_STORE_SCHEMA_VERSION,
        error: error instanceof Error ? error.message : String(error),
        detectedAt: Date.now(),
      }
      this.log.warn('WebDavConfigStore: persist failed', error)
      throw error
    }
  }
}

/** 校验并归一 WebDAV 配置；非法抛错（调用方失败关闭） */
export function normalizeWebDavConfig(value: unknown): WebDavConfig {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('WebDAV 配置必须是对象')
  }
  const raw = value as Record<string, unknown>
  const config: WebDavConfig = {}
  if (raw.enabled !== undefined) {
    if (typeof raw.enabled !== 'boolean') throw new Error('WebDAV 配置 enabled 必须是布尔')
    config.enabled = raw.enabled
  }
  // 账号字段出现检测：任一出现 → 三项必填齐备（失败关闭）
  const accountKeys = ['serverUrl', 'username', 'password', 'label'] as const
  const hasAnyAccountField = accountKeys.some((k) => raw[k] !== undefined)
  if (!hasAnyAccountField) return config
  const serverUrl = optionalTrimmed(raw, 'serverUrl')
  if (!serverUrl) throw new Error('WebDAV 配置缺少 serverUrl')
  if (!/^https?:\/\//i.test(serverUrl)) {
    throw new Error('WebDAV 配置 serverUrl 必须是 http(s) URL')
  }
  try {
    new URL(serverUrl)
  } catch {
    throw new Error('WebDAV 配置 serverUrl 不是合法 URL')
  }
  const username = optionalTrimmed(raw, 'username')
  if (!username) throw new Error('WebDAV 配置缺少 username')
  const password = optionalTrimmed(raw, 'password')
  if (!password) throw new Error('WebDAV 配置缺少 password')
  config.serverUrl = serverUrl
  config.username = username
  config.password = password
  const label = optionalTrimmed(raw, 'label')
  if (label !== undefined) config.label = label
  return config
}

function optionalTrimmed(raw: Record<string, unknown>, key: string): string | undefined {
  const field = raw[key]
  if (field === undefined) return undefined
  if (typeof field !== 'string') {
    throw new Error('WebDAV 配置 ' + key + ' 必须是字符串')
  }
  return field.trim() || undefined
}