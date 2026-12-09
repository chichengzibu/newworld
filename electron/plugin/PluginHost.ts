/**
 * New World - 插件宿主(生命周期 + 失败隔离)
 *
 * 职责:扫描插件目录 → 校验清单 → 加载入口模块 → activate →
 * 收集工具 → 对照清单交叉校验 → 交给适配器生成 PiPiTool。
 *
 * 【可注入】moduleLoader 可注入(单测传假模块,不碰文件系统/真实 import);
 * 生产用动态 import。scan() 走真实 IO,可用临时目录测。
 *
 * 【失败隔离】每个插件的加载/激活都在独立 try/catch 内 —— 一个坏插件
 * 只把自己置为 error,不影响其他插件,也不让宿主抛穿。
 *
 * 【执行模式】缺省为进程沙箱:插件代码在专属 Node 子进程里运行,宿主只
 * 通过 JSON-lines 协议接收工具声明与结果(见 sandbox/PluginSandboxRuntime);
 * 沙箱不可用时激活失败关闭,不回退主进程内执行。显式注入 loader = 进程内
 * 模式(测试 seam)。双契约交叉校验、超时、ToolGate 升档两种模式一致。
 *
 * 【双契约交叉校验】清单 contributes.tools 声明 + 运行时 registerTool
 * 实现,二者必须一一对应:
 *   · 注册了清单未声明的工具 → 整插件 error(fail-closed,防未声明注入);
 *   · 声明了却没提供 handler → 整插件 error(声明与实现不符)。
 */
import * as fs from 'node:fs'
import * as path from 'node:path'
import { pathToFileURL } from 'node:url'
import type { PiPiTool } from '../agent/tools/Tool'
import { LogManager } from '../core/LogManager'
import type {
  PluginDefinition,
  PluginManifest,
  PluginRecord,
} from './PluginTypes'
import { parsePluginManifest } from './PluginManifest'
import { createPluginContext, type RegisteredTool } from './PluginSdk'
import {
  adaptPluginTool,
  findDeclaration,
  isToolDeclared,
  pluginToolName,
} from './PluginToolAdapter'
import {
  PluginSandboxRuntime,
  type SandboxedPluginHandle,
} from './sandbox/PluginSandboxRuntime'
import type { WindowsJobLimits } from '../sandbox/WindowsJobObject'

const log = LogManager.getInstance()

/** 入口模块加载器(可注入)。返回插件定义。 */
export type PluginModuleLoader = (entryPath: string) => Promise<PluginDefinition>

/** 生产加载器:动态 import 绝对路径(CJS/ESM 皆可,取 default 优先) */
export async function defaultModuleLoader(entryPath: string): Promise<PluginDefinition> {
  const mod: Record<string, unknown> = await import(pathToFileURL(entryPath).href)
  const def = (mod.default ?? mod) as PluginDefinition
  if (!def || typeof def.activate !== 'function') {
    throw new Error('插件入口模块缺少 activate() 导出')
  }
  return def
}

/** 沙箱注入项(生产通常用缺省;测试注入 bootstrap / 运行时覆盖项) */
export interface PluginSandboxOptions {
  /** bootstrap 脚本路径;缺省从打包资源/仓库开发路径解析 */
  bootstrapPath?: string
  /** Node 运行时命令;缺省 electron → execPath + ELECTRON_RUN_AS_NODE,否则 'node' */
  nodeCommand?: string
  /** 追加的子进程环境变量(叠加在最小 env 之上) */
  nodeEnv?: Record<string, string>
  /** 激活握手总超时(hello → activated) */
  activationTimeoutMs?: number
  /** 单次 invoke 兜底超时 */
  invokeTimeoutMs?: number
  /** 单条消息字节上限 */
  maxMessageBytes?: number
  /** Job Object 限额(Windows 生效) */
  jobLimits?: Partial<WindowsJobLimits>
  /** Job Object runner 路径(测试注入) */
  windowsJobRunnerPath?: string
}

