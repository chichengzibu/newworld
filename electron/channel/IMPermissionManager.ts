/**
 * New World - Channel / IMPermissionManager (W7.1)
 *
 * 校验"谁可以对该通道说话 / 该通道可对谁说话"。
 */

import { LogManager } from '../core/LogManager'
import { getHost } from '../platform/runtime'
import * as fs from 'node:fs'
import * as path from 'node:path'
import type { ChannelMessage } from '../contracts/types'
import type { ChannelKind } from './ChannelTypes'

/**
 * IMPermissionManager: 校验"谁可以对该通道说话/该通道可对谁说话"
 *
 * 安全策略：默认拒绝。只有显式授权的发送者才能触发 Agent。
 */
export class IMPermissionManager {
  private static instance: IMPermissionManager
  private log = LogManager.getInstance()
  /** channelKind → 允许的 userId/openId 列表 */
  private whitelist: Map<string, Set<string>> = new Map()

  private constructor() {
    this.loadFromDisk()
  }

  public static getInstance(): IMPermissionManager {
    if (!IMPermissionManager.instance) IMPermissionManager.instance = new IMPermissionManager()
    return IMPermissionManager.instance
  }

  // ── 持久化（M4.9）───────────────────────────────────────────────
  //
  // 白名单必须持久化：重启后授权不能丢失，撤销也不能因重启而被绕过。
  private storePath(): string {
    return path.join(getHost().getPath('userData'), 'im-permissions.json')
  }

  private loadFromDisk(): void {
    try {
      const p = this.storePath()
      if (!fs.existsSync(p)) return
      const data = JSON.parse(fs.readFileSync(p, 'utf-8')) as Record<string, unknown>
      for (const [kind, list] of Object.entries(data ?? {})) {
        if (!Array.isArray(list)) continue
        const set = new Set(
          list
            .filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
            .map((x) => x.trim()),
        )
        if (set.size > 0) this.whitelist.set(kind, set)
      }
      this.log.info('[IMPermissionManager] 白名单已加载', { channels: this.whitelist.size })
    } catch (e) {
      this.log.warn('[IMPermissionManager] 白名单加载失败，从空开始', e)
    }
  }

  private persist(): void {
    try {
      fs.mkdirSync(path.dirname(this.storePath()), { recursive: true })
      fs.writeFileSync(this.storePath(), JSON.stringify(this.listAll(), null, 2), 'utf-8')
    } catch (e) {
      this.log.warn('[IMPermissionManager] 白名单保存失败', e)
    }
  }

  grant(channelKind: ChannelKind, userId: string): void {
    const normalized = userId.trim()
    if (!normalized) return
    const set = this.whitelist.get(channelKind) ?? new Set<string>()
    set.add(normalized)
    this.whitelist.set(channelKind, set)
    this.persist()
    this.log.info(`IMPermissionManager: ${channelKind} 授权 ${normalized}`)
  }

  revoke(channelKind: ChannelKind, userId: string): boolean {
    const normalized = userId.trim()
    if (!normalized) return false
    const set = this.whitelist.get(channelKind)
    if (!set) return false
    const ok = set.delete(normalized)
    if (ok) {
      if (set.size === 0) this.whitelist.delete(channelKind)
      this.persist()
    }
    return ok
  }

  check(channelKind: ChannelKind, userId: string): boolean {
    const normalized = userId.trim()
    if (!normalized) return false
    const set = this.whitelist.get(channelKind)
    return set?.has(normalized) ?? false
  }

  /**
   * 入站鉴权。
   *
   * `from` 是发送者，`to` 是接收方/会话。群聊里同一个 `to` 可能对应许多
   * 成员，因此缺少 `from` 时必须拒绝，不能退回按群授权。
   */
  isAllowed(message: ChannelMessage, channelKind: ChannelKind): boolean {
    const sender = (message.from ?? '').trim()
    if (!sender) return false
    return this.check(channelKind, sender)
  }

  listWhitelist(channelKind: ChannelKind): string[] {
    return [...(this.whitelist.get(channelKind) ?? new Set<string>())]
  }

  /**
   * P2-04: 列出所有通道的授权(全量快照)
   */
  listAll(): Record<string, string[]> {
    const out: Record<string, string[]> = {}
    for (const [ch, set] of this.whitelist) {
      out[ch] = [...set]
    }
    return out
  }

  /**
   * P2-04: 导出为 JSON
   */
  exportToJson(): string {
    return JSON.stringify(this.listAll(), null, 2)
  }

  /**
   * P2-04: 从 JSON 导入(覆盖式)
   * 格式:{ "im-feishu": ["user1", "user2"], ... }
   */
  importFromJson(json: string, mode: 'merge' | 'replace' = 'replace'): { imported: number; skipped: number } {
    let parsed: any
    try {
      parsed = JSON.parse(json)
    } catch (e) {
      throw new Error(`JSON 解析失败: ${(e as Error).message}`)
    }
    if (typeof parsed !== 'object' || parsed === null) {
      throw new Error('JSON 必须是 object')
    }
    let imported = 0
    let skipped = 0
    if (mode === 'replace') this.whitelist.clear()
    for (const [channel, users] of Object.entries(parsed)) {
      if (!Array.isArray(users)) {
        skipped += 1
        continue
      }
      const set = this.whitelist.get(channel) ?? new Set<string>()
      for (const u of users) {
        if (typeof u === 'string' && u.trim().length > 0) {
          set.add(u.trim())
          imported += 1
        }
      }
      if (set.size > 0) this.whitelist.set(channel, set)
    }
    this.persist()
    this.log.info(`IMPermissionManager: 导入 ${imported} entries, mode=${mode}`)
    return { imported, skipped }
  }

  /**
   * P2-04: 清空(慎用)
   */
  clearAll(): void {
    this.whitelist.clear()
    this.persist()
  }
}
