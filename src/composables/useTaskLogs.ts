/**
 * New World - 任务执行历史 composable (inc-175)
 *
 * task:log:* 域此前零消费者(8 通道,inc-175 转活 6:get/query/delete/export/stats/retry;
 * inc-181 转活 cancel——真实取消管线:TaskExecutor 早备 AbortController 步骤间中止
 * (task:cancel 通道,chat 计划已消费),本批补 ScheduleTask 取消落账(cancelTask 写
 * CANCELLED、不重试、不计失败)与面板入口;cancelExecution 返回 false(残留运行态,如
 * 崩溃/重启遗留)时降级 task:log:cancel 如实标记,两通道复合不谎报。
 * deleteBatch 延后——无多选 UI)。
 * 执行记录由 ScheduleTask 写入(TaskLog 单例,userData/task-logs 持久化,上限 1000 条/30 天
 * 清理),本 composable 为渲染端消费面:列表查询(状态/关键字过滤,后端排序+分页默认 100)/
 * 统计 / 详情(步骤+权限检查)/ 重试(TaskExecutor 真实重执行,确认门先行)/ 删除(确认门)/
 * 导出预览(json/txt,应用内预览+复制——无文件写入 IPC,任意路径落盘属安全敏感面,不做)。
 * 文案经 t 注入(useAutoUpdater/useBackupManager 同口径,i18n 化);task 命名空间缺失时
 * supported=false 静默降级(挂载期不弹 toast,inc-169 口径),用户主动操作时显式提示。
 * task 命名空间以局部 var 直取(`const task = window.electronAPI?.task`),与 useMcpServers
 * 同口径——零消费者审计的调用点解析据此识别(函数式 helper 对其不透明)。
 */
import { ref } from 'vue';
import { ElMessage } from 'element-plus/es/components/message/index';
import { ElMessageBox } from 'element-plus/es/components/message-box/index';

/** 执行步骤镜像(electron/preload/types.ts TaskLogStep 同形;IPC 投影载荷的渲染端类型声明)。 */
export interface TaskLogStepMirror {
  order: number;
  operation: string;
  description: string;
  params: Record<string, any>;
  status: 'pending' | 'running' | 'success' | 'failed' | 'skipped' | 'blocked';
  permissionCheck?: {
    category: string;
    action: string;
    resource?: string;
    allowed: boolean;
    reason?: string;
  };
  result?: string;
  error?: string;
  startTime?: number;
  endTime?: number;
  duration?: number;
}

/** 执行记录镜像(electron/preload/types.ts TaskLogEntry 同形)。 */
export interface TaskLogEntryMirror {
  id: string;
  conversationId: string;
  instruction: string;
  mode: 'safe' | 'craft';
  status: 'pending' | 'running' | 'success' | 'failed' | 'cancelled';
  steps: TaskLogStepMirror[];
  summary: string;
  error?: string;
  duration?: number;
  createdAt: number;
  startTime?: number;
  endTime?: number;
  retryCount: number;
  parentTaskId?: string;
}

/** 执行统计镜像(electron/task/TaskLog.ts getStatistics 返回同形)。 */
export interface TaskLogStatsMirror {
  total: number;
  success: number;
  failed: number;
  cancelled: number;
  byMode: Record<string, number>;
}

export interface UseTaskLogsOptions {
  /** i18n 翻译函数(与宿主组件同一 t 实例;useAutoUpdater/useBackupManager 同口径)。 */
  t: (key: string, named?: Record<string, unknown>) => string;
}

