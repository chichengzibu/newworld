/**
 * New World - Connector / GitHubConfigStore（inc-48）
 *
 * GitHub 账号（访问令牌）配置的持久化层。GitHub 令牌（fine-grained/classic PAT）
 * 是敏感凭据，与邮箱授权码 / 云盘口令 / 日历订阅源 / LLM 密钥同一纪律：
 * 存加密 store（safeStorage），绝不落明文 config.json ——
 * ConfigStore 是通用明文配置，不放秘密。
 *
 * 【结构】扁平单账号：{ enabled?, token?, label?, defaultOwner?, defaultRepo? }
 *   · 全部为空 → 空配置（「GitHub 未接入」语义，与邮件/云盘同型）
 *   · 任一账号字段出现 → token 必填（失败关闭，拒绝保存半套配置，
 *     避免连不上时错误难归因）
 *   · defaultOwner/defaultRepo 为缺省仓库便利项（list_issues/get_issue 可省略参数）
 *   · 令牌格式不校验前缀（ghp_/github_pat_/ghs_ 等形态多样，猜格式会拒绝合法令牌）
 *
 * 4.5.0-alpha 未发布、无真实用户数据，故不做旧键迁移（与 inc-38/39/44 同）。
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

const ITEM_KEY = 'githubConfig'

export interface GitHubConfig {
  enabled?: boolean
  /** GitHub 访问令牌（fine-grained 或 classic PAT） */
  token?: string
  label?: string
  /** 缺省仓库 owner（list_issues/get_issue 省略 owner 参数时使用） */
  defaultOwner?: string
  /** 缺省仓库名（同上） */
  defaultRepo?: string
}

/** 是否为完整可用的 GitHub 账号配置（令牌必填即视为已配置） */
export function isGitHubConfigured(config: GitHubConfig): boolean {
  return !!config.token
}

export class GitHubConfigStore {
  private static instance: GitHubConfigStore
  private log = LogManager.getInstance()
  private storePath: string
  private config: GitHubConfig = {}
  private writeBlocked = false
  private health: PersistenceHealth | null = null

  private constructor() {
    this.storePath = path.join(getHost().getPath('userData'), 'github-config.json.enc')
    this.loadFromDisk()
  }

  public static getInstance(): GitHubConfigStore {
    if (!GitHubConfigStore.instance) GitHubConfigStore.instance = new GitHubConfigStore()
    return GitHubConfigStore.instance
  }

  /** 配置副本（含令牌；仅供主进程内部使用，IPC 回渲染端前必须脱敏） */
  public get(): GitHubConfig {
    return { ...this.config }
  }

  public set(config: GitHubConfig): void {
    this.config = normalizeGitHubConfig(config)
    this.persistToDisk()
  }

  /**
   * 撤销授权（inc-63）：清除全部账号凭据并落盘为空配置 —— 与 set 的「留空保留已存凭据」
   * 合并语义相反，是用户主动断开连接、彻底清除凭据的唯一入口。落盘失败（被更高版本
   * 保护或写错误）时回滚内存配置，绝不留「内存已清、磁盘仍有凭据」的不一致。
   */
  public clear(): void {
    const prev = this.config
    this.config = normalizeGitHubConfig({})
    try {
      this.persistToDisk()
    } catch (error) {
      this.config = prev
      throw error
    }
    this.log.info('GitHubConfigStore: GitHub 账号已撤销，凭据已清除')
  }

  public getPersistenceHealth(): PersistenceHealth | null {
    return this.health ? { ...this.health } : null
  }

  private loadFromDisk(): void {
    if (!isSecureStorageAvailable()) {
      this.log.warn('GitHubConfigStore: safeStorage unavailable, using plaintext fallback')
    }
    const result = readSecureJson(this.storePath, SECURE_STORE_SCHEMA_VERSION, ITEM_KEY)
    this.health = healthForSecureRead(this.storePath, SECURE_STORE_SCHEMA_VERSION, result)
    if (result.kind === 'missing') return
    if (result.kind === 'future-schema' || result.kind === 'unreadable') {
      this.writeBlocked = true
      this.log.error('GitHubConfigStore: configuration is protected', this.health)
      return
    }
    if (result.kind === 'corrupt') {
      this.log.error('GitHubConfigStore: corrupt configuration was preserved', this.health)
      return
    }
    try {
      const items = result.value ?? []
      if (items.length > 1) throw new Error('GitHub 配置只能包含一个条目')
      this.config = normalizeGitHubConfig(items[0] ?? {})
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
      this.log.error('GitHubConfigStore: invalid configuration was protected', error)
    }
  }

  private persistToDisk(): void {
    if (this.writeBlocked) {
      throw new Error('GitHub 配置由更高版本或不可读环境保护，当前版本不会覆盖该文件')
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
      this.log.warn('GitHubConfigStore: persist failed', error)
      throw error
    }
  }
}

/** 校验并归一 GitHub 配置；非法抛错（调用方失败关闭） */
export function normalizeGitHubConfig(value: unknown): GitHubConfig {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('GitHub 配置必须是对象')
  }
  const raw = value as Record<string, unknown>
  const config: GitHubConfig = {}
  if (raw.enabled !== undefined) {
    if (typeof raw.enabled !== 'boolean') throw new Error('GitHub 配置 enabled 必须是布尔')
    config.enabled = raw.enabled
  }
  // 账号字段出现检测：任一出现 → token 必填（失败关闭）
  const accountKeys = ['token', 'label', 'defaultOwner', 'defaultRepo'] as const
  const hasAnyAccountField = accountKeys.some((k) => raw[k] !== undefined)
  if (!hasAnyAccountField) return config
  const token = optionalTrimmed(raw, 'token')
  if (!token) throw new Error('GitHub 配置缺少 token')
  config.token = token
  const label = optionalTrimmed(raw, 'label')
  if (label !== undefined) config.label = label
  const defaultOwner = optionalTrimmed(raw, 'defaultOwner')
  if (defaultOwner !== undefined) config.defaultOwner = defaultOwner
  const defaultRepo = optionalTrimmed(raw, 'defaultRepo')
  if (defaultRepo !== undefined) config.defaultRepo = defaultRepo
  return config
}

function optionalTrimmed(raw: Record<string, unknown>, key: string): string | undefined {
  const field = raw[key]
  if (field === undefined) return undefined
  if (typeof field !== 'string') {
    throw new Error('GitHub 配置 ' + key + ' 必须是字符串')
  }
  return field.trim() || undefined
}
