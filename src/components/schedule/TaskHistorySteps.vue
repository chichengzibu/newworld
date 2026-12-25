<!--
  TaskHistorySteps - 执行步骤列表 (inc-429 自 TaskHistoryPanel 详情对话框抽取)

  运行行内展开与详情对话框共用同一呈现,避免两处步骤渲染漂移:
  order/operation/状态标签 + 描述 + 权限检查(通过/拒绝 + category/action/reason)
  + 结果/错误。纯呈现组件:无 IPC、无 store、无动作;i18n 直取(组件层口径)。
  样式跟随面板既有纸墨/el token,类名独立命名空间(task-history-steps__*)。
-->
<template>
  <p v-if="!steps.length" class="task-history-steps__empty">{{ t('taskHistory.noSteps') }}</p>
  <ul v-else class="task-history-steps">
    <li v-for="step in steps" :key="step.order" class="task-history-steps__step">
      <div class="task-history-steps__head">
        <span class="task-history-steps__order">#{{ step.order }}</span>
        <span class="task-history-steps__op">{{ step.operation }}</span>
        <el-tag size="small" :type="stepTagType(step.status)">{{ step.status }}</el-tag>
      </div>
      <div class="task-history-steps__desc">{{ step.description }}</div>
      <div
        v-if="step.permissionCheck"
        class="task-history-steps__perm"
        :class="{ 'task-history-steps__perm--denied': !step.permissionCheck.allowed }"
      >
        {{ step.permissionCheck.allowed ? t('taskHistory.permissionAllowed') : t('taskHistory.permissionDenied') }}
        ({{ step.permissionCheck.category }}/{{ step.permissionCheck.action }})
        <span v-if="step.permissionCheck.reason">- {{ step.permissionCheck.reason }}</span>
      </div>
      <div v-if="step.result" class="task-history-steps__result">{{ step.result }}</div>
      <div v-if="step.error" class="task-history-steps__error">{{ step.error }}</div>
    </li>
  </ul>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import type { TaskLogStepMirror } from '@/composables/useTaskLogs';

defineProps<{ steps: TaskLogStepMirror[] }>();

const { t } = useI18n();

// 步骤状态 → 标签类型(skipped/blocked 亦呈标签,未知状态原样文案 + info 兜底)
const stepTagMap: Record<string, string> = {
  pending: 'info', running: 'warning', success: 'success', failed: 'danger',
  skipped: 'info', blocked: 'danger',
};
function stepTagType(status: string): string {
  return stepTagMap[status] || 'info';
}
</script>

<style lang="scss" scoped>
.task-history-steps__empty {
  color: var(--el-text-color-secondary);
  font-size: var(--font-size-caption-1);
  margin: 0;
}

.task-history-steps {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 10px;
  max-height: 320px;
  overflow-y: auto;
}

.task-history-steps__step {
  border: 1px solid var(--el-border-color-lighter);
  border-radius: var(--radius-sm);
  padding: 8px 10px;
}

.task-history-steps__head {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 4px;
}

.task-history-steps__order {
  color: var(--el-text-color-secondary);
  font-size: var(--font-size-caption-1);
}

.task-history-steps__op {
  font-weight: var(--font-weight-medium);
  font-size: var(--font-size-callout);
}

.task-history-steps__desc {
  font-size: var(--font-size-callout);
  margin-bottom: 4px;
}

.task-history-steps__perm {
  font-size: var(--font-size-caption-1);
  color: var(--el-color-success);
}

.task-history-steps__perm--denied {
  color: var(--el-color-danger);
}

.task-history-steps__result {
  font-size: var(--font-size-caption-1);
  color: var(--el-text-color-secondary);
  margin-top: 4px;
}

.task-history-steps__error {
  color: var(--el-color-danger);
  font-size: var(--font-size-caption-1);
}
</style>
