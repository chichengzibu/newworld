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

    <!-- inc-435: intro 改标题下灰字一行(效果图 panel-desc 语言), 退役 el-alert 彩条 -->
    <div class="schedule-intro">
      <p class="schedule-intro__text">{{ t('schedule.intro') }}</p>
    </div>

    <!-- 【inc-429】近 24h 失败横幅:与 rail 角标同源(scheduleNotifications.failCount24h,
         主进程专用持久失败日志派生,独立于推送开关 —— 推送关时横幅仍可见);
         「查看失败详情」就地驱动历史面板过滤到失败运行并滚动定位。 -->
    <div v-if="failCount24h > 0" class="schedule-fail-banner" role="status" data-testid="schedule-fail-banner">
      <el-icon class="schedule-fail-banner__icon"><WarningFilled /></el-icon>
      <span class="schedule-fail-banner__text">{{ t('schedule.notify.failBanner', { count: failCount24h }) }}</span>
      <button class="schedule-fail-banner__link" type="button" @click="viewFailures">
        {{ t('schedule.notify.viewFailures') }}
        <el-icon :size="12"><ArrowRight /></el-icon>
      </button>
    </div>

    <div class="schedule-content">
      <!-- 视觉打磨: 空态不再只重复页面标题, 给引导文案 + 直接可点的主操作 -->
      <EmptyState v-if="tasks.length === 0" glyph="calendar" :title="t('schedule.emptyText')">
        <template #action>
          <el-button type="primary" @click="openCreateDialog">
            <el-icon><Plus /></el-icon>{{ t('schedule.createTask') }}
          </el-button>
        </template>
      </EmptyState>

      <!-- inc-436: 任务表质感对标效果图(行首状态圆点 + 名称 + 子行指令 + 图标按钮 + 过期整行置灰) -->
      <el-table v-else :data="tasks" stripe :row-class-name="taskRowClass">
        <el-table-column :label="t('common.name')" min-width="240">
          <template #default="scope">
            <div v-if="scope?.row" class="task-cell">
              <div class="task-cell__name">
                <span class="task-dot" :class="taskDotClass(scope.row)" aria-hidden="true" />
                <span class="task-cell__nm">{{ scope.row?.name }}</span>
                <span v-if="expiryView(scope.row).state === 'expired'" class="task-cell__tag task-cell__tag--mut">{{ t('schedule.notify.rowTagExpired') }}</span>
                <span v-else-if="scope.row?.lastStatus === 'failed'" class="task-cell__tag task-cell__tag--bad">{{ t('schedule.notify.rowTagFailed') }}</span>
              </div>
              <div class="task-cell__sub">{{ scope.row?.instruction }}</div>
            </div>
          </template>
        </el-table-column>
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
        <!-- 【inc-429】有效期列:永久 / 至 YYYY-MM-DD / 至 N 次 + 剩余比例条;
             剩余 ≤30% 橙色预警,已到期置灰。 -->
        <el-table-column :label="t('schedule.notify.expiryColumn')" width="150">
          <template #default="scope">
            <div v-if="scope?.row" class="expiry-cell">
              <span class="expiry-cell__label" :class="`expiry-cell__label--${expiryView(scope.row).state}`">
                {{ expiryView(scope.row).label }}
              </span>
              <div v-if="expiryView(scope.row).ratio !== null" class="expiry-cell__track">
                <div
                  class="expiry-cell__fill"
                  :class="`expiry-cell__fill--${expiryView(scope.row).state}`"
                  :style="{ width: `${expiryPercent(scope.row)}%` }"
                />
              </div>
            </div>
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
        <el-table-column :label="t('common.actions')" width="120" fixed="right">
          <template #default="scope">
            <div v-if="scope?.row" class="sched-acts" data-testid="schedule-row-actions">
              <button
                class="sched-act"
                type="button"
                :title="t('common.edit')"
                :aria-label="t('common.edit')"
                @click="openEditDialog(scope.row)"
              >
                <el-icon :size="14"><EditPen /></el-icon>
              </button>
              <button
                class="sched-act"
                type="button"
                :title="t('schedule.history')"
                :aria-label="t('schedule.history')"
                @click="drillHistory(scope.row)"
              >
                <el-icon :size="14"><RefreshLeft /></el-icon>
              </button>
              <button
                class="sched-act sched-act--danger"
                type="button"
                :title="t('common.delete')"
                :aria-label="t('common.delete')"
                @click="handleDelete(scope.row)"
              >
                <el-icon :size="14"><Delete /></el-icon>
              </button>
            </div>
