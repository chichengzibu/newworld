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
        <!-- 【inc-429】任务过滤(下钻第一层落点):调度日志 id 形如 schedule_<taskId>_<ts>,
             客户端按前缀过滤,不改后端 query 契约;任务命名空间缺失时静默不呈。 -->
        <el-select
          v-if="scheduleTaskOptions.length > 0 || filterTaskId"
          v-model="filterTaskId"
          size="small"
          class="task-history__task-filter"
          data-testid="task-history-task-filter"
        >
          <el-option :label="t('taskHistory.taskAll')" value="" />
          <el-option v-for="option in scheduleTaskOptions" :key="option.id" :label="option.name" :value="option.id" />
        </el-select>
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

        <el-table :data="filteredLogs" stripe size="small" class="task-history__table">
          <!-- 【inc-429】第二层下钻:行内展开步骤列表(与详情对话框共用组件,含权限检查/skipped) -->
          <el-table-column type="expand">
            <template #default="scope">
              <div v-if="scope?.row" class="task-history__expand">
                <TaskHistorySteps :steps="scope.row.steps ?? []" />
              </div>
            </template>
          </el-table-column>
        <el-table-column :label="t('taskHistory.colTime')" width="170">
          <template #default="scope">
            <span v-if="scope?.row">{{ formatTime(scope.row.createdAt) }}</span>
          </template>
        </el-table-column>
        <el-table-column :label="t('taskHistory.colInstruction')" prop="instruction" min-width="200" show-overflow-tooltip />
        <el-table-column :label="t('taskHistory.colMode')" width="90">
          <template #default="scope">
            <el-tag v-if="scope?.row" size="small" type="info">{{ modeLabel(scope.row.mode) }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column :label="t('common.status')" width="100">
          <template #default="scope">
            <el-tag v-if="scope?.row" size="small" :type="statusTagType(scope.row.status)">{{ statusLabel(scope.row.status) }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column :label="t('taskHistory.colDuration')" width="90">
          <template #default="scope">
            <span v-if="scope?.row">{{ formatDuration(scope.row.duration) }}</span>
          </template>
        </el-table-column>
        <el-table-column :label="t('taskHistory.colError')" min-width="160" show-overflow-tooltip>
          <template #default="scope">
            <span v-if="scope?.row?.error" class="task-history__error">{{ scope.row.error }}</span>
            <span v-else class="task-history__muted">-</span>
          </template>
        </el-table-column>
        <el-table-column :label="t('common.actions')" width="220" fixed="right">
          <template #default="scope">
            <template v-if="scope?.row">
              <el-button size="small" text @click="openDetail(scope.row)">{{ t('taskHistory.detail') }}</el-button>
              <el-button
                v-if="canCancel(scope.row)"
                size="small"
                text
                type="warning"
                :loading="isPending('cancel', scope.row.id)"
                @click="handleCancel(scope.row)"
              >
                {{ t('taskHistory.cancel') }}
              </el-button>
              <el-button
                v-if="canRetry(scope.row)"
                size="small"
                text
                type="warning"
                :loading="isPending('retry', scope.row.id)"
                @click="handleRetry(scope.row)"
              >
                {{ t('taskHistory.retry') }}
              </el-button>
              <el-button size="small" text @click="openExport(scope.row)">{{ t('common.export') }}</el-button>
              <el-button size="small" text type="danger" :loading="isPending('delete', scope.row.id)" @click="handleDelete(scope.row)">
                {{ t('common.delete') }}
              </el-button>
            </template>
          </template>
        </el-table-column>
        <template #empty>
          <span class="task-history__muted">{{ t('taskHistory.emptyText') }}</span>
        </template>
      </el-table>
    </template>

    <!-- 详情对话框:记录元信息 + 执行步骤(含权限检查) -->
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
 */
import { computed, nextTick, onMounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { Refresh } from '@element-plus/icons-vue';
import TaskHistorySteps from './TaskHistorySteps.vue';
import { useTaskLogs, type TaskLogEntryMirror } from '@/composables/useTaskLogs';
import { useScheduleNotificationsStore } from '@/stores/scheduleNotifications';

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

const filteredLogs = computed(() => {
  if (!filterTaskId.value) return logs.value;
  const prefix = `schedule_${filterTaskId.value}_`;
  return logs.value.filter((entry) => typeof entry.id === 'string' && entry.id.startsWith(prefix));
});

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
  return new Date(ts).toLocaleString();
}
function formatDuration(ms?: number): string {
  if (ms === undefined || ms === null || Number.isNaN(ms)) return '-';
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60000) return `${(ms / 1000).toFixed(1)}s`;
  const m = Math.floor(ms / 60000);
  const s = Math.round((ms % 60000) / 1000);
  return s > 0 ? `${m}m ${s}s` : `${m}m`;
}
</script>

<style lang="scss" scoped>
@use "@/styles/variables.scss" as *;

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

.task-history__task-filter {
  width: 160px;
}

.task-history__expand {
  padding: 4px 12px 8px;
}

.task-history__error {
  color: var(--el-color-danger);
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
  border-radius: 6px;
  font-size: var(--font-size-caption-1);
  line-height: 1.5;
  max-height: 360px;
  overflow: auto;
  white-space: pre-wrap;
  word-break: break-all;
}
</style>
