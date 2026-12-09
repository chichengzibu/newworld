/**
 * New World - 插件工具适配器(纯函数)
 *
 * 把插件 registerTool 登记的工具包装成标准 PiPiTool,同步进
 * LlmAgentBrain 的工具表 —— 与 MCP 工具走同一套 function calling /
 * 权限门 / 可视化。命名空间 plugin__<id>__<tool>,避免与内置/MCP 冲突。
 *
 * 权限语义比 MCP 更严:插件工具一律 requiresPermission=true、
 * sideEffect=true(即使清单声明 false 也强制升档 —— 第三方代码的
 * 「无副作用」声明不可信)。ToolGate 据此走确认门。
 */
import type { PiPiTool, ToolExecResult, RuntimeToolContext } from '../agent/tools/Tool'
import type { PluginManifest, PluginToolContribution } from './PluginTypes'
import type { RegisteredTool } from './PluginSdk'
import { createToolContext } from './PluginSdk'
import { LogManager } from '../core/LogManager'

const log = LogManager.getInstance()

export const PLUGIN_NAME_SEPARATOR = '__'

/** 工具加命名空间,避免与内置/MCP 工具名冲突 */
export function pluginToolName(pluginId: string, toolName: string): string {
  return `plugin${PLUGIN_NAME_SEPARATOR}${pluginId}${PLUGIN_NAME_SEPARATOR}${toolName}`
}

/** 清单是否声明了某工具名(宿主交叉校验用) */
export function isToolDeclared(manifest: PluginManifest, toolName: string): boolean {
  return Boolean(manifest.contributes?.tools?.some((t) => t.name === toolName))
}

/** 取清单声明(交叉校验通过后补全 metadata 用) */
export function findDeclaration(
  manifest: PluginManifest,
  toolName: string,
): PluginToolContribution | undefined {
  return manifest.contributes?.tools?.find((t) => t.name === toolName)
}

/** 把清单/注册 options 的 schema 收敛为 parametersJson 子集 */
function toParametersJson(schema?: Record<string, unknown>): Record<string, unknown> {
  if (!schema || typeof schema !== 'object') return { type: 'object', properties: {} }
  return {
    type: 'object',
    ...(schema.properties ? { properties: schema.properties } : {}),
    ...(schema.required ? { required: schema.required } : {}),
    ...(schema.additionalProperties !== undefined
      ? { additionalProperties: schema.additionalProperties }
      : {}),
  }
}

/** 插件 handler 返回值归一成 ToolExecResult(ok/result/error) */
export function normalizePluginResult(
  raw: unknown,
  qualified: string,
): ToolExecResult {
  if (!raw || typeof raw !== 'object') {
    return { ok: false, result: '', error: `插件工具 ${qualified} 返回了非对象结果` }
  }
  const r = raw as { ok?: unknown; result?: unknown; error?: unknown }
  if (r.ok === true) {
    const text = typeof r.result === 'string' ? r.result : r.result === undefined ? '' : JSON.stringify(r.result)
    return { ok: true, result: text || '(空结果)' }
  }
  const msg = typeof r.error === 'string' && r.error ? r.error : `插件工具 ${qualified} 报告失败`
  return { ok: false, result: '', error: msg }
}

/**
 * 把一个已登记插件工具包装成 PiPiTool。
 * 执行有超时上限,超时/异常都失败关闭,不伪造成功。
 */
export function adaptPluginTool(opts: {
  pluginId: string
  declaration: PluginToolContribution
  registered: RegisteredTool
  timeoutMs?: number
}): PiPiTool {
  const qualified = pluginToolName(opts.pluginId, opts.declaration.name)
  const timeoutMs = opts.timeoutMs ?? 60_000
  return {
    metadata: {
      name: qualified,
      description:
        opts.registered.options.description ||
        opts.declaration.description ||
        `插件工具 ${opts.declaration.name}`,
      parametersJson: toParametersJson(
        opts.registered.options.parameters ?? opts.declaration.parameters,
      ),
      // 插件来源不可控 → 强制确认 + 强制按有副作用处理
      requiresPermission: true,
      sideEffect: true,
      domain: 'plugin',
    },
    async execute(
      args: Record<string, unknown>,
      ctx?: RuntimeToolContext,
    ): Promise<ToolExecResult> {
      const toolCtx = createToolContext({
        pluginId: opts.pluginId,
        ...(ctx?.signal ? { signal: ctx.signal } : {}),
        ...(ctx?.onProgress ? { onProgress: ctx.onProgress } : {}),
      })
      try {
        const raw = await withTimeout(
          opts.registered.handler(args ?? {}, toolCtx),
          timeoutMs,
          qualified,
          ctx?.signal,
        )
        return normalizePluginResult(raw, qualified)
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error)
        log.warn(`PluginToolAdapter: ${qualified} 执行异常 — ${msg}`)
        return { ok: false, result: '', error: msg }
      }
    },
  }
}

/** 超时包装:到期即抛,不伪造结果;abort 信号优先透传 */
function withTimeout(
  promise: Promise<unknown> | unknown,
  timeoutMs: number,
  qualified: string,
  signal?: AbortSignal,
): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      reject(new Error(`插件工具 ${qualified} 执行超时(${timeoutMs}ms)`))
    }, timeoutMs)
    const onAbort = (): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      reject(new Error(`插件工具 ${qualified} 已被中止`))
    }
    if (signal) {
      if (signal.aborted) {
        clearTimeout(timer)
        onAbort()
        return
      }
      signal.addEventListener('abort', onAbort, { once: true })
    }
    const cleanup = (): void => {
      clearTimeout(timer)
      if (signal) signal.removeEventListener('abort', onAbort)
    }
    Promise.resolve(promise).then(
      (value) => {
        if (settled) return
        settled = true
        cleanup()
        resolve(value)
      },
      (error) => {
        if (settled) return
        settled = true
        cleanup()
        reject(error)
      },
    )
  })
}

/**
 * 把插件工具同步进 agent 工具表。幂等;同名跳过(内置优先,
 * 与 MCP 同策略 —— 第三方插件不得覆盖核心能力)。
 */
export function syncPluginTools(
  agentTools: Map<string, PiPiTool>,
  pluginTools: PiPiTool[],
): { added: string[]; skipped: string[] } {
  const added: string[] = []
  const skipped: string[] = []
  for (const t of pluginTools) {
    if (agentTools.has(t.metadata.name)) {
      skipped.push(t.metadata.name)
      continue
    }
    agentTools.set(t.metadata.name, t)
    added.push(t.metadata.name)
  }
  if (skipped.length > 0) {
    log.info(`PluginToolAdapter: ${skipped.length} 个插件工具与现有工具同名,已跳过(内置优先)`)
  }
  return { added, skipped }
}
