/**
 * 插件 SDK 与用户 Office 模板目录（自 electron/preload.ts 拆出；P1-10 模块拆分）
 */

import { ipcRenderer } from 'electron';

import { IpcChannels } from '../channels';

import type { IpcResponse } from '../types';

// ========== 插件 SDK (Plugin SDK) ==========
// 信任模型:启用插件缺省在专属子进程沙箱执行(崩溃隔离+资源限额);工具默认走 ToolGate 确认门。
export const plugin = {
    /** 插件列表(含清单无效者,state=error) */
    list: (): Promise<IpcResponse<any>> =>
      ipcRenderer.invoke(IpcChannels.PLUGIN_LIST),
    /** 单插件详情 */
    get: (id: string): Promise<IpcResponse<any>> =>
      ipcRenderer.invoke(IpcChannels.PLUGIN_GET, id),
    /** 启用插件 → 激活 → 同步工具进 agent */
    enable: (id: string): Promise<IpcResponse<any>> =>
      ipcRenderer.invoke(IpcChannels.PLUGIN_ENABLE, id),
    /** 停用插件 → deactivate → 从工具表移除 */
    disable: (id: string): Promise<IpcResponse<any>> =>
      ipcRenderer.invoke(IpcChannels.PLUGIN_DISABLE, id),
    /** 重新扫描插件目录 + 恢复启用态 + 同步 */
    refresh: (): Promise<IpcResponse<any>> =>
      ipcRenderer.invoke(IpcChannels.PLUGIN_REFRESH),
    /** 从 zip 包安装插件(解压+校验+提交;安装 ≠ 启用,需显式启用) */
    install: (zipPath: string): Promise<IpcResponse<any>> =>
      ipcRenderer.invoke(IpcChannels.PLUGIN_INSTALL, zipPath),
};

// ========== 用户 Office 模板目录 IPC ==========
export const officeTemplate = {
    /** 模板目录(内置 + 用户 + 无效条目) */
    list: (): Promise<IpcResponse<any>> =>
      ipcRenderer.invoke(IpcChannels.OFFICE_TEMPLATE_LIST),
    /** 重新扫描模板目录 */
    refresh: (): Promise<IpcResponse<any>> =>
      ipcRenderer.invoke(IpcChannels.OFFICE_TEMPLATE_REFRESH),
    /** 删除用户模板(内置拒绝)→ 返回最新目录视图 */
    remove: (id: string): Promise<IpcResponse<any>> =>
      ipcRenderer.invoke(IpcChannels.OFFICE_TEMPLATE_REMOVE, id),
    /** 主题预览(内置或用户 id → 完整令牌;惰性加载) */
    preview: (id: string): Promise<IpcResponse<any>> =>
      ipcRenderer.invoke(IpcChannels.OFFICE_TEMPLATE_PREVIEW, id),
    /** 导入真实 OOXML 母版(传本地文件路径)→ 返回新条目与最新目录视图 */
    importMaster: (filePath: string): Promise<IpcResponse<any>> =>
      ipcRenderer.invoke(IpcChannels.OFFICE_TEMPLATE_IMPORT_MASTER, filePath),
};
