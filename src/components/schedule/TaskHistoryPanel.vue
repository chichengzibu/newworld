<template>
  <section ref="panelRef" class="task-history">
    <header class="task-history__header">
      <h2 class="task-history__title">{{ t('taskHistory.title') }}</h2>
      <div v-if="stats" class="task-history__stats">
        <span class="task-history__stat">{{ t('taskHistory.statsTotal') }} {{ stats.total }}</span>
        <span class="task-history__stat task-history__stat--success">{{ t('taskHistory.statsSuccess') }} {{ stats.success }}</span>
        <span class="task-history__stat task-history__stat--failed">{{ t('taskHistory.statsFailed') }} {{ stats.failed }}</span>
        <span class="task-history__stat task-history__stat--cancelled">{{ t('taskHistory.statsCancelled') }} {{ stats.cancelled }}</span>
      </div>
      <el-button class="task-history__refresh" size="small" :disabled="loading" @click="refresh">
        <el-icon aria-hidden="true"><Refresh /></el-icon>
        {{ t('common.refresh') }}
      </el-button>
    </header>

    <p v-if="!supported" class="task-history__unsupported">{{ t('taskHistory.notSupported') }}</p>

    <template v-else>
      <div class="task-history__filters">
        <!-- 【inc-438】任务过滤:自定义下拉(触发器 + 绝对定位菜单,对照已批准效果图 .tf-wrap/.sel/.sel-menu 结构)。
             选项右侧 6px 赤陶点 = 该任务有新失败(未读);触发器左侧点 = 任一任务未读。
             仍为客户端日志 id 前缀过滤(schedule_<taskId>_<ts>),不动后端查询契约;任务命名空间缺失时静默不呈。 -->
        <div v-if="scheduleTaskOptions.length > 0 || filterTaskId" ref="taskFilterRef" class="task-history__tf">
          <button
            type="button"
            class="task-history__tf-trigger"
            :class="{ 'task-history__tf-trigger--new': hasAnyUnread }"
            aria-haspopup="menu"
            :aria-expanded="taskMenuOpen"
            data-testid="task-history-task-filter"
            @click="taskMenuOpen = !taskMenuOpen"
          >
            <span v-if="hasAnyUnread" class="task-history__tf-dot" aria-hidden="true"></span>
            <span class="task-history__tf-label">{{ selectedTaskLabel }}</span>
            <el-icon class="task-history__tf-caret" aria-hidden="true"><ArrowDown /></el-icon>
          </button>
          <div v-if="taskMenuOpen" class="task-history__tf-menu">
            <button
              type="button"
              class="task-history__tf-opt"
              :class="{ 'task-history__tf-opt--on': !filterTaskId }"
              @click="selectTaskFilter('')"
            >
              <span class="task-history__tf-opt-name">{{ t('taskHistory.taskAll') }}</span>
            </button>
            <button
              v-for="option in scheduleTaskOptions"
              :key="option.id"
              type="button"
              class="task-history__tf-opt"
              :class="{ 'task-history__tf-opt--on': filterTaskId === option.id }"
              @click="selectTaskFilter(option.id)"
            >
              <span class="task-history__tf-opt-name">{{ option.name }}</span>
              <span
                v-if="unreadTaskIds.includes(option.id)"
                class="task-history__tf-dot"
                :title="t('taskHistory.newFailure')"
              ></span>
            </button>
            <div class="task-history__tf-foot">
              <span class="task-history__tf-dot" aria-hidden="true"></span>
              <span>{{ t('taskHistory.newFailureLegend') }}</span>
            </div>
          </div>
        </div>
        <el-select v-model="filterStatus" size="small" class="task-history__status-filter" @change="loadLogs">
          <el-option :label="t('taskHistory.statusAll')" value="" />
          <el-option :label="t('schedule.statusPending')" value="pending" />
          <el-option :label="t('schedule.statusRunning')" value="running" />
          <el-option :label="t('schedule.statusSuccess')" value="success" />
          <el-option :label="t('schedule.statusFailed')" value="failed" />
          <el-option :label="t('taskHistory.statusCancelled')" value="cancelled" />
        </el-select>
        <el-input
          v-model="keyword"
          size="small"
          class="task-history__keyword"
          :placeholder="t('taskHistory.keywordPlaceholder')"
          clearable
          @keyup.enter="loadLogs"
          @clear="loadLogs"
        />
        <el-button size="small" @click="loadLogs">{{ t('common.search') }}</el-button>
      </div>

      <!-- 【inc-438】自定义网格表(替换 el-table):列 = 展开箭头/时间/任务+指令/模式/状态/耗时/错误/操作。
           数据仍来自 useTaskLogs logs/filteredLogs;任务列经 schedule.list 名称映射 schedule 日志 id。 -->
      <div class="task-history__grid">
        <div class="task-history__row task-history__row--head">
          <span></span>
          <span>{{ t('taskHistory.colTime') }}</span>
          <span>{{ t('taskHistory.colTask') }}</span>
          <span>{{ t('taskHistory.colMode') }}</span>
          <span>{{ t('common.status') }}</span>
          <span>{{ t('taskHistory.colDuration') }}</span>
          <span>{{ t('taskHistory.colError') }}</span>
          <span class="task-history__head-actions">{{ t('common.actions') }}</span>
        </div>
        <template v-for="entry in filteredLogs" :key="entry.id">
          <div
            class="task-history__row"
            :class="{
              'task-history__row--expandable': hasSteps(entry),
              'task-history__row--on': isExpanded(entry),
            }"
            data-testid="task-history-row"
            @click="toggleExpand(entry)"
          >
            <span class="task-history__cell-expand">
              <el-icon v-if="hasSteps(entry)" class="task-history__chevron" aria-hidden="true"><ArrowRight /></el-icon>
            </span>
            <span class="task-history__muted">{{ formatTimeCompact(entry.createdAt) }}</span>
            <span class="task-history__task">
              <span class="task-history__task-name">{{ taskTitle(entry) }}</span>
              <span v-if="taskSubtitle(entry)" class="task-history__task-sub">{{ taskSubtitle(entry) }}</span>
            </span>
            <span><el-tag size="small" type="info">{{ modeLabel(entry.mode) }}</el-tag></span>
            <span><el-tag size="small" :type="statusTagType(entry.status)">{{ statusLabel(entry.status) }}</el-tag></span>
            <span class="task-history__muted">{{ formatDuration(entry.duration) }}</span>
            <span class="task-history__error-cell">
              <span v-if="entry.error" class="task-history__error">{{ entry.error }}</span>
              <span v-else class="task-history__muted">-</span>
            </span>
            <span class="task-history__actions">
              <!-- 【inc-438】操作收敛:行尾仅 详情 + (重试|取消);导出与删除移入详情对话框 footer。 -->
              <el-button size="small" text @click.stop="openDetail(entry)">{{ t('taskHistory.detail') }}</el-button>
              <el-button
                v-if="canCancel(entry)"
                size="small"
                text
                type="warning"
                :loading="isPending('cancel', entry.id)"
                @click.stop="handleCancel(entry)"
              >
                {{ t('taskHistory.cancel') }}
              </el-button>
              <el-button
                v-if="canRetry(entry)"
                size="small"
                text
                type="primary"
                :loading="isPending('retry', entry.id)"
                @click.stop="handleRetry(entry)"
              >
                {{ t('taskHistory.retry') }}
              </el-button>
            </span>
          </div>
          <!-- 步骤提示行(inc-438 下钻):步骤进度小方块 + 失败定位文案 + 查看步骤详情(与详情对话框同源)。 -->
          <div v-if="isExpanded(entry)" class="task-history__drill">
            <span class="task-history__step-track">
              <i
                v-for="step in entry.steps ?? []"
                :key="step.order"
                class="task-history__step-block"
                :class="stepBlockClass(step.status)"
              ></i>
            </span>
            <span class="task-history__drill-text">
              <b>{{ t('taskHistory.stepsCount', { count: entry.steps.length }) }}</b><span v-if="drillSummary(entry)"> · {{ drillSummary(entry) }}</span>
            </span>
            <el-button class="task-history__drill-go" size="small" text type="primary" @click.stop="openDetail(entry)">
              {{ t('taskHistory.viewSteps') }}
            </el-button>
          </div>
        </template>
        <div v-if="filteredLogs.length === 0" class="task-history__empty">
          <span class="task-history__muted">{{ t('taskHistory.emptyText') }}</span>
        </div>
      </div>
    </template>

    <!-- 详情对话框:记录元信息 + 执行步骤(含权限检查);【inc-438】导出/删除收敛进 footer。 -->
    <el-dialog v-model="detailVisible" :title="t('taskHistory.detailTitle')" width="720px">
      <div v-if="detail" class="task-history__detail">
        <div class="task-history__detail-meta">
          <div><span class="task-history__detail-label">{{ t('taskHistory.colInstruction') }}:</span> {{ detail.instruction }}</div>
          <div><span class="task-history__detail-label">{{ t('taskHistory.colMode') }}:</span> {{ modeLabel(detail.mode) }}</div>
          <div><span class="task-history__detail-label">{{ t('common.status') }}:</span> {{ statusLabel(detail.status) }}</div>
          <div><span class="task-history__detail-label">{{ t('taskHistory.colTime') }}:</span> {{ formatTime(detail.createdAt) }}</div>
          <div><span class="task-history__detail-label">{{ t('taskHistory.colDuration') }}:</span> {{ formatDuration(detail.duration) }}</div>
          <div v-if="detail.summary"><span class="task-history__detail-label">{{ t('taskHistory.summary') }}:</span> {{ detail.summary }}</div>
          <div v-if="detail.error" class="task-history__error"><span class="task-history__detail-label">{{ t('common.error') }}:</span> {{ detail.error }}</div>
        </div>
        <h3 class="task-history__steps-title">{{ t('taskHistory.steps') }}</h3>
          <TaskHistorySteps :steps="detail.steps ?? []" />
      </div>
      <template #footer>
        <el-button v-if="detail" @click="openExport(detail)">{{ t('common.export') }}</el-button>
        <el-button
          v-if="detail"
          size="small"
          text
          type="danger"
          :loading="isPending('delete', detail.id)"
          @click="handleDeleteFromDetail"
        >
          {{ t('common.delete') }}
        </el-button>
        <el-button @click="closeDetail">{{ t('common.close') }}</el-button>
      </template>
    </el-dialog>

    <!-- 导出预览对话框:应用内预览 + 复制(不落盘) -->
    <el-dialog v-model="exportVisible" :title="t('taskHistory.exportTitle')" width="720px">
      <div class="task-history__export">
        <div class="task-history__export-formats">
          <el-button size="small" :type="exportFormat === 'json' ? 'primary' : ''" @click="setExportFormat('json')">
            {{ t('taskHistory.exportJson') }}
          </el-button>
          <el-button size="small" :type="exportFormat === 'txt' ? 'primary' : ''" @click="setExportFormat('txt')">
            {{ t('taskHistory.exportTxt') }}
          </el-button>
        </div>
        <pre class="task-history__export-content">{{ exportContent }}</pre>
      </div>
      <template #footer>
        <el-button @click="copyExport">{{ t('taskHistory.copy') }}</el-button>
        <el-button @click="closeExport">{{ t('common.close') }}</el-button>
      </template>
    </el-dialog>
  </section>
