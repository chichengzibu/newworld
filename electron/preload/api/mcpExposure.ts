/**
 * MCP 暴露开关（自 electron/preload.ts 拆出惯例;inc-416）
 *
 * 信任模型:暴露面 v1 只读三工具(nw-mcp-server.mjs 白名单);开关默认关闭;
 * 调用仍走 OpenClaw 网关逐操作权限校验与审计。精确类型见渲染端
 * src/types/electron-api.d.ts 的 mcpExposure 命名空间。
 */

import { ipcRenderer } from 'electron';

import { IpcChannels } from '../channels';

import type { IpcResponse } from '../types';

export const mcpExposure = {
    /** 开关快照 + 桥脚本路径 + 网关端口(面板拼接入片段用) */
    status: (): Promise<IpcResponse<any>> =>
      ipcRenderer.invoke(IpcChannels.MCP_EXPOSURE_STATUS),
    /** 总开关(fail-closed:非 boolean 回 success:false);默认关闭 */
    setEnabled: (enabled: boolean): Promise<IpcResponse<any>> =>
      ipcRenderer.invoke(IpcChannels.MCP_EXPOSURE_SET_ENABLED, { enabled }),
};
