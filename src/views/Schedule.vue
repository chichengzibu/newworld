<template>
  <div class="schedule-page">
    <div class="page-header">
      <div class="header-left">
        <h1 class="page-title">{{ t('schedule.title') }}</h1>
      </div>
      <div class="header-right">
        <el-button type="primary" @click="openCreateDialog">
          <el-icon><Plus /></el-icon>
          {{ t('schedule.createTask') }}
        </el-button>
      </div>
    </div>

    <div class="schedule-intro">
      <el-alert :title="t('schedule.intro')" type="info" :closable="false" show-icon />
    </div>

    <div class="schedule-content">
      <!-- 视觉打磨: 空态不再只重复页面标题, 给引导文案 + 直接可点的主操作 -->
      <EmptyState v-if="tasks.length === 0" :icon="Calendar" :title="t('schedule.emptyText')">
        <template #action>
          <el-button type="primary" @click="openCreateDialog">
            <el-icon><Plus /></el-icon>{{ t('schedule.createTask') }}
          </el-button>
        </template>
      </EmptyState>

      <el-table v-else :data="tasks" stripe>
        <el-table-column :label="t('common.name')" prop="name" min-width="160" />
        <el-table-column :label="t('schedule.instruction')" prop="instruction" min-width="240" show-overflow-tooltip />
        <el-table-column :label="t('schedule.scheduleType')" prop="scheduleType" width="120">
          <template #default="scope">
<template v-if="scope?.row">
            <el-tag size="small">{{ getScheduleTypeLabel(scope.row?.scheduleType) }}</el-tag>
            <el-tag v-if="scope.row?.timezone" size="small" type="info" class="timezone-tag">{{ scope.row.timezone }}</el-tag>
          </template>
</template>
        </el-table-column>
        <el-table-column :label="t('schedule.nextExecution')" width="180">
          <template #default="scope">
            <span v-if="scope?.row?.nextRunTime">{{ formatTimestamp(scope.row.nextRunTime) }}</span>
            <span v-else class="muted">-</span>
          </template>
        </el-table-column>
        <el-table-column :label="t('common.status')" prop="enabled" width="120">
          <template #default="scope">
<template v-if="scope?.row">
            <el-switch
              :model-value="scope.row?.enabled"
              @change="(val: boolean) => handleToggle(scope.row?.id, val)"
            />
          </template>
</template>
        </el-table-column>
        <el-table-column :label="t('common.createTime')" prop="createdAt" width="180" />
        <el-table-column :label="t('common.actions')" width="200" fixed="right">
          <template #default="scope">
<template v-if="scope?.row">
            <el-button size="small" @click="openEditDialog(scope.row)">{{ t('common.edit') }}</el-button>
            <el-button size="small" @click="viewHistory(scope.row)">{{ t('schedule.history') }}</el-button>
            <el-button size="small" type="danger" text @click="handleDelete(scope.row)">
              {{ t('common.delete') }}
            </el-button>
          </template>