export interface PluginHostOptions {
  /** 插件根目录(userData/plugins);scan() 用它 */
  pluginsDir: string
  /** 入口模块加载器;缺省用动态 import。显式注入 = 进程内模式(测试 seam),不启用沙箱 */
  loader?: PluginModuleLoader
  /**
   * 插件进程沙箱。对象 = 启用沙箱(可注入覆盖项);false = 显式关闭(仅测试,
   * 生产不得关闭)。缺省:未注入 loader 即启用。沙箱不可用(bootstrap 缺失、
   * 协议违规、进程异常退出)时激活失败关闭,不回退主进程内执行。
   */
  sandbox?: PluginSandboxOptions | false
  /** 沙箱子进程崩溃回调(管理器据此持久化 error 态并移除 agent 工具) */
  onPluginCrashed?: (pluginId: string, reason: string) => void
}

export interface ActivationOutcome {
  record: PluginRecord
  tools: PiPiTool[]
}

/** 停止沙箱句柄(激活失败清理路径;stop 内部已兜底 kill,异常忽略) */
async function stopSandboxHandle(handle: SandboxedPluginHandle | null): Promise<void> {
  if (!handle) return
  try {
    await handle.stop()
  } catch {
    // 停止失败不改变激活失败的裁决
  }
}

export class PluginHost {
  private readonly loader: PluginModuleLoader
  private readonly hasInjectedLoader: boolean
  private readonly pluginsDir: string
  private readonly sandboxOption: PluginSandboxOptions | false
  private readonly onPluginCrashed?: (pluginId: string, reason: string) => void
  private runtime: PluginSandboxRuntime | null = null
  /** id → 当前激活的 PiPiTool 列表 */
  private activeTools = new Map<string, PiPiTool[]>()
  /** id → 已激活的 PluginDefinition(deactivate 时用;进程内模式) */
  private activeDefinitions = new Map<string, PluginDefinition>()
  /** id → 沙箱进程句柄(沙箱模式) */
  private activeHandles = new Map<string, SandboxedPluginHandle>()

  constructor(opts: PluginHostOptions) {
    this.pluginsDir = opts.pluginsDir
    this.loader = opts.loader ?? defaultModuleLoader
    this.hasInjectedLoader = opts.loader !== undefined
    this.sandboxOption = opts.sandbox ?? {}
    this.onPluginCrashed = opts.onPluginCrashed
  }

  /** 沙箱启用 = 未注入 loader 且未显式关闭(生产缺省即沙箱) */
  private sandboxEnabled(): boolean {
    return !this.hasInjectedLoader && this.sandboxOption !== false
  }

  private getRuntime(): PluginSandboxRuntime {
    if (!this.runtime) {
      this.runtime = new PluginSandboxRuntime(this.sandboxOption === false ? {} : this.sandboxOption)
    }
    return this.runtime
  }

  getPluginDir(): string {
    return this.pluginsDir
  }

  /**
   * 扫描插件根目录,逐个解析清单。清单非法的目录也会被列出
   * (state=error),让 UI 能告诉用户「这个包坏了」而不是静默消失。
   */
  scan(): PluginRecord[] {
    const records: PluginRecord[] = []
    let entries: string[] = []
    try {
      entries = fs.readdirSync(this.pluginsDir, { withFileTypes: true })
        .filter((e) => e.isDirectory())
        .map((e) => e.name)
    } catch {
      // 目录不存在 = 还没有任何插件,正常
      return records
    }
    for (const name of entries) {
      const dir = path.join(this.pluginsDir, name)
      const manifestPath = path.join(dir, 'plugin.json')
      let manifest: PluginManifest | null = null
      let error: string | undefined
      try {
        const raw = fs.readFileSync(manifestPath, 'utf8')
        const parsed = JSON.parse(raw)
        const result = parsePluginManifest(parsed, `${name}/plugin.json`)
        if (result.ok && result.manifest) manifest = result.manifest
        else error = result.error
      } catch (e) {
        error = e instanceof Error ? e.message : String(e)
      }
      if (manifest) {
        records.push({
          manifest,
          dir,
          enabled: false,
          state: 'disabled',
          tools: [],
        })
      } else {
        records.push({
          manifest: {
            id: name,
            name,
            version: '0.0.0',
            description: '(清单无效)',
            main: '',
          },
          dir,
          enabled: false,
          state: 'error',
          tools: [],
          error: error ?? '清单解析失败',
        })
      }
    }
    return records
  }