</template>

<script setup lang="ts">
/**
 * TaskHistoryPanel — 任务执行历史面板 (inc-175)
 *
 * task:log:* 域渲染端入口:get/query/delete/export/stats/retry 六通道转活(inc-175);
 * inc-181 增 cancel——运行中记录呈「取消」(真实中止 + 残留运行态如实标记,见 useTaskLogs 头注),
 * deleteBatch 仍延后(无多选 UI)。执行记录由 ScheduleTask 写入,
 * 本面板为全局记录浏览:统计 + 状态/关键字过滤 + 列表 + 详情(步骤/权限检查)+ 导出预览。
 * task 命名空间缺失时呈「不支持」态(不臆造数据);重试/删除/取消均确认门先行。
 *
 * 【inc-438】UI 收敛(已批准效果图 inc-437):
 *   · 自定义网格表替换 el-table(列:展开箭头/时间/任务+指令/模式/状态/耗时/错误/操作);
 *   · 任务列把 schedule_<taskId>_<ts> 日志 id 经 schedule.list 映射为任务名,映射不到直呈指令;
 *   · 行首展开箭头 + 步骤提示行(步骤进度小方块 + 失败定位),「查看步骤详情」共用详情对话框;
 *   · 行内操作收敛为 详情 + 重试/取消,导出与删除移入详情对话框 footer;
 *   · 任务过滤改自定义下拉,赤陶点标记有新失败的任务(未读判定见 useUnreadFailures)。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { ArrowDown, ArrowRight, Refresh } from '@element-plus/icons-vue';
import TaskHistorySteps from './TaskHistorySteps.vue';
import { useTaskLogs, type TaskLogEntryMirror } from '@/composables/useTaskLogs';
import { useUnreadFailures } from '@/composables/useUnreadFailures';
import { useScheduleNotificationsStore } from '@/stores/scheduleNotifications';
import { formatDateTime } from '@/utils/localeFormat';

const { t } = useI18n();
const scheduleNotifications = useScheduleNotificationsStore();
const {
  logs, stats, filterStatus, keyword, loading, supported,
  detail, detailVisible, actionPending,
  exportVisible, exportFormat, exportContent,
  refresh, loadLogs, openDetail, closeDetail,
  handleRetry, handleDelete, handleCancel, openExport, setExportFormat, closeExport, copyExport,
} = useTaskLogs({ t });

/** 【inc-429】面板锚点:下钻消费后 scrollIntoView 定位(jsdom 无此方法,守卫防误触)。 */
const panelRef = ref<HTMLElement | null>(null);
/** 【inc-429】任务过滤('' = 全部):客户端按日志 id 前缀过滤,不动后端查询契约,旧数据兼容。 */
const filterTaskId = ref('');
/** 【inc-429】任务下拉选项(schedule.list;命名空间缺失/失败静默,不臆造)。 */
const scheduleTaskOptions = ref<Array<{ id: string; name: string }>>([]);

