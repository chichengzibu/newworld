/**
 * NOVA 引导、自动更新、定时任务、内置浏览器（自 electron/preload.ts 拆出；P1-10 模块拆分）
 */

import { ipcRenderer, IpcRendererEvent } from 'electron';

import { IpcChannels } from '../channels';

import type { IpcCallback, IpcResponse } from '../types';

import type { VoiceSettings } from '../../core/voice/index';
import type { AudioCliDiagnostic } from '../../llm/AudioCliDetection';
import type { AudioCliDiagnosticHistoryEntry } from '../../llm/AudioCliDiagnosticHistory';

// ========== NOVA #003-C · M2 — Boot handshake(第②笔, 纯追加) ==========
//   渲染端 Chat 壳首帧后 → window.electronAPI.nova.notifyRendererReady()
//   splash 只消费 nova:boot-event 真实日志流; 跳过入口已移除
export const nova = {
    notifyRendererReady: () => ipcRenderer.invoke(IpcChannels.NOVA_RENDERER_READY),
    onBootEvent: (handler: (ev: Record<string, unknown>) => void) => {
      const wrapped = (_e: IpcRendererEvent, payload: Record<string, unknown>) => handler(payload);
      ipcRenderer.on(IpcChannels.NOVA_BOOT_EVENT, wrapped);
      return () => ipcRenderer.removeListener(IpcChannels.NOVA_BOOT_EVENT, wrapped);
    },
    // ========== NOVA #004-B · M3 — 联网搜索(第②笔, 纯追加) ==========
    // 入参: { query: string, count?: number, locale?: string }
    // 出参: { success: boolean, data?: SearchResult[], error?: string, code?: string, elapsedMs?: number }
    search: (q: { query: string; count?: number; locale?: string }) =>
      ipcRenderer.invoke(IpcChannels.NOVA_SEARCH, q),
    // ========== v4.8 — 联网搜索「给模型用」的开关(第②笔, 纯追加) ==========
    // 语义: 开启后模型可在回答时自主调用 web_search；关闭时工具不进入 LLM schema。
    searchGetSettings: (): Promise<IpcResponse<{ enabled: boolean }>> =>
      ipcRenderer.invoke(IpcChannels.NOVA_SEARCH_GET_SETTINGS),
    searchSetSettings: (patch: { enabled: boolean }): Promise<IpcResponse<{ enabled: boolean }>> =>
      ipcRenderer.invoke(IpcChannels.NOVA_SEARCH_SET_SETTINGS, patch),
    // ========== NOVA #005-B · M4 — 语音设置(第②笔, 纯追加) ==========
    // 入参: getSettings 无; setSettings(patch) patch = Partial<{ enabled / autoRead / rate / pitch / volume }>
    // 出参: { success: boolean, data?: VoiceSettings, error?: string }
    getSettings: (): Promise<IpcResponse<VoiceSettings>> =>
      ipcRenderer.invoke(IpcChannels.NOVA_VOICE_GET_SETTINGS),
    setSettings: (patch: Partial<VoiceSettings>): Promise<IpcResponse<VoiceSettings>> =>
      ipcRenderer.invoke(IpcChannels.NOVA_VOICE_SET_SETTINGS, patch),
    // ========== inc-347 音频 CLI 诊断(doctor 等价): Settings 诊断按钮 ==========
    diagnoseAudioCli: (): Promise<IpcResponse<AudioCliDiagnostic>> =>
      ipcRenderer.invoke(IpcChannels.NOVA_AUDIO_CLI_DIAGNOSE),
    // ========== inc-348 启动音频 CLI 自动诊断: Settings 启动警示行拉取面 ==========
    // inc-369: ranAt 为信封级伴随字段(缓存提交时刻); data 契约不变, 旧渲染端前向兼容。
    getAudioCliStartupDiagnostic: (): Promise<IpcResponse<AudioCliDiagnostic> & { ranAt?: number | null }> =>
      ipcRenderer.invoke(IpcChannels.NOVA_AUDIO_CLI_STARTUP),
    // ========== inc-355 诊断历史对比面: 启动诊断历史读取侧 ==========
    getAudioCliDiagnosticHistory: (): Promise<IpcResponse<AudioCliDiagnosticHistoryEntry[]>> =>
      ipcRenderer.invoke(IpcChannels.NOVA_AUDIO_CLI_HISTORY),
    // ========== inc-358 诊断历史导出面: Settings 历史块导出按钮 ==========
    exportAudioCliDiagnosticHistory: (req: { path: string }): Promise<IpcResponse<{ path: string; entryCount: number }>> =>
      ipcRenderer.invoke(IpcChannels.NOVA_AUDIO_CLI_HISTORY_EXPORT, req),
    // ========== inc-370 诊断历史导入面: Settings 历史块导入按钮 ==========
    // 分离模式循导出面: 渲染端经 dialog.openFile 选信封文件 -> 主进程合并导入。
    importAudioCliDiagnosticHistory: (req: { path: string }): Promise<IpcResponse<{ imported: number; skipped: number }>> =>
      ipcRenderer.invoke(IpcChannels.NOVA_AUDIO_CLI_HISTORY_IMPORT, req),
};

