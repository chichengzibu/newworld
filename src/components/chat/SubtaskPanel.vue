<!--
  【P3】并行子任务可视化 —— 复用 agentTrace 的"过程可见"语言，
  但与 ToolCallCard 分开：子任务有独立生命周期（running/done/failed）与聚合计数。
-->
<template>
  <div class="subtask-panel" data-testid="subtask-panel">
    <div class="subtask-head">
      <span class="subtask-title">{{ t('chat.subtaskTitle') }}</span>
      <span class="subtask-summary">{{ t('chat.subtaskSummary', { done: doneCount, total: entries.length }) }}<span v-if="failedCount">{{ t('chat.subtaskFail', { n: failedCount }) }}</span></span>
    </div>
    <div class="subtask-list">
      <div
        v-for="s in entries"
        :key="s.id"
        class="subtask-row"
        :class="`subtask-row--${s.status}`"
      >
        <span class="subtask-index">{{ s.index + 1 }}</span>
        <div class="subtask-body">
          <div class="subtask-instruction">{{ s.instruction }}</div>
          <div v-if="s.status === 'failed'" class="subtask-error">{{ s.error || t('chat.subtaskFailed') }}</div>
          <div v-else class="subtask-meta">
            {{ statusText(s.status) }}<span v-if="s.durationMs"> · {{ formatDuration(s.durationMs) }}</span><span v-if="s.status === 'done' && s.tokens"> · {{ s.tokens }} tokens</span>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n';

const { t } = useI18n();

import { computed } from 'vue'
import type { SubtaskTraceEntry } from '@/stores/chat'

const props = defineProps<{ entries: SubtaskTraceEntry[] }>()

const doneCount = computed(() => props.entries.filter(s => s.status === 'done').length)
const failedCount = computed(() => props.entries.filter(s => s.status === 'failed').length)

function statusText(status: SubtaskTraceEntry['status']): string {
  if (status === 'done') return t('chat.subtaskDone')
  if (status === 'failed') return t('common.fail')
  return t('chat.runningShort')
}

function formatDuration(ms: number): string {
  return ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}s`
}
</script>

<style scoped>
.subtask-panel {
  margin: 6px 0;
  padding: 8px 12px;
  border: 1px solid var(--border-base);
  border-radius: 10px;
  background: var(--bg-secondary);
}

.subtask-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 6px;
}

.subtask-title {
  font-size: var(--font-size-caption-1);
  font-weight: 600;
  color: var(--fg-primary);
}

.subtask-summary {
  font-size: var(--font-size-caption-2);
  color: var(--fg-tertiary);
}

.subtask-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.subtask-row {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  font-size: var(--font-size-caption-1);
  line-height: 1.5;
  color: var(--fg-secondary);
}

.subtask-index {
  flex: 0 0 18px;
  height: 18px;
  border: 1px solid var(--border-base);
  border-radius: 9999px;
  text-align: center;
  line-height: 16px;
  font-size: var(--font-size-caption-2);
  color: var(--fg-tertiary);
}

.subtask-body {
  min-width: 0;
  flex: 1;
}

.subtask-instruction {
  word-break: break-word;
  color: var(--fg-primary);
}

.subtask-meta {
  color: var(--fg-tertiary);
  font-size: var(--font-size-caption-2);
}

.subtask-row--done .subtask-index {
  border-color: var(--success-color);
  color: var(--success-color);
}

.subtask-row--failed .subtask-index {
  border-color: var(--danger-color);
  color: var(--danger-color);
}

.subtask-error {
  color: var(--danger-color);
  font-size: var(--font-size-caption-2);
  word-break: break-word;
}
</style>
