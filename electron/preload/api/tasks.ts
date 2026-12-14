/**
 * 任务执行、执行模式、文件操作、对话导出（自 electron/preload.ts 拆出；P1-10 模块拆分）
 */

import { ipcRenderer } from 'electron';

import { IpcChannels } from '../channels';

import type { IpcResponse, TaskResult, ExecutionMode, TaskLogEntry, TaskLogQuery, TaskLogStats, ToolDefinition, CrashReportData } from '../types';

// ========== 任务执行 ==========
export const task = {
    cancelExecution: (taskId: string): Promise<IpcResponse<boolean>> =>
      ipcRenderer.invoke(IpcChannels.TASK_CANCEL, taskId),

    getTools: (): Promise<IpcResponse<ToolDefinition[]>> =>
      ipcRenderer.invoke(IpcChannels.TASK_TOOLS_GET),

    isGatewayRunning: (): Promise<IpcResponse<boolean>> =>
      ipcRenderer.invoke(IpcChannels.TASK_GATEWAY_CHECK),

    // 任务日志
    getLog: (taskId: string): Promise<IpcResponse<TaskLogEntry>> =>
      ipcRenderer.invoke(IpcChannels.TASK_LOG_GET, taskId),

    queryLogs: (query: TaskLogQuery): Promise<IpcResponse<TaskLogEntry[]>> =>
      ipcRenderer.invoke(IpcChannels.TASK_LOG_QUERY, query),

    deleteLog: (taskId: string): Promise<IpcResponse<boolean>> =>
      ipcRenderer.invoke(IpcChannels.TASK_LOG_DELETE, taskId),

    deleteLogs: (taskIds: string[]): Promise<IpcResponse<number>> =>
      ipcRenderer.invoke(IpcChannels.TASK_LOG_DELETE_BATCH, taskIds),

    exportLog: (taskId: string, format: 'json' | 'txt'): Promise<IpcResponse<string>> =>
      ipcRenderer.invoke(IpcChannels.TASK_LOG_EXPORT, taskId, format),

    getStats: (): Promise<IpcResponse<TaskLogStats>> =>
      ipcRenderer.invoke(IpcChannels.TASK_LOG_STATS),

    retry: (taskId: string): Promise<IpcResponse<TaskResult>> =>
      ipcRenderer.invoke(IpcChannels.TASK_LOG_RETRY, taskId),

    cancel: (taskId: string): Promise<IpcResponse<boolean>> =>
      ipcRenderer.invoke(IpcChannels.TASK_LOG_CANCEL, taskId),

    // P5-T5.4: CrashReport 收集器(inc-167: any 收敛为镜像类型——list 投影载荷含完整 CrashReportData)
    crashList: (): Promise<IpcResponse<Array<{ id: string; data: CrashReportData }>>> =>
      ipcRenderer.invoke(IpcChannels.CRASH_LIST),
    crashGet: (id: string): Promise<IpcResponse<CrashReportData | null>> =>
      ipcRenderer.invoke(IpcChannels.CRASH_GET, id),
    crashClear: (): Promise<IpcResponse<{ cleared: number }>> =>
      ipcRenderer.invoke(IpcChannels.CRASH_CLEAR),
    crashCount: (): Promise<IpcResponse<{ count: number }>> =>
      ipcRenderer.invoke(IpcChannels.CRASH_COUNT),

};

// ========== 执行模式 ==========
export const execution = {
    getMode: (): Promise<IpcResponse<ExecutionMode>> =>
      ipcRenderer.invoke(IpcChannels.EXECUTION_MODE_GET),

    setMode: (mode: ExecutionMode): Promise<IpcResponse<boolean>> =>
      ipcRenderer.invoke(IpcChannels.EXECUTION_MODE_SET, mode),
};

// ========== 文件操作 ==========
export const file = {
    parse: (filePath: string): Promise<IpcResponse<any>> =>
      ipcRenderer.invoke(IpcChannels.FILE_PARSE, filePath),

    parseBatch: (filePaths: string[]): Promise<IpcResponse<any[]>> =>
      ipcRenderer.invoke(IpcChannels.FILE_PARSE_BATCH, filePaths),

    // inc-165: office 附件内容提取(.xlsx/.docx base64 → 主进程 exceljs/jszip 解析,零路径面)
    extractOffice: (req: { ext: string; base64: string }): Promise<IpcResponse<{ text: string }>> =>
      ipcRenderer.invoke(IpcChannels.FILE_EXTRACT_OFFICE, req),

    readClipboardImage: (): Promise<IpcResponse<{ base64?: string; error?: string }>> =>
      ipcRenderer.invoke(IpcChannels.FILE_READ_CLIPBOARD_IMAGE),

    getInfo: (filePath: string): Promise<IpcResponse<any>> =>
      ipcRenderer.invoke(IpcChannels.FILE_GET_INFO, filePath),

    getAllowedExtensions: (): Promise<IpcResponse<string[]>> =>
      ipcRenderer.invoke(IpcChannels.FILE_GET_ALLOWED_EXTENSIONS),

    // 成品交付：只接受主进程白名单目录内的真实文件，路径由主进程再次校验
    open: (filePath: string): Promise<IpcResponse<{ path: string }>> =>
      ipcRenderer.invoke(IpcChannels.FILE_OPEN, filePath),
    showInFolder: (filePath: string): Promise<IpcResponse<{ path: string }>> =>
      ipcRenderer.invoke(IpcChannels.FILE_SHOW_IN_FOLDER, filePath),

    // P0-06: 文件上传到 IM 平台
    uploadToIM: (args: { platform: string; filePath: string; channelId: string; targetUserId: string; mediaUrl?: string; accessToken?: string }): Promise<IpcResponse<any>> =>
      ipcRenderer.invoke(IpcChannels.FILE_UPLOAD_TO_IM, args),
    listSupportedPlatforms: (): Promise<IpcResponse<string[]>> =>
      ipcRenderer.invoke(IpcChannels.FILE_LIST_SUPPORTED_PLATFORMS)
};

// ========== 对话导出 ==========
export const conversation = {
    export: (conversation: any, format: 'markdown' | 'pdf' | 'word', outputPath?: string): Promise<IpcResponse<{
      filePath: string; actualFormat?: string; degraded?: boolean
    }>> =>
      ipcRenderer.invoke(IpcChannels.CONVERSATION_EXPORT, conversation, format, outputPath)
};