</template>
        </el-table-column>
      </el-table>

      <!-- inc-436: 状态语义注记块(效果图 .note 语言) -->
      <div class="schedule-note">
        <span class="schedule-note__key">{{ t('schedule.notify.tableNoteKey') }}</span>
        <span class="schedule-note__text">{{ t('schedule.notify.tableNoteText') }}</span>
      </div>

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
          <!-- 【inc-438】效果图契约 radio-seg:五种调度类型一眼可见、一键切换(替换下拉) -->
          <div class="seg-ctrl" role="radiogroup" :aria-label="t('schedule.scheduleType')">
            <button
              v-for="opt in scheduleTypeOptions"
              :key="opt.value"
              type="button"
              class="seg-ctrl__btn"
              :class="{ 'is-on': form.scheduleType === opt.value }"
              :aria-pressed="form.scheduleType === opt.value"
              @click="setScheduleType(opt.value)"
            >
              {{ opt.label }}
            </button>
          </div>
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
        <!-- 【inc-429】有效期编辑:三档 radio(永久/按日期/按次数)+ 对应输入(效果图②) -->
        <el-form-item :label="t('schedule.notify.expiryColumn')">
          <div class="expiry-edit">
            <!-- 【inc-438】效果图契约:有效期三档改分段按钮组 -->
            <div class="seg-ctrl" role="radiogroup" :aria-label="t('schedule.notify.expiryColumn')">
              <button
                v-for="opt in expiryKindOptions"
                :key="opt.value"
                type="button"
                class="seg-ctrl__btn"
                :class="{ 'is-on': form.expiresKind === opt.value }"
                :aria-pressed="form.expiresKind === opt.value"
                @click="setExpiresKind(opt.value)"
              >
                {{ opt.label }}
              </button>
            </div>
            <el-date-picker
              v-if="form.expiresKind === 'date'"
              v-model="form.expiresDate"
              type="date"
              value-format="YYYY-MM-DD"
              :placeholder="t('schedule.notify.expiryDatePlaceholder')"
            />
            <el-input-number
              v-if="form.expiresKind === 'runs'"
              v-model="form.expiresRuns"
              :min="1"
              :max="9999"
              :placeholder="t('schedule.notify.expiryRunsPlaceholder')"
            />
          </div>
          <div class="expiry-edit__hint">{{ t('schedule.notify.expiryHint') }}</div>
        </el-form-item>
        <!-- 【inc-438】效果图契约「通知」节:任务级失败推送开关 + 通知效果预览(示意文案) -->
        <div class="dlg-sec">
          {{ t('schedule.notify.sectionTitle') }}
          <span class="dlg-sec__pill">{{ t('schedule.notify.newPill') }}</span>
        </div>
        <el-form-item :label="t('schedule.notify.failPushLabel')">
          <div class="notify-row">
            <el-switch v-model="form.notifyOnFailure" />
            <span class="notify-row__hint">{{ t('schedule.notify.failPushHint') }}</span>
          </div>
        </el-form-item>
        <el-form-item label=" ">
          <div class="notify-prev" data-testid="notify-preview">
            <el-icon class="notify-prev__icon" :size="15"><Bell /></el-icon>
            <div class="notify-prev__main">
              <div class="notify-prev__head">
                <span class="notify-prev__title">{{ t('schedule.notify.previewTitle', { name: form.name || t('schedule.notify.previewNameFallback') }) }}</span>
              </div>
              <span class="notify-prev__line">{{ t('schedule.notify.previewLine1') }}</span>
              <span class="notify-prev__line">{{ t('schedule.notify.previewLine2') }}</span>
              <div class="notify-prev__acts">
                <el-button size="small" :disabled="!form.id" :title="form.id ? undefined : t('schedule.notify.previewViewTitle')" @click="previewDrill">
                  {{ t('schedule.notify.viewDetail') }}
                </el-button>
                <el-button size="small" type="primary" disabled :title="t('schedule.notify.previewRetryTitle')">
                  {{ t('schedule.notify.retryNow') }}
                </el-button>
              </div>
            </div>
          </div>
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

    <!-- 【inc-429】旧 simple history dialog 退役:执行历史统一走下方 TaskHistoryPanel
         (task:log:* 域,含步骤/权限检查下钻);行内「历史」按钮经下钻标记定位到该任务。 -->
  </div>