</template>
        </el-table-column>
      </el-table>

      <!-- inc-175: 任务执行历史面板(task:log:* 域渲染端入口,cancel/deleteBatch 延后) -->
      <TaskHistoryPanel />
    </div>

    <!-- 创建/编辑对话框 -->
    <el-dialog
      v-model="dialogVisible"
      :title="isEditing ? t('schedule.editTask') : t('schedule.createTask')"
      width="600px"
      :close-on-click-modal="false"
    >
      <el-form ref="formRef" :model="form" :rules="rules" label-width="100px">
        <el-form-item :label="t('schedule.taskName')" prop="name">
          <el-input v-model="form.name" :placeholder="t('schedule.taskNamePlaceholder')" />
        </el-form-item>
        <el-form-item :label="t('schedule.taskDesc')">
          <el-input v-model="form.description" type="textarea" :rows="2" :placeholder="t('schedule.taskDescPlaceholder')" />
        </el-form-item>
        <el-form-item :label="t('schedule.instruction')" prop="instruction">
          <el-input v-model="form.instruction" type="textarea" :rows="3" :placeholder="t('schedule.instructionPlaceholder')" />
        </el-form-item>
        <el-form-item :label="t('schedule.scheduleType')">
          <el-select v-model="form.scheduleType" @change="handleTypeChange">
            <el-option :label="t('schedule.once')" value="once" />
            <el-option :label="t('schedule.daily')" value="daily" />
            <el-option :label="t('schedule.weekly')" value="weekly" />
            <el-option :label="t('schedule.monthly')" value="monthly" />
            <el-option :label="t('schedule.cron')" value="cron" />
          </el-select>
        </el-form-item>
        <el-form-item v-if="form.scheduleType === 'once'" :label="t('schedule.executionTime')" prop="scheduleValue">
          <el-date-picker
            v-model="form.scheduleValue"
            type="datetime"
            value-format="YYYY-MM-DDTHH:mm:ss"
            :placeholder="t('schedule.executionTimePlaceholder')"
          />
        </el-form-item>
        <el-form-item v-else-if="form.scheduleType === 'daily'" :label="t('schedule.executionTime')" prop="scheduleValue">
          <el-time-picker
            v-model="form.scheduleValue"
            format="HH:mm"
            value-format="HH:mm"
            :placeholder="t('schedule.executionTimePlaceholder')"
          />
        </el-form-item>
        <el-form-item v-else-if="form.scheduleType === 'weekly'" :label="t('schedule.executionTime')" prop="scheduleValue">
          <div class="schedule-fields">
            <el-select v-model="weeklyDay">
              <el-option
                v-for="(label, index) in weekdayOptions"
                :key="index"
                :label="label"
                :value="index"
              />
            </el-select>
            <el-time-picker v-model="timeOfDay" format="HH:mm" value-format="HH:mm" />
          </div>
        </el-form-item>
        <el-form-item v-else-if="form.scheduleType === 'monthly'" :label="t('schedule.executionTime')" prop="scheduleValue">
          <div class="schedule-fields">
            <el-input-number v-model="monthDay" :min="1" :max="31" :controls="false" />
            <el-time-picker v-model="timeOfDay" format="HH:mm" value-format="HH:mm" />
          </div>
        </el-form-item>
        <el-form-item v-else :label="t('schedule.cronExpr')" prop="scheduleValue">
          <el-input v-model="form.scheduleValue" placeholder="0 9 * * 1-5" />
        </el-form-item>
        <el-form-item v-if="form.scheduleType !== 'once'" :label="t('schedule.timezone')">
          <el-select v-model="form.timezone">
            <el-option :label="t('schedule.timezoneLocal')" value="" />
            <el-option v-for="zone in timezoneOptions" :key="zone" :label="zone" :value="zone" />
          </el-select>
        </el-form-item>
        <el-form-item :label="t('schedule.retryCount')">
          <el-input-number v-model="form.retryCount" :min="0" :max="10" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="dialogVisible = false">{{ t('common.cancel') }}</el-button>
        <el-button @click="handleImportFromMarket">
          {{ t('schedule.importFromMarket') }}
        </el-button>
        <el-button type="primary" :loading="submitting" @click="handleSubmit">
          {{ isEditing ? t('common.save') : t('common.create') }}
        </el-button>
      </template>
    </el-dialog>

    <!-- 历史记录对话框 -->
    <el-dialog v-model="historyVisible" :title="t('schedule.history')" width="700px">
      <el-table :data="history" stripe>
        <el-table-column :label="t('schedule.execTime')" prop="executedAt" width="180" />
        <el-table-column :label="t('common.status')" prop="status" width="100">
          <template #default="scope">
<template v-if="scope?.row">
            <el-tag :type="getStatusTagType(scope.row?.status)">{{ getStatusLabel(scope.row?.status) }}</el-tag>
          </template>
</template>
        </el-table-column>
        <el-table-column :label="t('schedule.duration')" prop="duration" width="100" />
        <el-table-column :label="t('common.description')" prop="errorMessage" show-overflow-tooltip />
      </el-table>
    </el-dialog>
  </div>
</template>

<script setup lang="ts">
import { ref, reactive, onMounted, computed } from 'vue';
import { ElMessage } from "element-plus/es/components/message/index"
import { ElMessageBox } from "element-plus/es/components/message-box/index";
import { useI18n } from 'vue-i18n';
import { Plus, Calendar } from '@element-plus/icons-vue';
import TaskHistoryPanel from '@/components/schedule/TaskHistoryPanel.vue';
import EmptyState from '@/components/common/EmptyState.vue';

const { t } = useI18n();

