<template>
  <el-dialog
    v-model="visible"
    :title="t('feedback.title')"
    width="500px"
  >
    <el-form :model="formData" label-width="100px">
      <el-form-item :label="t('feedback.typeLabel')">
        <el-select v-model="formData.type" :placeholder="t('feedback.typePlaceholder')">
          <el-option :label="t('feedback.typeBug')" value="bug" />
          <el-option :label="t('feedback.typeFeature')" value="feature" />
          <el-option :label="t('feedback.typeImprovement')" value="improvement" />
          <el-option :label="t('feedback.typeOther')" value="other" />
        </el-select>
      </el-form-item>
      <el-form-item :label="t('feedback.descLabel')">
        <el-input
          v-model="formData.description"
          type="textarea"
          :rows="5"
          :placeholder="t('feedback.descPlaceholder')"
        />
      </el-form-item>
      <el-form-item :label="t('feedback.contactLabel')">
        <el-input
          v-model="formData.contact"
          :placeholder="t('feedback.contactPlaceholder')"
        />
      </el-form-item>
      <!-- P4-T5.4 / inc-167: 本地崩溃报告诚实口径 —— 旧版「已自动附加」文案为虚假声明
           (反馈提交无后端,报告从未被附加到任何地方;「查看详情」按钮也只重载计数
           不展示任何详情)。现只陈述检测事实,详情就地查看(crash:list 投影载荷含
           完整 CrashReportData,无需二次请求),清除需 confirm 先行(实现口径为全删
           报告文件、不可恢复,旧注释「只清已读列表」已按实现语义修正)。 -->
      <el-form-item v-if="count > 0" :label="t('feedback.crashLabel')">
        <div class="crash-reports">
          <div class="crash-reports__summary">
            <el-tag type="warning" effect="plain">
              <el-icon><WarningFilled /></el-icon>
              {{ t('feedback.crashDetected', { count }) }}
            </el-tag>
            <el-button text size="small" @click="handleToggleList">{{ t(listOpen ? 'feedback.collapse' : 'feedback.viewDetail') }}</el-button>
          </div>
          <div v-if="listOpen" class="crash-reports__list">
            <div v-if="reports.length === 0" class="crash-reports__empty">{{ t('feedback.noReports') }}</div>
            <div v-for="item in reports" :key="item.id" class="crash-reports__item">
              <div class="crash-reports__head" tabindex="0" role="button" @click="toggleDetail(item.id)" @keydown.enter.prevent="toggleDetail(item.id)" @keydown.space.prevent="toggleDetail(item.id)">
                <span class="crash-reports__time">{{ formatTime(item.data.timestamp) }}</span>
                <span class="crash-reports__type">{{ typeLabel(item.data.type) }}</span>
                <span class="crash-reports__message">{{ item.data.error?.message || t('feedback.noErrorMessage') }}</span>
              </div>
              <div v-if="expandedId === item.id" class="crash-reports__detail">
                <div class="crash-reports__line"><b>{{ t('feedback.errorPrefix') }}</b> {{ item.data.error?.name }}: {{ item.data.error?.message }}</div>
                <pre v-if="item.data.error?.stack" class="crash-reports__stack">{{ item.data.error.stack }}</pre>
                <div v-if="item.data.context" class="crash-reports__line"><b>{{ t('feedback.contextPrefix') }}</b> {{ formatContext(item.data.context) }}</div>
                <div class="crash-reports__meta">
                  {{ t('feedback.versionLabel') }} {{ item.data.appVersion }} · {{ item.data.platform }}/{{ item.data.arch }} · Node {{ item.data.nodeVersion }} · {{ t('feedback.uptimeLabel') }} {{ formatUptime(item.data.uptimeMs) }}
                </div>
              </div>
            </div>
            <el-button size="small" type="danger" plain @click="handleClear">{{ t('feedback.clearAllReports') }}</el-button>
          </div>
        </div>
      </el-form-item>
    </el-form>
    <template #footer>
      <el-button @click="visible = false">{{ t('common.cancel') }}</el-button>
      <el-button type="primary" @click="handleSubmit">{{ t('feedback.submit') }}</el-button>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n';

const { t } = useI18n();

import { reactive, computed, ref, watch } from 'vue';
import { ElMessage } from "element-plus/es/components/message/index";
import { WarningFilled } from '@element-plus/icons-vue';
import { useCrashReports } from '@/composables/useCrashReports';
import { useAppStore } from '@/stores/app';
import { useFeedbackSubmit } from '@/composables/useFeedbackSubmit';

interface FormData {
  type: string;
  description: string;
  contact: string;
}

const props = defineProps<{
  modelValue: boolean;
}>();

const emit = defineEmits<{
  (e: 'update:modelValue', value: boolean): void;
}>();

const visible = computed({
  get: () => props.modelValue,
  set: (val) => emit('update:modelValue', val)
});

const formData = reactive<FormData>({
  type: '',
  description: '',
  contact: ''
});

