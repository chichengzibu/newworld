/**
 * New World - 任务历史「新失败」未读标记 (inc-438)
 *
 * 已批准效果图(inc-437)要求「按任务过滤」下拉以 6px 赤陶点标记有新失败的任务。
 * 本 composable 承载读标记存储与未读判定,面板只消费呈现:
 *   · localStorage JSON map: { taskId: lastReadTs },key 为 READ_MARKS_STORAGE_KEY;
 *   · 任务有未读失败 = 该任务日志(schedule_<taskId>_<ts> 前缀)存在 status==='failed'
 *     且 createdAt > mark;mark 缺失视为 0(首次见到即未读);
 *   · 选中某任务时 markTaskRead 把该任务 mark 置为 now 并落盘;选「全部任务」不写。
 * 存储不可用(隐私模式/配额满)静默降级:未读态会话内仍生效,不跨会话持久。
 */
import { computed, ref, type Ref } from 'vue';
import type { TaskLogEntryMirror } from './useTaskLogs';

/** localStorage 键:任务已读标记 map { taskId: lastReadTs }。 */
export const READ_MARKS_STORAGE_KEY = 'nw-history-read-marks';

/** 调度日志 id 前缀(与任务过滤同一契约:schedule_<taskId>_<ts>)。 */
function schedulePrefix(taskId: string): string {
  return `schedule_${taskId}_`;
}

/** 读取已读标记;缺失/损坏一律落空 map(不臆造,防御不抛)。 */
function loadReadMarks(): Record<string, number> {
  try {
    const raw = window.localStorage.getItem(READ_MARKS_STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const marks: Record<string, number> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value === 'number' && Number.isFinite(value)) marks[key] = value;
    }
    return marks;
  } catch {
    return {};
  }
}

export interface UseUnreadFailuresOptions {
  /** 全量任务日志(未经任务客户端过滤),未读判定来源。 */
  logs: Ref<TaskLogEntryMirror[]>;
  /** 任务下拉选项(schedule.list);命名空间缺失时为空数组,未读判定随之为空。 */
  taskOptions: Ref<Array<{ id: string; name: string }>>;
}

export function useUnreadFailures(options: UseUnreadFailuresOptions) {
  const { logs, taskOptions } = options;

  const readMarks = ref<Record<string, number>>(loadReadMarks());

  /** 有未读失败的任务 id 列表(failed 日志 createdAt 晚于最后已读标记)。 */
  const unreadTaskIds = computed<string[]>(() => {
    const result: string[] = [];
    for (const option of taskOptions.value) {
      const mark = typeof readMarks.value[option.id] === 'number' ? readMarks.value[option.id] : 0;
      const prefix = schedulePrefix(option.id);
      const hasUnread = logs.value.some(
        (entry) =>
          typeof entry.id === 'string' &&
          entry.id.startsWith(prefix) &&
          entry.status === 'failed' &&
          Number(entry.createdAt ?? 0) > mark,
      );
      if (hasUnread) result.push(option.id);
    }
    return result;
  });

  /** 任一任务未读 → 触发器左侧呈赤陶点(效果图 .sel.new)。 */
  const hasAnyUnread = computed<boolean>(() => unreadTaskIds.value.length > 0);

  /** 标记任务已读:mark 置 now 并写 localStorage;写入失败会话内态仍生效。 */
  function markTaskRead(taskId: string): void {
    if (!taskId) return;
    const marks: Record<string, number> = { ...readMarks.value, [taskId]: Date.now() };
    readMarks.value = marks;
    try {
      window.localStorage.setItem(READ_MARKS_STORAGE_KEY, JSON.stringify(marks));
    } catch {
      // 存储不可用:不阻断选择,未读态仅本次会话有效。
    }
  }

  return { unreadTaskIds, hasAnyUnread, markTaskRead };
}