  /**
   * 激活一个插件:加载模块 → activate → 交叉校验 → 生成工具。
   * 任何一步失败都置 error 并返回,不抛穿。
   */
  async activate(record: PluginRecord): Promise<ActivationOutcome> {
    const { manifest, dir } = record
    const fail = (error: string): ActivationOutcome => {
      const failed: PluginRecord = { ...record, enabled: false, state: 'error', error, tools: [] }
      this.activeTools.delete(manifest.id)
      this.activeDefinitions.delete(manifest.id)
      log.warn(`PluginHost: 插件 ${manifest.id} 激活失败 — ${error}`)
      return { record: failed, tools: [] }
    }

    try {
      const entryPath = path.resolve(dir, manifest.main)
      if (!entryPath.startsWith(path.resolve(dir) + path.sep) && entryPath !== path.resolve(dir)) {
        return fail(`入口路径越界: ${manifest.main}`)
      }
      if (!fs.existsSync(entryPath)) {
        return fail(`入口文件不存在: ${manifest.main}`)
      }

      let collected: RegisteredTool[]
      let sandboxHandle: SandboxedPluginHandle | null = null
      let definition: PluginDefinition | null = null
      if (this.sandboxEnabled()) {
        // 沙箱模式:插件代码只在隔离子进程里运行,主进程只收声明与结果消息
        const handle = await this.getRuntime().start({
          pluginId: manifest.id,
          pluginDir: dir,
          entryPath,
        })
        handle.onExit((info) => {
          this.handlePluginCrash(manifest.id, `code=${info.code} signal=${info.signal ?? 'none'}`)
        })
        sandboxHandle = handle
        collected = handle.registeredTools()
      } else {
        definition = await this.loader(entryPath)
        if (!definition || typeof definition.activate !== 'function') {
          return fail('插件入口模块缺少 activate()')
        }
        if (definition.id !== undefined && definition.id !== manifest.id) {
          return fail(`插件定义 id(${definition.id})与清单 id(${manifest.id})不一致`)
        }

        collected = []
        const ctx = createPluginContext({
          pluginId: manifest.id,
          pluginDir: dir,
          collected,
          log: {
            info: (m) => log.info(`[plugin:${manifest.id}] ${m}`),
            warn: (m) => log.warn(`[plugin:${manifest.id}] ${m}`),
            error: (m) => log.error(`[plugin:${manifest.id}] ${m}`),
          },
        })
        await definition.activate(ctx)
      }

      // 交叉校验①:注册的工具必须都在清单里声明
      const undeclared = collected.filter((t) => !isToolDeclared(manifest, t.name))
      if (undeclared.length > 0) {
        await stopSandboxHandle(sandboxHandle)
        return fail(`注册了清单未声明的工具: ${undeclared.map((t) => t.name).join(', ')}`)
      }
      // 交叉校验②:清单声明的工具必须都提供了 handler
      const declaredNames = manifest.contributes?.tools?.map((t) => t.name) ?? []
      const missing = declaredNames.filter((n) => !collected.some((t) => t.name === n))
      if (missing.length > 0) {
        await stopSandboxHandle(sandboxHandle)
        return fail(`清单声明的工具未提供实现: ${missing.join(', ')}`)
      }

      const tools: PiPiTool[] = collected.map((registered) => {
        const declaration = findDeclaration(manifest, registered.name)!
        return adaptPluginTool({ pluginId: manifest.id, declaration, registered })
      })

      this.activeTools.set(manifest.id, tools)
      if (sandboxHandle) this.activeHandles.set(manifest.id, sandboxHandle)
      else if (definition) this.activeDefinitions.set(manifest.id, definition)
      const active: PluginRecord = {
        ...record,
        enabled: true,
        state: 'active',
        error: undefined,
        tools: tools.map((t) => t.metadata.name),
        activatedAt: Date.now(),
      }
      log.info(`PluginHost: 插件 ${manifest.id} 已激活,${tools.length} 个工具`)
      return { record: active, tools }
    } catch (error) {
      return fail(error instanceof Error ? error.message : String(error))
    }
  }

