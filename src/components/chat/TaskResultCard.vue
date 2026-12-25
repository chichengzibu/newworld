
<template>
  <div class="task-result-card">
    <div class="task-result-header" tabindex="0" role="button" @click="toggleExpand" @keydown.enter.prevent="toggleExpand" @keydown.space.prevent="toggleExpand">
      <el-icon class="result-icon" :size="16" :class="success ? 'is-success' : 'is-failed'">
        <component :is="success ? CircleCheck : CircleClose" />
      </el-icon>
      <span class="result-title">
        {{ t(success ? 'chat.taskSuccess' : 'chat.taskFailure') }}
      </span>
      <span v-if="duration != null" class="result-duration">
        {{ t('chat.taskStepsDuration', { steps: steps.length, ms: duration }) }}
      </span>
      <span class="toggle-icon">{{ expanded ? '▼' : '▶' }}</span>
    </div>

    <Transition name="expand">
      <div v-if="expanded" class="task-result-details">
        <div v-if="summary" class="result-summary">
          {{ summary }}
        </div>

        <div v-if="steps.length > 0" class="result-steps">
          <div v-for="step in steps" :key="step.order" class="result-step-item" :class="{ failed: step.status === 'failed' }">
            <span class="step-index">{{ step.order }}</span>
            <el-icon class="step-icon" :size="14" :class="`is-${step.status}`">
              <component :is="stepStatusIcon(step.status)" />
            </el-icon>
            <div class="step-content">
              <span class="step-description">{{ step.description || t('chat.stepFallback') }}</span>
              <div v-if="step.params" class="step-params">
                <span v-if="step.params.filePath || step.params.path" class="param-item">
                  <el-icon :size="12"><Document /></el-icon> {{ t('chat.pathLabel') }}<code>{{ step.params.filePath || step.params.path }}</code>
                </span>
                <span v-if="step.params.content" class="param-item">
                  <el-icon :size="12"><EditPen /></el-icon> {{ t('chat.contentLabel') }}<code>{{ getContentPreview(step.params.content) }}</code>
                </span>
                <span v-if="step.params.command" class="param-item">
                  <el-icon :size="12"><Lightning /></el-icon> {{ t('chat.commandLabel') }}<code>{{ step.params.command }}</code>
                </span>
                <span v-if="step.params.newPath" class="param-item">
                  <el-icon :size="12"><RefreshRight /></el-icon> {{ t('chat.newPathLabel') }}<code>{{ step.params.newPath }}</code>
                </span>
                <span v-if="step.params.url" class="param-item">
                  <el-icon :size="12"><Connection /></el-icon> {{ t('chat.urlLabel') }}<code>{{ step.params.url }}</code>
                </span>
              </div>
            </div>
            <span v-if="(step.duration ?? 0) > 0" class="step-duration">{{ step.duration }}ms</span>
          </div>
        </div>

        <div v-if="error" class="result-error">
          <span class="error-label">{{ t('chat.errorDetailLabel') }}</span>
          <span class="error-content">{{ error }}</span>
        </div>
      </div>
    </Transition>
  </div>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n';

const { t } = useI18n();

import { ref, watch, type Component } from 'vue';
import { CircleCheck, CircleClose, Document, EditPen, Lightning, RefreshRight, Connection, Clock, Refresh } from '@element-plus/icons-vue';
import type { TaskStepResult } from '@/stores/chat';

interface Props {
  success: boolean;
  duration?: number;
  summary?: string;
  error?: string;
  steps: TaskStepResult[];
  defaultExpanded?: boolean;
}

const props = withDefaults(defineProps<Props>(), {
  defaultExpanded: false,
  success: false,
  duration: 0,
  summary: '',
  error: '',
  steps: () => []
});

const expanded = ref(props.defaultExpanded);

const toggleExpand = () => {
  expanded.value = !expanded.value;
};

const getContentPreview = (content: string): string => {
  if (!content) return '';
  return content.length > 100 ? content.substring(0, 100) + '...' : content;
};

/** 步骤状态 → icon 组件 */
function stepStatusIcon(status: string): Component {
  switch (status) {
    case 'success': return CircleCheck;
    case 'failed': return CircleClose;
    case 'running': return Refresh;
    default: return Clock;
  }
}