/** 【inc-438】任务过滤自定义下拉:开合状态 + 外部点击关闭的锚点。 */
const taskMenuOpen = ref(false);
const taskFilterRef = ref<HTMLElement | null>(null);

/** 【inc-438】未读新失败:localStorage 已读标记判定各任务「有新失败」(触发器点 + 选项点)。 */
const { unreadTaskIds, hasAnyUnread, markTaskRead } = useUnreadFailures({
  logs,
  taskOptions: scheduleTaskOptions,
});

const filteredLogs = computed(() => {
  if (!filterTaskId.value) return logs.value;
  const prefix = `schedule_${filterTaskId.value}_`;
  return logs.value.filter((entry) => typeof entry.id === 'string' && entry.id.startsWith(prefix));
});

/** 【inc-438】触发器文案:选中任务名;'' 呈「全部任务」。映射不到时直呈 id(下钻可能携带选项外任务)。 */
const selectedTaskLabel = computed(() => {
  if (!filterTaskId.value) return t('taskHistory.taskAll');
  const option = scheduleTaskOptions.value.find((item) => item.id === filterTaskId.value);
  return option?.name ?? filterTaskId.value;
});

/** 【inc-438】选择任务:客户端前缀过滤;选中具体任务即把该任务失败标为已读(写 localStorage)。 */
function selectTaskFilter(taskId: string): void {
  filterTaskId.value = taskId;
  if (taskId) markTaskRead(taskId);
  taskMenuOpen.value = false;
}