// inc-167: 崩溃报告浏览簇(useCrashReports)——计数徽章/详情就地查看/confirm 后清除
const {
  reports,
  count,
  expandedId,
  refreshCrashCount,
  loadReports,
  toggleDetail,
  clearReports,
} = useCrashReports();

const appStore = useAppStore();
const { submitFeedback } = useFeedbackSubmit();

const listOpen = ref(false);

watch(visible, async (open) => {
  if (open) {
    await refreshCrashCount();
  } else {
    // 关闭时重置浏览状态,下次打开为全新视图
    listOpen.value = false;
    expandedId.value = null;
  }
});

async function handleToggleList(): Promise<void> {
  listOpen.value = !listOpen.value;
  if (listOpen.value) await loadReports();
}

async function handleClear(): Promise<void> {
  await clearReports();
}

const CRASH_TYPE_KEYS: Record<string, string> = {
  uncaughtException: 'feedback.crashUncaught',
  unhandledRejection: 'feedback.crashUnhandled',
  'render-process-gone': 'feedback.crashRenderGone',
};

function typeLabel(type: string): string {
  const key = CRASH_TYPE_KEYS[type];
  return key ? t(key) : type;
}

const FEEDBACK_TYPE_KEYS: Record<string, string> = {
  bug: 'feedback.typeBug',
  feature: 'feedback.typeFeature',
  improvement: 'feedback.typeImprovement',
  other: 'feedback.typeOther',
};

function feedbackTypeLabel(type: string): string {
  const key = FEEDBACK_TYPE_KEYS[type];
  return key ? t(key) : type;
}

function formatTime(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
}

function formatUptime(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return t('feedback.unknown');
  const totalSec = Math.floor(ms / 1000);
  if (totalSec < 60) return t('feedback.seconds', { n: totalSec });
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  if (min < 60) return t('feedback.minutesSeconds', { min, sec });
  const hr = Math.floor(min / 60);
  return t('feedback.hoursMinutes', { hr, min: min % 60 });
}

/** context 为任意对象:单行 JSON,超 300 字符截断避免撑爆详情区 */
function formatContext(context: Record<string, unknown>): string {
  const text = JSON.stringify(context);
  return text.length > 300 ? text.slice(0, 300) + '…' : text;
}

function resetForm(): void {
  Object.assign(formData, {
    type: '',
    description: '',
    contact: ''
  });
}

// inc-170: 提交落地为剪贴板交接——本地优先无后端形态下，应用无法替用户把反馈送达
// 任何服务器，诚实的最大能力是把反馈（含最近崩溃报告摘要）整理成完整文本复制到
// 剪贴板，由用户粘贴至项目反馈渠道（README 载明的 GitHub Issues）提交。复制失败
// 不谎报成功（保留表单可重试）；崩溃摘要仅在确有报告时附加并在提示中如实计数。
async function handleSubmit(): Promise<void> {
  if (!formData.type || !formData.description) {
    ElMessage.warning(t('feedback.requiredWarning'));
    return;
  }
  // 附加崩溃摘要前确保报告已加载（count>0 而列表为空时回读一次，保证「已附加」如实）
  if (count.value > 0 && reports.value.length === 0) {
    await loadReports();
  }
  const result = await submitFeedback(
    { type: formData.type, description: formData.description, contact: formData.contact },
    {
      typeLabel: feedbackTypeLabel(formData.type),
      version: appStore.version,
      platform: navigator.platform,
      reports: reports.value,
    }
  );
  if (!result.copied) {
    ElMessage.error(t('feedback.copyFailed'));
    return;
  }
  const crashNote = reports.value.length > 0 ? t('feedback.crashNote', { n: reports.value.length }) : '';
  ElMessage.success(t('feedback.copiedSuccess', { note: crashNote }));
  visible.value = false;
  resetForm();
}
</script>

<style lang="scss" scoped>
.crash-reports {
  width: 100%;

  &__summary {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  &__list {
    margin-top: 8px;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  &__empty {
    color: var(--el-text-color-secondary);
    font-size: var(--font-size-callout);
  }

  &__item {
    border: 1px solid var(--el-border-color-lighter);
    border-radius: var(--radius-sm);
    padding: 8px 10px;
  }

  &__head {
    display: flex;
    gap: 8px;
    align-items: baseline;
    cursor: pointer;
    font-size: var(--font-size-callout);
  }

  &__time {
    color: var(--el-text-color-secondary);
    white-space: nowrap;
  }

  &__type {
    color: var(--el-color-warning);
    white-space: nowrap;
  }

  &__message {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  &__detail {
    margin-top: 8px;
    font-size: var(--font-size-caption-1);
    line-height: 1.6;
  }

  &__line {
    word-break: break-all;
  }

  &__stack {
    margin: 4px 0;
    padding: 6px 8px;
    max-height: 160px;
    overflow: auto;
    background: var(--el-fill-color-light);
    border-radius: var(--radius-xs);
    font-size: var(--font-size-caption-2);
    white-space: pre-wrap;
    word-break: break-all;
  }

  &__meta {
    margin-top: 4px;
    color: var(--el-text-color-secondary);
  }
}
</style>
