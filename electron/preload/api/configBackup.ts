/**
 * 全局配置、私有 HTTPS Git 凭据、本地备份（自 electron/preload.ts 拆出；P1-10 模块拆分）
 */

import { ipcRenderer } from 'electron';

import { IpcChannels } from '../channels';

import type { IpcResponse } from '../types';

// ========== 全局配置 ==========
export const config = {
    get: (key: string) => ipcRenderer.invoke(IpcChannels.CONFIG_GET, key),
    set: (key: string, value: any) => ipcRenderer.invoke(IpcChannels.CONFIG_SET, key, value),
    getAll: () => ipcRenderer.invoke(IpcChannels.CONFIG_GET_ALL),
    // inc-374: 对话框记忆清除面 —— 对话框路径记忆双键的专用清除入口(revoke 先例; 诚实返回双键是否有记忆)
    clearDialogMemory: (): Promise<IpcResponse<{ cleared: { exportPath: boolean; importPath: boolean } }>> =>
      ipcRenderer.invoke(IpcChannels.CONFIG_CLEAR_DIALOG_MEMORY)
};

// ========== 私有 HTTPS Git 凭据 ==========
export const gitCredentials = {
    list: (): Promise<IpcResponse<Array<{
      id: string
      origin: string
      pathPrefix: string
      username: string
      label?: string
      hasSecret: true
      createdAt: number
      updatedAt: number
    }>>> => ipcRenderer.invoke(IpcChannels.GIT_CREDENTIALS_LIST),

    status: (): Promise<IpcResponse<{
      encryptionAvailable: boolean
      count: number
      maxCredentials: number
      persistence: {
        status: string
        filePath: string
        schemaVersion: number
        sourceSchemaVersion?: number
        preservedPath?: string
        error?: string
        detectedAt: number
      } | null
    }>> => ipcRenderer.invoke(IpcChannels.GIT_CREDENTIALS_STATUS),

    save: (input: {
      id?: string
      origin: string
      pathPrefix?: string
      username: string
      secret: string
      label?: string
    }): Promise<IpcResponse<{
      id: string
      origin: string
      pathPrefix: string
      username: string
      label?: string
      hasSecret: true
      createdAt: number
      updatedAt: number
    }>> => ipcRenderer.invoke(IpcChannels.GIT_CREDENTIALS_SAVE, input),

    remove: (id: string): Promise<IpcResponse<{ removed: boolean }>> =>
      ipcRenderer.invoke(IpcChannels.GIT_CREDENTIALS_REMOVE, id),
};

// ========== 连接器配置（inc-38 日历订阅源；get 回脱敏视图，save 口令只写主进程） ==========
export const connectorCalendar = {
    get: (): Promise<IpcResponse<{
      enabled?: boolean
      cacheTtlMs?: number
      sources: Array<{ id?: string; url: string; label?: string; username?: string; hasPassword: boolean }>
    }>> => ipcRenderer.invoke(IpcChannels.CONNECTOR_CALENDAR_GET),

    save: (input: {
      enabled?: boolean
      cacheTtlMs?: number
      sources: Array<{ id?: string; url: string; label?: string; username?: string; password?: string }>
    }): Promise<IpcResponse<{
      enabled?: boolean
      cacheTtlMs?: number
      sources: Array<{ id?: string; url: string; label?: string; username?: string; hasPassword: boolean }>
    }>> => ipcRenderer.invoke(IpcChannels.CONNECTOR_CALENDAR_SET, input),

    test: (input: { url: string; username?: string; password?: string }): Promise<IpcResponse<{ eventCount: number }>> =>
      ipcRenderer.invoke(IpcChannels.CONNECTOR_CALENDAR_TEST, input),

    // inc-63 撤销授权：清空全部订阅源与口令（主动清除凭据的唯一入口，与 save 的「留空保留」语义相反）
    revoke: (): Promise<IpcResponse<{
      enabled?: boolean
      cacheTtlMs?: number
      sources: Array<{ id?: string; url: string; label?: string; username?: string; hasPassword: boolean }>
    }>> => ipcRenderer.invoke(IpcChannels.CONNECTOR_CALENDAR_REVOKE),
};

