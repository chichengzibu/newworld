/**
 * IPC 域：会话与消息（chat:*，18 个）
 *
 * 【承载】conversations / conversation:(get|create|update|delete|archive|pin|search)、
 * message:(send|stop|continue)、screenshot:ask、checkpoint:(list|abandon)、lastModel:get、
 * settings:(get|update)、task:confirm。
 *
 * 【状态都在 ChatManager 里】本文件 18 个 handler 全部只调 ChatManager，
 * 没有模块级状态、没有方法级共享闭包 —— 之前担心的"会话上下文耦合"
 * 实际不存在，状态本来就封装在单例内。
 *
 * 【chat:task:confirm】渲染层确认框的回传。它曾物理夹在 task 段中间，
 * 第五轮拆 task 时特意留下，本轮才归位。
 *
 * 【拆分来源】electron/core/IpcServer.ts 原 registerHandlers()。
 * 【P1-10】channel 字符串收拢到 ./channelRegistry 的 chatChannels(inc-137),
 *   本文件 handler 一律引用常量;请求/响应契约见 registry 的 schema。
 */

import { ipcMain } from 'electron'
import { ChatManager } from '../chat/ChatManager'
import { chatChannels } from './channelRegistry'
import type { IpcContext } from './types'

export function registerChatIpc(ctx: IpcContext): void {
    // ========== 聊天管理 ==========

    ipcMain.handle(chatChannels.conversations, () => {
      try {
        const chatManager = ChatManager.getInstance();
        const conversations = chatManager.getAllConversations();
        return { success: true, data: conversations };
      } catch (error) {
        ctx.log.error('chat:conversations 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(chatChannels.conversationGet, (_, id: string) => {
      try {
        const chatManager = ChatManager.getInstance();
        const conversation = chatManager.getConversation(id);
        return { success: true, data: conversation };
      } catch (error) {
        ctx.log.error('chat:conversation:get 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(chatChannels.conversationCreate, (_, data?: any) => {
      try {
        const chatManager = ChatManager.getInstance();
        const conversation = chatManager.createConversation(data);
        return { success: true, data: conversation };
      } catch (error) {
        ctx.log.error('chat:conversation:create 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(chatChannels.conversationUpdate, (_, id: string, updates: any) => {
      try {
        const chatManager = ChatManager.getInstance();
        const conversation = chatManager.updateConversation(id, updates);
        return { success: true, data: conversation };
      } catch (error) {
        ctx.log.error('chat:conversation:update 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(chatChannels.conversationDelete, (_, id: string) => {
      try {
        const chatManager = ChatManager.getInstance();
        const result = chatManager.deleteConversation(id);
        return { success: true, data: result };
      } catch (error) {
        ctx.log.error('chat:conversation:delete 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(chatChannels.conversationArchive, (_, id: string) => {
      try {
        const chatManager = ChatManager.getInstance();
        const conversation = chatManager.archiveConversation(id);
        return { success: true, data: conversation };
      } catch (error) {
        ctx.log.error('chat:conversation:archive 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(chatChannels.conversationPin, (_, id: string, pinned: boolean) => {
      try {
        const chatManager = ChatManager.getInstance();
        const conversation = chatManager.pinConversation(id, pinned);
        return { success: true, data: conversation };
      } catch (error) {
        ctx.log.error('chat:conversation:pin 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(chatChannels.conversationSearch, (_, query: string, options?: { limit?: number }) => {
      try {
        const chatManager = ChatManager.getInstance();
        const hits = chatManager.searchConversations(String(query ?? ''), options);
        return { success: true, data: hits };
      } catch (error) {
        ctx.log.error('chat:conversation:search 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(chatChannels.messageSend, async (_, conversationId: string, content: string, providerId?: string, modelId?: string, clientMessageId?: string) => {
      try {
        const chatManager = ChatManager.getInstance();
        const message = await chatManager.sendMessage(conversationId, content, providerId, modelId, undefined, clientMessageId);
        return { success: true, data: message };
      } catch (error) {
        ctx.log.error('chat:message:send 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(chatChannels.screenshotAsk, async (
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

    ipcMain.handle(chatChannels.messageStop, (_, conversationId: string) => {
      try {
        const chatManager = ChatManager.getInstance();
        chatManager.stopGeneration(conversationId);
        return { success: true };
      } catch (error) {
        ctx.log.error('chat:message:stop 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(chatChannels.messageContinue, async (_, conversationId: string) => {
      try {
        const chatManager = ChatManager.getInstance();
        await chatManager.continueGeneration(conversationId);
        return { success: true };
      } catch (error) {
        ctx.log.error('chat:message:continue 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(chatChannels.checkpointList, (_, conversationId?: string) => {
      try {
        const runs = ChatManager.getInstance().listRecoverableRuns(conversationId);
        return { success: true, data: runs };
      } catch (error) {
        ctx.log.error('chat:checkpoint:list 失败', error);
        return { success: false, error: String(error) };
      }
    });

    // 【inc-430】会话检查点摘要列表(回退/分叉 UX 数据源;含锚点回填)
    ipcMain.handle(chatChannels.checkpointsList, (_, conversationId: string) => {
      try {
        const summaries = ChatManager.getInstance().listCheckpoints(conversationId);
        return { success: true, data: summaries };
      } catch (error) {
        ctx.log.error('chat:checkpoints:list 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(chatChannels.checkpointAbandon, (_, conversationId: string, runId: string) => {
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
    ipcMain.handle(chatChannels.lastModelGet, () => {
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

    ipcMain.handle(chatChannels.settingsGet, () => {
      try {
        const chatManager = ChatManager.getInstance();
        const settings = chatManager.getSettings();
        return { success: true, data: settings };
      } catch (error) {
        ctx.log.error('chat:settings:get 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(chatChannels.settingsUpdate, (_, settings: any) => {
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
    ipcMain.handle(chatChannels.taskConfirm, (_, payload: { planId: string; confirmed: boolean }) => {
      try {
        const ok = ChatManager.getInstance().resolveTaskConfirmation(payload?.planId, !!payload?.confirmed);
        return { success: ok };
      } catch (error) {
        ctx.log.error('chat:task:confirm 失败', error);
        return { success: false, error: String(error) };
      }
    });
}
