/**
 * IPC 域：任务执行（task:*，5 个，不含 task:log:）
 *
 * 【承载】execute / cancel / toolsGet / gatewayCheck / trace。
 *
 * 【inc-159】收口决策队列 #3:移除 executeTool/confirm-preview 两个损坏死通道——
 * 二者原经 as any 委托 TaskExecutor.executeToolCall 与 ChatManager.handleUserConfirmation,
 * 两方法在对应领域类上均不存在(运行期必抛 TypeError 被 catch 为 success:false),
 * 且渲染端零调用点;真实确认通路为工具级确认(chat:onToolConfirm/chat.confirmToolRequest)
 * 与 M1-D 计划确认,本簇属重复建设,连同主进程从未发射的 task:on-preview 死事件整簇移除。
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

    // ========== Phase 2: 任务追踪 ==========

    ipcMain.handle(taskChannels.trace, (_, data: any) => {
      try {
        ctx.log.info('[IpcServer] 任务追踪事件', data);
        return { success: true };
      } catch (error) {
        ctx.log.error('task:trace 失败', error);
        return { success: false, error: String(error) };
      }
    });

}
