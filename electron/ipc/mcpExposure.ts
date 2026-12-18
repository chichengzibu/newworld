/**
 * IPC 域:MCP 暴露开关(mcpExposure:*,2 通道,inc-416,G3 生态三件套之 MCP server 暴露)
 *
 * 【承载】status / setEnabled。
 * 【口径】
 *   · 开关唯一真源 = ConfigStore 'mcpExposure' {enabled, updatedAt};
 *     nw-mcp-server 桥在每次 tools/call 前经网关 /health 读 mcpExposureEnabled
 *     (fail-closed:读取异常按关闭处理) —— 开关与桥的执行点是同一个值;
 *   · setEnabled fail-closed:非 boolean 拒绝(success:false),不写脏值;
 *   · status 另回桥脚本路径与网关端口,供设置面板拼接入片段;
 *     脚本缺失回 null 如实呈现,不 throw(面板要能解释为什么连不上)。
 * 【信任】暴露面 v1 只读三工具(read_file/list_directory/file_exists,
 *   见 nw-mcp-server.mjs 白名单);调用仍走 OpenClaw 网关逐操作权限校验与审计,
 *   本域只管开关,不另开权限面。默认关闭。
 * 【P1-10】channel 字符串收拢到 ./channelRegistry 的 mcpExposureChannels。
 */
import { ipcMain } from 'electron'
import * as path from 'node:path'
import { existsSync } from 'node:fs'
import { ConfigStore } from '../core/ConfigStore'
import { OpenClawGateway } from '../openclaw/OpenClawGateway'
import { mcpExposureChannels } from './channelRegistry'
import type { IpcContext } from './types'

const MCP_EXPOSURE_KEY = 'mcpExposure'
const DEFAULT_GATEWAY_PORT = 18789

/** 桥脚本路径三段探测(与 McpManager.resolveFilesystemServerScript 同口径;缺失回 null 不 throw) */
function resolveBridgeScript(): string | null {
  const candidates = [
    path.join(__dirname, 'mcp', 'bin', 'nw-mcp-server.mjs'),
    path.join(process.cwd(), 'electron', 'mcp', 'bin', 'nw-mcp-server.mjs'),
    path.join(process.cwd(), 'dist-electron', 'mcp', 'bin', 'nw-mcp-server.mjs'),
  ]
  for (const p of candidates) {
    if (existsSync(p)) return p
  }
  return null
}

function readSnapshot(): { enabled: boolean; updatedAt: number | null } {
  try {
    const rec = ConfigStore.getInstance().get(MCP_EXPOSURE_KEY)
    return {
      enabled: rec?.enabled === true,
      updatedAt: typeof rec?.updatedAt === 'number' ? rec.updatedAt : null,
    }
  } catch {
    return { enabled: false, updatedAt: null }
  }
}

export function registerMcpExposureIpc(ctx: IpcContext): void {
  // 开关快照 + 桥脚本路径 + 网关端口(面板拼接入片段用)
  ipcMain.handle(mcpExposureChannels.status, () => {
    try {
      let gatewayPort = DEFAULT_GATEWAY_PORT
      try {
        const port = OpenClawGateway.getInstance().getStatus().port
        if (typeof port === 'number' && port > 0) gatewayPort = port
      } catch {
        /* 网关实例异常不拖死面板:端口回默认值 */
      }
      return {
        success: true,
        data: { ...readSnapshot(), scriptPath: resolveBridgeScript(), gatewayPort },
      }
    } catch (error) {
      ctx.log.error('mcpExposure:status 失败', error)
      return { success: false, error: String(error) }
    }
  })

  // 总开关(默认关闭;fail-closed 校验)
  ipcMain.handle(mcpExposureChannels.setEnabled, (_, payload: { enabled?: unknown }) => {
    if (typeof payload?.enabled !== 'boolean') {
      return { success: false, error: 'enabled 必须是布尔值(fail-closed 不接受脏值)' }
    }
    try {
      ConfigStore.getInstance().set(MCP_EXPOSURE_KEY, {
        enabled: payload.enabled,
        updatedAt: Date.now(),
      })
      return { success: true, data: readSnapshot() }
    } catch (error) {
      ctx.log.error('mcpExposure:setEnabled 失败', error)
      return { success: false, error: String(error) }
    }
  })
}
