/**
 * New World - Connector / CalendarConfigStore（inc-38）
 *
 * 日历订阅配置的持久化层。订阅源可能带 Basic Auth 账号口令（敏感），
 * 因此与 LLM/IM/Embedding 等凭据同一纪律：存加密 store（safeStorage），
 * 绝不落明文 config.json —— ConfigStore 是通用明文配置，不放秘密。
 *
 * 【与 inc-37 的关系】inc-37 的 CalendarConnector 从 ConfigStore 读 connector.calendar；
 * 本 store 成为唯一事实源（加密），CalendarConnector.loadConfig 改从这里读。
 * 4.5.0-alpha 未发布、无真实用户数据，故不做旧键迁移。
 *
 * 【结构】{ enabled?: boolean, cacheTtlMs?: number, sources: [{ id?, url, label?, username?, password? }] }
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

const ITEM_KEY = 'calendarConfig'

export interface CalendarSourceConfig {
  id?: string
  url: string
  label?: string
  username?: string
  password?: string
}

export interface CalendarConfig {
  enabled?: boolean
  cacheTtlMs?: number
  sources: CalendarSourceConfig[]
}

export class CalendarConfigStore {
  private static instance: CalendarConfigStore
  private log = LogManager.getInstance()
  private storePath: string
  private config: CalendarConfig = { sources: [] }
  private writeBlocked = false
  private health: PersistenceHealth | null = null

  private constructor() {
    this.storePath = path.join(getHost().getPath('userData'), 'calendar-config.json.enc')
    this.loadFromDisk()
  }

  public static getInstance(): CalendarConfigStore {
    if (!CalendarConfigStore.instance) CalendarConfigStore.instance = new CalendarConfigStore()
    return CalendarConfigStore.instance
  }

  /** 配置副本（含口令；仅供主进程内部使用，IPC 回渲染端前必须脱敏） */
  public get(): CalendarConfig {
    const out: CalendarConfig = { sources: this.config.sources.map((s) => ({ ...s })) }
    if (this.config.enabled !== undefined) out.enabled = this.config.enabled
    if (this.config.cacheTtlMs !== undefined) out.cacheTtlMs = this.config.cacheTtlMs
    return out
  }

  public set(config: CalendarConfig): void {
    this.config = normalizeCalendarConfig(config)
    this.persistToDisk()
  }

  /**
   * 撤销授权（inc-63）：清除全部账号凭据并落盘为空配置 —— 与 set 的「留空保留已存凭据」
   * 合并语义相反，是用户主动断开连接、彻底清除凭据的唯一入口。落盘失败（被更高版本
   * 保护或写错误）时回滚内存配置，绝不留「内存已清、磁盘仍有凭据」的不一致。
   */
  public clear(): void {
    const prev = this.config
    this.config = normalizeCalendarConfig({})
    try {
      this.persistToDisk()
    } catch (error) {
      this.config = prev
      throw error
    }
    this.log.info('CalendarConfigStore: 日历订阅源已撤销，凭据已清除')
  }

  public getPersistenceHealth(): PersistenceHealth | null {
    return this.health ? { ...this.health } : null
  }

  private loadFromDisk(): void {
    if (!isSecureStorageAvailable()) {
      this.log.warn('CalendarConfigStore: safeStorage unavailable, using plaintext fallback')
    }
    const result = readSecureJson(this.storePath, SECURE_STORE_SCHEMA_VERSION, ITEM_KEY)
    this.health = healthForSecureRead(this.storePath, SECURE_STORE_SCHEMA_VERSION, result)
    if (result.kind === 'missing') return
    if (result.kind === 'future-schema' || result.kind === 'unreadable') {
      this.writeBlocked = true
      this.log.error('CalendarConfigStore: configuration is protected', this.health)
      return
    }
    if (result.kind === 'corrupt') {
      this.log.error('CalendarConfigStore: corrupt configuration was preserved', this.health)
      return
    }
    try {
      const items = result.value ?? []
      if (items.length > 1) throw new Error('日历配置只能包含一个条目')
      this.config = normalizeCalendarConfig(items[0] ?? {})
      if (result.kind === 'legacy' || result.kind === 'plaintext-legacy') this.persistToDisk()
    } catch (error) {
      this.config = { sources: [] }
      this.writeBlocked = true
      this.health = {
        status: 'protected',
        filePath: this.storePath,
        schemaVersion: SECURE_STORE_SCHEMA_VERSION,
        error: error instanceof Error ? error.message : String(error),
        detectedAt: Date.now(),
      }
      this.log.error('CalendarConfigStore: invalid configuration was protected', error)
    }
  }

  private persistToDisk(): void {
    if (this.writeBlocked) {
      throw new Error('日历配置由更高版本或不可读环境保护，当前版本不会覆盖该文件')
    }
    try {
      fs.mkdirSync(path.dirname(this.storePath), { recursive: true })
      const hasContent =
        this.config.enabled !== undefined ||
        this.config.cacheTtlMs !== undefined ||
        this.config.sources.length > 0
      writeSecureJson(this.storePath, SECURE_STORE_SCHEMA_VERSION, ITEM_KEY, hasContent ? [this.config] : [])
    } catch (error) {
      this.health = {
        status: 'write-error',
        filePath: this.storePath,
        schemaVersion: SECURE_STORE_SCHEMA_VERSION,
        error: error instanceof Error ? error.message : String(error),
        detectedAt: Date.now(),
      }
      this.log.warn('CalendarConfigStore: persist failed', error)
      throw error
    }
  }
}