</template>

<script setup lang="ts">
import { ref, reactive, onMounted, computed } from 'vue';
import { ElMessage } from "element-plus/es/components/message/index"
import { ElMessageBox } from "element-plus/es/components/message-box/index";
import { useI18n } from 'vue-i18n';
import { Plus, WarningFilled, ArrowRight, EditPen, RefreshLeft, Delete, Bell } from '@element-plus/icons-vue';
import TaskHistoryPanel from '@/components/schedule/TaskHistoryPanel.vue';
import EmptyState from '@/components/common/EmptyState.vue';
import { useScheduleNotificationsStore } from '@/stores/scheduleNotifications';

const { t } = useI18n();
const scheduleNotifications = useScheduleNotificationsStore();

/** 【inc-429】近 24h 失败计数:与 rail 角标同源(store.failCount24h),驱动顶部横幅。 */
const failCount24h = computed(() => scheduleNotifications.failCount24h);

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
  /** 【inc-429】有效期(缺省/旧数据 = 永久);与主进程 ScheduleTask.expires 同形。 */
  expires?: { kind: 'never' | 'date' | 'runs'; at?: number; maxRuns?: number };
  /** 【inc-429】已执行次数(runs 型有效期判定与剩余比例条消费)。 */
  runCount?: number;
  /** 【inc-438】任务级失败推送开关(缺省/旧数据 = true,与主进程同形)。 */
  notifyOnFailure?: boolean;
}

/** 【inc-429】表单态:ScheduleTask 字段 + 有效期编辑态(提交时归一为 expires)。 */
interface ScheduleFormState extends ScheduleTask {
  expiresKind: 'never' | 'date' | 'runs';
  expiresDate: string;
  expiresRuns: number;
}

const tasks = ref<ScheduleTask[]>([]);
const dialogVisible = ref(false);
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

const form = reactive<ScheduleFormState>({
  id: '',
  name: '',
  description: '',
  instruction: '',
  scheduleType: 'daily',
  scheduleValue: '09:00',
  timezone: '',
  retryCount: 0,
  enabled: true,
  createdAt: '',
  expiresKind: 'never',
  expiresDate: '',
  expiresRuns: 1,
  notifyOnFailure: true
});

const rules = computed(() => ({
  name: [{ required: true, message: t('schedule.taskNamePlaceholder'), trigger: 'blur' }],
  instruction: [{ required: true, message: t('schedule.pleaseFillNameAndInstruction'), trigger: 'blur' }],
}));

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

