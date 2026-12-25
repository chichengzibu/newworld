<!--
  TaskDoneStack - 任务完成浮层堆叠(inc-472 · 全局壳层)

  设计(对齐已批准原型与 ScheduleFailToast 的纸墨口径):右下角浮层卡片堆叠,
  每条完成的任务一张卡:成功图标 + 「任务完成」+ 会话标题 + meta 行
  (消耗 {tokens} tokens · {speed} tokens/s;无耗时数据时速度省略)。
  动效:入场淡入 + 轻微上浮,离场淡出(--motion-enter/--motion-exit 令牌,
  堆叠重排走 TransitionGroup 的 move 过渡);约 6s 自动淡出;鼠标悬停不消失
  (mouseenter 清除计时器),移开后约 4s 重新计时;点击/Enter 跳转
  #/chat?c=<会话id> 并选中对应会话(与系统通知点击同一条深链路径)。
  document.hidden 期间由 store 改发系统 Notification(Windows 原生 toast 同样
  落在右下角),回到前台后 flushHidden 补发浮层。
  层级:低于 ScheduleFailToast(3000,fail 必达);失败浮面在场时整体上移让位。
  reduced-motion:静态呈现(过渡全关)。
-->
<template>
  <TransitionGroup
    name="task-done"
    tag="div"
    class="task-done-stack"
    :class="{ 'task-done-stack--above-fail': aboveFailToast }"
    data-testid="task-done-stack"
  >
    <div
      v-for="item in store.items"
      :key="item.id"
      class="task-done-card"
      role="status"
      tabindex="0"
      @click="handleJump(item)"
      @keydown.enter="handleJump(item)"
      @mouseenter="hold(item.id)"
      @mouseleave="release(item.id)"
    >
      <div class="task-done-card__head">
        <el-icon class="task-done-card__icon" :size="16"><CircleCheckFilled /></el-icon>
        <span class="task-done-card__title">{{ t('taskNotify.title') }}</span>
        <span class="task-done-card__conv" :title="item.title">{{ item.title }}</span>
      </div>
      <div class="task-done-card__meta">
        <template v-if="item.tokensPerSec !== null">
          {{ t('taskNotify.meta', { tokens: item.tokens, speed: item.tokensPerSec }) }}
        </template>
        <template v-else>
          {{ t('taskNotify.metaNoSpeed', { tokens: item.tokens }) }}
        </template>
      </div>
    </div>
  </TransitionGroup>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { CircleCheckFilled } from '@element-plus/icons-vue';
import { useTaskNotificationsStore, type TaskDoneItem } from '@/stores/taskNotifications';
import { useScheduleNotificationsStore } from '@/stores/scheduleNotifications';

const { t } = useI18n();
const store = useTaskNotificationsStore();
const scheduleStore = useScheduleNotificationsStore();

/** 自动淡出窗口;悬停移开后的重新计时窗口(用户口径:悬停不消失) */
const AUTO_DISMISS_MS = 6000;
const REARM_MS = 4000;

const timers = new Map<string, ReturnType<typeof setTimeout>>();

/** 失败浮面在场时整体上移让位(ScheduleFailToast 高约 150px + 间距,估 176px) */
const aboveFailToast = computed(() => scheduleStore.toastIntent !== null);

function cancelTimer(id: string): void {
  const timer = timers.get(id);
  if (timer) {
    clearTimeout(timer);
    timers.delete(id);
  }
}

function scheduleDismiss(id: string, ms: number): void {
  cancelTimer(id);
  timers.set(id, setTimeout(() => {
    timers.delete(id);
    store.dismiss(id);
  }, ms));
}

/** 悬停保持:清除自动淡出计时器 */
function hold(id: string): void {
  cancelTimer(id);
}

/** 移开重arm:重新给一段淡出窗口 */
function release(id: string): void {
  scheduleDismiss(id, REARM_MS);
}

function handleJump(item: TaskDoneItem): void {
  cancelTimer(item.id);
  store.dismiss(item.id);
  store.jumpTo(item.conversationId);
}

// 入堆的新条目挂自动淡出;离堆的(点击/上限丢弃)清计时器
watch(
  () => store.items.map((i) => i.id),
  (ids, oldIds) => {
    for (const id of ids) {
      if (!oldIds?.includes(id)) scheduleDismiss(id, AUTO_DISMISS_MS);
    }
    for (const id of oldIds ?? []) {
      if (!ids.includes(id)) cancelTimer(id);
    }
  },
);

onMounted(() => {
  store.wire();
});

onUnmounted(() => {
  for (const id of [...timers.keys()]) cancelTimer(id);
  store.unwire();
});
</script>

<style lang="scss" scoped>
.task-done-stack {
  position: fixed;
  right: 24px;
  bottom: 24px;
  z-index: 2600;
  display: flex;
  flex-direction: column;
  gap: 10px;
  width: 340px;
  max-width: calc(100vw - 48px);
  transition: bottom 180ms var(--ease-standard);
}

/* 失败浮面(ScheduleFailToast, z-3000 必达)在场时整体上移让位 */
.task-done-stack--above-fail {
  bottom: 176px;
}

.task-done-card {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 12px 14px;
  background: var(--bg-elevated);
  border: 1px solid var(--border-base);
  border-radius: var(--radius-md);
  box-shadow: var(--shadow-lg);
  cursor: pointer;
  transition: border-color 120ms var(--ease-standard);

  &:hover {
    border-color: var(--accent-subtle);
  }
}

.task-done-card__head {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.task-done-card__icon {
  flex-shrink: 0;
  color: var(--success);
}

.task-done-card__title {
  flex-shrink: 0;
  font-size: var(--font-size-callout);
  font-weight: var(--font-weight-semibold);
  color: var(--fg-primary);
}

.task-done-card__conv {
  flex: 1;
  min-width: 0;
  font-size: var(--font-size-callout);
  color: var(--fg-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.task-done-card__meta {
  font-size: var(--font-size-caption-1);
  color: var(--fg-tertiary);
  font-variant-numeric: tabular-nums;
}

/* 入场:淡入 + 轻微上浮;离场:淡出。遵循 --motion-* 令牌 */
.task-done-enter-active {
  transition: opacity var(--motion-enter) var(--ease-enter), transform var(--motion-enter) var(--ease-enter);
}

.task-done-leave-active {
  position: absolute;
  right: 0;
  transition: opacity var(--motion-exit) var(--ease-standard), transform var(--motion-exit) var(--ease-standard);
}

.task-done-enter-from,
.task-done-leave-to {
  opacity: 0;
  transform: translateY(8px);
}

/* 堆叠重排:离开条目绝对化后,其余条目的位移走 move 过渡 */
.task-done-move {
  transition: transform var(--motion-enter) var(--ease-enter);
}

@media (prefers-reduced-motion: reduce) {
  .task-done-stack {
    transition: none;
  }

  .task-done-enter-active,
  .task-done-leave-active,
  .task-done-move {
    transition: none;
  }
}
</style>