export function useTaskLogs(options: UseTaskLogsOptions) {
  const { t } = options;

  const logs = ref<TaskLogEntryMirror[]>([]);
  const stats = ref<TaskLogStatsMirror | null>(null);
  const filterStatus = ref(''); // '' = 全部;其余为 TaskLogStatus 值(后端 query.status 过滤)
  const keyword = ref('');
  const loading = ref(false);
  const supported = ref(true); // task 命名空间/方法缺失 → false,面板呈「不支持」态(不臆造数据)
  const detail = ref<TaskLogEntryMirror | null>(null);
  const detailVisible = ref(false);
  const actionPending = ref<Record<string, boolean>>({}); // key = `${action}_${id}`,执行中禁用并防重入
  // 导出预览(应用内;不落盘)
  const exportVisible = ref(false);
  const exportTaskId = ref('');
  const exportFormat = ref<'json' | 'txt'>('json');
  const exportContent = ref('');

  /** task 命名空间/方法缺失 → supported=false 并返回 false。挂载期静默(不弹 toast)。 */
  function ensureSupported(): boolean {
    const task = (window as any).electronAPI?.task;
    if (!task || typeof task.queryLogs !== 'function') {
      supported.value = false;
      return false;
    }
    return true;
  }

  /** 通用确认门:返回用户是否确认(取消/关闭 → false)。 */
  async function confirmAction(message: string, title: string): Promise<boolean> {
    try {
      await ElMessageBox.confirm(message, title, {
        confirmButtonText: t('common.confirm'),
        cancelButtonText: t('common.cancel'),
        type: 'warning',
      });
      return true;
    } catch {
      return false;
    }
  }

  async function loadLogs(): Promise<void> {
    if (!ensureSupported()) return;
    const task = (window as any).electronAPI?.task;
    loading.value = true;
    try {
      const query: Record<string, unknown> = {};
      if (filterStatus.value) query.status = filterStatus.value;
      const kw = keyword.value.trim();
      if (kw) query.keyword = kw;
      const result = await task.queryLogs(query);
      if (result?.success && Array.isArray(result.data)) {
        logs.value = result.data;
      } else {
        ElMessage.error(result?.error || t('taskHistory.loadFailed'));
      }
    } catch (error) {
      console.error('加载执行记录失败:', error);
      ElMessage.error(t('taskHistory.loadFailed'));
    } finally {
      loading.value = false;
    }
  }

  async function loadStats(): Promise<void> {
    if (!ensureSupported()) return;
    const task = (window as any).electronAPI?.task;
    try {
      const result = await task.getStats();
      if (result?.success && result.data) {
        stats.value = result.data;
      }
    } catch (error) {
      console.error('加载执行统计失败:', error);
    }
  }

  /** 并行刷新列表与统计(任一失败不阻塞另一路;各自独立降级)。 */
  async function refresh(): Promise<void> {
    await Promise.all([loadLogs(), loadStats()]);
  }

  /** 详情:先用列表项即时呈现,再按 id 补查最新记录(getLog 失败保留列表项,不谎报)。 */
  async function openDetail(entry: TaskLogEntryMirror): Promise<void> {
    detail.value = entry;
    detailVisible.value = true;
    const task = (window as any).electronAPI?.task;
    if (!task || typeof task.getLog !== 'function') return;
    try {
      const result = await task.getLog(entry.id);
      if (result?.success && result.data) {
        detail.value = result.data;
      }
    } catch (error) {
      console.error('加载执行详情失败:', error);
    }
  }

  function closeDetail(): void {
    detailVisible.value = false;
  }

  /** 重试:TaskExecutor 真实重执行,确认门先行;仅 failed/cancelled 呈入口(面板侧约束)。 */
  async function handleRetry(entry: TaskLogEntryMirror): Promise<void> {
    const key = `retry_${entry.id}`;
    if (actionPending.value[key]) return;
    const task = (window as any).electronAPI?.task;
    if (!task || typeof task.retry !== 'function') {
      ElMessage.warning(t('taskHistory.notSupported'));
      return;
    }
    actionPending.value[key] = true;
    try {
      const confirmed = await confirmAction(t('taskHistory.retryConfirm'), t('taskHistory.retryTitle'));
      if (!confirmed) return;
      const result = await task.retry(entry.id);
      if (result?.success) {
        ElMessage.success(t('taskHistory.retrySuccess'));
        await refresh();
      } else {
        ElMessage.error(result?.error || t('taskHistory.retryFailed'));
      }
    } catch (error) {
      console.error('重试执行失败:', error);
      ElMessage.error(t('taskHistory.retryFailed'));
    } finally {
      actionPending.value[key] = false;
    }
  }

  /** 删除记录:确认门先行;成功后刷新列表与统计。 */
  async function handleDelete(entry: TaskLogEntryMirror): Promise<void> {
    const key = `delete_${entry.id}`;
    if (actionPending.value[key]) return;
    const task = (window as any).electronAPI?.task;
    if (!task || typeof task.deleteLog !== 'function') {
      ElMessage.warning(t('taskHistory.notSupported'));
      return;
    }
    actionPending.value[key] = true;
    try {
      const confirmed = await confirmAction(t('taskHistory.deleteConfirm'), t('taskHistory.deleteTitle'));
      if (!confirmed) return;
      const result = await task.deleteLog(entry.id);
      if (result?.success) {
        ElMessage.success(t('taskHistory.deleteSuccess'));
        await refresh();
      } else {
        ElMessage.error(result?.error || t('taskHistory.deleteFailed'));
      }
    } catch (error) {
      console.error('删除执行记录失败:', error);
      ElMessage.error(t('taskHistory.deleteFailed'));
    } finally {
      actionPending.value[key] = false;
    }
  }

  /** 取消运行中任务(inc-181):先走 task:cancel 真实中止(执行器步骤间退出,ScheduleTask
   * 落 CANCELLED);返回 false 即不在执行器中(残留运行态,如崩溃/重启遗留),降级
   * task:log:cancel 如实标记——两通道复合,不谎报。确认门先行。 */
  async function handleCancel(entry: TaskLogEntryMirror): Promise<void> {
    const key = `cancel_${entry.id}`;
    if (actionPending.value[key]) return;
    const task = (window as any).electronAPI?.task;
    if (!task || typeof task.cancelExecution !== 'function' || typeof task.cancel !== 'function') {
      ElMessage.warning(t('taskHistory.notSupported'));
      return;
    }
    actionPending.value[key] = true;
    try {
      const confirmed = await confirmAction(t('taskHistory.cancelConfirm'), t('taskHistory.cancelTitle'));
      if (!confirmed) return;
      const result = await task.cancelExecution(entry.id);
      if (result?.success && result.data === true) {
        // 真实中止:执行器在当前步骤完成后退出,ScheduleTask 落 CANCELLED;立即刷新一次,
        // 步骤较长时行内仍暂呈 running,属步骤间粒度的如实呈现(用户可再刷新)。
        ElMessage.success(t('taskHistory.cancelSuccess'));
        await refresh();
      } else if (result?.success && result.data === false) {
        // 不在执行器中:残留运行态,如实标记取消(清理),不谎报已中止
        const marked = await task.cancel(entry.id);
        if (marked?.success) {
          ElMessage.success(t('taskHistory.cancelStale'));
          await refresh();
        } else {
          ElMessage.error(marked?.error || t('taskHistory.cancelFailed'));
        }
      } else {
        ElMessage.error(result?.error || t('taskHistory.cancelFailed'));
      }
    } catch (error) {
      console.error('取消任务失败:', error);
      ElMessage.error(t('taskHistory.cancelFailed'));
    } finally {
      actionPending.value[key] = false;
    }
  }

  /** 导出预览:取 export 内容字符串,应用内预览+复制;不落盘。 */
  async function openExport(entry: TaskLogEntryMirror, format: 'json' | 'txt' = 'json'): Promise<void> {
    const task = (window as any).electronAPI?.task;
    if (!task || typeof task.exportLog !== 'function') {
      ElMessage.warning(t('taskHistory.notSupported'));
      return;
    }
    exportTaskId.value = entry.id;
    exportFormat.value = format;
    exportVisible.value = true;
    await fetchExportContent();
  }

  async function fetchExportContent(): Promise<void> {
    const task = (window as any).electronAPI?.task;
    if (!task || typeof task.exportLog !== 'function' || !exportTaskId.value) return;
    try {
      const result = await task.exportLog(exportTaskId.value, exportFormat.value);
      if (result?.success && typeof result.data === 'string') {
        exportContent.value = result.data;
        if (!result.data) ElMessage.warning(t('taskHistory.exportEmpty'));
      } else {
        exportContent.value = '';
        ElMessage.error(result?.error || t('taskHistory.exportFailed'));
      }
    } catch (error) {
      console.error('导出执行记录失败:', error);
      exportContent.value = '';
      ElMessage.error(t('taskHistory.exportFailed'));
    }
  }

  /** 切换导出格式并重取内容(json/txt 由后端 exportLog 生成)。 */
  async function setExportFormat(format: 'json' | 'txt'): Promise<void> {
    if (exportFormat.value === format) return;
    exportFormat.value = format;
    await fetchExportContent();
  }

  function closeExport(): void {
    exportVisible.value = false;
    exportContent.value = '';
    exportTaskId.value = '';
  }

  /** 复制导出内容到剪贴板;无 clipboard 能力(jsdom/旧环境)显式提示,不静默。 */
  async function copyExport(): Promise<void> {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(exportContent.value);
        ElMessage.success(t('taskHistory.copySuccess'));
      } else {
        ElMessage.warning(t('taskHistory.copyFailed'));
      }
    } catch (error) {
      console.error('复制导出内容失败:', error);
      ElMessage.warning(t('taskHistory.copyFailed'));
    }
  }

  return {
    // 状态
    logs, stats, filterStatus, keyword, loading, supported,
    detail, detailVisible, actionPending,
    exportVisible, exportTaskId, exportFormat, exportContent,
    // 动作
    refresh, loadLogs, loadStats, openDetail, closeDetail,
    handleRetry, handleDelete, handleCancel, openExport, setExportFormat, closeExport, copyExport,
  };
}