/** 【inc-438】效果图契约 radio-seg 选项(调度类型五档 / 有效期三档)。 */
const scheduleTypeOptions = computed(() => [
  { value: 'once' as const, label: t('schedule.once') },
  { value: 'daily' as const, label: t('schedule.daily') },
  { value: 'weekly' as const, label: t('schedule.weekly') },
  { value: 'monthly' as const, label: t('schedule.monthly') },
  { value: 'cron' as const, label: t('schedule.cron') },
]);
const expiryKindOptions = computed(() => [
  { value: 'never' as const, label: t('schedule.notify.expiryNever') },
  { value: 'date' as const, label: t('schedule.notify.expiryByDate') },
  { value: 'runs' as const, label: t('schedule.notify.expiryByRuns') },
]);
function setScheduleType(type: ScheduleTask['scheduleType']): void {
  if (form.scheduleType === type) return;
  form.scheduleType = type;
  handleTypeChange(type);
}
function setExpiresKind(kind: ScheduleFormState['expiresKind']): void {
  form.expiresKind = kind;
}
/** 【inc-438】预览块「查看详情」:编辑已保存任务时同「行内历史」路径下钻执行记录。 */
function previewDrill(): void {
  if (!form.id) return;
  drillHistory({ id: form.id });
  dialogVisible.value = false;
}

function formatTimestamp(timestamp?: number): string {
  if (!timestamp) return '-';
  return new Date(timestamp).toLocaleString();
}

/** 【inc-429】夹到 [0,1](有效期剩余比例条)。 */
function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

/** 【inc-429】时间戳 → YYYY-MM-DD(本地时区,与 date-picker value-format 对齐)。 */
function formatDate(timestamp: number): string {
  const d = new Date(timestamp);
  const month = `${d.getMonth() + 1}`.padStart(2, '0');
  const day = `${d.getDate()}`.padStart(2, '0');
  return `${d.getFullYear()}-${month}-${day}`;
}

