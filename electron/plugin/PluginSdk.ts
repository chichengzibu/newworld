/**
 * New World - 插件 SDK 契约(definePlugin + 激活上下文)
 *
 * 这是插件作者看到的 API 面。设计原则:
 *   ① 先收集后校验 —— activate 只调用 registerTool 登记 handler;
 *      工具是否真正可用,由宿主在激活结束后对照清单 contributes.tools
 *      统一裁决(未声明即拒绝,fail-closed)。
 *   ② 上下文无模块态 —— 一切显式传递,与 RuntimeToolContext 同构。
 *   ③ definePlugin 只是身份辅助函数,不改变行为,便于 TS 推导与阅读。
 */
import type {
  PluginContext,
  PluginDefinition,
  PluginRegisterToolOptions,
  PluginToolContext,
  PluginToolHandler,
} from './PluginTypes'

/** 身份辅助:原样返回输入,仅提供类型提示与可读性 */
export function definePlugin(definition: PluginDefinition): PluginDefinition {
  return definition
}

/** 工具登记记录(宿主据此与清单交叉校验) */
export interface RegisteredTool {
  name: string
  handler: PluginToolHandler
  options: PluginRegisterToolOptions
}

/**
 * 构造 PluginContext。collected 由宿主持有 —— SDK 只追加,
 * 不读任何全局状态;同一插件重复注册同名工具直接抛错。
 */
export function createPluginContext(opts: {
  pluginId: string
  pluginDir: string
  config?: Record<string, unknown>
  log?: PluginContext['log']
  collected: RegisteredTool[]
}): PluginContext {
  const log = opts.log ?? {
    info: () => undefined,
    warn: () => undefined,
    error: () => undefined,
  }
  return {
    pluginId: opts.pluginId,
    pluginDir: opts.pluginDir,
    config: opts.config ?? {},
    registerTool(name: string, handler: PluginToolHandler, options?: PluginRegisterToolOptions): void {
      if (typeof name !== 'string' || !name.trim()) {
        throw new Error('registerTool 需要非空工具名')
      }
      if (typeof handler !== 'function') {
        throw new Error(`工具 ${name} 缺少执行函数`)
      }
      const trimmed = name.trim()
      if (opts.collected.some((t) => t.name === trimmed)) {
        throw new Error(`工具 ${trimmed} 重复注册`)
      }
      opts.collected.push({ name: trimmed, handler, options: options ?? {} })
    },
    log,
  }
}

/**
 * 构造 handler 可见的 PluginToolContext(宿主按 run 包装)。
 * 只透传可观测字段,不泄漏 IPC / 协议内部结构。
 */
export function createToolContext(opts: {
  pluginId: string
  signal?: AbortSignal
  onProgress?: PluginToolContext['onProgress']
}): PluginToolContext {
  return {
    pluginId: opts.pluginId,
    ...(opts.signal ? { signal: opts.signal } : {}),
    ...(opts.onProgress ? { onProgress: opts.onProgress } : {}),
  }
}