/** 校验并归一订阅配置；非法抛错（调用方失败关闭） */
export function normalizeCalendarConfig(value: unknown): CalendarConfig {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('日历配置必须是对象')
  }
  const raw = value as Record<string, unknown>
  const config: CalendarConfig = { sources: [] }
  if (raw.enabled !== undefined) {
    if (typeof raw.enabled !== 'boolean') throw new Error('日历配置 enabled 必须是布尔')
    config.enabled = raw.enabled
  }
  if (raw.cacheTtlMs !== undefined) {
    const n = Number(raw.cacheTtlMs)
    if (!Number.isFinite(n) || n <= 0) throw new Error('日历配置 cacheTtlMs 必须是正数')
    config.cacheTtlMs = Math.floor(n)
  }
  if (raw.sources !== undefined) {
    if (!Array.isArray(raw.sources)) throw new Error('日历配置 sources 必须是数组')
    config.sources = raw.sources.map((s, i) => normalizeCalendarSource(s, i))
  }
  return config
}

function normalizeCalendarSource(value: unknown, index: number): CalendarSourceConfig {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('日历订阅源 #' + (index + 1) + ' 必须是对象')
  }
  const raw = value as Record<string, unknown>
  const url = raw.url
  if (typeof url !== 'string' || !url.trim()) {
    throw new Error('日历订阅源 #' + (index + 1) + ' 缺少 url')
  }
  const source: CalendarSourceConfig = { url: url.trim() }
  const id = optionalTrimmed(raw, 'id', index)
  if (id !== undefined) source.id = id
  const label = optionalTrimmed(raw, 'label', index)
  if (label !== undefined) source.label = label
  const username = optionalTrimmed(raw, 'username', index)
  if (username !== undefined) source.username = username
  const password = optionalTrimmed(raw, 'password', index)
  if (password !== undefined) source.password = password
  return source
}

function optionalTrimmed(raw: Record<string, unknown>, key: string, index: number): string | undefined {
  const field = raw[key]
  if (field === undefined) return undefined
  if (typeof field !== 'string') {
    throw new Error('日历订阅源 #' + (index + 1) + ' ' + key + ' 必须是字符串')
  }
  return field.trim() || undefined
}