/** 【inc-438】点击下拉外部收起菜单(触发器/选项在锚点内,不受影响)。 */
function onDocumentClick(event: MouseEvent): void {
  const wrap = taskFilterRef.value;
  if (!wrap) return;
  if (event.target instanceof Node && wrap.contains(event.target)) return;
  taskMenuOpen.value = false;
}

async function loadScheduleTaskOptions(): Promise<void> {
  try {
    const result = await (window as any).electronAPI?.schedule?.list?.();
    if (result?.success && Array.isArray(result.data)) {
      scheduleTaskOptions.value = result.data
        .map((task: any) => ({
          id: String(task?.id ?? ''),
          name: String(task?.name ?? task?.id ?? ''),
        }))
        .filter((option: { id: string }) => option.id);
    }
  } catch {
    // 调度命名空间缺失或拉取失败:任务过滤不呈现,状态/关键字过滤不受影响。
  }
}

/** 消费下钻标记(读后清除,只定位一次):按请求置任务/状态过滤;返回是否消费到请求。 */
function consumeDrillRequest(): boolean {
  const request = scheduleNotifications.consumeDrill();
  if (!request) return false;
  if (typeof request.taskId === 'string' && request.taskId) filterTaskId.value = request.taskId;
  if (typeof request.status === 'string' && request.status) filterStatus.value = request.status;
  return true;
}