// ========== 连接器配置（inc-39 邮箱账号 IMAP 只读；get 回脱敏视图，save 口令只写主进程） ==========
export const connectorEmail = {
    get: (): Promise<IpcResponse<{
      enabled?: boolean
      host?: string
      port?: number
      username?: string
      mailbox?: string
      label?: string
      hasPassword: boolean
      configured: boolean
    }>> => ipcRenderer.invoke(IpcChannels.CONNECTOR_EMAIL_GET),

    save: (input: {
      enabled?: boolean
      host?: string
      port?: number
      username?: string
      password?: string
      mailbox?: string
      label?: string
    }): Promise<IpcResponse<{
      enabled?: boolean
      host?: string
      port?: number
      username?: string
      mailbox?: string
      label?: string
      hasPassword: boolean
      configured: boolean
    }>> => ipcRenderer.invoke(IpcChannels.CONNECTOR_EMAIL_SET, input),

    test: (input: { host?: string; port?: number; username?: string; password?: string; mailbox?: string }): Promise<IpcResponse<{ messageCount: number }>> =>
      ipcRenderer.invoke(IpcChannels.CONNECTOR_EMAIL_TEST, input),

    // inc-63 撤销授权：清除邮箱账号与授权码，回空视图（configured=false）
    revoke: (): Promise<IpcResponse<{
      enabled?: boolean
      host?: string
      port?: number
      username?: string
      mailbox?: string
      label?: string
      hasPassword: boolean
      configured: boolean
    }>> => ipcRenderer.invoke(IpcChannels.CONNECTOR_EMAIL_REVOKE),

    // inc-66 邮箱查看：收件箱列举（只读，缺省 20 封、最多 50 封）
    list: (input?: { limit?: number }): Promise<IpcResponse<{
      mailbox: string
      messages: Array<{ uid: string; subject: string; from: string; date: string }>
    }>> => ipcRenderer.invoke(IpcChannels.CONNECTOR_EMAIL_LIST, input),

    // inc-66 邮箱查看：单封读取（只读；html 为原始 HTML 正文，渲染前必须经 EMAIL_SANITIZE_CONFIG 消毒）
    read: (input: { uid: string }): Promise<IpcResponse<{
      uid: string
      subject: string
      from: string
      to: string
      date: string
      text: string
      attachments?: Array<{ filename: string; contentType: string; size: number; text?: string; textTruncated?: boolean }>
      convertedFromHtml?: boolean
      html?: string
      htmlTruncated?: boolean
    }>> => ipcRenderer.invoke(IpcChannels.CONNECTOR_EMAIL_READ, input),

    // inc-67 邮箱搜索：IMAP UID SEARCH 只读（from/subject/unseen/since 至少一个，语义校验在连接器层）
    search: (input: { from?: string; subject?: string; unseen?: boolean; since?: string; limit?: number }): Promise<IpcResponse<{
      mailbox: string
      messages: Array<{ uid: string; subject: string; from: string; date: string }>
    }>> => ipcRenderer.invoke(IpcChannels.CONNECTOR_EMAIL_SEARCH, input),

    // inc-68 查看器附件下载：主进程弹保存对话框（用户显式选路径）后 'wx' 落盘；
    // 附件字节仅在主进程内流转，IPC 只回 { canceled, filePath, filename, size } 元数据
    download: (input: { uid: string; index: number }): Promise<IpcResponse<{
      canceled: boolean
      filePath: string | null
      filename?: string
      size?: number
    }>> => ipcRenderer.invoke(IpcChannels.CONNECTOR_EMAIL_DOWNLOAD, input),
};

