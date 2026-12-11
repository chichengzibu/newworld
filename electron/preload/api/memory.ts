/**
 * Hermes 记忆管理与学习统计（自 electron/preload.ts 拆出；P1-10 模块拆分）
 */

import { ipcRenderer } from 'electron';

import { IpcChannels } from '../channels';

import type { IpcCallback, IpcResponse } from '../types';

// ========== Hermes 记忆管理 ==========
export const hermes = {
    getMemories: (): Promise<IpcResponse<any>> =>
      ipcRenderer.invoke(IpcChannels.HERMES_GET_MEMORIES),

    saveCoreMemory: (content: string): Promise<IpcResponse<void>> =>
      ipcRenderer.invoke(IpcChannels.HERMES_SAVE_CORE_MEMORY, content),

    listEdits: (limit?: number): Promise<IpcResponse<any[]>> =>
      ipcRenderer.invoke(IpcChannels.HERMES_LIST_EDITS, limit),

    rollbackEdit: (editId: string): Promise<IpcResponse<any>> =>
      ipcRenderer.invoke(IpcChannels.HERMES_ROLLBACK_EDIT, editId),

    /** 【M3-A】嵌入后端配置 —— 此前真后端代码在,但没有任何配置入口 */
    embedding: {
      get: (): Promise<IpcResponse<{ config: any; model: string; realVectors: boolean }>> =>
        ipcRenderer.invoke(IpcChannels.HERMES_EMBEDDING_GET),

      set: (cfg: { provider?: string; apiKey?: string; baseUrl?: string; model?: string }): Promise<IpcResponse<any>> =>
        ipcRenderer.invoke(IpcChannels.HERMES_EMBEDDING_SET, cfg),

      /** 探测本地 ollama:可达吗?装了哪些嵌入模型? */
      detect: (baseUrl?: string): Promise<IpcResponse<{ available: boolean; models: string[]; error?: string }>> =>
        ipcRenderer.invoke(IpcChannels.HERMES_EMBEDDING_DETECT, baseUrl),

      /** 探测后端可用性 + 语义是否成立(伪向量也"连得上",但召回是噪声) */
      test: (opts?: { provider?: string; baseUrl?: string; apiKey?: string; modelName?: string }): Promise<IpcResponse<any>> =>
        ipcRenderer.invoke(IpcChannels.HERMES_EMBEDDING_TEST, opts),
    }
};

// ========== Hermes 学习统计 ==========
export const learning = {
    /**
     * 【M4-F】上报用户对某条助手答复的接受度。
     * 用户点了「重新生成」= 明确不要;下一条消息含纠正词 = 不满意;
     * 含认可词 = 满意;都没命中 = unknown(**不猜**)。
     */
    recordAcceptance: (payload: { conversationId: string; messageId: string; verdict: 'accepted' | 'rejected' | 'unknown'; reason?: string }): Promise<IpcResponse<any>> =>
      ipcRenderer.invoke(IpcChannels.LEARNING_RECORD_ACCEPTANCE, payload),

    /** 【M4-F】按技能查接受度 */
    getAcceptance: (skillId?: string): Promise<IpcResponse<any>> =>
      ipcRenderer.invoke(IpcChannels.LEARNING_GET_ACCEPTANCE, skillId),

    getStats: (): Promise<IpcResponse<Record<string, number>>> =>
      ipcRenderer.invoke(IpcChannels.LEARNING_GET_STATS),

    reset: (): Promise<IpcResponse<void>> =>
      ipcRenderer.invoke(IpcChannels.LEARNING_RESET),

    saveSkillProposal: (proposal: any): Promise<IpcResponse<boolean>> =>
      ipcRenderer.invoke(IpcChannels.LEARNING_SAVE_SKILL_PROPOSAL, proposal),

    getPendingProposal: (): Promise<IpcResponse<any>> =>
      ipcRenderer.invoke(IpcChannels.LEARNING_GET_PENDING_PROPOSAL),

    clearPendingProposal: (): Promise<IpcResponse<void>> =>
      ipcRenderer.invoke(IpcChannels.LEARNING_CLEAR_PENDING_PROPOSAL),

    /** 技能增量修订、历史查询与回滚都只接受技能 id，不接受文件路径。 */
    reviseSkill: (payload: {
      skillId: string
      additions: string[]
      note: string
      source?: 'observation' | 'correction'
    }): Promise<IpcResponse<{ revision?: number; historyId?: string }>> =>
      ipcRenderer.invoke(IpcChannels.LEARNING_REVISE_SKILL, payload),

    getSkillHistory: (skillId: string): Promise<IpcResponse<Array<{
      id: string
      revision: number
      at: number
    }>>> => ipcRenderer.invoke(IpcChannels.LEARNING_SKILL_HISTORY, skillId),

    rollbackSkill: (payload: { skillId: string; historyId: string }): Promise<IpcResponse<{
      revision?: number
    }>> => ipcRenderer.invoke(IpcChannels.LEARNING_ROLLBACK_SKILL, payload),

    /**
     * 【M4-A 修复】订阅新技能提案。
     *
     * 此前 SkillsView 用 `window.require('electron').ipcRenderer` 订阅
     * 'skills:new-proposal',但渲染窗口是 contextIsolation: true +
     * nodeIntegration: false —— window.require 是 undefined,订阅永远注册不上,
     * 提案横幅永远不会出现。必须经 preload 暴露。
     */
    onNewProposal: (callback: (proposal: any) => void) => {
      const handler: IpcCallback = (_, proposal) => callback(proposal);
      ipcRenderer.on(IpcChannels.SKILLS_NEW_PROPOSAL, handler);
      return () => ipcRenderer.removeListener(IpcChannels.SKILLS_NEW_PROPOSAL, handler);
    }
};
