/**
 * IPC 域:插件 SDK 管理(plugin:*,6 个)
 *
 * 【承载】list / get / enable / disable / refresh / install。
 * 【口径】
 *   · enable/disable/refresh 后把激活插件工具同步进 agent 工具表
 *     (拉取式:PluginManager.getAllActiveTools → LlmAgentBrain.syncPluginTools);
 *   · disable 时按命名空间前缀从工具表移除该插件工具;
 *   · 清单无效插件以 state=error 列出,enable 会被宿主拒绝(不静默)。
 * 【信任】插件代码缺省在专属子进程沙箱执行(进程边界 + 资源限额 + 崩溃
 * 隔离);工具默认走 ToolGate 确认门。
 * 【P1-10】channel 字符串收拢到 ./channelRegistry 的 pluginChannels(inc-127),
 *   本文件 handler 一律引用常量;请求/响应契约见 registry 的 schema。
 */
import { ipcMain } from 'electron'
import { LlmAgentBrain } from '../agent/LlmAgentBrain'
import { PluginManager } from '../plugin/PluginManager'
import { PluginInstaller } from '../plugin/PluginInstaller'
import { pluginChannels } from './channelRegistry'
import type { IpcContext } from './types'

/** 把当前所有激活插件工具同步进 agent(内置优先,幂等) */
function syncAllPluginTools(ctx: IpcContext): { added: string[]; skipped: string[] } | null {
  try {
    const tools = PluginManager.getInstance().getAllActiveTools()
    return LlmAgentBrain.getInstance().syncPluginTools(tools)
  } catch (error) {
    ctx.log.error('plugin: 工具同步失败(非致命)', error)
    return null
  }
}

export function registerPluginIpc(ctx: IpcContext): void {
  // 插件列表(含清单无效者,state=error)
  ipcMain.handle(pluginChannels.list, () => {
    try {
      return { success: true, data: PluginManager.getInstance().list() }
    } catch (error) {
      ctx.log.error('plugin:list 失败', error)
      return { success: false, error: String(error) }
    }
  })

  // 单插件详情
  ipcMain.handle(pluginChannels.get, (_, id: string) => {
    try {
      const record = PluginManager.getInstance().get(id)
      if (!record) return { success: false, error: `插件不存在: ${id}` }
      return { success: true, data: record }
    } catch (error) {
      ctx.log.error('plugin:get 失败', error)
      return { success: false, error: String(error) }
    }
  })

  // 启用插件 → 激活 → 同步工具进 agent
  ipcMain.handle(pluginChannels.enable, async (_, id: string) => {
    try {
      const plugin = await PluginManager.getInstance().enable(id)
      const sync = syncAllPluginTools(ctx)
      return { success: true, data: { plugin, sync } }
    } catch (error) {
      ctx.log.error('plugin:enable 失败', error)
      return { success: false, error: String(error) }
    }
  })

  // 停用插件 → deactivate → 从工具表移除
  ipcMain.handle(pluginChannels.disable, async (_, id: string) => {
    try {
      const plugin = await PluginManager.getInstance().disable(id)
      let removed = 0
      try {
        removed = LlmAgentBrain.getInstance().removePluginTools(id)
      } catch (error) {
        ctx.log.error('plugin:disable 移除工具失败(非致命)', error)
      }
      return { success: true, data: { plugin, removed } }
    } catch (error) {
      ctx.log.error('plugin:disable 失败', error)
      return { success: false, error: String(error) }
    }
  })

  // 重新扫描目录(用户手动增删插件目录后)+ 恢复启用态 + 同步
  ipcMain.handle(pluginChannels.refresh, async () => {
    try {
      const plugins = await PluginManager.getInstance().refresh()
      const sync = syncAllPluginTools(ctx)
      return { success: true, data: { plugins, sync } }
    } catch (error) {
      ctx.log.error('plugin:refresh 失败', error)
      return { success: false, error: String(error) }
    }
  })

  // 从 zip 包安装插件(解压+校验+提交;安装 ≠ 启用)→ refresh 收编后由用户显式启用
  ipcMain.handle(pluginChannels.install, async (_, zipPath: string) => {
    try {
      const result = await new PluginInstaller().installFromZip(String(zipPath ?? ''))
      if (!result.ok) return { success: false, error: result.error }
      const plugins = await PluginManager.getInstance().refresh()
      return { success: true, data: { pluginId: result.pluginId, dir: result.dir, plugins } }
    } catch (error) {
      ctx.log.error('plugin:install 失败', error)
      return { success: false, error: String(error) }
    }
  })
}