// ========== 连接器配置（inc-45 云盘 WebDAV 只读；get 回脱敏视图，save 口令只写主进程） ==========
export const connectorWebDav = {
    get: (): Promise<IpcResponse<{
      enabled?: boolean
      serverUrl?: string
      username?: string
      label?: string
      hasPassword: boolean
      configured: boolean
    }>> => ipcRenderer.invoke(IpcChannels.CONNECTOR_WEBDAV_GET),

    save: (input: {
      enabled?: boolean
      serverUrl?: string
      username?: string
      password?: string
      label?: string
    }): Promise<IpcResponse<{
      enabled?: boolean
      serverUrl?: string
      username?: string
      label?: string
      hasPassword: boolean
      configured: boolean
    }>> => ipcRenderer.invoke(IpcChannels.CONNECTOR_WEBDAV_SET, input),

    test: (input: { serverUrl?: string; username?: string; password?: string }): Promise<IpcResponse<{ entryCount: number }>> =>
      ipcRenderer.invoke(IpcChannels.CONNECTOR_WEBDAV_TEST, input),

    // inc-63 撤销授权：清除云盘账号与口令，回空视图（configured=false）
    revoke: (): Promise<IpcResponse<{
      enabled?: boolean
      serverUrl?: string
      username?: string
      label?: string
      hasPassword: boolean
      configured: boolean
    }>> => ipcRenderer.invoke(IpcChannels.CONNECTOR_WEBDAV_REVOKE),
};

// ========== 连接器配置（inc-49 GitHub 只读；get 回脱敏视图，save 令牌只写主进程） ==========
export const connectorGitHub = {
    get: (): Promise<IpcResponse<{
      enabled?: boolean
      label?: string
      defaultOwner?: string
      defaultRepo?: string
      hasToken: boolean
      configured: boolean
    }>> => ipcRenderer.invoke(IpcChannels.CONNECTOR_GITHUB_GET),

    save: (input: {
      enabled?: boolean
      token?: string
      label?: string
      defaultOwner?: string
      defaultRepo?: string
    }): Promise<IpcResponse<{
      enabled?: boolean
      label?: string
      defaultOwner?: string
      defaultRepo?: string
      hasToken: boolean
      configured: boolean
    }>> => ipcRenderer.invoke(IpcChannels.CONNECTOR_GITHUB_SET, input),

    test: (input: { token?: string }): Promise<IpcResponse<{ repoCount: number }>> =>
      ipcRenderer.invoke(IpcChannels.CONNECTOR_GITHUB_TEST, input),

    // inc-63 撤销授权：清除 GitHub 访问令牌，回空视图（configured=false）
    revoke: (): Promise<IpcResponse<{
      enabled?: boolean
      label?: string
      defaultOwner?: string
      defaultRepo?: string
      hasToken: boolean
      configured: boolean
    }>> => ipcRenderer.invoke(IpcChannels.CONNECTOR_GITHUB_REVOKE),
};

// ========== 本地备份：配置/技能导出导入，无账号云同步 ==========
export const backup = {
    create: (options?: { includeApiKeys?: boolean }): Promise<IpcResponse<{
      filePath: string; size: number; manifest: Record<string, unknown>
    }>> => ipcRenderer.invoke(IpcChannels.BACKUP_CREATE, options),
    list: (): Promise<IpcResponse<Array<{
      fileName: string; filePath: string; createdAt: number; size: number;
      appVersion: string; apiKeysIncluded: boolean
    }>>> => ipcRenderer.invoke(IpcChannels.BACKUP_LIST),
    restore: (filePath: string): Promise<IpcResponse<{
      manifest: Record<string, unknown>; safetyBackupPath: string; restored: string[];
      redactedKeys: number; skillCount: number
    }>> => ipcRenderer.invoke(IpcChannels.BACKUP_RESTORE, filePath),
    exportToFile: (filePath: string, options?: { includeApiKeys?: boolean }): Promise<IpcResponse<{
      filePath: string; size: number; manifest: Record<string, unknown>
    }>> => ipcRenderer.invoke(IpcChannels.BACKUP_EXPORT, filePath, options),
    exportSkills: (filePath: string): Promise<IpcResponse<{
      filePath: string; size: number; skillCount: number
    }>> => ipcRenderer.invoke(IpcChannels.BACKUP_EXPORT_SKILLS, filePath),
    copy: (sourcePath: string, targetPath: string): Promise<IpcResponse<{ filePath: string; size: number }>> =>
      ipcRenderer.invoke(IpcChannels.BACKUP_COPY, sourcePath, targetPath),
    openFolder: (): Promise<IpcResponse<void>> => ipcRenderer.invoke(IpcChannels.BACKUP_OPEN_FOLDER)
};