  /**
   * 停用插件:调用 deactivate()(隔离异常)→ 移除工具。
   * 未激活的插件直接返回原记录。
   */
  async deactivate(record: PluginRecord): Promise<PluginRecord> {
    const sandboxHandle = this.activeHandles.get(record.manifest.id)
    if (sandboxHandle) {
      // 沙箱模式:deactivate 转发子进程(bootstrap 内隔离异常),随后关闭进程
      this.activeHandles.delete(record.manifest.id)
      try {
        await sandboxHandle.stop()
      } catch (error) {
        log.warn(
          `PluginHost: 插件 ${record.manifest.id} 沙箱停止异常 — ` +
            `${error instanceof Error ? error.message : String(error)}`,
        )
      }
      this.activeTools.delete(record.manifest.id)
      return { ...record, enabled: false, state: 'deactivated', tools: [], activatedAt: undefined }
    }
    const definition = this.activeDefinitions.get(record.manifest.id)
    if (definition?.deactivate) {
      try {
        await definition.deactivate()
      } catch (error) {
        log.warn(
          `PluginHost: 插件 ${record.manifest.id} deactivate 异常 — ` +
            `${error instanceof Error ? error.message : String(error)}`,
        )
      }
    }
    this.activeTools.delete(record.manifest.id)
    this.activeDefinitions.delete(record.manifest.id)
    return { ...record, enabled: false, state: 'deactivated', tools: [], activatedAt: undefined }
  }

  /**
   * 沙箱进程崩溃:移除工具并通知管理器(持久化 error 态 + 移除 agent 工具)。
   * 幂等 —— 插件已不活跃(已停用/已崩溃过)时的重复通知直接忽略。
   */
  private handlePluginCrash(pluginId: string, reason: string): void {
    if (!this.activeHandles.has(pluginId) && !this.activeTools.has(pluginId)) return
    this.activeHandles.delete(pluginId)
    this.activeTools.delete(pluginId)
    this.activeDefinitions.delete(pluginId)
    log.warn(`PluginHost: 插件 ${pluginId} 沙箱进程崩溃 — ${reason}`)
    try {
      this.onPluginCrashed?.(pluginId, reason)
    } catch (error) {
      log.warn(`PluginHost: 插件 ${pluginId} 崩溃回调异常 — ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  /** 停止全部沙箱子进程(应用退出路径);进程内模式无操作 */
  async shutdownAll(): Promise<void> {
    const handles = Array.from(this.activeHandles.values())
    this.activeHandles.clear()
    this.activeTools.clear()
    this.activeDefinitions.clear()
    await Promise.allSettled(handles.map((handle) => handle.stop()))
  }

  /** 某插件当前激活的工具(未激活返回空数组) */
  getToolsOf(pluginId: string): PiPiTool[] {
    return this.activeTools.get(pluginId) ?? []
  }

  /** 所有激活插件的工具展平(供同步进 agent) */
  getAllActiveTools(): PiPiTool[] {
    const out: PiPiTool[] = []
    for (const tools of this.activeTools.values()) out.push(...tools)
    return out
  }

  /** 移除某插件在 agent 工具表里的命名空间前缀工具名 */
  static toolPrefix(pluginId: string): string {
    return `plugin${'__'}${pluginId}${'__'}`
  }
}

export { pluginToolName }