// ========== Phase 4 Task 4: Auto-updater API ==========
export const autoUpdater = {
    check: (): Promise<IpcResponse<{ version: string | null }>> =>
      ipcRenderer.invoke(IpcChannels.AUTO_UPDATER_CHECK),

    download: (): Promise<IpcResponse<void>> =>
      ipcRenderer.invoke(IpcChannels.AUTO_UPDATER_DOWNLOAD),

    install: (): Promise<IpcResponse<void>> =>
      ipcRenderer.invoke(IpcChannels.AUTO_UPDATER_INSTALL),

    getVersion: (): Promise<IpcResponse<string>> =>
      ipcRenderer.invoke(IpcChannels.AUTO_UPDATER_GET_VERSION),

    onUpdateAvailable: (callback: (data: { version: string; releaseDate?: string; releaseNotes?: string | null }) => void) => {
      const handler: IpcCallback = (_, data) => callback(data);
      ipcRenderer.on(IpcChannels.AUTO_UPDATER_ON_UPDATE_AVAILABLE, handler);
      return () => ipcRenderer.removeListener(IpcChannels.AUTO_UPDATER_ON_UPDATE_AVAILABLE, handler);
    },

    onUpdateDownloaded: (callback: (data: { version: string }) => void) => {
      const handler: IpcCallback = (_, data) => callback(data);
      ipcRenderer.on(IpcChannels.AUTO_UPDATER_ON_UPDATE_DOWNLOADED, handler);
      return () => ipcRenderer.removeListener(IpcChannels.AUTO_UPDATER_ON_UPDATE_DOWNLOADED, handler);
    },

    onError: (callback: (data: { message: string }) => void) => {
      const handler: IpcCallback = (_, data) => callback(data);
      ipcRenderer.on(IpcChannels.AUTO_UPDATER_ON_ERROR, handler);
      return () => ipcRenderer.removeListener(IpcChannels.AUTO_UPDATER_ON_ERROR, handler);
    }
};

