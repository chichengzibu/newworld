/**
 * New World - 插件管理器(持久化 + 生命周期入口)
 *
 * 职责:扫描 userData/plugins → 维护 enabled 状态(持久化到 state.json)→
 * 通过 PluginHost 激活/停用 → 暴露当前激活的全部工具给 agent 同步。
 *
 * 【inc-428 hooks 接线】激活/停用/崩溃生命周期同步插件 hooks 提供者
 * (HookRuleRegistry):清单声明 contributes.hooks 且激活成功的插件注册进
 * 引擎规则合并;停用/崩溃/目录消失即注销。管理器只依赖 hooks 域的注册表
 * 与类型,不 import HookEngine(拉取合并发生在引擎侧,依赖方向 plugin → hooks)。
 *
 * 【与 agent 的边界】本类【不】import LlmAgentBrain —— 工具同步是拉取式:
 * 由 ipc/plugin 域或 main.ts 在 enable/disable/启动后调用
 * LlmAgentBrain.syncPluginTools(getAllActiveTools())。这样管理器保持纯
 * 状态机,可离线单测,也不产生循环依赖。
 *
 * 【安装口径 v1】插件 = userData/plugins/<id>/ 的目录(含 plugin.json +
 * 入口),安装途径为 PluginInstaller 的 zip 包导入或用户手动放置。管理器
 * 只扫描/启用/停用,不做破坏性卸载(删除目录留待带审计的版本)。
 *
 * 【执行沙箱】插件代码缺省在专属子进程运行(PluginHost 沙箱模式)。子进程
 * 崩溃时:记录置 error、持久化 enabled=false(不自动复活)、移除工具,并
 * 触发崩溃回调(生产接线在 main.ts:从 agent 工具表移除该插件工具)。
 *
 * 【持久化】enabled 状态走 readVersionedJson/writeVersionedJson,
 * 与 MCP/技能存储同构:损坏/未来 schema 只读保护,不静默覆盖。
 */
import * as path from 'node:path'
import { LogManager } from '../core/LogManager'
import { getHost } from '../platform/runtime'
import {
  healthForRead,
  readVersionedJson,
  writeVersionedJson,
  type PersistenceHealth,
} from '../core/persistedJson'
import type { PiPiTool } from '../agent/tools/Tool'
import {
  clearHookRuleProviders,
  listHookRuleProviderLabels,
  registerHookRuleProvider,
  unregisterHookRuleProvider,
} from '../hooks/HookRuleRegistry'
import { HOOK_TIMEOUT_DEFAULT_MS, type HookRule } from '../hooks/HookTypes'
import { PluginHost, type PluginModuleLoader, type PluginSandboxOptions } from './PluginHost'
import type { PluginRecord } from './PluginTypes'

const STATE_SCHEMA_VERSION = 1

interface EnabledStateEntry {
  enabled: boolean
}
type EnabledState = Record<string, EnabledStateEntry>

export interface PluginManagerOptions {
  /** 插件根目录;缺省 userData/plugins */
  pluginsDir?: string
  /** 入口模块加载器(测试注入;注入即进程内模式,不启用沙箱) */
  loader?: PluginModuleLoader
  /** 插件进程沙箱配置(透传 PluginHost;缺省启用) */
  sandbox?: PluginSandboxOptions | false
}

export class PluginManager {
  private static instance: PluginManager | null = null
  private log = LogManager.getInstance()
  private readonly host: PluginHost
  private readonly statePath: string
  private enabledState: EnabledState = {}
  private records = new Map<string, PluginRecord>()
  private writeBlocked = false
  private health: PersistenceHealth | null = null
  private crashHandler: ((pluginId: string, reason: string) => void) | null = null

  constructor(opts: PluginManagerOptions = {}) {
    const base = opts.pluginsDir ?? path.join(getHost().getPath('userData'), 'plugins')
    this.host = new PluginHost({
      pluginsDir: base,
      ...(opts.loader ? { loader: opts.loader } : {}),
      ...(opts.sandbox !== undefined ? { sandbox: opts.sandbox } : {}),
      onPluginCrashed: (pluginId, reason) => this.handlePluginCrashed(pluginId, reason),
    })
    this.statePath = path.join(base, 'state.json')
    this.loadState()
  }