watch(() => props.defaultExpanded, (newVal) => {
  if (newVal !== undefined) {
    expanded.value = newVal;
  }
});
</script>

<style lang="scss" scoped>
.task-result-card {
  background: var(--el-fill-color-light);
  border-radius: var(--radius-lg);
  overflow: hidden;
  border: 1px solid var(--el-border-color-light);
}

.task-result-header {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: var(--font-size-body);
  font-weight: 500;
  padding: 12px 16px;
  background: var(--el-bg-color-page);
  cursor: pointer;
  transition: background 0.2s;
}

.task-result-header:hover {
  background: var(--el-fill-color-lighter);
}

.result-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.result-icon.is-success { color: var(--el-color-success); }
.result-icon.is-failed  { color: var(--el-color-danger); }

.result-title {
  color: var(--el-text-color-primary);
  flex: 1;
}

.result-duration {
  color: var(--el-text-color-secondary);
  font-size: var(--font-size-caption-1);
}

.toggle-icon {
  font-size: var(--font-size-caption-1);
  color: var(--el-text-color-secondary);
  transition: transform 0.2s;
}

.task-result-details {
  border-top: 1px solid var(--el-border-color-light);
}

.result-summary {
  padding: 12px 16px;
  font-size: var(--font-size-callout);
  color: var(--el-text-color-secondary);
}

.result-steps {
  padding: 0 16px 12px;
}

.result-step-item {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 8px 12px;
  background: var(--el-bg-color);
  border-radius: var(--radius-sm);
  font-size: var(--font-size-callout);
  margin-bottom: 8px;
}

.result-step-item:last-child {
  margin-bottom: 0;
}

.result-step-item.failed {
  background: var(--el-color-danger-light-9);
  border: 1px solid var(--el-color-danger-light-5);
}

.step-index {
  width: 24px;
  height: 24px;
  border-radius: 50%;
  background: var(--el-color-primary-light-9);
  color: var(--el-color-primary);
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: var(--font-size-caption-1);
  font-weight: 600;
  flex-shrink: 0;
  margin-top: 2px;
}

.result-step-item.failed .step-index {
  background: var(--el-color-danger-light-9);
  color: var(--el-color-danger);
}

.step-icon {
  margin-top: 3px;
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
}
.step-icon.is-success { color: var(--el-color-success); }
.step-icon.is-failed  { color: var(--el-color-danger); }
.step-icon.is-running { color: var(--el-color-primary); animation: nw-spin 1.2s linear infinite; }
.step-icon.is-pending { color: var(--el-text-color-placeholder); }

.step-content {
  flex: 1;
  min-width: 0;
}

.step-description {
  color: var(--el-text-color-primary);
  display: block;
}

.step-params {
  margin-top: 6px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.param-item {
  font-size: var(--font-size-caption-1);
  color: var(--el-text-color-secondary);
  display: flex;
  align-items: center;
  gap: 4px;
}

.param-item code {
  background: var(--el-fill-color);
  padding: 2px 6px;
  border-radius: var(--radius-xs);
  font-family: var(--font-family-mono);
  font-size: var(--font-size-caption-2);
  color: var(--el-text-color-primary);
  word-break: break-all;
}

.step-duration {
  font-size: var(--font-size-caption-1);
  color: var(--el-text-color-placeholder);
  flex-shrink: 0;
  margin-top: 4px;
}

.result-error {
  padding: 12px 16px;
  background: var(--el-color-danger-light-9);
  border-top: 1px solid var(--el-color-danger-light-5);
  font-size: var(--font-size-callout);
}

.error-label {
  font-weight: 600;
  color: var(--el-color-danger);
  margin-right: 8px;
}

.error-content {
  color: var(--el-text-color-primary);
}

.expand-enter-active,
.expand-leave-active {
  transition: max-height var(--duration-slow) var(--ease-standard);
  overflow: hidden;
}

.expand-enter-from,
.expand-leave-to {
  opacity: 0;
  max-height: 0;
}

.expand-enter-to,
.expand-leave-from {
  opacity: 1;
  max-height: 1000px;
}
</style>

