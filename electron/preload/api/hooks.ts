/**
 * 用户级生命周期 hooks（自 electron/preload.ts 拆出惯例;inc-413）
 *
 * 信任模型:hook 命令以用户权限在本机 shell 执行 —— 精确类型见渲染端
 * src/types/electron-api.d.ts 的 hooks 命名空间(单一真源在 electron/hooks/)。
 */

import { ipcRenderer } from 'electron';

import { IpcChannels } from '../channels';

import type { IpcResponse } from '../types';

export const hooks = {
    /** 规则快照(总开关 + 规则列表) */
    list: (): Promise<IpcResponse<any>> =>
      ipcRenderer.invoke(IpcChannels.HOOKS_LIST),
    /** 总开关:临时停用/恢复全部规则 */
    setEnabled: (enabled: boolean): Promise<IpcResponse<any>> =>
      ipcRenderer.invoke(IpcChannels.HOOKS_SET_ENABLED, { enabled }),
    /** 新增规则(校验 fail-closed,非法输入回 success:false) */
    add: (payload: Record<string, unknown>): Promise<IpcResponse<any>> =>
      ipcRenderer.invoke(IpcChannels.HOOKS_ADD, payload),
    /** 更新规则(合并语义:未提供字段沿用现值) */
    update: (id: string, patch: Record<string, unknown>): Promise<IpcResponse<any>> =>
      ipcRenderer.invoke(IpcChannels.HOOKS_UPDATE, { id, patch }),
    /** 删除规则 */
    remove: (id: string): Promise<IpcResponse<any>> =>
      ipcRenderer.invoke(IpcChannels.HOOKS_REMOVE, { id }),
    /** 试运行:合成载荷跑一条规则,回完整结果供核对 */
    test: (id: string): Promise<IpcResponse<any>> =>
      ipcRenderer.invoke(IpcChannels.HOOKS_TEST, { id }),
};