// ========== 定时任务 Schedule ==========
export const schedule = {
    list: (): Promise<IpcResponse<any[]>> => ipcRenderer.invoke(IpcChannels.SCHEDULE_LIST),
    add: (payload: any): Promise<IpcResponse<any>> => ipcRenderer.invoke(IpcChannels.SCHEDULE_ADD, payload),
    update: (payload: any): Promise<IpcResponse<any>> => ipcRenderer.invoke(IpcChannels.SCHEDULE_UPDATE, payload),
    remove: (id: string): Promise<IpcResponse<boolean>> => ipcRenderer.invoke(IpcChannels.SCHEDULE_REMOVE, id),
    setEnabled: (id: string, enabled: boolean): Promise<IpcResponse<boolean>> =>
      ipcRenderer.invoke(IpcChannels.SCHEDULE_SET_ENABLED, { id, enabled }),
    history: (taskId?: string): Promise<IpcResponse<any[]>> => ipcRenderer.invoke(IpcChannels.SCHEDULE_HISTORY, taskId),
    // 【inc-429】通知意图环形缓冲读取(e2e 探针 + 渲染端浮面/回放同源);
    // 响应附带 failCount24h(角标/横幅计数源 = 专用持久失败日志派生,独立于推送开关)
    notificationsList: (): Promise<IpcResponse<any[]> & { failCount24h?: number }> =>
      ipcRenderer.invoke(IpcChannels.SCHEDULE_NOTIFICATIONS_LIST),
    // 【inc-429】订阅主进程广播的调度通知意图;返回退订函数(autoUpdater.on* 同款口径)
    onNotification: (callback: (intent: any) => void) => {
      const handler: IpcCallback = (_, intent) => callback(intent);
      ipcRenderer.on(IpcChannels.SCHEDULE_NOTIFICATION, handler);
      return () => ipcRenderer.removeListener(IpcChannels.SCHEDULE_NOTIFICATION, handler);
    },
    // 【inc-429 保真修正】订阅主进程广播的持久失败计数(角标/横幅同源,独立于推送开关);返回退订函数
    onFailCount: (callback: (payload: { count: number }) => void) => {
      const handler: IpcCallback = (_, payload) => callback(payload);
      ipcRenderer.on(IpcChannels.SCHEDULE_FAIL_COUNT, handler);
      return () => ipcRenderer.removeListener(IpcChannels.SCHEDULE_FAIL_COUNT, handler);
    }
};

// ========== 应用内浏览器面板 (v4.16) ==========
export const browser = {
    /** 渲染端把占位 div 的 CSS rect 回传，主进程换算 zoom 后 setBounds */
    setBounds: (rect: { x: number; y: number; width: number; height: number }) =>
      ipcRenderer.invoke(IpcChannels.BROWSER_PANEL_SET_BOUNDS, rect),
    /** 查询面板状态（url/title/open），供地址栏显示 */
    state: () => ipcRenderer.invoke(IpcChannels.BROWSER_PANEL_STATE),
    /** 用户在地址栏手动导航 */
    go: (url: string) => ipcRenderer.invoke(IpcChannels.BROWSER_PANEL_GO, url),
    /** 用户关闭面板 */
    close: () => ipcRenderer.invoke(IpcChannels.BROWSER_PANEL_CLOSE),
    /** 接管用户系统 Chrome 的本机调试实例（仅 127.0.0.1） */
    connectCdp: (endpoint: string) => ipcRenderer.invoke(IpcChannels.BROWSER_PANEL_CONNECT_CDP, endpoint),
    /** 断开 CDP 接管，切回内置面板 */
    disconnectCdp: () => ipcRenderer.invoke(IpcChannels.BROWSER_PANEL_DISCONNECT_CDP),
    onShow: (callback: () => void) => {
      const handler: IpcCallback = () => callback();
      ipcRenderer.on(IpcChannels.BROWSER_PANEL_SHOW, handler);
      return () => ipcRenderer.removeListener(IpcChannels.BROWSER_PANEL_SHOW, handler);
    },
    onHide: (callback: () => void) => {
      const handler: IpcCallback = () => callback();
      ipcRenderer.on(IpcChannels.BROWSER_PANEL_HIDE, handler);
      return () => ipcRenderer.removeListener(IpcChannels.BROWSER_PANEL_HIDE, handler);
    },
    onNavigated: (callback: (info: { url: string; title: string }) => void) => {
      const handler: IpcCallback = (_e, info) => callback(info);
      ipcRenderer.on(IpcChannels.BROWSER_PANEL_NAVIGATED, handler);
      return () => ipcRenderer.removeListener(IpcChannels.BROWSER_PANEL_NAVIGATED, handler);
    }
};