interface ScheduleTask {
  id: string;
  name: string;
  description: string;
  instruction: string;
  scheduleType: 'once' | 'daily' | 'weekly' | 'monthly' | 'cron';
  scheduleValue: string;
  /** 【inc-91】IANA 时区；空串 = 系统本地。仅 daily/weekly/monthly/cron 生效。 */
  timezone?: string;
  retryCount: number;
  enabled: boolean;
  createdAt: string;
  nextRunTime?: number;
  lastRunTime?: number;
  lastStatus?: string;
}

const tasks = ref<ScheduleTask[]>([]);
const history = ref<any[]>([]);
const dialogVisible = ref(false);
const historyVisible = ref(false);
const submitting = ref(false);
const isEditing = ref(false);
const formRef = ref();
const weeklyDay = ref(1);
const monthDay = ref(1);
const timeOfDay = ref('09:00');
const weekdayOptions = computed(() => [
  t('schedule.weekdaySun'),
  t('schedule.weekdayMon'),
  t('schedule.weekdayTue'),
  t('schedule.weekdayWed'),
  t('schedule.weekdayThu'),
  t('schedule.weekdayFri'),
  t('schedule.weekdaySat'),
]);

// 【inc-91】常用 IANA 时区清单（覆盖各 DST 制度；服务端会校验 IANA 有效性，非法值失败关闭）。
const timezoneOptions = [
  'UTC',
  'Asia/Shanghai',
  'Asia/Tokyo',
  'Asia/Seoul',
  'Asia/Singapore',
  'Asia/Kolkata',
  'Asia/Dubai',
  'Europe/London',
  'Europe/Paris',
  'Europe/Berlin',
  'Europe/Moscow',
  'America/New_York',
  'America/Chicago',
  'America/Denver',
  'America/Los_Angeles',
  'America/Sao_Paulo',
  'Australia/Sydney',
  'Australia/Perth',
  'Pacific/Auckland',
];

const form = reactive<ScheduleTask>({
  id: '',
  name: '',
  description: '',
  instruction: '',
  scheduleType: 'daily',
  scheduleValue: '09:00',
  timezone: '',
  retryCount: 0,
  enabled: true,
  createdAt: ''
});

const rules = computed(() => ({
  name: [{ required: true, message: t('schedule.taskNamePlaceholder'), trigger: 'blur' }],
  instruction: [{ required: true, message: t('schedule.pleaseFillNameAndInstruction'), trigger: 'blur' }],
}));

const statusTagType: Record<string, string> = {
  success: 'success',
  failed: 'danger',
  running: 'warning',
  pending: 'info',
  cancelled: 'info'
};

const statusKey: Record<string, string> = {
  success: 'schedule.statusSuccess',
  failed: 'schedule.statusFailed',
  running: 'schedule.statusRunning',
  pending: 'schedule.statusPending',
  cancelled: 'taskHistory.statusCancelled'
};

function getScheduleTypeLabel(type: string): string {
  const map: Record<string, string> = {
    once: t('schedule.once'),
    daily: t('schedule.daily'),
    weekly: t('schedule.weekly'),
    monthly: t('schedule.monthly'),
    cron: t('schedule.cron')
  };
  return map[type] || type;
}

function getStatusLabel(status: string): string {
  return t(statusKey[status] || 'common.loading');
}

function getStatusTagType(status: string): string {
  return statusTagType[status] || 'info';
}

function formatTimestamp(timestamp?: number): string {
  if (!timestamp) return '-';
  return new Date(timestamp).toLocaleString();
}

function handleTypeChange(type: ScheduleTask['scheduleType']): void {
  if (type === 'once') form.scheduleValue = '';
  if (type === 'daily') form.scheduleValue = timeOfDay.value || '09:00';
  if (type === 'cron') form.scheduleValue = '0 9 * * *';
}

function scheduleValueForSubmit(): string {
  if (form.scheduleType === 'weekly') return `${weeklyDay.value},${timeOfDay.value}`;
  if (form.scheduleType === 'monthly') return `${monthDay.value},${timeOfDay.value}`;
  return form.scheduleValue;
}

async function loadTasks(): Promise<void> {
  try {
    const result = await (window as any).electronAPI?.schedule?.list?.();
    if (result?.success && Array.isArray(result.data)) {
      tasks.value = result.data;
    }
  } catch (e) {
    console.error('加载定时任务失败:', e);
  }
}

