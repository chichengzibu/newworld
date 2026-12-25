<!--
  ScheduleFailToast - 调度失败浮面（inc-429「调度产品化三件套」之三 · 全局壳层）

  设计（对齐已批准效果图 shot-toast / shot-mod-chat）:右下角中性浮面卡片,红色语义点 +
  标题（任务名 · 状态词,主进程已格式化）+ 正文（人话化原因）+ 双按钮:
    · 查看详情 —— 路由跳 /schedule 并经 store 下钻标记让历史面板定位到该任务
    · 立即重试 —— 调既有 task:log:retry 通道重跑该次运行（意图 params.logId 携带条目 id）
  另有关闭按钮;fail 唯一必达,不自动消失（用户未处理前持续呈现）。

  只承载 fail 意图:expire/success/cancel 不弹浮面（见 store 头注）。样式跟随 paper-ink
  token（--bg-elevated/--border-*/--shadow-lg/--danger/--accent-base）,不新造颜色。
-->
<template>
  <Transition name="sched-toast">
    <div
      v-if="intent"
      class="sched-toast"
      role="alertdialog"
      :aria-label="intent.title"
      data-testid="schedule-fail-toast"
    >
      <div class="sched-toast__head">
        <span class="sched-toast__dot" aria-hidden="true" />
        <span class="sched-toast__title">{{ intent.title }}</span>
        <button
          class="sched-toast__close"
          type="button"
          :aria-label="t('common.close')"
          @click="store.dismissToast()"
        >
          <el-icon :size="14"><Close /></el-icon>
        </button>
      </div>
      <p class="sched-toast__body">{{ intent.text }}</p>
      <div class="sched-toast__actions">
        <el-button size="small" type="primary" @click="handleViewDetail">
          {{ t('schedule.notify.viewDetail') }}
        </el-button>
        <el-button size="small" :loading="retrying" @click="handleRetry">
          {{ t('schedule.notify.retryNow') }}
        </el-button>
      </div>
    </div>
  </Transition>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue';
import { useRouter } from 'vue-router';
import { useI18n } from 'vue-i18n';
import { ElMessage } from 'element-plus/es/components/message/index';
import { Close } from '@element-plus/icons-vue';
import { useScheduleNotificationsStore, type ScheduleNotificationIntent } from '@/stores/scheduleNotifications';

const { t } = useI18n();
const router = useRouter();
const store = useScheduleNotificationsStore();
const retrying = ref(false);

const intent = computed<ScheduleNotificationIntent | null>(() =>
  store.toastIntent && store.toastIntent.kind === 'fail' ? store.toastIntent : null,
);

/** 查看详情:跳 /schedule 并登记下钻标记,历史面板挂载/激活时消费定位到该任务。 */
function handleViewDetail(): void {
  const current = intent.value;
  store.dismissToast();
  if (current) store.requestDrill({ taskId: current.taskId });
  void router.push('/schedule');
}

/** 立即重试:复用既有 task:log:retry 通道重跑该次运行;用户点按即确认,不再加确认门。 */
async function handleRetry(): Promise<void> {
  const current = intent.value;
  store.dismissToast();
  if (!current) return;
  const logId = current.params?.logId;
  const task = (window as unknown as { electronAPI?: { task?: { retry?: (id: string) => Promise<{ success?: boolean; error?: string }> } } }).electronAPI?.task;
  if (typeof logId !== 'string' || !logId || typeof task?.retry !== 'function') {
    ElMessage.warning(t('schedule.notify.retryUnavailable'));
    return;
  }
  retrying.value = true;
  try {
    const result = await task.retry(logId);
    if (result?.success) {
      ElMessage.success(t('schedule.notify.retrySuccess'));
    } else {
      ElMessage.error(result?.error || t('schedule.notify.retryFailed'));
    }
  } catch (error) {
    console.error('schedule retry failed:', error);
    ElMessage.error(t('schedule.notify.retryFailed'));
  } finally {
    retrying.value = false;
  }
}
</script>

<style lang="scss" scoped>
.sched-toast {
  position: fixed;
  right: 24px;
  bottom: 24px;
  z-index: 3000;
  width: 340px;
  max-width: calc(100vw - 48px);
  padding: 14px 16px;
  background: var(--bg-elevated);
  border: 1px solid var(--border-base);
  border-radius: var(--radius-md);
  box-shadow: var(--shadow-lg);
}

.sched-toast__head {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 8px;
}

.sched-toast__dot {
  width: 8px;
  height: 8px;
  flex-shrink: 0;
  border-radius: 50%;
  background: var(--danger);
}

.sched-toast__title {
  flex: 1;
  min-width: 0;
  font-size: var(--font-size-callout);
  font-weight: var(--font-weight-semibold);
  color: var(--fg-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.sched-toast__close {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  flex-shrink: 0;
  border: 0;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--fg-tertiary);
  cursor: pointer;
  transition: background-color 120ms var(--ease-standard), color 120ms var(--ease-standard);

  &:hover {
    background: var(--bg-hover);
    color: var(--fg-primary);
  }
}

.sched-toast__body {
  margin: 0 0 12px;
  font-size: var(--font-size-callout);
  line-height: 1.5;
  color: var(--fg-secondary);
  /* 正文 ≤2 行预算:超出省略,完整原因经「查看详情」进运行记录呈现 */
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.sched-toast__actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}

/* 入场:右下角轻微上浮 + 淡入,遵循 --motion-enter 令牌 */
.sched-toast-enter-active {
  transition: opacity var(--motion-enter) var(--ease-enter), transform var(--motion-enter) var(--ease-enter);
}
.sched-toast-leave-active {
  transition: opacity var(--motion-exit) var(--ease-standard), transform var(--motion-exit) var(--ease-standard);
}
.sched-toast-enter-from,
.sched-toast-leave-to {
  opacity: 0;
  transform: translateY(8px);
}

@media (prefers-reduced-motion: reduce) {
  .sched-toast-enter-active,
  .sched-toast-leave-active {
    transition: none;
  }
}
</style>
