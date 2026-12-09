/**
 * IPC 域：定时任务（schedule:*，6 个）
 *
 * 【承载】list / add / update / remove / setEnabled / history。
 * 【口径】cron 表达式与 scheduleValue 二选一，add/update 内部归一化；
 * 禁用不等于删除 —— setEnabled(false) 保留任务定义与历史。
 *
 * 【拆分来源】electron/core/IpcServer.ts 原 registerHandlers()。
 * 【P1-10】channel 字符串收拢到 ./channelRegistry 的 scheduleChannels(inc-127),
 *   本文件 handler 一律引用常量;请求/响应契约见 registry 的 schema。
 */

import { ipcMain } from 'electron'
import { ScheduleTaskManager } from '../task/ScheduleTask'
import { scheduleChannels } from './channelRegistry'
import type { IpcContext } from './types'

/** 【inc-91】时区归一：非字符串/空串 → undefined（系统本地）；IANA 有效性由 ScheduleTime 校验。 */
function normalizeTimezone(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed ? trimmed : undefined
}

export function registerScheduleIpc(ctx: IpcContext): void {
    // ============ 定时任务 Schedule ============
    // 注意: 前端 Schedule.vue 字段为 { cron, retryCount }, 后端 ScheduleTaskManager
    // 字段为 { scheduleValue, maxRetries }, 此处做适配层。
    ipcMain.handle(scheduleChannels.list, () => {
      try {
        const mgr = ScheduleTaskManager.getInstance();
        return { success: true, data: mgr.listTasks() };
      } catch (error) {
        ctx.log.error('schedule:list 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(scheduleChannels.add, (_, payload: any) => {
      try {
        const mgr = ScheduleTaskManager.getInstance();
        const task = mgr.createTask({
          name: payload.name,
          description: payload.description ?? '',
          instruction: payload.instruction,
          scheduleType: payload.scheduleType,
          scheduleValue: payload.cron ?? payload.scheduleValue ?? '',
          timezone: normalizeTimezone(payload.timezone),
          enabled: payload.enabled ?? true,
          maxRetries: payload.retryCount ?? 0
        });
        return { success: true, data: task };
      } catch (error) {
        ctx.log.error('schedule:add 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(scheduleChannels.update, (_, payload: any) => {
      try {
        const mgr = ScheduleTaskManager.getInstance();
        const updated = mgr.updateTask(payload.id, {
          name: payload.name,
          description: payload.description ?? '',
          instruction: payload.instruction,
          scheduleType: payload.scheduleType,
          scheduleValue: payload.cron ?? payload.scheduleValue ?? '',
          timezone: normalizeTimezone(payload.timezone),
          enabled: payload.enabled ?? true,
          maxRetries: payload.retryCount ?? 0
        });
        return { success: !!updated, data: updated };
      } catch (error) {
        ctx.log.error('schedule:update 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(scheduleChannels.remove, (_, id: string) => {
      try {
        const mgr = ScheduleTaskManager.getInstance();
        return { success: mgr.deleteTask(id) };
      } catch (error) {
        ctx.log.error('schedule:remove 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(scheduleChannels.setEnabled, (_, { id, enabled }: { id: string; enabled: boolean }) => {
      try {
        const mgr = ScheduleTaskManager.getInstance();
        const task = mgr.listTasks().find((t) => t.id === id);
        if (!task) return { success: false, error: '任务不存在' };
        if (task.enabled !== enabled) mgr.toggleTask(id);
        return { success: true };
      } catch (error) {
        ctx.log.error('schedule:setEnabled 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(scheduleChannels.history, (_, taskId?: string) => {
      try {
        const mgr = ScheduleTaskManager.getInstance();
        const data = mgr.getHistory(taskId).map((h: any) => ({
          executedAt: h.startTime ? new Date(h.startTime).toLocaleString() : '-',
          status: h.status,
          duration: h.duration != null ? `${h.duration}ms` : '-',
          errorMessage: h.error || ''
        }));
        return { success: true, data };
      } catch (error) {
        ctx.log.error('schedule:history 失败', error);
        return { success: false, error: String(error) };
      }
    });
}
