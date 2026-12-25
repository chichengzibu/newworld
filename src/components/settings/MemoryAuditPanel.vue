<template>
  <section class="memory-audit" aria-labelledby="memory-audit-title">
    <header class="memory-audit__header">
      <div>
        <h3 id="memory-audit-title">{{ t('settings.memoryHistoryTitle') }}</h3>
        <p>{{ t('settings.memoryHistoryBoundary') }}</p>
      </div>
      <button
        type="button"
        class="memory-audit__icon-button"
        :title="t('settings.memoryHistoryRefresh')"
        :aria-label="t('settings.memoryHistoryRefresh')"
        :disabled="loading"
        @click="loadEdits"
      >
        <el-icon :class="{ 'is-spinning': loading }"><Refresh /></el-icon>
      </button>
    </header>

    <div v-if="loading && edits.length === 0" class="memory-audit__state">
      <el-skeleton :rows="3" animated />
    </div>
    <!-- inc-454: 降级环境提示 -->
    <div v-else-if="!apiAvailable" class="memory-audit__state">
      {{ t('settings.memoryApiUnavailable') }}
    </div>
    <div v-else-if="error" class="memory-audit__state memory-audit__state--error" role="alert">
      {{ error }}
    </div>
    <div v-else-if="edits.length === 0" class="memory-audit__state">
      <el-icon :size="22"><Clock /></el-icon>
      <span>{{ t('settings.memoryHistoryEmpty') }}</span>
    </div>
    <div v-else class="memory-audit__list">
      <article v-for="edit in edits" :key="edit.editId" class="memory-audit__item">
        <div class="memory-audit__item-head">
          <span class="memory-audit__action" :data-action="edit.action">
            {{ actionLabel(edit.action) }}
          </span>
          <time :datetime="edit.ts">{{ formatTime(edit.ts) }}</time>
        </div>
        <dl class="memory-audit__summaries">
          <div>
            <dt>{{ t('settings.memoryHistoryBefore') }}</dt>
            <dd>{{ edit.beforeSummary || t('settings.memoryHistoryEmptyValue') }}</dd>
          </div>
          <div>
            <dt>{{ t('settings.memoryHistoryAfter') }}</dt>
            <dd>{{ edit.afterSummary || t('settings.memoryHistoryEmptyValue') }}</dd>
          </div>
        </dl>
        <div class="memory-audit__item-foot">
          <code v-if="edit.targetId">{{ edit.targetId }}</code>
          <span v-else>{{ t('settings.memoryHistoryNewItem') }}</span>
          <button
            type="button"
            class="memory-audit__rollback"
            :disabled="rollingBack === edit.editId"
            @click="rollback(edit)"
          >
            <el-icon><RefreshLeft /></el-icon>
            {{ rollingBack === edit.editId ? t('settings.memoryRollingBack') : t('settings.memoryRollback') }}
          </button>
        </div>
      </article>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { ElMessage } from 'element-plus/es/components/message/index'
import { ElMessageBox } from 'element-plus/es/components/message-box/index'
import { Clock, Refresh, RefreshLeft } from '@element-plus/icons-vue'
import type { MemoryEditSummary } from '@/types/electron-api'
import { useHermesMemoryStore } from '@/stores/hermesMemory'

const { t } = useI18n()
const memoryStore = useHermesMemoryStore()
const edits = ref<MemoryEditSummary[]>([])
const loading = ref(false)
// inc-454: Web 预览降级判定 —— 挂载守卫与模板开关同源
const apiAvailable = computed(() => typeof window.electronAPI?.hermes?.listEdits === 'function')
const rollingBack = ref('')
const error = ref('')

function actionLabel(action: MemoryEditSummary['action']): string {
  const labels: Record<MemoryEditSummary['action'], string> = {
    add: t('settings.memoryActionAdd'),
    update: t('settings.memoryActionUpdate'),
    delete: t('settings.memoryActionDelete'),
    rollback: t('settings.memoryActionRollback'),
  }
  return labels[action]
}

function formatTime(value: string): string {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString()
}

async function loadEdits(): Promise<void> {
  if (loading.value) return
  // inc-454: 降级环境不发 IPC
  if (!apiAvailable.value) return
  loading.value = true
  error.value = ''
  try {
    const result = await window.electronAPI.hermes.listEdits(50)
    if (!result.success) {
      error.value = result.error ?? t('settings.memoryHistoryLoadFailed')
      return
    }
    edits.value = result.data ?? []
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : t('settings.memoryHistoryLoadFailed')
  } finally {
    loading.value = false
  }
}

