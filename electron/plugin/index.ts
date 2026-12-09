/**
 * New World - 插件 SDK 公共入口
 *
 * 插件作者侧:SDK 契约(definePlugin / PluginContext / 类型)。
 * 宿主侧:PluginHost / PluginManager / 适配器。
 * IPC 与 preload 通过这里消费,避免散落的深路径 import。
 */
export type {
  PluginContext,
  PluginDefinition,
  PluginManifest,
  PluginRecord,
  PluginRegisterToolOptions,
  PluginState,
  PluginToolContribution,
  PluginToolContext,
  PluginToolHandler,
  PluginToolResult,
} from './PluginTypes'

export { definePlugin, createPluginContext, createToolContext, type RegisteredTool } from './PluginSdk'
export { parsePluginManifest, type ManifestParseResult } from './PluginManifest'
export {
  adaptPluginTool,
  syncPluginTools,
  pluginToolName,
  isToolDeclared,
  findDeclaration,
  normalizePluginResult,
  PLUGIN_NAME_SEPARATOR,
} from './PluginToolAdapter'
export { PluginHost, defaultModuleLoader, type PluginModuleLoader, type PluginHostOptions, type ActivationOutcome } from './PluginHost'
export { PluginManager, type PluginManagerOptions } from './PluginManager'
