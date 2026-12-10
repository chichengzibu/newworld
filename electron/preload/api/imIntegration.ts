/**
 * IM 账号配置/Webhook/演示/LLM 配置/WebContainer（自 electron/preload.ts 拆出；P1-10 模块拆分）
 */

import { ipcRenderer } from 'electron';

import { IpcChannels } from '../channels';

import type { IpcResponse } from '../types';

// ========== W12.B: IM 账号配置 IPC ==========
export const channelConfig = {
    get: (): Promise<IpcResponse<any[]>> => ipcRenderer.invoke(IpcChannels.CHANNEL_CONFIG_GET),
    save: (args: { platform: string; config: any }): Promise<IpcResponse<void>> => ipcRenderer.invoke(IpcChannels.CHANNEL_CONFIG_SAVE, args),
    test: (args: { platform: string; config: any }): Promise<IpcResponse<{ message: string }> & { message?: string }> => ipcRenderer.invoke(IpcChannels.CHANNEL_CONFIG_TEST, args),
    delete: (args: { platform: string }): Promise<IpcResponse<{ removed: boolean }>> => ipcRenderer.invoke(IpcChannels.CHANNEL_CONFIG_DELETE, args)
};

export const channelWebhook = {
    get: (): Promise<IpcResponse<any>> => ipcRenderer.invoke(IpcChannels.CHANNEL_WEBHOOK_GET),
    saveSettings: (settings: {
      enabled?: boolean
      host?: string
      port?: number
      basePath?: string
      tlsEnabled?: boolean
      tlsCertificatePath?: string | null
      tlsPrivateKeyPath?: string | null
      maxBodyBytes?: number
      clockSkewMs?: number
      replayWindowMs?: number
    }): Promise<IpcResponse<any>> =>
      ipcRenderer.invoke(IpcChannels.CHANNEL_WEBHOOK_SAVE_SETTINGS, settings),
    setChannel: (args: { channelKind: string; enabled: boolean }): Promise<IpcResponse<void>> =>
      ipcRenderer.invoke(IpcChannels.CHANNEL_WEBHOOK_SET_CHANNEL, args),
    rotateKey: (args: { channelKind: string; overlapMs?: number }): Promise<IpcResponse<{
      keyId: string
      secret: string
      overlapUntil?: number
    }>> => ipcRenderer.invoke(IpcChannels.CHANNEL_WEBHOOK_ROTATE_KEY, args),
    revokeKey: (args: { channelKind: string; keyId: string }): Promise<IpcResponse<{
      revoked: boolean
    }>> => ipcRenderer.invoke(IpcChannels.CHANNEL_WEBHOOK_REVOKE_KEY, args),
    status: (): Promise<IpcResponse<any>> => ipcRenderer.invoke(IpcChannels.CHANNEL_WEBHOOK_STATUS),
};

// ========== W13.A: 5 demo IPC ==========
export const demo = {
    runD1: (args: { question: string; imageBase64?: string }): Promise<IpcResponse<any>> =>
      ipcRenderer.invoke(IpcChannels.D1_DEMO_RUN, args),
    runD2Prime: (args: { prompt: string; useWebContainer?: boolean }): Promise<IpcResponse<any>> =>
      ipcRenderer.invoke(IpcChannels.D2_PRIME_DEMO_RUN, args),
    runD3: (args: { userMessage: string; userId: string; channelId: string }): Promise<IpcResponse<any>> =>
      ipcRenderer.invoke(IpcChannels.D3_DEMO_RUN, args),
    runD5: (args: { triggerPhrase: string; description?: string }): Promise<IpcResponse<any>> =>
      ipcRenderer.invoke(IpcChannels.D5_DEMO_RUN, args),
    runA5: (args: { instruction: string; maxSteps?: number; autoExecute?: boolean }): Promise<IpcResponse<any>> =>
      ipcRenderer.invoke(IpcChannels.A5_DEMO_RUN, args)
};

// ========== W14.A: LLM provider config ==========
export const llmConfig = {
    list: (): Promise<IpcResponse<Array<{ provider: string; apiKey?: string; enabled: boolean; defaultModel?: string; apiBaseUrl?: string; updatedAt: number }>>> =>
      ipcRenderer.invoke(IpcChannels.LLM_CONFIG_LIST),
    upsert: (args: { provider: 'openai' | 'anthropic' | 'zhipu'; apiKey?: string; defaultModel?: string; apiBaseUrl?: string; enabled: boolean }): Promise<IpcResponse<any>> =>
      ipcRenderer.invoke(IpcChannels.LLM_CONFIG_UPSERT, args),
    test: (args: { provider: 'openai' | 'anthropic' | 'zhipu'; prompt?: string }): Promise<IpcResponse<any>> =>
      ipcRenderer.invoke(IpcChannels.LLM_CONFIG_TEST, args),
    chat: (args: { messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>; model?: string; maxTokens?: number; provider?: 'openai' | 'anthropic' | 'zhipu' }): Promise<IpcResponse<any>> =>
      ipcRenderer.invoke(IpcChannels.LLM_CHAT, args)
};

// ========== W13: WebContainerRunner renderer bridge ==========
export const webcontainer = {
    notifyRendererReady: () => ipcRenderer.invoke(IpcChannels.WEBCONTAINER_RENDERER_READY)
};
