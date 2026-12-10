/**
 * New World - MCP 工具变更桥 (inc-155)
 *
 * 【要解决的缺口】攻击面盘点总账 #16:McpManager.handleServerNotification 此前忽略
 * notifications/tools/list_changed,server 运行期工具集变化后 agent 工具表不更新,
 * 工具集新鲜度依赖重启 server(过期工具仍可被 LLM 调用,违背最小权限)。
 *
 * 【做法】McpManager 收到 list_changed → refreshToolCatalog 刷新工具目录缓存并发
 * mcp:tools:changed 事件(见 McpManager.refreshToolCatalog)。本桥订阅该事件,把
 * 变化 server 的工具重同步进 LlmAgentBrain 工具表:先移除该 server 的旧工具
 * (server 已撤下的工具不应再可调用——最小权限),再全量重同步(从刷新后的缓存
 * 接入新工具,内置优先同名跳过,不覆盖核心能力)。
 *
 * 【为什么经 EventBus 而非直接调用】McpManager 是 agent 无关的 MCP 子系统(当前
 * 不依赖 LlmAgentBrain),桥接放在本模块保持 McpManager 解耦;main.ts 启动时
 * registerMcpToolsChangeBridge() 一次即完成接线。
 */
import { EventBus } from '../runtime/bridge/EventBus'
import { LlmAgentBrain } from '../agent/LlmAgentBrain'
import { LogManager } from '../core/LogManager'

const log = LogManager.getInstance()

let registered = false

/**
 * 订阅 mcp:tools:changed → agent 工具表重同步(移除过期 + 接入新工具)。
 * 幂等:重复调用只生效一次(main.ts 启动接线;测试可重复调用无副作用)。
 */
export function registerMcpToolsChangeBridge(): void {
  if (registered) return
  registered = true
  EventBus.getInstance().subscribe('mcp:tools:changed', async (payload) => {
    const server = (payload as { server?: unknown } | null | undefined)?.server
    if (typeof server !== 'string' || server.length === 0) {
      log.warn('[mcp-tools-bridge] mcp:tools:changed 缺少合法 server 名,忽略')
      return
    }
    try {
      const brain = LlmAgentBrain.getInstance()
      const removed = brain.removeMcpToolsOfServer(server)
      await brain.syncMcpTools()
      log.info(`[mcp-tools-bridge] server ${server} 工具已重同步(移除过期 ${removed})`)
    } catch (error) {
      log.warn(`[mcp-tools-bridge] server ${server} 工具重同步失败(非致命)`, error)
    }
  })
}
