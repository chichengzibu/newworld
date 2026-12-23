/**
 * 聊天管理（自 electron/preload.ts 拆出；P1-10 模块拆分）
 */

import { ipcRenderer } from 'electron';

import { IpcChannels } from '../channels';

import type { IpcCallback, ChatMessage, RecoverableRun, CheckpointSummary, Conversation, ConversationSearchHit, ChatSettings, IpcResponse } from '../types';

// ========== 聊天管理 ==========
export const chat = {
    conversations: (): Promise<IpcResponse<Conversation[]>> =>
      ipcRenderer.invoke(IpcChannels.CHAT_CONVERSATIONS),

    getConversation: (id: string): Promise<IpcResponse<Conversation>> =>
      ipcRenderer.invoke(IpcChannels.CHAT_CONVERSATION_GET, id),

    createConversation: (data?: { title?: string; providerId?: string; modelId?: string }): Promise<IpcResponse<Conversation>> =>
      ipcRenderer.invoke(IpcChannels.CHAT_CONVERSATION_CREATE, data),

    updateConversation: (id: string, updates: Partial<Conversation>): Promise<IpcResponse<Conversation>> =>
      ipcRenderer.invoke(IpcChannels.CHAT_CONVERSATION_UPDATE, id, updates),

    deleteConversation: (id: string): Promise<IpcResponse<boolean>> =>
      ipcRenderer.invoke(IpcChannels.CHAT_CONVERSATION_DELETE, id),

    archiveConversation: (id: string): Promise<IpcResponse<Conversation>> =>
      ipcRenderer.invoke(IpcChannels.CHAT_CONVERSATION_ARCHIVE, id),

    pinConversation: (id: string, pinned: boolean): Promise<IpcResponse<Conversation>> =>
      ipcRenderer.invoke(IpcChannels.CHAT_CONVERSATION_PIN, id, pinned),

    searchConversations: (
      query: string,
      options?: { limit?: number },
    ): Promise<IpcResponse<ConversationSearchHit[]>> =>
      ipcRenderer.invoke(IpcChannels.CHAT_CONVERSATION_SEARCH, query, options),

    sendMessage: (conversationId: string, content: string, providerId?: string, modelId?: string, clientMessageId?: string): Promise<IpcResponse<ChatMessage>> =>
      ipcRenderer.invoke(IpcChannels.CHAT_MESSAGE_SEND, conversationId, content, providerId, modelId, clientMessageId),

    sendScreenshotMessage: (
      conversationId: string,
      question: string,
      imageDataUrl: string,
      providerId?: string,
      modelId?: string,
      clientMessageId?: string,
    ): Promise<IpcResponse<ChatMessage>> =>
      ipcRenderer.invoke(IpcChannels.CHAT_SCREENSHOT_ASK, conversationId, {
        question,
        imageDataUrl,
        providerId,
        modelId,
        clientMessageId,
      }),

    stopGeneration: (conversationId: string): Promise<IpcResponse<void>> =>
      ipcRenderer.invoke(IpcChannels.CHAT_MESSAGE_STOP, conversationId),

    continueGeneration: (conversationId: string): Promise<IpcResponse<void>> =>
      ipcRenderer.invoke(IpcChannels.CHAT_MESSAGE_CONTINUE, conversationId),

    listRecoverableRuns: (conversationId?: string): Promise<IpcResponse<RecoverableRun[]>> =>
      ipcRenderer.invoke(IpcChannels.CHAT_CHECKPOINT_LIST, conversationId),

    // 【inc-430】会话检查点摘要列表(回退/分叉 UX 数据源)
    checkpointsList: (conversationId: string): Promise<IpcResponse<CheckpointSummary[]>> =>
      ipcRenderer.invoke(IpcChannels.CHAT_CHECKPOINTS_LIST, conversationId),

    abandonRecoverableRun: (conversationId: string, runId: string): Promise<IpcResponse<boolean>> =>
      ipcRenderer.invoke(IpcChannels.CHAT_CHECKPOINT_ABANDON, conversationId, runId),

    getLastModel: (): Promise<IpcResponse<{ providerId: string | null; modelId: string | null }>> =>
      ipcRenderer.invoke(IpcChannels.CHAT_LAST_MODEL_GET),

    getSettings: (): Promise<IpcResponse<ChatSettings>> =>
      ipcRenderer.invoke(IpcChannels.CHAT_SETTINGS_GET),

    updateSettings: (settings: Partial<ChatSettings>): Promise<IpcResponse<ChatSettings>> =>
      ipcRenderer.invoke(IpcChannels.CHAT_SETTINGS_UPDATE, settings),

    onMessage: (callback: (data: { conversationId: string; message: ChatMessage }) => void) => {
      const handler: IpcCallback = (_, data) => callback(data);
      ipcRenderer.on(IpcChannels.CHAT_ON_MESSAGE, handler);
      return () => ipcRenderer.removeListener(IpcChannels.CHAT_ON_MESSAGE, handler);
    },

    onScreenshotCaptured: (callback: (payload: {
      success: boolean
      ts: number
      dataUrl?: string
      width?: number
      height?: number
      sizeBytes?: number
      error?: string
    }) => void) => {
      const handler: IpcCallback = (_, payload) => callback(payload);
      ipcRenderer.on(IpcChannels.CHAT_SCREENSHOT_CAPTURED, handler);
      return () => ipcRenderer.removeListener(IpcChannels.CHAT_SCREENSHOT_CAPTURED, handler);
    },

    /**
     * 【M1-D】订阅任务执行计划 —— 主进程在执行前 emit,渲染层弹确认框。
     * 这条通道此前完全不存在,导致 Chat.vue 的确认弹窗成为死代码:
     * showTaskConfirmDialog 从未被置 true,用户永远看不到。
     */
    onTaskPlan: (callback: (plan: any) => void) => {
      const handler: IpcCallback = (_, plan) => callback(plan);
      ipcRenderer.on(IpcChannels.CHAT_ON_TASK_PLAN, handler);
      return () => ipcRenderer.removeListener(IpcChannels.CHAT_ON_TASK_PLAN, handler);
    },

    /** 【M1-D】订阅单步状态流 —— 让执行过程实时可见(而非一行静态文字挂到结束) */
    onTaskStep: (callback: (data: any) => void) => {
      const handler: IpcCallback = (_, data) => callback(data);
      ipcRenderer.on(IpcChannels.CHAT_ON_TASK_STEP, handler);
      return () => ipcRenderer.removeListener(IpcChannels.CHAT_ON_TASK_STEP, handler);
    },

    /** 【M1-C】订阅 agent 运行事件(tool_call / tool_result)—— 工具调用可视化 */
    onAgentEvent: (callback: (data: any) => void) => {
      const handler: IpcCallback = (_, data) => callback(data);
      ipcRenderer.on(IpcChannels.CHAT_ON_AGENT_EVENT, handler);
      return () => ipcRenderer.removeListener(IpcChannels.CHAT_ON_AGENT_EVENT, handler);
    },

    /** confirm 级工具的逐次确认请求（写文件 / 浏览器写操作 / MCP 等） */
    onToolConfirm: (callback: (data: {
      requestId: string
      conversationId: string
      runId: string
      toolName: string
      prompt: string
      createdAt: number
      timeoutMs: number
    }) => void) => {
      const handler: IpcCallback = (_, data) => callback(data);
      ipcRenderer.on(IpcChannels.CHAT_ON_TOOL_CONFIRM, handler);
      return () => ipcRenderer.removeListener(IpcChannels.CHAT_ON_TOOL_CONFIRM, handler);
    },

    /**
     * 【M1-D】回传用户对执行计划的确认/拒绝。
     * 执行权在主进程 —— 这里只是把用户的决定送回去,绝不自己执行。
     */
    confirmTaskPlan: (planId: string, confirmed: boolean): Promise<IpcResponse<boolean>> =>
      ipcRenderer.invoke(IpcChannels.CHAT_TASK_CONFIRM, { planId, confirmed }),

    confirmToolRequest: (requestId: string, confirmed: boolean): Promise<IpcResponse<boolean>> =>
      ipcRenderer.invoke(IpcChannels.CHAT_TASK_CONFIRM, { planId: requestId, confirmed }),

    onConversationUpdate: (callback: (data: { conversation: Conversation }) => void) => {
      const handler: IpcCallback = (_, data) => callback(data);
      ipcRenderer.on(IpcChannels.CHAT_ON_CONVERSATION_UPDATE, handler);
      return () => ipcRenderer.removeListener(IpcChannels.CHAT_ON_CONVERSATION_UPDATE, handler);
    },

    onStreamUpdate: (callback: (data: { conversationId: string; messageId: string; delta: string; type: 'content' | 'thinking' }) => void) => {
      const handler: IpcCallback = (_, data) => callback(data);
      ipcRenderer.on(IpcChannels.CHAT_ON_STREAM_UPDATE, handler);
      return () => ipcRenderer.removeListener(IpcChannels.CHAT_ON_STREAM_UPDATE, handler);
    },

    // 【NW】真实 token usage (prompt/completion/total) — 来自主进程 CostTracker 同源
    onUsage: (callback: (data: {
      conversationId: string;
      usage: {
        promptTokens: number;
        completionTokens: number;
        totalTokens: number;
        reasoningTokens?: number;
        model: string;
        contextWindow?: number;
      };
    }) => void) => {
      const handler: IpcCallback = (_, data) => callback(data);
      ipcRenderer.on(IpcChannels.CHAT_ON_USAGE, handler);
      return () => ipcRenderer.removeListener(IpcChannels.CHAT_ON_USAGE, handler);
    }
};