function openCreateDialog(): void {
  isEditing.value = false;
  Object.assign(form, {
    id: '',
    name: '',
    description: '',
    instruction: '',
    scheduleType: 'daily',
    scheduleValue: '09:00',
    timezone: '',
    retryCount: 0,
    enabled: true,
    createdAt: ''
  });
  dialogVisible.value = true;
}

function openEditDialog(task: ScheduleTask): void {
  isEditing.value = true;
  Object.assign(form, { ...task });
  form.timezone = task.timezone ?? '';
  const [first, second] = String(task.scheduleValue ?? '').split(',');
  if (task.scheduleType === 'weekly') {
    weeklyDay.value = Number(first) || 0;
    timeOfDay.value = second || '09:00';
  } else if (task.scheduleType === 'monthly') {
    monthDay.value = Number(first) || 1;
    timeOfDay.value = second || '09:00';
  } else if (task.scheduleType === 'daily') {
    timeOfDay.value = task.scheduleValue || '09:00';
  }
  dialogVisible.value = true;
}

async function handleSubmit(): Promise<void> {
  if (!formRef.value) return;
  await formRef.value.validate(async (valid: boolean) => {
    if (!valid) return;
    const scheduleValue = scheduleValueForSubmit()
    if (!scheduleValue || (form.scheduleType === 'weekly' && !timeOfDay.value)) {
      ElMessage.error(t('schedule.executionTimePlaceholder'))
      return
    }
    submitting.value = true;
    try {
      const api = (window as any).electronAPI?.schedule;
      // once 为绝对时间：时区字段不提交（后端对 once 同样忽略）。
      const payload = { ...form, scheduleValue, timezone: form.scheduleType === 'once' ? '' : form.timezone };
      let result;
      if (isEditing.value) {
        result = await api?.update?.(payload);
        if (result?.success) {
          ElMessage.success(t('schedule.taskUpdated'));
        }
      } else {
        result = await api?.add?.(payload);
        if (result?.success) {
          ElMessage.success(t('schedule.taskCreated'));
        }
      }
      if (result?.success) {
        dialogVisible.value = false;
        loadTasks();
      } else {
        ElMessage.error(result?.error || t('schedule.saveFailed'));
      }
    } finally {
      submitting.value = false;
    }
  });
}

async function handleDelete(task: ScheduleTask): Promise<void> {
  try {
    await ElMessageBox.confirm(
      t('schedule.deleteConfirm', { name: task.name }),
      t('dialog.deleteConfirm'),
      {
        confirmButtonText: t('dialog.deleteButton'),
        cancelButtonText: t('dialog.cancelButton'),
        type: t('dialog.warningType') as 'warning'
      }
    );
    const result = await (window as any).electronAPI?.schedule?.remove?.(task.id);
    if (result?.success) {
      ElMessage.success(t('schedule.taskDeleted'));
      loadTasks();
    }
  } catch {}
}

async function handleToggle(id: string, enabled: boolean): Promise<void> {
  const result = await (window as any).electronAPI?.schedule?.setEnabled?.({ id, enabled });
  if (result?.success) {
    ElMessage.success(enabled ? t('schedule.taskEnabled') : t('schedule.taskDisabled'));
    loadTasks();
  }
}

async function viewHistory(task: ScheduleTask): Promise<void> {
  const result = await (window as any).electronAPI?.schedule?.history?.(task.id);
  if (result?.success && Array.isArray(result.data)) {
    history.value = result.data;
    historyVisible.value = true;
  }
}

function handleImportFromMarket(): void {
  ElMessage.info(t('schedule.importDeveloping'));
}

onMounted(loadTasks);
</script>

<style lang="scss" scoped>
@use "@/styles/variables.scss" as *;

.schedule-page {
  height: 100%;
  display: flex;
  flex-direction: column;
}

.schedule-fields {
  display: flex;
  gap: 10px;
  width: 100%;
}

.schedule-fields :deep(.el-input-number) {
  width: 110px;
}

.muted {
  color: var(--el-text-color-secondary);
}

.timezone-tag {
  margin-left: 4px;
}

.page-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: var(--content-padding);
  flex-shrink: 0;
}

.page-title {
  font-size: var(--font-size-title-1);
  font-weight: var(--font-weight-semibold);
  color: var(--text-color);
  margin: 0;
}

.schedule-intro {
  margin-bottom: var(--content-padding);
}

.schedule-content {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
}
</style>