function scrollToPanel(): void {
  nextTick(() => {
    const el = panelRef.value;
    if (el && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  });
}

onMounted(() => {
  // 【inc-438】任务下拉外部点击收起(菜单为自绘绝对定位,非 el-select 弹层)。
  document.addEventListener('click', onDocumentClick);
  // 挂载先消费未处理的下钻标记(如浮面「查看详情」路由跳来),再按新过滤刷新。
  const appliedOnMount = consumeDrillRequest();
  void refresh();
  void loadScheduleTaskOptions();
  if (appliedOnMount) scrollToPanel();
  // 面板在位时横幅/行内「历史」下钻:置过滤并重查(status 为后端查询参数),随后定位。
  watch(
    () => scheduleNotifications.drillRequest,
    (request) => {
      if (!request) return;
      consumeDrillRequest();
      void loadLogs();
      scrollToPanel();
    }
  );
});

onBeforeUnmount(() => {
  document.removeEventListener('click', onDocumentClick);
});

// 状态 → 标签类型/文案键(未知状态值原样呈现,防御不臆造)
const statusTagMap: Record<string, string> = {
  pending: 'info', running: 'warning', success: 'success', failed: 'danger', cancelled: 'info',
};
const statusKeyMap: Record<string, string> = {
  pending: 'schedule.statusPending', running: 'schedule.statusRunning',
  success: 'schedule.statusSuccess', failed: 'schedule.statusFailed',
  cancelled: 'taskHistory.statusCancelled',
};

function statusTagType(status: string): string {
  return statusTagMap[status] || 'info';
}
function statusLabel(status: string): string {
  const key = statusKeyMap[status];
  return key ? t(key) : status;
}
function modeLabel(mode: string): string {
  if (mode === 'safe') return t('executionMode.safe');
  if (mode === 'craft') return t('executionMode.craft');
  return mode;
}
// 重试仅对 failed/cancelled 呈入口:running 已在执行、pending 未开始、success 已达成,
// 重试语义只对失败/被取消成立(后端 retry 不校验状态,UI 侧收敛呈现已知合理范围)。
function canRetry(entry: TaskLogEntryMirror): boolean {
  return entry.status === 'failed' || entry.status === 'cancelled';
}
// 取消仅对 running 呈入口:pending 未开始无从中止,终态记录无需取消;
// 残留 running 而执行器无账的清理语义在 composable 内复合 task:log:cancel 承载。
function canCancel(entry: TaskLogEntryMirror): boolean {
  return entry.status === 'running';
}
function isPending(action: string, id: string): boolean {
  return actionPending.value[`${action}_${id}`] === true;
}
function formatTime(ts?: number): string {
  if (!ts) return '-';
  return formatDateTime(ts);
}
/** 【inc-438】网格行时间列紧凑格式(MM-DD HH:mm,适配 112px 列宽);详情对话框仍用完整 formatTime。 */
function formatTimeCompact(ts?: number): string {
  if (!ts) return '-';
  const date = new Date(ts);
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
function formatDuration(ms?: number): string {
  if (ms === undefined || ms === null || Number.isNaN(ms)) return '-';
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60000) return `${(ms / 1000).toFixed(1)}s`;
  const m = Math.floor(ms / 60000);
  const s = Math.round((ms % 60000) / 1000);
  return s > 0 ? `${m}m ${s}s` : `${m}m`;
}

/** 【inc-438】行展开态(步骤提示行):仅有 steps 的行可展开,无 steps 不呈箭头。 */
const expandedIds = ref<string[]>([]);
function hasSteps(entry: TaskLogEntryMirror): boolean {
  return Array.isArray(entry.steps) && entry.steps.length > 0;
}
function isExpanded(entry: TaskLogEntryMirror): boolean {
  return expandedIds.value.includes(entry.id);
}
function toggleExpand(entry: TaskLogEntryMirror): void {
  if (!hasSteps(entry)) return;
  expandedIds.value = expandedIds.value.includes(entry.id)
    ? expandedIds.value.filter((id) => id !== entry.id)
    : [...expandedIds.value, entry.id];
}

/** 【inc-438】任务列映射:schedule_<taskId>_<ts> → 任务名;映射不到(手动/旧日志)返回 null,标题直呈指令。 */
function taskNameFor(entry: TaskLogEntryMirror): string | null {
  if (typeof entry.id !== 'string') return null;
  for (const option of scheduleTaskOptions.value) {
    if (entry.id.startsWith(`schedule_${option.id}_`)) return option.name;
  }
  return null;
}
function taskTitle(entry: TaskLogEntryMirror): string {
  return taskNameFor(entry) ?? entry.instruction;
}
function taskSubtitle(entry: TaskLogEntryMirror): string {
  return taskNameFor(entry) ? entry.instruction : '';
}

/** 【inc-438】步骤小方块状态映射:success 绿 / failed 红 / 其余灰(效果图 step-track)。 */
function stepBlockClass(status: string): string {
  if (status === 'success') return 'task-history__step-block--ok';
  if (status === 'failed') return 'task-history__step-block--bad';
  return '';
}

/** 【inc-438】失败摘要截断:提示行为单行文本,长错误省略(完整错误在详情对话框仍可见)。 */
const DRILL_ERROR_LIMIT = 60;
function summarizeError(error: string): string {
  return error.length > DRILL_ERROR_LIMIT ? `${error.slice(0, DRILL_ERROR_LIMIT)}…` : error;
}

/** 【inc-438】步骤提示行文案:全成功 → 「全部成功」;有失败步 → 「步骤 i operation error,步骤 j/N 未执行」
 *  (i = 第一个 failed 步 order;j/N = 其后首个未执行步 order/总步数);既无失败也非全成功(如 running)
 *  → 空串,只呈步骤数,不臆造结论。 */
function drillSummary(entry: TaskLogEntryMirror): string {
  const steps = entry.steps ?? [];
  if (!steps.length) return '';
  const failedIndex = steps.findIndex((step) => step.status === 'failed');
  if (failedIndex === -1) {
    return steps.every((step) => step.status === 'success') ? t('taskHistory.stepsAllDone') : '';
  }
  const failedStep = steps[failedIndex];
  const remaining = steps.slice(failedIndex + 1).filter((step) => step.status === 'pending');
  const parts = [
    failedStep.error
      ? t('taskHistory.drillFailedError', {
          index: failedStep.order,
          operation: failedStep.operation,
          error: summarizeError(failedStep.error),
        })
      : t('taskHistory.drillFailed', { index: failedStep.order, operation: failedStep.operation }),
  ];
  if (remaining.length > 0) {
    parts.push(t('taskHistory.drillRest', { next: remaining[0].order, total: steps.length }));
  }
  return parts.join('');
}

/** 【inc-438】详情对话框内删除:确认门 + deleteLog 复用 composable;刷新后列表确无该记录才关对话框,
 *  删除失败保留现场(用户可重试或改由列表操作)。 */
async function handleDeleteFromDetail(): Promise<void> {
  const entry = detail.value;
  if (!entry) return;
  await handleDelete(entry);
  if (!logs.value.some((item) => item.id === entry.id)) closeDetail();
}
</script>

<style lang="scss" scoped>

.task-history {
  margin-top: var(--content-padding);
}

.task-history__header {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-bottom: 10px;
}

.task-history__title {
  font-size: var(--font-size-title-3);
  font-weight: var(--font-weight-semibold);
  color: var(--el-text-color-primary);
  margin: 0;
}

.task-history__stats {
  display: flex;
  gap: 10px;
  flex: 1;
  flex-wrap: wrap;
}

.task-history__stat {
  font-size: var(--font-size-caption-1);
  color: var(--el-text-color-secondary);
}

.task-history__stat--success {
  color: var(--el-color-success);
}

.task-history__stat--failed {
  color: var(--el-color-danger);
}

.task-history__stat--cancelled {
  color: var(--el-text-color-secondary);
}

.task-history__refresh {
  flex-shrink: 0;
}

.task-history__unsupported {
  color: var(--el-text-color-secondary);
  font-size: var(--font-size-caption-1);
}

.task-history__filters {
  display: flex;
  gap: 8px;
  align-items: center;
  margin-bottom: 10px;
}

.task-history__status-filter {
  width: 140px;
}

.task-history__keyword {
  width: 220px;
}

/* ========== 【inc-438】任务过滤自定义下拉(触发器 + 绝对定位菜单,对照效果图 .tf-wrap/.sel) ========== */

.task-history__tf {
  position: relative;
  display: inline-flex;
}

.task-history__tf-trigger {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  max-width: 200px;
  padding: 5px 10px;
  border: 1px solid var(--border-base);
  border-radius: var(--radius-sm);
  background: var(--bg-elevated);
  color: var(--fg-primary);
  font-family: inherit;
  font-size: var(--font-size-caption-1);
  cursor: pointer;
  transition:
    background var(--duration-fast) var(--ease-standard),
    border-color var(--duration-fast) var(--ease-standard);
}

.task-history__tf-trigger:hover {
  background: var(--bg-hover);
}

/* 任一任务未读:触发器赤陶描边 + 柔光晕(效果图 .sel.new) */
.task-history__tf-trigger--new {
  border-color: var(--accent-subtle);
  box-shadow: 0 0 0 3px var(--accent-soft);
}

/* 6px 赤陶点:触发器左侧(任一未读)/ 选项右侧(该任务未读)/ 图例行 */
.task-history__tf-dot {
  flex: 0 0 6px;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--accent-base);
}

