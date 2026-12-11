/**
 * IPC 域：任务日志（task:log:*，8 个）
 *
 * 【承载】get / query / delete / deleteBatch / export / stats / retry / cancel。
 *
 * 【为什么单独成文件】8 个 channel 全围绕 TaskLog 单例（依赖占比 8/10），
 * 与任务执行（TaskExecutor）是两条不同的数据通路：执行是"跑"，日志是"记录"。
 * 合并会让改动日志格式时误触执行逻辑。
 *
 * 【拆分来源】electron/core/IpcServer.ts 原 registerHandlers()。
 * 【P1-10】channel 字符串收拢到 ./channelRegistry 的 taskLogChannels(inc-132),
 *   本文件 handler 一律引用常量;请求/响应契约见 registry 的 schema。
 */

import { ipcMain } from 'electron'
import { TaskLog } from '../task/TaskLog'
import { TaskExecutor } from '../task/TaskExecutor'
import type { TaskStep, StepType, TaskStatus, StepStatus } from '../task/TaskTypes'
import { taskLogChannels } from './channelRegistry'
import type { IpcContext } from './types'

export function registerTaskLogIpc(ctx: IpcContext): void {
    // ========== 任务日志 ==========

    ipcMain.handle(taskLogChannels.get, (_, taskId: string) => {
      try {
        const taskLog = TaskLog.getInstance();
        const entry = taskLog.getLog(taskId);
        return { success: true, data: entry };
      } catch (error) {
        ctx.log.error('task:log:get 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(taskLogChannels.query, (_, query: any) => {
      try {
        const taskLog = TaskLog.getInstance();
        const entries = taskLog.queryLogs(query);
        return { success: true, data: entries };
      } catch (error) {
        ctx.log.error('task:log:query 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(taskLogChannels.delete, (_, taskId: string) => {
      try {
        const taskLog = TaskLog.getInstance();
        const deleted = taskLog.deleteLog(taskId);
        return { success: true, data: deleted };
      } catch (error) {
        ctx.log.error('task:log:delete 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(taskLogChannels.deleteBatch, (_, taskIds: string[]) => {
      try {
        const taskLog = TaskLog.getInstance();
        const count = taskLog.deleteLogs(taskIds);
        return { success: true, data: count };
      } catch (error) {
        ctx.log.error('task:log:deleteBatch 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(taskLogChannels.export, (_, taskId: string, format: 'json' | 'txt') => {
      try {
        const taskLog = TaskLog.getInstance();
        const content = taskLog.exportLog(taskId, { format, includeSteps: true });
        return { success: true, data: content };
      } catch (error) {
        ctx.log.error('task:log:export 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(taskLogChannels.stats, () => {
      try {
        const taskLog = TaskLog.getInstance();
        const stats = taskLog.getStatistics();
        return { success: true, data: stats };
      } catch (error) {
        ctx.log.error('task:log:stats 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(taskLogChannels.retry, async (_, taskId: string) => {
      try {
        const taskLog = TaskLog.getInstance();
        const entry = taskLog.getLog(taskId);
        if (!entry) {
          return { success: false, error: '任务不存在' };
        }

        const taskExecutor = TaskExecutor.getInstance();
        const task = {
          id: `retry_${taskId}_${Date.now()}`,
          conversationId: entry.conversationId,
          messageId: '',
          instruction: entry.instruction,
          steps: entry.steps.map((s): TaskStep => ({
            id: `step_${s.order}`,
            order: s.order,
            type: (s.operation || 'filesystem') as StepType,
            description: s.description,
            params: s.params,
            status: 'pending' as StepStatus
          })),
          status: 'pending' as TaskStatus,
          createdAt: Date.now()
        };

        const result = await taskExecutor.executeTask(task, 'ui');
        return { success: true, data: result };
      } catch (error) {
        ctx.log.error('task:log:retry 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(taskLogChannels.cancel, (_, taskId: string) => {
      try {
        const taskLog = TaskLog.getInstance();
        taskLog.cancelTask(taskId, '用户取消');
        return { success: true };
      } catch (error) {
        ctx.log.error('task:log:cancel 失败', error);
        return { success: false, error: String(error) };
      }
    });
}
