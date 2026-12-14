/**
 * New World - 前端API类型定义
 *
 * 定义前端使用的类型
 */

import type { PersistenceHealthInfo } from './electron-api'

// 路由元信息
export interface RouteMeta {
  title: string;
  icon?: string;
  requiresAuth?: boolean;
}

// 导航项
export interface NavItem {
  path: string;
  name: string;
  title: string;
  icon?: string;
  children?: NavItem[];
}

// 应用状态
export interface AppState {
  version: string;
  env: 'development' | 'production';
  platform: string;
  theme: 'light' | 'dark';
  language: string;
  initialized: boolean;
}

// IPC响应
export interface IpcResponse<T = any> {
  success: boolean;
  data?: T;
  error?: string;
}

// 全局声明
declare global {
  interface Window {
    electronAPI: {
      window: {
        minimize: () => Promise<void>;
        maximize: () => Promise<void>;
        close: () => Promise<void>;
        isMaximized: () => Promise<boolean>;
        onMaximizeChange: (callback: (isMaximized: boolean) => void) => () => void;
      };
      app: {
        getVersion: () => Promise<IpcResponse<string>>;
        getPlatform: () => string;
        getRuntimeInfo: () => Promise<IpcResponse<{
          safeMode: boolean;
          reason: string | null;
          consecutiveUncleanStarts: number;
          skipped: string[];
          startedAt: number;
          lastHealthyAt: number | null;
          lastFailureAt: number | null;
          lastFailureReason: string | null;
          // inc-373: 安全模式请求状态可见面 —— 一次性请求挂起态透出
          safeModeRequested: boolean;
          safeModeRequestReason: string | null;
          updateRecovery: {
            updatePending: boolean;
            currentVersion: string;
            rollbackAvailable: boolean;
            rollbackTargetVersion: string | null;
            pendingTargetVersion: string | null;
            lastHealthyVersion: string | null;
            lastRollbackAt: number | null;
          };
          persistence?: {
            config: PersistenceHealthInfo | null;
            permissions: PersistenceHealthInfo | null;
            chat: PersistenceHealthInfo | null;
            llm: PersistenceHealthInfo | null;
            im: PersistenceHealthInfo | null;
            mcp: PersistenceHealthInfo | null;
          };
        }>>;
        restartNormal: () => Promise<IpcResponse<boolean>>;
        rollbackUpdate: () => Promise<IpcResponse<{ targetVersion: string }>>;
        requestSafeMode: () => Promise<IpcResponse<boolean>>;
        cancelSafeModeRequest: () => Promise<IpcResponse<{ canceled: boolean }>>;
      };
      config: {
        get: (key: string) => Promise<IpcResponse<any>>;
        set: (key: string, value: any) => Promise<IpcResponse<any>>;
        getAll: () => Promise<IpcResponse<any>>;
        // inc-374: 对话框记忆清除面 —— 对话框路径记忆双键的专用清除入口(诚实返回双键是否有记忆)
        clearDialogMemory: () => Promise<IpcResponse<{ cleared: { exportPath: boolean; importPath: boolean } }>>;
      };
      // 其他 namespace 用 any 兜底,避免类型遗漏
      models?: any;
      permissions?: any;
      gateway?: any;
      task?: any;
      conversation?: any;
      llmConfig?: any;
      chat?: any;
      skills?: any;
      schedule?: any;
      mcp?: any;
      im?: any;
      channelConfig?: any;
      feedback?: any;
      sandbox?: any;
      learning?: any;
      hermes?: any;
      voice?: any;
      file?: any;
      fs?: any;
      path?: any;
      shell?: any;
      env?: any;
    };
  }
}

export {};