.task-history__tf-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.task-history__tf-caret {
  font-size: 10px; /* 下拉 caret 字形光学尺寸 (inc-447 先例) */
  color: var(--fg-tertiary);
}

/* inc-447H 核查: 菜单包含块为 .task-history__tf (relative), 其上祖先 (.task-history__filters /
   .task-history / .schedule-content / .main-content) 均为静态节点, overflow 不裁切 abspos 元素,
   菜单可正常下拉覆盖后续内容; 无需 teleport。叠放由 --z-dropdown token 保证。 */
.task-history__tf-menu {
  position: absolute;
  top: calc(100% + 4px);
  left: 0;
  z-index: var(--z-dropdown);
  min-width: 236px;
  padding: 4px;
  border: 1px solid var(--border-base);
  border-radius: var(--radius-md);
  background: var(--bg-elevated);
  box-shadow: var(--shadow-lg);
}

.task-history__tf-opt {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 7px 10px;
  border: 0;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--fg-primary);
  font-family: inherit;
  font-size: var(--font-size-caption-1);
  text-align: left;
  cursor: pointer;
}

.task-history__tf-opt:hover {
  background: var(--bg-hover);
}

.task-history__tf-opt--on {
  background: var(--accent-soft);
  color: var(--accent-base);
  font-weight: var(--font-weight-semibold);
}

