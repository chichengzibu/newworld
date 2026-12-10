/**
 * IPC 域：任务执行（task:*，7 个，不含 task:log:）
 *
 * 【承载】execute / cancel / executeTool / toolsGet / gatewayCheck / trace /
 * confirm-preview。
 *
 * 【为什么 task:log:* 不在这个文件】任务日志是独立子域（8 个 channel，
 * 主要用 TaskLog），放在 task-log.ts。混在一起会让本文件依赖变重。
 *
 * 【注意】chat:task:confirm 与 execution:mode:* 物理上夹在 task 段中间，
 * 但它们分别属于 chat 域与执行模式域，不在本文件。
 *
 * 【拆分来源】electron/core/IpcServer.ts 原 registerHandlers()。
 * 【P1-10】channel 字符串收拢到 ./channelRegistry 的 taskChannels(inc-132),
 *   本文件 handler 一律引用常量;请求/响应契约见 registry 的 schema。
 */

import { ipcMain } from 'electron'
import { TaskExecutor } from '../task/TaskExecutor'
import { ChatManager } from '../chat/ChatManager'
import { taskChannels } from './channelRegistry'
import type { IpcContext } from './types'

export function registerTaskIpc(ctx: IpcContext): void {
    // ========== 任务执行 ==========

    ipcMain.handle(taskChannels.execute, async (_, task: any) => {
      try {
        ctx.log.info('[IpcServer] 收到任务执行请求');

        // 安全反序列化，确保没有问题
        const safeTask = JSON.parse(JSON.stringify(task));
        ctx.log.info('[IpcServer] 安全序列化完成');

        const taskExecutor = TaskExecutor.getInstance();
        // commit A 堵 #13: source 由入口硬编码派生 — task:execute IPC (渲染端用户触发) → 'ui'
        const result = await taskExecutor.executeTask(safeTask, 'ui');

        // 安全序列化返回结果
        const safeResult = JSON.parse(JSON.stringify(result));

        return { success: true, data: safeResult };
      } catch (error) {
        ctx.log.error('task:execute 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(taskChannels.cancel, async (_, taskId: string) => {
      try {
        ctx.log.info(`[IpcServer] 收到任务取消请求: ${taskId}`);
        const taskExecutor = TaskExecutor.getInstance();
        const cancelled = taskExecutor.cancel(taskId);
        return { success: true, data: cancelled };
      } catch (error) {
        ctx.log.error('task:cancel 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(taskChannels.executeTool, async (_, request: any) => {
      try {
        const taskExecutor = TaskExecutor.getInstance();
        const result = await (taskExecutor as any).executeToolCall(request);
        return { success: true, data: result };
      } catch (error) {
        ctx.log.error('task:executeTool 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(taskChannels.toolsGet, () => {
      try {
        const taskExecutor = TaskExecutor.getInstance();
        const tools = taskExecutor.getAvailableTools();
        return { success: true, data: tools };
      } catch (error) {
        ctx.log.error('task:toolsGet 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(taskChannels.gatewayCheck, () => {
      try {
        const taskExecutor = TaskExecutor.getInstance();
        const isRunning = taskExecutor.isGatewayRunning();
        return { success: true, data: isRunning };
      } catch (error) {
        ctx.log.error('task:gatewayCheck 失败', error);
        return { success: false, error: String(error) };
      }
    });

    // ========== Phase 2: 任务预览与确认 ==========

    ipcMain.handle(taskChannels.trace, (_, data: any) => {
      try {
        ctx.log.info('[IpcServer] 任务追踪事件', data);
        return { success: true };
      } catch (error) {
        ctx.log.error('task:trace 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(taskChannels.confirmPreview, async (_, taskId: string, confirmed: boolean, editedContent?: string) => {
      try {
        ctx.log.info('[IpcServer] 收到用户确认', { taskId, confirmed, hasEditedContent: !!editedContent });
        const chatManager = ChatManager.getInstance();
        const result = await (chatManager as any).handleUserConfirmation(taskId, confirmed, editedContent);
        return { success: true, data: result };
      } catch (error) {
        ctx.log.error('task:confirm-preview 失败', error);
        return { success: false, error: String(error) };
      }
    });
}
