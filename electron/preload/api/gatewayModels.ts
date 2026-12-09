/**
 * 网关/模型/权限管理（自 electron/preload.ts 拆出；P1-10 模块拆分）
 */

import { ipcRenderer } from 'electron';

import { IpcChannels } from '../channels';

import type { IpcCallback, GatewayStatus, GatewayLog, GatewayConfig, GatewayStartOptions, ModelInfo, ProviderConfig, ModelTestResult, PermissionTemplate, PermissionRule, PermissionSet, PermissionCheckRequest, PermissionCheckResult, IpcResponse } from '../types';

// ========== 网关管理 ==========
export const gateway = {
    // 启动网关
    start: (options?: GatewayStartOptions): Promise<IpcResponse<GatewayStatus>> => 
      ipcRenderer.invoke(IpcChannels.GATEWAY_START, options),
    
    // 停止网关
    stop: (): Promise<IpcResponse<void>> => 
      ipcRenderer.invoke(IpcChannels.GATEWAY_STOP),
    
    // 重启网关
    restart: (): Promise<IpcResponse<GatewayStatus>> => 
      ipcRenderer.invoke(IpcChannels.GATEWAY_RESTART),
    
    // 获取状态
    status: (): Promise<IpcResponse<GatewayStatus>> => 
      ipcRenderer.invoke(IpcChannels.GATEWAY_STATUS),
    
    // 获取日志
    logs: (): Promise<IpcResponse<GatewayLog[]>> => 
      ipcRenderer.invoke(IpcChannels.GATEWAY_LOGS),
    
    // 获取配置
    config: {
      get: (): Promise<IpcResponse<GatewayConfig>> => 
        ipcRenderer.invoke(IpcChannels.GATEWAY_CONFIG_GET),
      set: (config: Partial<GatewayConfig>): Promise<IpcResponse<void>> => 
        ipcRenderer.invoke(IpcChannels.GATEWAY_CONFIG_SET, config)
    },

    /** 本机网关访问令牌，仅供受信任的渲染进程连接外部集成。 */
    getAuthToken: (): Promise<IpcResponse<{ token: string | null }>> =>
      ipcRenderer.invoke(IpcChannels.GATEWAY_AUTH_TOKEN),
    
    // 监听状态变更
    onStatusChange: (callback: (data: { oldState: string; newState: string; info: GatewayStatus }) => void) => {
      const handler: IpcCallback = (_, data) => callback(data);
      ipcRenderer.on(IpcChannels.GATEWAY_ON_STATUS_CHANGE, handler);
      return () => ipcRenderer.removeListener(IpcChannels.GATEWAY_ON_STATUS_CHANGE, handler);
    },
    
    // 监听日志
    onLog: (callback: (entry: GatewayLog) => void) => {
      const handler: IpcCallback = (_, entry: GatewayLog) => callback(entry);
      ipcRenderer.on(IpcChannels.GATEWAY_ON_LOG, handler);
      return () => ipcRenderer.removeListener(IpcChannels.GATEWAY_ON_LOG, handler);
    }
};

// ========== 模型管理 ==========
export const models = {
    list: (): Promise<IpcResponse<ProviderConfig[]>> =>
      ipcRenderer.invoke(IpcChannels.MODELS_LIST),

    getTemplates: (): Promise<IpcResponse<Array<{ name: string; type: string; defaultConfig: Partial<ProviderConfig> }>>> =>
      ipcRenderer.invoke(IpcChannels.MODELS_GET_TEMPLATES),

    get: (id: string): Promise<IpcResponse<ProviderConfig>> =>
      ipcRenderer.invoke(IpcChannels.MODELS_GET, id),

    add: (data: Omit<ProviderConfig, 'id' | 'createdAt' | 'updatedAt'>): Promise<IpcResponse<ProviderConfig>> =>
      ipcRenderer.invoke(IpcChannels.MODELS_ADD, data),

    update: (id: string, updates: Partial<ProviderConfig>): Promise<IpcResponse<ProviderConfig>> =>
      ipcRenderer.invoke(IpcChannels.MODELS_UPDATE, id, updates),

    delete: (id: string): Promise<IpcResponse<boolean>> =>
      ipcRenderer.invoke(IpcChannels.MODELS_DELETE, id),

    toggle: (id: string, enabled: boolean): Promise<IpcResponse<boolean>> =>
      ipcRenderer.invoke(IpcChannels.MODELS_TOGGLE, id, enabled),

    test: (providerId: string, modelId?: string): Promise<IpcResponse<ModelTestResult>> =>
      ipcRenderer.invoke(IpcChannels.MODELS_TEST, providerId, modelId),

    syncOllama: (providerId: string): Promise<IpcResponse<ModelInfo[]>> =>
      ipcRenderer.invoke(IpcChannels.MODELS_SYNC_OLLAMA, providerId),

    fetch: (providerId: string): Promise<IpcResponse<{ models: ModelInfo[]; error?: string }>> =>
      ipcRenderer.invoke(IpcChannels.MODELS_FETCH, providerId)
};

// ========== 权限管理 ==========
export const permissions = {
    list: (): Promise<IpcResponse<PermissionSet[]>> =>
      ipcRenderer.invoke(IpcChannels.PERMISSIONS_LIST),

    get: (id: string): Promise<IpcResponse<PermissionSet>> =>
      ipcRenderer.invoke(IpcChannels.PERMISSIONS_GET, id),

    active: (): Promise<IpcResponse<PermissionSet>> =>
      ipcRenderer.invoke(IpcChannels.PERMISSIONS_ACTIVE),

    setActive: (id: string): Promise<IpcResponse<boolean>> =>
      ipcRenderer.invoke(IpcChannels.PERMISSIONS_SET_ACTIVE, id),

    create: (data: { name: string; template: PermissionTemplate; description: string; rules?: PermissionRule[] }): Promise<IpcResponse<PermissionSet>> =>
      ipcRenderer.invoke(IpcChannels.PERMISSIONS_CREATE, data),

    update: (id: string, updates: Partial<PermissionSet>): Promise<IpcResponse<PermissionSet>> =>
      ipcRenderer.invoke(IpcChannels.PERMISSIONS_UPDATE, id, updates),

    updateRule: (setId: string, ruleId: string, updates: Partial<PermissionRule>): Promise<IpcResponse<PermissionRule>> =>
      ipcRenderer.invoke(IpcChannels.PERMISSIONS_UPDATE_RULE, setId, ruleId, updates),

    delete: (id: string): Promise<IpcResponse<boolean>> =>
      ipcRenderer.invoke(IpcChannels.PERMISSIONS_DELETE, id),

    duplicate: (id: string, newName: string): Promise<IpcResponse<PermissionSet>> =>
      ipcRenderer.invoke(IpcChannels.PERMISSIONS_DUPLICATE, id, newName),

    check: (request: PermissionCheckRequest): Promise<IpcResponse<PermissionCheckResult>> =>
      ipcRenderer.invoke(IpcChannels.PERMISSIONS_CHECK, request),

    /** M1 P0-1: 显式 force reset 到 unrestricted (UI 重置按钮 / 用户主动) */
    reset: (): Promise<IpcResponse<boolean>> =>
      ipcRenderer.invoke(IpcChannels.PERMISSIONS_RESET),
};