.task-history__tf-opt-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.task-history__tf-foot {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 4px;
  padding: 6px 10px 4px;
  border-top: 1px solid var(--border-subtle);
  color: var(--fg-tertiary);
  font-size: var(--font-size-caption-2);
}

/* ========== 【inc-438】自定义网格表(替换 el-table,对照效果图 .hist-row) ========== */

.task-history__grid {
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  background: var(--bg-elevated);
  overflow-x: auto;
}

/* 列:展开箭头 26 / 时间 112 / 任务+指令 minmax(140,1fr) / 模式 58 / 状态 76 / 耗时 56 /
   错误 minmax(110,1.1fr) / 操作 108 右对齐。min-width 保证窄容器下横向滚动而非压列。 */
.task-history__row {
  display: grid;
  grid-template-columns: 26px 112px minmax(140px, 1fr) 58px 76px 56px minmax(110px, 1.1fr) 108px;
  gap: 10px;
  align-items: center;
  min-width: 788px;
  padding: 9px 16px;
  border-bottom: 1px solid var(--border-subtle);
  font-size: var(--font-size-caption-1);
  color: var(--fg-primary);
}

.task-history__row:last-child {
  border-bottom: 0;
}

.task-history__row:not(.task-history__row--head):hover {
  background: var(--bg-hover);
}