async function rollback(edit: MemoryEditSummary): Promise<void> {
  if (rollingBack.value) return
  try {
    await ElMessageBox.confirm(
      t('settings.memoryRollbackConfirm', {
        action: actionLabel(edit.action),
        summary: edit.beforeSummary || t('settings.memoryHistoryEmptyValue'),
      }),
      t('settings.memoryRollback'),
      {
        type: 'warning',
        confirmButtonText: t('settings.memoryRollback'),
        cancelButtonText: t('common.cancel'),
      },
    )
  } catch {
    return
  }

  rollingBack.value = edit.editId
  try {
    const result = await window.electronAPI.hermes.rollbackEdit(edit.editId)
    if (!result.success) {
      ElMessage.error(result.error ?? t('settings.memoryRollbackFailed'))
      return
    }
    await Promise.all([loadEdits(), memoryStore.fetchMemories()])
    ElMessage.success(t('settings.memoryRollbackSuccess'))
  } catch (cause) {
    ElMessage.error(cause instanceof Error ? cause.message : t('settings.memoryRollbackFailed'))
  } finally {
    rollingBack.value = ''
  }
}

onMounted(() => {
  void loadEdits()
})
</script>

<style lang="scss" scoped>
.memory-audit {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.memory-audit__header,
.memory-audit__item-head,
.memory-audit__item-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.memory-audit__header {
  align-items: flex-start;

  h3 {
    margin: 0;
    font-size: var(--font-size-body);
    font-weight: 600;
    color: var(--fg-primary);
  }

  p {
    margin: 4px 0 0;
    font-size: var(--font-size-caption-1);
    line-height: 1.5;
    color: var(--fg-tertiary);
  }
}

.memory-audit__icon-button,
.memory-audit__rollback {
  border: 1px solid var(--border-base);
  background: var(--bg-secondary);
  color: var(--fg-secondary);
  cursor: pointer;
  font: inherit;
}

.memory-audit__icon-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  flex: 0 0 30px;
  border-radius: var(--radius-sm);
}

.memory-audit__state,
.memory-audit__item {
  border: 1px solid var(--border-base);
  border-radius: var(--radius-sm);
  background: var(--bg-secondary);
}

.memory-audit__state {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  min-height: 84px;
  padding: 16px;
  color: var(--fg-tertiary);
  font-size: var(--font-size-caption-1);
}

.memory-audit__state--error {
  color: var(--danger);
}

.memory-audit__list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.memory-audit__item {
  padding: 12px;
}

.memory-audit__item-head {
  margin-bottom: 10px;

  time {
    color: var(--fg-tertiary);
    font-size: var(--font-size-caption-2);
  }
}

.memory-audit__action {
  display: inline-flex;
  align-items: center;
  min-height: 20px;
  padding: 0 7px;
  border-radius: var(--radius-xs);
  background: var(--bg-tertiary);
  color: var(--fg-secondary);
  font-size: var(--font-size-caption-2);
  font-weight: 600;

  &[data-action='add'] {
    background: color-mix(in srgb, var(--el-color-success) 16%, transparent);
    color: var(--el-color-success);
  }

  &[data-action='update'] {
    background: color-mix(in srgb, var(--el-color-warning) 18%, transparent);
    color: var(--el-color-warning);
  }

  &[data-action='delete'] {
    background: color-mix(in srgb, var(--el-color-danger) 14%, transparent);
    color: var(--el-color-danger);
  }

  &[data-action='rollback'] {
    background: color-mix(in srgb, var(--el-color-primary) 14%, transparent);
    color: var(--el-color-primary);
  }
}

.memory-audit__summaries {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: 8px;
  margin: 0;

  div {
    min-width: 0;
    padding: 8px;
    border-radius: var(--radius-sm);
    background: var(--bg-tertiary);
  }

  dt {
    margin-bottom: 3px;
    color: var(--fg-tertiary);
    font-size: var(--font-size-caption-2);
  }

  dd {
    margin: 0;
    color: var(--fg-secondary);
    font-size: var(--font-size-caption-1);
    line-height: 1.5;
    overflow-wrap: anywhere;
  }
}

.memory-audit__item-foot {
  margin-top: 10px;

  code,
  span {
    min-width: 0;
    color: var(--fg-tertiary);
    font-size: var(--font-size-caption-2);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
}

.memory-audit__rollback {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-height: 28px;
  padding: 0 9px;
  flex: 0 0 auto;
  border-radius: var(--radius-sm);

  &:hover:not(:disabled) {
    border-color: var(--accent-base);
    color: var(--accent-base);
  }

  &:disabled {
    cursor: wait;
    opacity: 0.65;
  }
}

.is-spinning {
  animation: memory-audit-spin 0.8s linear infinite;
}

@keyframes memory-audit-spin {
  to {
    transform: rotate(360deg);
  }
}

@media (max-width: 560px) {
  .memory-audit__summaries {
    grid-template-columns: 1fr;
  }
}
</style>
