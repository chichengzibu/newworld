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
import { ScheduleTaskManager, type ScheduleTask } from '../task/ScheduleTask'
import { ScheduleNotifier } from '../task/ScheduleNotifier'
import { scheduleChannels } from './channelRegistry'
import type { IpcContext } from './types'

/** 【inc-91】时区归一：非字符串/空串 → undefined（系统本地）；IANA 有效性由 ScheduleTime 校验。 */
function normalizeTimezone(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed ? trimmed : undefined
}

/**
 * 【inc-429】有效期归一:只接受 { kind: 'never'|'date'|'runs', at?, maxRuns? } 形状,
 * 非法/缺失 → undefined(= 永久,向后兼容旧载荷)。date 型要求有限 at;runs 型要求
 * 正整数 maxRuns;不满足则降级为 undefined,避免坏配置误停任务(fail-closed 到永久)。
 */
function normalizeExpires(value: unknown): ScheduleTask['expires'] | undefined {
  if (!value || typeof value !== 'object') return undefined
  const raw = value as { kind?: unknown; at?: unknown; maxRuns?: unknown }
  if (raw.kind === 'never') return { kind: 'never' }
  if (raw.kind === 'date') {
    const at = raw.at
    if (typeof at !== 'number' || !Number.isFinite(at)) return undefined
    return { kind: 'date', at }
  }
  if (raw.kind === 'runs') {
    const maxRuns = raw.maxRuns
    if (typeof maxRuns !== 'number' || !Number.isFinite(maxRuns) || maxRuns <= 0) return undefined
    return { kind: 'runs', maxRuns: Math.floor(maxRuns) }
  }
  return undefined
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
          maxRetries: payload.retryCount ?? 0,
          expires: normalizeExpires(payload.expires),
          // 【inc-438】任务级失败推送开关:缺省 true(向后兼容旧渲染端载荷)。
          notifyOnFailure: payload.notifyOnFailure ?? true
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
          maxRetries: payload.retryCount ?? 0,
          // 显式携带 expires 才更新(updateTask 据「是否携带」决定是否重置一次性通知标记);
          // 旧渲染端不传该字段时维持任务原有效期。
          ...(payload.expires !== undefined ? { expires: normalizeExpires(payload.expires) } : {}),
          // 【inc-438】显式携带才更新,维持旧渲染端兼容。
          ...(payload.notifyOnFailure !== undefined ? { notifyOnFailure: payload.notifyOnFailure === true } : {})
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

    // 【inc-429】通知意图环形缓冲读取:e2e 探针断言四类 intent 发射与深链参数,
    // 渲染端浮面/回放同源读取。无请求参数;通知器内部已 fail-closed,此处只读。
      // 【inc-429 残余修正】响应附带 failCount24h:角标/横幅计数源 = 专用持久失败
      // 日志(schedule.failLog)派生(独立于推送开关、免疫历史 100 条截断),与
      // 'schedule:fail-count' 广播同源,启动 seed 读此值。
    ipcMain.handle(scheduleChannels.notificationsList, () => {
      try {
        const notifier = ScheduleNotifier.getInstance();
        return {
          success: true,
          data: notifier.listIntents(),
          failCount24h: notifier.failCount24h(),
        };
      } catch (error) {
        ctx.log.error('schedule:notifications:list 失败', error);
        return { success: false, error: String(error) };
      }
    });
}