/* 表头行:灰底小字加粗 */
.task-history__row--head {
  background: var(--bg-secondary);
  color: var(--fg-tertiary);
  font-size: var(--font-size-caption-2);
  font-weight: var(--font-weight-bold);
}

.task-history__head-actions {
  text-align: right;
}

/* 可展开行:pointer;展开态浅底 + 赤陶旋转箭头 */
.task-history__row--expandable {
  cursor: pointer;
}

.task-history__row--on {
  background: var(--bg-hover);
}

.task-history__cell-expand {
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--fg-quaternary);
}

.task-history__chevron {
  transition:
    transform var(--duration-fast) var(--ease-standard),
    color var(--duration-fast) var(--ease-standard);
}

.task-history__row--on .task-history__chevron {
  color: var(--accent-base);
  transform: rotate(90deg);
}

.task-history__task {
  min-width: 0;
}

.task-history__task-name {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--font-size-callout);
  font-weight: var(--font-weight-semibold);
}

.task-history__task-sub {
  display: block;
  margin-top: 2px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--fg-tertiary);
  font-size: var(--font-size-caption-2);
}

.task-history__error-cell {
  min-width: 0;
}

.task-history__error {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--el-color-danger);
}

.task-history__actions {
  display: flex;
  gap: 2px;
  justify-content: flex-end;
}

/* ========== 【inc-438】步骤提示行(下钻,对照效果图 .hist-drill) ========== */

.task-history__drill {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
  min-width: 788px;
  padding: 9px 16px 9px 44px;
  border-bottom: 1px solid var(--border-subtle);
  background: var(--bg-secondary);
  font-size: var(--font-size-caption-1);
}

.task-history__step-track {
  display: inline-flex;
  gap: 3px;
  flex: 0 0 auto;
}

.task-history__step-block {
  width: 10px;
  height: 10px;
  border-radius: 2px;
  background: var(--bg-tertiary);
}

.task-history__step-block--ok {
  background: var(--success);
}

.task-history__step-block--bad {
  background: var(--danger);
}

.task-history__drill-text {
  min-width: 0;
  color: var(--fg-secondary);
}

.task-history__drill-text b {
  color: var(--fg-primary);
  font-weight: var(--font-weight-semibold);
}

.task-history__drill-go {
  margin-left: auto;
  font-weight: var(--font-weight-semibold);
}

.task-history__empty {
  padding: 16px;
  text-align: center;
}

.task-history__muted {
  color: var(--el-text-color-secondary);
}

.task-history__detail-meta {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-bottom: 14px;
  font-size: var(--font-size-callout);
}

.task-history__detail-label {
  color: var(--el-text-color-secondary);
  margin-right: 4px;
}

.task-history__steps-title {
  font-size: var(--font-size-callout);
  font-weight: var(--font-weight-semibold);
  margin: 0 0 8px;
}

.task-history__export-formats {
  display: flex;
  gap: 8px;
  margin-bottom: 10px;
}

.task-history__export-content {
  margin: 0;
  padding: 10px;
  background: var(--el-fill-color-light);
  border-radius: var(--radius-sm);
  font-size: var(--font-size-caption-1);
  line-height: 1.5;
  max-height: 360px;
  overflow: auto;
  white-space: pre-wrap;
  word-break: break-all;
}
</style>
