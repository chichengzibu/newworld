<!--
  成品交付可视化 —— 展示 agent 真实落盘的 docx/xlsx/pptx。
  关键纪律：只显示主进程 stat 过的文件（路径/大小都是真实值），不显示模型口头的"已生成"。
-->
<template>
  <div class="artifact-panel" data-testid="artifact-panel">
    <div class="artifact-head">
      <span class="artifact-title">{{ t('chat.artifactTitle') }}</span>
      <span class="artifact-count">{{ t('chat.artifactCount', { n: artifacts.length }) }}</span>
    </div>
    <div class="artifact-list">
      <div
        v-for="(a, i) in artifacts"
        :key="a.path || i"
        class="artifact-row"
        :data-testid="`artifact-row-${i}`"
      >
        <span class="artifact-kind" :class="`artifact-kind--${a.kind}`">{{ kindLabel(a.kind) }}</span>
        <div class="artifact-body">
          <div class="artifact-name" :title="a.path">{{ a.name }}</div>
          <div class="artifact-meta">{{ formatSize(a.size) }}</div>
        </div>
        <div class="artifact-actions">
          <el-button size="small" text @click="openFile(a)">{{ t('common.open') }}</el-button>
          <el-button size="small" text @click="showInFolder(a)">{{ t('chat.showInFolder') }}</el-button>
        </div>
      </div>
    </div>
    <div v-if="error" class="artifact-error" data-testid="artifact-error">{{ error }}</div>
  </div>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n';

const { t } = useI18n();

import { ref } from 'vue'
import type { ProducedArtifact } from '@/types/electron-api'

defineProps<{ artifacts: ProducedArtifact[] }>()

const error = ref('')

function kindLabel(kind: ProducedArtifact['kind']): string {
  if (kind === 'document') return t('chat.kindDocument')
  if (kind === 'spreadsheet') return t('chat.kindSpreadsheet')
  if (kind === 'presentation') return t('chat.kindPresentation')
  return t('chat.kindFile')
}

function formatSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

async function openFile(a: ProducedArtifact): Promise<void> {
  error.value = ''
  try {
    const res = await window.electronAPI.file.open(a.path)
    if (!res?.success) error.value = res?.error || t('chat.openFileFailed')
  } catch (e) {
    error.value = e instanceof Error ? e.message : t('chat.openFileFailed')
  }
}

async function showInFolder(a: ProducedArtifact): Promise<void> {
  error.value = ''
  try {
    const res = await window.electronAPI.file.showInFolder(a.path)
    if (!res?.success) error.value = res?.error || t('chat.locateFileFailed')
  } catch (e) {
    error.value = e instanceof Error ? e.message : t('chat.locateFileFailed')
  }
}
</script>

<style scoped>
.artifact-panel {
  margin: 6px 0;
  padding: 8px 12px;
  border: 1px solid var(--border-base);
  border-radius: var(--radius-lg);
  background: var(--bg-secondary);
}

.artifact-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  margin-bottom: 6px;
}

.artifact-title {
  font-size: var(--font-size-caption-1);
  font-weight: 600;
  color: var(--fg-primary);
}

.artifact-count {
  font-size: var(--font-size-caption-2);
  color: var(--fg-tertiary);
}

.artifact-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.artifact-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 4px 0;
  border-top: 1px solid var(--border-subtle);
}

.artifact-kind {
  flex: none;
  padding: 1px 6px;
  border-radius: var(--radius-sm);
  font-size: var(--font-size-caption-2);
  background: var(--accent-soft);
  color: var(--accent-base);
}

.artifact-body {
  flex: 1;
  min-width: 0;
}

.artifact-name {
  font-size: var(--font-size-caption-1);
  color: var(--fg-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.artifact-meta {
  font-size: var(--font-size-caption-2);
  color: var(--fg-tertiary);
}

.artifact-actions {
  flex: none;
}

.artifact-error {
  margin-top: 4px;
  font-size: var(--font-size-caption-2);
  color: var(--danger);
}
</style>
