/**
 * IPC 域：会话与消息（chat:*，18 个）
 *
 * 【承载】conversations / conversation:(get|create|update|delete|archive|pin|search)、
 * message:(send|stop|continue)、screenshot:ask、checkpoint:(list|abandon)、lastModel:get、
 * settings:(get|update)、task:confirm。
 *
 * 【状态都在 ChatManager 里】本文件 14 个 handler 全部只调 ChatManager，
 * 没有模块级状态、没有方法级共享闭包 —— 之前担心的"会话上下文耦合"
 * 实际不存在，状态本来就封装在单例内。
 *
 * 【chat:task:confirm】渲染层确认框的回传。它曾物理夹在 task 段中间，
 * 第五轮拆 task 时特意留下，本轮才归位。
 *
 * 【拆分来源】electron/core/IpcServer.ts 原 registerHandlers()。
 */

import { ipcMain } from 'electron'
import { ChatManager } from '../chat/ChatManager'
import type { IpcContext } from './types'

export function registerChatIpc(ctx: IpcContext): void {
    // ========== 聊天管理 ==========

    ipcMain.handle('chat:conversations', () => {
      try {
        const chatManager = ChatManager.getInstance();
        const conversations = chatManager.getAllConversations();
        return { success: true, data: conversations };
      } catch (error) {
        ctx.log.error('chat:conversations 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle('chat:conversation:get', (_, id: string) => {
      try {
        const chatManager = ChatManager.getInstance();
        const conversation = chatManager.getConversation(id);
        return { success: true, data: conversation };
      } catch (error) {
        ctx.log.error('chat:conversation:get 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle('chat:conversation:create', (_, data?: any) => {
      try {
        const chatManager = ChatManager.getInstance();
        const conversation = chatManager.createConversation(data);
        return { success: true, data: conversation };
      } catch (error) {
        ctx.log.error('chat:conversation:create 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle('chat:conversation:update', (_, id: string, updates: any) => {
      try {
        const chatManager = ChatManager.getInstance();
        const conversation = chatManager.updateConversation(id, updates);
        return { success: true, data: conversation };
      } catch (error) {
        ctx.log.error('chat:conversation:update 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle('chat:conversation:delete', (_, id: string) => {
      try {
        const chatManager = ChatManager.getInstance();
        const result = chatManager.deleteConversation(id);
        return { success: true, data: result };
      } catch (error) {
        ctx.log.error('chat:conversation:delete 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle('chat:conversation:archive', (_, id: string) => {
      try {
        const chatManager = ChatManager.getInstance();
        const conversation = chatManager.archiveConversation(id);
        return { success: true, data: conversation };
      } catch (error) {
        ctx.log.error('chat:conversation:archive 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle('chat:conversation:pin', (_, id: string, pinned: boolean) => {
      try {
        const chatManager = ChatManager.getInstance();
        const conversation = chatManager.pinConversation(id, pinned);
        return { success: true, data: conversation };
      } catch (error) {
        ctx.log.error('chat:conversation:pin 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle('chat:conversation:search', (_, query: string, options?: { limit?: number }) => {
      try {
        const chatManager = ChatManager.getInstance();
        const hits = chatManager.searchConversations(String(query ?? ''), options);
        return { success: true, data: hits };
      } catch (error) {
        ctx.log.error('chat:conversation:search 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle('chat:message:send', async (_, conversationId: string, content: string, providerId?: string, modelId?: string, clientMessageId?: string) => {
      try {
        const chatManager = ChatManager.getInstance();
        const message = await chatManager.sendMessage(conversationId, content, providerId, modelId, undefined, clientMessageId);
        return { success: true, data: message };
      } catch (error) {
        ctx.log.error('chat:message:send 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle('chat:screenshot:ask', async (
      _,
      conversationId: string,
      payload: { question?: string; imageDataUrl?: string; providerId?: string; modelId?: string; clientMessageId?: string },
    ) => {
      try {
        if (!conversationId || typeof payload?.imageDataUrl !== 'string') {
          return { success: false, error: '截图问答参数不完整' }
        }
        const message = await ChatManager.getInstance().sendScreenshotMessage(
          conversationId,
          typeof payload.question === 'string' ? payload.question : '',
          payload.imageDataUrl,
          payload.providerId,
          payload.modelId,
          payload.clientMessageId,
        )
        return { success: true, data: message }
      } catch (error) {
        ctx.log.error('chat:screenshot:ask 失败', error)
        return { success: false, error: String(error) }
      }
    });

    ipcMain.handle('chat:message:stop', (_, conversationId: string) => {
      try {
        const chatManager = ChatManager.getInstance();
        chatManager.stopGeneration(conversationId);
        return { success: true };
      } catch (error) {
        ctx.log.error('chat:message:stop 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle('chat:message:continue', async (_, conversationId: string) => {
      try {
        const chatManager = ChatManager.getInstance();
        await chatManager.continueGeneration(conversationId);
        return { success: true };
      } catch (error) {
        ctx.log.error('chat:message:continue 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle('chat:checkpoint:list', (_, conversationId?: string) => {
      try {
        const runs = ChatManager.getInstance().listRecoverableRuns(conversationId);
        return { success: true, data: runs };
      } catch (error) {
        ctx.log.error('chat:checkpoint:list 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle('chat:checkpoint:abandon', (_, conversationId: string, runId: string) => {
      try {
        const abandoned = ChatManager.getInstance().abandonRecoverableRun(conversationId, runId);
        return abandoned
          ? { success: true, data: true }
          : { success: false, error: 'checkpoint 不存在、已结束或仍由活跃任务持有' };
      } catch (error) {
        ctx.log.error('chat:checkpoint:abandon 失败', error);
        return { success: false, error: String(error) };
      }
    });

    // 获取最后使用的模型（用于新建会话时继承）
    ipcMain.handle('chat:lastModel:get', () => {
      try {
        const chatManager = ChatManager.getInstance();
        const config = (chatManager as any).config;
        return {
          success: true,
          data: {
            providerId: config.getLastProvider?.() || null,
            modelId: config.getLastModel?.() || null
          }
        };
      } catch (error) {
        ctx.log.error('chat:lastModel:get 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle('chat:settings:get', () => {
      try {
        const chatManager = ChatManager.getInstance();
        const settings = chatManager.getSettings();
        return { success: true, data: settings };
      } catch (error) {
        ctx.log.error('chat:settings:get 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle('chat:settings:update', (_, settings: any) => {
      try {
        const chatManager = ChatManager.getInstance();
        const result = chatManager.updateSettings(settings);
        return { success: true, data: result };
      } catch (error) {
        ctx.log.error('chat:settings:update 失败', error);
        return { success: false, error: String(error) };
      }
    });

    /**
     * 【M1-D】用户确认执行计划 —— 渲染层确认框的确认/拒绝回传。
     * 此前渲染层的确认弹窗是死代码(无此通道),LLM 生成步骤后立即执行。
     * 未知 planId 一律返回失败(fail-safe)。
     */
    ipcMain.handle('chat:task:confirm', (_, payload: { planId: string; confirmed: boolean }) => {
      try {
        const ok = ChatManager.getInstance().resolveTaskConfirmation(payload?.planId, !!payload?.confirmed);
        return { success: ok };
      } catch (error) {
        ctx.log.error('chat:task:confirm 失败', error);
        return { success: false, error: String(error) };
      }
    });
}