  /** 生产单例 */
  static getInstance(): PluginManager {
    if (!PluginManager.instance) PluginManager.instance = new PluginManager()
    return PluginManager.instance
  }

  /** 测试/隔离实例工厂(不触碰单例) */
  static createForTest(opts: PluginManagerOptions): PluginManager {
    return new PluginManager(opts)
  }

  getPluginsDir(): string {
    return this.host.getPluginDir()
  }

  getHealth(): PersistenceHealth | null {
    return this.health
  }

  private loadState(): void {
    try {
      const result = readVersionedJson(this.statePath, STATE_SCHEMA_VERSION)
      this.health = healthForRead(this.statePath, STATE_SCHEMA_VERSION, result)
      if (result.kind === 'loaded' || result.kind === 'legacy') {
        const plugins = result.value?.plugins
        if (plugins && typeof plugins === 'object' && !Array.isArray(plugins)) {
          const next: EnabledState = {}
          for (const [id, entry] of Object.entries(plugins as Record<string, unknown>)) {
            if (entry && typeof entry === 'object' && 'enabled' in entry) {
              next[id] = { enabled: Boolean((entry as EnabledStateEntry).enabled) }
            }
          }
          this.enabledState = next
        }
      }
      // corrupt / future-schema → 只读保护:enabledState 保持空,writeBlocked
      if (result.kind === 'corrupt' || result.kind === 'future-schema') {
        this.writeBlocked = true
        this.log.warn(`PluginManager: state.json ${result.kind},进入只读保护 — ${result.error ?? ''}`)
      }
    } catch (error) {
      this.writeBlocked = true
      this.log.warn(
        `PluginManager: 读取 state.json 失败 — ${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }

  private persistState(): void {
    if (this.writeBlocked) return
    try {
      writeVersionedJson(this.statePath, STATE_SCHEMA_VERSION, { plugins: this.enabledState })
    } catch (error) {
      this.writeBlocked = true
      this.log.warn(
        `PluginManager: 写入 state.json 失败,转只读 — ${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }

  /** 设置崩溃回调(生产接线:从 agent 工具表移除崩溃插件的工具) */
  setCrashHandler(handler: (pluginId: string, reason: string) => void): void {
    this.crashHandler = handler
  }

  /** 沙箱进程崩溃:记录置 error、持久化 enabled=false、通知回调(幂等) */
  private handlePluginCrashed(pluginId: string, reason: string): void {
    const record = this.records.get(pluginId)
    if (record) {
      this.records.set(pluginId, {
        ...record,
        enabled: false,
        state: 'error',
        error: `沙箱进程崩溃: ${reason}`,
        tools: [],
        activatedAt: undefined,
      })
      // 崩溃后不自动复活:下次启动不再自动激活,需用户显式重新启用
      this.enabledState[pluginId] = { enabled: false }
      this.persistState()
    }
    // inc-428: 崩溃即注销 hooks 提供者(提供者 rules() 的活性检查是双保险)
    this.syncPluginHookProvider(pluginId)
    try {
      this.crashHandler?.(pluginId, reason)
    } catch (error) {
      this.log.warn(`PluginManager: 崩溃回调异常 — ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  /** inc-428: 插件 hooks 提供者标签(注册表全局唯一键) */
  private static hookProviderLabel(pluginId: string): string {
    return `plugin:${pluginId}`
  }

  /** 清单 contributes.hooks → 引擎规则集(id 命名空间化稳定;source 带插件目录供 cwd 收敛) */
  private buildPluginHookRules(record: PluginRecord): HookRule[] {
    const hooks = record.manifest.contributes?.hooks ?? []
    return hooks.map((hook, index): HookRule => ({
      id: `plugin__${record.manifest.id}__h${index}`,
      event: hook.event,
      matcher: hook.matcher,
      command: hook.command,
      timeoutMs: hook.timeoutMs ?? HOOK_TIMEOUT_DEFAULT_MS,
      enabled: true,
      source: { kind: 'plugin', pluginId: record.manifest.id, dir: record.dir },
    }))
  }

  /**
   * 同步某插件的 hooks 提供者(幂等):激活且声明了 hooks → 注册;否则注销。
   * 调用点:activateInternal / disable / handlePluginCrashed / initialize(重建前全清)。
   * 提供者 rules() 内置活性检查(记录缺失或非 active → 空),与显式注销双保险。
   */
  private syncPluginHookProvider(pluginId: string): void {
    const label = PluginManager.hookProviderLabel(pluginId)
    const record = this.records.get(pluginId)
    const shouldRegister =
      record?.state === 'active' && (record.manifest.contributes?.hooks?.length ?? 0) > 0
    // 先清旧注册(重新激活场景;重复注册会 throw)
    unregisterHookRuleProvider(label)
    if (!shouldRegister) return
    registerHookRuleProvider({
      sourceLabel: label,
      rules: () => {
        const current = this.records.get(pluginId)
        if (!current || current.state !== 'active') return []
        return this.buildPluginHookRules(current)
      },
    })
  }

  /** 清掉全部 plugin:* 提供者(initialize 重建;生产单例无跨实例干扰,测试用 resetHookRuleRegistryForTest) */
  private clearPluginHookProviders(): void {
    for (const label of listHookRuleProviderLabels()) {
      if (label.startsWith('plugin:')) unregisterHookRuleProvider(label)
    }
  }

  /** 停止全部沙箱子进程(应用退出路径;进程内模式无操作) */
  async shutdownAll(): Promise<void> {
    // inc-428: 退出路径连 hooks 提供者注册表一起清空(进程内模式无沙箱句柄也要清)
    clearHookRuleProviders()
    await this.host.shutdownAll()
  }

  /**
   * 启动时调用:扫描目录 → 恢复上次 enabled 的插件。
   * 返回当前全部记录(含清单无效者,供 UI 展示)。
   */
  async initialize(): Promise<PluginRecord[]> {
    const scanned = this.host.scan()
    this.records.clear()
    // inc-428: 重建前清干净插件 hooks 提供者(目录被删/清单损坏的插件不得留残注册)
    this.clearPluginHookProviders()
    for (const record of scanned) this.records.set(record.manifest.id, record)
    for (const record of scanned) {
      const state = this.enabledState[record.manifest.id]
      if (state?.enabled && record.state !== 'error') {
        await this.activateInternal(record.manifest.id, false)
      }
    }
    return this.list()
  }

  /** 重新扫描目录(用户手动增删插件目录后) */
  async refresh(): Promise<PluginRecord[]> {
    return this.initialize()
  }

  /** 当前全部插件记录(副本) */
  list(): PluginRecord[] {
    return Array.from(this.records.values()).map((r) => ({ ...r }))
  }

  get(id: string): PluginRecord | null {
    const r = this.records.get(id)
    return r ? { ...r } : null
  }

  /** 启用插件:激活 → 持久化 → 返回最新记录 */
  async enable(id: string): Promise<PluginRecord> {
    const outcome = await this.activateInternal(id, true)
    return outcome.record
  }

  /** 停用插件:deactivate → 持久化 → 返回最新记录 */
  async disable(id: string): Promise<PluginRecord> {
    const record = this.records.get(id)
    if (!record) throw new Error(`插件不存在: ${id}`)
    const updated = await this.host.deactivate(record)
    this.records.set(id, updated)
    this.enabledState[id] = { enabled: false }
    this.persistState()
    // inc-428: 停用即注销 hooks 提供者
    this.syncPluginHookProvider(id)
    return updated
  }

  private async activateInternal(id: string, persist: boolean) {
    const record = this.records.get(id)
    if (!record) throw new Error(`插件不存在: ${id}`)
    if (record.state === 'error' && !record.manifest.main) {
      throw new Error(`插件 ${id} 清单无效,无法激活`)
    }
    const outcome = await this.host.activate(record)
    this.records.set(id, outcome.record)
    // inc-428: 激活成功且声明了 hooks → 注册进引擎规则合并(失败/无 hooks → 确保注销)
    this.syncPluginHookProvider(id)
    if (persist) {
      this.enabledState[id] = { enabled: outcome.record.state === 'active' }
      this.persistState()
    }
    return outcome
  }

  /** 当前所有激活插件的工具展平(供 agent 同步) */
  getAllActiveTools(): PiPiTool[] {
    return this.host.getAllActiveTools()
  }

  /** 某插件激活的工具名(命名空间后) */
  getToolNamesOf(id: string): string[] {
    return this.records.get(id)?.tools ?? []
  }
}