/** 【inc-429】createdAt 防御:主进程下发 number(epoch ms),旧数据可能为 ISO 串;不可解析 → null(不画比例条)。 */
function parseCreatedAt(task: ScheduleTask): number | null {
  const raw = task.createdAt as unknown;
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  if (typeof raw === 'string' && raw) {
    const parsed = new Date(raw).getTime();
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

/** 【inc-429】有效期列视图模型:label + 剩余比例(null = 不画条)+ 状态(驱动配色/置灰)。 */
interface ExpiryView {
  label: string;
  ratio: number | null;
  state: 'normal' | 'low' | 'expired' | 'none';
}

function expiryView(task: ScheduleTask): ExpiryView {
  const expires = task.expires;
  if (!expires || expires.kind === 'never') {
    return { label: t('schedule.notify.expiryNever'), ratio: null, state: 'none' };
  }
  if (expires.kind === 'date') {
    const at = typeof expires.at === 'number' && Number.isFinite(expires.at) ? expires.at : null;
    if (at === null) {
      return { label: t('schedule.notify.expiryNever'), ratio: null, state: 'none' };
    }
    const label = t('schedule.notify.expiryUntilDate', { date: formatDate(at) });
    const now = Date.now();
    if (now > at) return { label, ratio: 0, state: 'expired' };
    // 剩余比例:以 [createdAt, at] 为窗口估算进度;起点缺失/非法则不画条。
    const start = parseCreatedAt(task);
    if (start === null || at <= start) {
      return { label, ratio: null, state: 'normal' };
    }
    const ratio = clamp01((at - now) / (at - start));
    return { label, ratio, state: ratio <= 0.3 ? 'low' : 'normal' };
  }
  const maxRuns =
    typeof expires.maxRuns === 'number' && Number.isFinite(expires.maxRuns) && expires.maxRuns > 0
      ? Math.floor(expires.maxRuns)
      : null;
  if (maxRuns === null) {
    return { label: t('schedule.notify.expiryNever'), ratio: null, state: 'none' };
  }
  const label = t('schedule.notify.expiryUntilRuns', { count: maxRuns });
  const runCount = typeof task.runCount === 'number' && Number.isFinite(task.runCount) ? task.runCount : 0;
  if (runCount >= maxRuns) return { label, ratio: 0, state: 'expired' };
  const ratio = clamp01((maxRuns - runCount) / maxRuns);
  return { label, ratio, state: ratio <= 0.3 ? 'low' : 'normal' };
}

function expiryPercent(task: ScheduleTask): number {
  return Math.round((expiryView(task).ratio ?? 0) * 100);
}

/** inc-436: 行首圆点 = 上次运行结果(效果图状态语义); 停用/过期 = 灰点。 */
function taskDotClass(task: ScheduleTask): string {
  if (!task.enabled || expiryView(task).state === 'expired') return 'task-dot--off';
  if (task.lastStatus === 'failed') return 'task-dot--bad';
  if (task.lastStatus === 'success') return 'task-dot--ok';
  return 'task-dot--idle';
}

/** inc-436: 过期整行置灰(效果图 .tt-row.expired)。 */
function taskRowClass({ row }: { row: ScheduleTask }): string {
  return expiryView(row).state === 'expired' ? 'schedule-row-expired' : '';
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

/** 【inc-429】任务 expires → 表单编辑态;缺失/非法回落「永久」(与主进程归一口径一致)。 */
function applyExpiresToForm(expires: ScheduleTask['expires']): void {
  if (expires?.kind === 'date' && typeof expires.at === 'number' && Number.isFinite(expires.at)) {
    form.expiresKind = 'date';
    form.expiresDate = formatDate(expires.at);
    form.expiresRuns = 1;
    return;
  }
  if (
    expires?.kind === 'runs' &&
    typeof expires.maxRuns === 'number' &&
    Number.isFinite(expires.maxRuns) &&
    expires.maxRuns > 0
  ) {
    form.expiresKind = 'runs';
    form.expiresDate = '';
    form.expiresRuns = Math.max(1, Math.floor(expires.maxRuns));
    return;
  }
  form.expiresKind = 'never';
  form.expiresDate = '';
  form.expiresRuns = 1;
}

/** 【inc-429】表单编辑态 → 提交 expires:date 取所选日 23:59:59(本地);未选日期回落永久;runs 取正整数。 */
function buildExpiresPayload(): { kind: 'never' | 'date' | 'runs'; at?: number; maxRuns?: number } {
  if (form.expiresKind === 'date') {
    if (!form.expiresDate) return { kind: 'never' };
    const at = new Date(`${form.expiresDate}T23:59:59`).getTime();
    return Number.isFinite(at) ? { kind: 'date', at } : { kind: 'never' };
  }
  if (form.expiresKind === 'runs') {
    return { kind: 'runs', maxRuns: Math.max(1, Math.floor(form.expiresRuns || 1)) };
  }
  return { kind: 'never' };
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
      createdAt: '',
      expiresKind: 'never',
      expiresDate: '',
      expiresRuns: 1,
      notifyOnFailure: true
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
    applyExpiresToForm(task.expires);
  form.notifyOnFailure = task.notifyOnFailure !== false;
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
        // 有效期三编辑字段(expiresKind/Date/Runs)是渲染端表单态,不进上游契约;
        // 显式按 ScheduleTaskPayload 形状提交,expires 由 buildExpiresPayload 归一。
        const payload = {
          id: form.id,
          name: form.name,
          description: form.description,
          instruction: form.instruction,
          scheduleType: form.scheduleType,
          scheduleValue,
          timezone: form.scheduleType === 'once' ? '' : form.timezone,
          enabled: form.enabled,
          retryCount: form.retryCount,
          notifyOnFailure: form.notifyOnFailure,
          expires: buildExpiresPayload()
        };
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

/** 【inc-429】行内「历史」:不再弹独立对话框,经 store 下钻标记由同页 TaskHistoryPanel 消费过滤到该任务。 */
function drillHistory(task: Pick<ScheduleTask, 'id'>): void {
  scheduleNotifications.requestDrill({ taskId: task.id });
}

/** 【inc-429】失败横幅「查看失败详情」:下钻到失败运行(status 过滤,与 rail 角标同源)。 */
function viewFailures(): void {
  scheduleNotifications.requestDrill({ status: 'failed' });
}

function handleImportFromMarket(): void {
  // inc-446D: stub toast 退役 —— 按钮真实跳转私有技能市场 (与 Voice 返回键同款 hash 导航)
  window.location.hash = '#/clawhub';
}

onMounted(loadTasks);
</script>

<style lang="scss" scoped>

.schedule-page {
  height: 100%;
  display: flex;
  flex-direction: column;
  padding: var(--space-lg) var(--space-xl);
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
  color: var(--fg-primary);
  margin: 0;
}

.schedule-intro {
  margin-bottom: var(--content-padding);
}

.schedule-intro__text {
  margin: 0;
  font-size: var(--font-size-caption-1);
  color: var(--fg-tertiary);
  line-height: 1.65;
}

/* inc-436: 任务表质感同步(效果图 .task-table / .note 语言) */
.task-cell {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;

  &__name {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
  }

  &__nm {
    font-weight: var(--font-weight-medium);
    color: var(--fg-primary);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  &__tag {
    flex: 0 0 auto;
    font-size: var(--font-size-caption-2);
    line-height: 14px;
    padding: 0 5px;
    border-radius: var(--radius-pill);

    &--bad {
      /* EP 运行时变量 light 变体; 字面量为死 fallback, 按 inc-448 先例保留 (inc-453 复核) */
      background: var(--el-color-danger-light-9, rgba(255, 59, 48, 0.08));
      color: var(--danger);
    }

    &--mut {
      background: var(--bg-elevated);
      color: var(--fg-tertiary);
      border: 1px solid var(--border-base);
    }
  }

  &__sub {
    font-size: var(--font-size-caption-1);
    color: var(--fg-tertiary);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
}

.task-dot {
  flex: 0 0 auto;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--border-strong);

  &--ok {
    background: var(--success);
  }

  &--bad {
    background: var(--danger);
  }
}

:deep(.schedule-row-expired) {
  opacity: 0.62;
}

.sched-acts {
  display: flex;
  align-items: center;
  gap: 4px;
}

.sched-act {
  appearance: none;
  border: 0;
  width: 28px;
  height: 28px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--fg-secondary);
  cursor: pointer;
  transition: background var(--duration-fast) var(--ease-standard),
              color var(--duration-fast) var(--ease-standard);

  &:hover {
    background: var(--bg-elevated);
    color: var(--fg-primary);
  }

  &--danger:hover {
    color: var(--danger);
    /* EP 运行时变量 light 变体; 字面量为死 fallback, 按 inc-448 先例保留 (inc-453 复核) */
    background: var(--el-color-danger-light-9, rgba(255, 59, 48, 0.08));
  }

  &:focus-visible {
    outline: 2px solid var(--accent-base);
    outline-offset: 1px;
  }
}

.schedule-note {
  display: flex;
  gap: 8px;
  margin-top: var(--space-3);
  padding: 8px 12px;
  border-radius: var(--radius-sm);
  background: var(--bg-elevated);
  font-size: var(--font-size-caption-1);
  line-height: 1.65;
  color: var(--fg-tertiary);

  &__key {
    flex: 0 0 auto;
    color: var(--fg-secondary);
    font-weight: var(--font-weight-medium);
  }

  &__text {
    min-width: 0;
  }
}

.schedule-content {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
}

/* 【inc-429】近 24h 失败横幅:与 rail 角标同源计数,纸墨 token 不新造颜色 */
.schedule-fail-banner {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: var(--content-padding);
  padding: 10px 14px;
  background: var(--bg-secondary);
  border: 1px solid var(--border-base);
  border-radius: var(--radius-md);
  flex-shrink: 0;
}

.schedule-fail-banner__icon {
  color: var(--danger);
  flex-shrink: 0;
}

.schedule-fail-banner__text {
  flex: 1;
  min-width: 0;
  font-size: var(--font-size-callout);
  color: var(--fg-primary);
}

.schedule-fail-banner__link {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 0;
  border: 0;
  background: none;
  font-size: var(--font-size-callout);
  color: var(--accent-base);
  cursor: pointer;
  flex-shrink: 0;
}

.schedule-fail-banner__link:hover {
  text-decoration: underline;
}

/* 【inc-429】有效期列:标签 + 剩余比例条;low 橙警,expired/none 置灰 */
.expiry-cell {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.expiry-cell__label {
  font-size: var(--font-size-callout);
  color: var(--fg-secondary);
}

.expiry-cell__label--none,
.expiry-cell__label--expired {
  color: var(--fg-quaternary);
}

.expiry-cell__label--low {
  color: var(--warning);
}

.expiry-cell__track {
  height: 4px;
  border-radius: var(--radius-pill);
  background: var(--bg-quaternary);
  overflow: hidden;
}

.expiry-cell__fill {
  height: 100%;
  border-radius: var(--radius-pill);
  background: var(--accent-base);
}

.expiry-cell__fill--low {
  background: var(--warning);
}

.expiry-cell__fill--expired {
  background: var(--fg-quaternary);
}

/* 【inc-429】有效期编辑:三档 radio + 对应输入 + 说明 */
.expiry-edit {
  display: flex;
  flex-direction: column;
  gap: 8px;
  width: 100%;
}

.expiry-edit__hint {
  margin-top: 4px;
  font-size: var(--font-size-caption-1);
  color: var(--fg-tertiary);
}

/* ===== 【inc-438】效果图契约:分段按钮组(调度类型 / 有效期) ===== */
.seg-ctrl {
  display: inline-flex;
  gap: 2px;
  padding: 2px;
  background: var(--bg-tertiary);
  border-radius: 6px;
  flex-wrap: wrap;
}

.seg-ctrl__btn {
  padding: 5px 12px;
  border: 0;
  border-radius: 5px;
  background: transparent;
  font-size: var(--font-size-caption-1);
  color: var(--fg-secondary);
  cursor: pointer;
  transition: background var(--duration-fast) var(--ease-standard), color var(--duration-fast) var(--ease-standard);
}

.seg-ctrl__btn:hover {
  color: var(--fg-primary);
}

.seg-ctrl__btn.is-on {
  background: var(--bg-elevated);
  color: var(--fg-primary);
  font-weight: var(--font-weight-semibold);
  box-shadow: var(--shadow-xs);
}

/* ===== 【inc-438】对话框「通知」节 ===== */
.dlg-sec {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 4px 0 10px;
  font-size: var(--font-size-caption-2);
  font-weight: var(--font-weight-bold);
  color: var(--fg-tertiary);
  /* inc-446D: tokens 无 letter-spacing 档, 保留原值 (大写小标签字距) */
  letter-spacing: 0.05em;
}

.dlg-sec__pill {
  padding: 0 7px;
  border: 1px solid var(--accent-subtle);
  border-radius: 999px;
  background: var(--accent-soft);
  color: var(--accent-base);
  font-size: var(--font-size-caption-2);
  font-weight: var(--font-weight-bold);
}

.notify-row {
  display: flex;
  align-items: center;
  gap: 10px;
}

.notify-row__hint {
  font-size: var(--font-size-caption-1);
  color: var(--fg-tertiary);
}

.notify-prev {
  display: flex;
  gap: 10px;
  align-items: flex-start;
  width: 100%;
  padding: 11px 12px;
  border: 1px dashed var(--border-base);
  border-radius: 8px;
  background: var(--bg-secondary);
}

.notify-prev__icon {
  color: var(--accent-base);
  margin-top: 1px;
}

.notify-prev__main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.notify-prev__head {
  display: flex;
  align-items: center;
  gap: 7px;
}

.notify-prev__title {
  font-size: var(--font-size-caption-1); /* inc-446D: 12.5px 无档, 取 caption-1 12px (-0.5px) */
  font-weight: var(--font-weight-bold);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.notify-prev__line {
  font-size: var(--font-size-caption-2); /* inc-450E: 11.5px 无档, 取 caption-2 11px (-0.5px) 保标题/行层级 */
  color: var(--fg-tertiary);
  line-height: 1.65;
}

.notify-prev__acts {
  display: flex;
  gap: 8px;
  margin-top: 6px;
}
</style>
