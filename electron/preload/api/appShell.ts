/**
 * 应用外壳 API:文件选择器/窗口/应用信息/错误台账（自 electron/preload.ts 拆出；P1-10 模块拆分）
 */

import { ipcRenderer } from 'electron';

import { IpcChannels } from '../channels';

import type { IpcCallback, IpcResponse } from '../types';

// ========== 文件选择器 ==========
export const dialog = {
    openFile: (options: any) => ipcRenderer.invoke(IpcChannels.DIALOG_OPEN_FILE, options),
    saveFile: (options: any) => ipcRenderer.invoke(IpcChannels.DIALOG_SAVE_FILE, options),
    selectDirectory: (options?: { title?: string; defaultPath?: string }): Promise<IpcResponse<{ canceled: boolean; path: string | null }>> =>
      ipcRenderer.invoke(IpcChannels.DIALOG_SELECT_DIRECTORY, options)
};

// ========== 窗口管理 ==========
export const window = {
    minimize: () => ipcRenderer.invoke(IpcChannels.WINDOW_MINIMIZE),
    maximize: () => ipcRenderer.invoke(IpcChannels.WINDOW_MAXIMIZE),
    close: () => ipcRenderer.invoke(IpcChannels.WINDOW_CLOSE),
    isMaximized: () => ipcRenderer.invoke(IpcChannels.WINDOW_IS_MAXIMIZED),
    setAlwaysOnTop: (value: boolean) => ipcRenderer.invoke(IpcChannels.WINDOW_SET_ALWAYS_ON_TOP, value),
    isAlwaysOnTop: () => ipcRenderer.invoke(IpcChannels.WINDOW_IS_ALWAYS_ON_TOP),
    setEdgeHide: (value: boolean) => ipcRenderer.invoke(IpcChannels.WINDOW_SET_EDGE_HIDE, value),
    isEdgeHide: () => ipcRenderer.invoke(IpcChannels.WINDOW_IS_EDGE_HIDE),
    showMini: () => ipcRenderer.invoke(IpcChannels.WINDOW_SHOW_MINI),
    hideToTray: () => ipcRenderer.invoke(IpcChannels.WINDOW_HIDE_TO_TRAY),
    onMaximizeChange: (callback: (isMaximized: boolean) => void) => {
      const handler: IpcCallback = (_, isMaximized: boolean) => callback(isMaximized);
      ipcRenderer.on(IpcChannels.WINDOW_ON_MAXIMIZE_CHANGE, handler);
      return () => ipcRenderer.removeListener(IpcChannels.WINDOW_ON_MAXIMIZE_CHANGE, handler);
    },
    // inc-143: 命令palette「打开开发者工具」发送端(主进程 main.ts ipcMain.on('open-devtools') 监听;此前渲染端无此方法,命令静默零效果)
    openDevTools: () => {
      ipcRenderer.send(IpcChannels.OPEN_DEVTOOLS);
    }
};

// ========== 应用信息 ==========
export const app = {
    getVersion: () => ipcRenderer.invoke(IpcChannels.APP_VERSION),
    getPlatform: () => process.platform,
    getRuntimeInfo: () => ipcRenderer.invoke(IpcChannels.APP_RUNTIME_INFO),
    restartNormal: () => ipcRenderer.invoke(IpcChannels.APP_RECOVERY_RESTART_NORMAL),
    rollbackUpdate: () => ipcRenderer.invoke(IpcChannels.APP_RECOVERY_ROLLBACK_UPDATE),
    requestSafeMode: () => ipcRenderer.invoke(IpcChannels.APP_RECOVERY_REQUEST_SAFE_MODE),
    // inc-372: 安全模式请求取消面 —— 取消待处理的一次性请求(无 relaunch 副作用, 诚实返回 data.canceled)
    cancelSafeModeRequest: () => ipcRenderer.invoke(IpcChannels.APP_RECOVERY_CANCEL_SAFE_MODE),
    // inc-169: 设置页「开机自启」开关接线(此前为纯装饰开关,零消费者);
    // OS 登录项为真源,非打包环境 setAutoLaunch 失败关闭(见 electron/ipc/app-config.ts)
    isAutoLaunch: () => ipcRenderer.invoke(IpcChannels.APP_IS_AUTO_LAUNCH),
    setAutoLaunch: (enabled: boolean) => ipcRenderer.invoke(IpcChannels.APP_SET_AUTO_LAUNCH, enabled),
};

// ========== 错误台账(渲染端错误上报, P0 工程规范可观测性) ==========
export const errors = {
    report: (record: { kind?: string; message: string; source?: string; stack?: string }) =>
      ipcRenderer.invoke(IpcChannels.ERROR_REPORT, record),
    summary: () => ipcRenderer.invoke(IpcChannels.ERROR_SUMMARY)
};

// ========== 全局快捷键事件(inc-142: 托盘「新建会话」+ Ctrl+Alt+N 默认加速键;此前渲染端无消费者,零效果) ==========
export const shortcut = {
    onNewConversation: (callback: () => void) => {
      const handler = () => callback();
      ipcRenderer.on(IpcChannels.SHORTCUT_NEW_CONVERSATION, handler);
      return () => ipcRenderer.removeListener(IpcChannels.SHORTCUT_NEW_CONVERSATION, handler);
    },
    // inc-157: 设置页「全局唤起快捷键」读写(此前 useShortcutConfig 调用的 get/set 不在本
    // 命名空间,UI 静默失效;主进程桥接见 electron/ipc/shortcut.ts)
    get: () => ipcRenderer.invoke(IpcChannels.SHORTCUT_GET),
    set: (key: string, accelerator: string) => ipcRenderer.invoke(IpcChannels.SHORTCUT_SET, key, accelerator),
};
