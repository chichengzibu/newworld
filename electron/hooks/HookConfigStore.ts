/**
 * New World - hooks 规则持久化 (inc-413)
 *
 * userData/hooks.json, 普通 JSON (无凭据字段, 不走 safeStorage —— 与
 * mcp-config.json.enc 的分工一致: 密钥才加密, 规则是用户可直读可编辑的配置)。
 *
 * 【fail 语义】
 *   · 读: 文件缺失/损坏/未来 schema → readVersionedJson 已做保全副本, 这里
 *     一律回落空规则 + 记 health (fail-open 到「没有 hooks」, 不让坏文件卡死 agent)。
 *   · 写: 持久化失败 → throw (fail-closed)。配置写不进去还回报成功, 用户会
 *     以为规则生效了 —— 与 McpConfigStore 的 writeBlocked 纪律同款。
 *
 * 【测试 seam】构造函数接受 storePath (node 环境无 getHost 也能跑), 单例
 * 走默认 userData 路径 —— 与 commandDecide 的 setAuditSink 注入精神一致。
 */
import * as fs from 'node:fs'
import * as path from 'node:path'
import { getHost } from '../platform/runtime'
import { LogManager } from '../core/LogManager'
import {
  healthForRead,
  readVersionedJson,
  writeVersionedJson,
  type PersistenceHealth,
} from '../core/persistedJson'
import {
  normalizeHookRuleInput,
  type HookSnapshot,
  type HookRule,
  type HookRuleInput,
} from './HookTypes'

const HOOKS_SCHEMA_VERSION = 1

function generateRuleId(): string {
  return `hook_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
}

/** 读取落盘形状 → 合法规则数组; 非法条目逐条跳过并 warn (坏一条不废全部) */
function parseStoredRules(value: unknown, log: { warn: (message: string, ...args: unknown[]) => void }): HookRule[] {
  const rules: HookRule[] = []
  if (!value || typeof value !== 'object') return rules
  const rawRules = (value as { rules?: unknown }).rules
  if (!Array.isArray(rawRules)) return rules
  for (const item of rawRules) {
    if (!item || typeof item !== 'object') continue
    const record = item as Record<string, unknown>
    const id = typeof record.id === 'string' && record.id.trim() ? record.id.trim() : ''
    const event = record.event
    if (!id || (event !== 'PreToolUse' && event !== 'PostToolUse')) {
      log.warn(`HookConfigStore: 跳过非法 hook 条目 (id=${id || '?'})`)
      continue
    }
    const normalized = normalizeHookRuleInput({
      event,
      matcher: record.matcher,
      command: record.command,
      timeoutMs: record.timeoutMs,
      enabled: record.enabled,
    })
    if (!normalized.ok) {
      log.warn(`HookConfigStore: 跳过非法 hook 条目 ${id} — ${normalized.error}`)
      continue
    }
    rules.push({ id, ...normalized.rule })
  }
  return rules
}

export class HookConfigStore {
  private static instance: HookConfigStore | undefined
  private log = LogManager.getInstance()
  private storePath: string
  private enabled = true
  private rules: HookRule[] = []
  private writeBlocked = false
  private health: PersistenceHealth | null = null

  constructor(storePath?: string) {
    this.storePath =
      storePath ?? path.join(getHost().getPath('userData'), 'hooks.json')
    this.loadFromDisk()
  }

  public static getInstance(): HookConfigStore {
    if (!HookConfigStore.instance) HookConfigStore.instance = new HookConfigStore()
    return HookConfigStore.instance
  }

  /** 测试注入: 替换单例 (null = 复位, 下次 getInstance 重建) */
  public static setInstanceForTest(store: HookConfigStore | null): void {
    HookConfigStore.instance = store ?? undefined
  }

  private loadFromDisk(): void {
    try {
      const result = readVersionedJson(this.storePath, HOOKS_SCHEMA_VERSION)
      this.health = null
      if (result.kind === 'missing') return
      if (result.kind === 'corrupt' || result.kind === 'future-schema') {
        this.health = healthForRead(this.storePath, HOOKS_SCHEMA_VERSION, result)
        this.log.warn(`HookConfigStore: ${result.kind} — 回落空规则 (${result.error ?? ''})`)
        return
      }
      const value = result.value as Record<string, unknown>
      this.enabled = value.enabled !== false
      this.rules = parseStoredRules(value, this.log)
    } catch (error) {
      // 读盘异常 (权限等) → 空规则, 不阻塞启动
      this.log.warn(`HookConfigStore: 读取失败, 回落空规则 — ${String(error)}`)
      this.rules = []
    }
  }

  private persist(): void {
    if (this.writeBlocked) {
      throw new Error('hooks 配置此前写入失败已被阻断, 请重启应用后重试')
    }
    try {
      fs.mkdirSync(path.dirname(this.storePath), { recursive: true })
      writeVersionedJson(this.storePath, HOOKS_SCHEMA_VERSION, {
        enabled: this.enabled,
        rules: this.rules,
      })
      this.health = null
    } catch (error) {
      this.writeBlocked = true
      this.log.error('HookConfigStore: 持久化失败 (fail-closed)', error)
      throw new Error(`hooks 配置写入失败: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  getSnapshot(): HookSnapshot {
    return { enabled: this.enabled, rules: this.rules.map((rule) => ({ ...rule })) }
  }

  getHealth(): PersistenceHealth | null {
    return this.health
  }

  /** 总开关读取 (inc-428): 引擎据此把用户规则与插件规则一起停 */
  isEnabled(): boolean {
    return this.enabled
  }

  setEnabled(enabled: boolean): HookSnapshot {
    this.enabled = Boolean(enabled)
    this.persist()
    return this.getSnapshot()
  }

  addRule(input: HookRuleInput): HookSnapshot {
    const normalized = normalizeHookRuleInput(input)
    if (!normalized.ok) throw new Error(normalized.error)
    const rule: HookRule = { id: generateRuleId(), ...normalized.rule }
    this.rules.push(rule)
    this.persist()
    return this.getSnapshot()
  }

  updateRule(id: string, patch: HookRuleInput & { id?: unknown }): HookSnapshot {
    const index = this.rules.findIndex((rule) => rule.id === id)
    if (index < 0) throw new Error(`hook 规则不存在: ${id}`)
    const current = this.rules[index]
    // 合并语义: patch 未提供的字段沿用现值 (前端可以只发改动字段)
    const merged = normalizeHookRuleInput({
      event: patch.event !== undefined ? patch.event : current.event,
      matcher: patch.matcher !== undefined ? patch.matcher : current.matcher,
      command: patch.command !== undefined ? patch.command : current.command,
      timeoutMs: patch.timeoutMs !== undefined ? patch.timeoutMs : current.timeoutMs,
      enabled: patch.enabled !== undefined ? patch.enabled : current.enabled,
    })
    if (!merged.ok) throw new Error(merged.error)
    this.rules[index] = { id: current.id, ...merged.rule }
    this.persist()
    return this.getSnapshot()
  }

  removeRule(id: string): HookSnapshot {
    const index = this.rules.findIndex((rule) => rule.id === id)
    if (index < 0) throw new Error(`hook 规则不存在: ${id}`)
    this.rules.splice(index, 1)
    this.persist()
    return this.getSnapshot()
  }

  /** 引擎用: 当前生效规则 (总开关 false → 空数组; 返回副本防外部篡改) */
  effectiveRules(): HookRule[] {
    if (!this.enabled) return []
    return this.rules.map((rule) => ({ ...rule }))
  }
}
