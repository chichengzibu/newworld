<template>
  <el-dialog
    :model-value="modelValue"
    :title="skill ? t('skillsView.revisionTitleNamed', { name: skill.name }) : t('skillsView.revisionTitle')"
    width="720px"
    destroy-on-close
    @update:model-value="emit('update:modelValue', $event)"
    @open="loadHistory"
  >
    <div v-if="skill" class="evolution-dialog">
      <section class="revision-form">
        <div class="section-heading">
          <div>
            <h3>{{ t('skillsView.appendRevision') }}</h3>
            <p>{{ t('skillsView.appendRevisionHint') }}</p>
          </div>
          <el-tag v-if="currentRevision > 0" size="small" type="info">
            {{ t('skillsView.latestSnapshot', { rev: currentRevision }) }}
          </el-tag>
        </div>

        <el-input
          v-model="additionsText"
          type="textarea"
          :rows="4"
          maxlength="8000"
          show-word-limit
          :placeholder="t('skillsView.stepPlaceholder')"
        />
        <el-input
          v-model="note"
          maxlength="500"
          show-word-limit
          :placeholder="t('skillsView.reasonPlaceholder')"
        />
        <div class="form-footer">
          <span class="form-hint">{{ t('skillsView.revisionAutoSaveHint') }}</span>
          <el-button
            type="primary"
            :loading="revising"
            :disabled="!canRevise"
            @click="submitRevision"
          >
            <el-icon><Plus /></el-icon>
            {{ t('skillsView.saveRevision') }}
          </el-button>
        </div>
      </section>

      <el-divider />

      <section class="history-section">
        <div class="section-heading">
          <div>
            <h3>{{ t('skillsView.historyTitle') }}</h3>
            <p>{{ t('skillsView.rollbackHint') }}</p>
          </div>
          <el-button size="small" text :loading="loadingHistory" @click="loadHistory">
            <el-icon><Refresh /></el-icon>
            {{ t('common.refresh') }}
          </el-button>
        </div>

        <div v-if="loadingHistory && history.length === 0" class="history-empty">
          {{ t('skillsView.loadingHistory') }}
        </div>
        <div v-else-if="history.length === 0" class="history-empty">
          {{ t('skillsView.noHistory') }}
        </div>
        <div v-else class="history-list">
          <div v-for="entry in history" :key="entry.id" class="history-row">
            <div class="history-meta">
              <strong>rev-{{ entry.revision }}</strong>
              <span>{{ formatTime(entry.at) }}</span>
            </div>
            <el-button
              size="small"
              :loading="rollingBackId === entry.id"
              :disabled="!entry.revision"
              @click="rollback(entry)"
            >
              <el-icon><RefreshLeft /></el-icon>
              {{ t('skillsView.rollbackTo') }}
            </el-button>
          </div>
        </div>
      </section>
    </div>
  </el-dialog>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n';

const { t } = useI18n();

import { computed, ref, watch } from 'vue'
import { Plus, Refresh, RefreshLeft } from '@element-plus/icons-vue'
import { ElMessage } from 'element-plus/es/components/message/index'
import { ElMessageBox } from 'element-plus/es/components/message-box/index'
import { formatDateTimeMedium } from '@/utils/localeFormat'
import type { SkillHistoryEntry } from '@/types/electron-api'

interface SkillTarget {
  id: string
  name: string
}

const props = defineProps<{
  modelValue: boolean
  skill: SkillTarget | null
}>()

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  changed: []
}>()

const history = ref<SkillHistoryEntry[]>([])
const additionsText = ref('')
const note = ref('')
const loadingHistory = ref(false)
const revising = ref(false)
const rollingBackId = ref('')

const parsedAdditions = computed(() =>
  additionsText.value.split('\n').map((line) => line.trim()).filter(Boolean),
)
const currentRevision = computed(() =>
  history.value.reduce((max, item) => Math.max(max, item.revision), 0),
)
const canRevise = computed(() =>
  parsedAdditions.value.length > 0 && note.value.trim().length > 0,
)

function formatTime(timestamp: number): string {
  return formatDateTimeMedium(timestamp)
}

async function loadHistory(): Promise<void> {
  if (!props.skill) return
  loadingHistory.value = true
  try {
    const result = await window.electronAPI.learning.getSkillHistory(props.skill.id)
    if (result.success) {
      history.value = result.data ?? []
    } else {
      ElMessage.error(result.error || t('skillsView.loadHistoryFailed'))
    }
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : String(error))
  } finally {
    loadingHistory.value = false
  }
}

async function submitRevision(): Promise<void> {
  if (!props.skill || !canRevise.value) return
  revising.value = true
  try {
    const result = await window.electronAPI.learning.reviseSkill({
      skillId: props.skill.id,
      additions: parsedAdditions.value,
      note: note.value.trim(),
      source: 'correction',
    })
    if (!result.success) {
      ElMessage.error(result.error || t('skillsView.saveRevisionFailed'))
      return
    }
    additionsText.value = ''
    note.value = ''
    ElMessage.success(t('skillsView.savedRevision', { rev: result.data?.revision ?? '' }))
    await loadHistory()
    emit('changed')
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : String(error))
  } finally {
    revising.value = false
  }
}

async function rollback(entry: SkillHistoryEntry): Promise<void> {
  if (!props.skill) return
  try {
    await ElMessageBox.confirm(
      t('skillsView.rollbackConfirmMsg', { rev: entry.revision, time: formatTime(entry.at) }),
      t('skillsView.rollbackConfirmTitle'),
      {
        confirmButtonText: t('skillsView.rollback'),
        cancelButtonText: t('common.cancel'),
        type: 'warning',
      },
    )
  } catch {
    return
  }

  rollingBackId.value = entry.id
  try {
    const result = await window.electronAPI.learning.rollbackSkill({
      skillId: props.skill.id,
      historyId: entry.id,
    })
    if (!result.success) {
      ElMessage.error(result.error || t('skillsView.rollbackFailed'))
      return
    }
    ElMessage.success(t('skillsView.rolledBack', { rev: result.data?.revision ?? '' }))
    await loadHistory()
    emit('changed')
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : String(error))
  } finally {
    rollingBackId.value = ''
  }
}

watch(
  () => [props.modelValue, props.skill?.id] as const,
  ([visible, skillId], previous) => {
    if (!visible) return
    if (!previous || previous[1] !== skillId) {
      history.value = []
      additionsText.value = ''
      note.value = ''
    }
  },
)
</script>

<style scoped>
.evolution-dialog {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.revision-form,
.history-section {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.section-heading {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
}

.section-heading h3 {
  margin: 0 0 4px;
  font-size: var(--font-size-title-3);
  color: var(--fg-primary);
}

.section-heading p,
.form-hint {
  margin: 0;
  color: var(--fg-secondary);
  font-size: var(--font-size-callout);
  line-height: 1.5;
}

.form-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
}

.history-list {
  display: flex;
  flex-direction: column;
  border: 1px solid var(--border-base);
  border-radius: var(--radius-md);
}

.history-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  min-height: 52px;
  padding: 8px 12px;
  border-bottom: 1px solid var(--border-base);
}

.history-row:last-child {
  border-bottom: 0;
}

.history-meta {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.history-meta span,
.history-empty {
  color: var(--fg-secondary);
  font-size: var(--font-size-callout);
}

.history-empty {
  padding: 24px;
  text-align: center;
  border: 1px dashed var(--border-base);
  border-radius: var(--radius-md);
}

@media (max-width: 720px) {
  .form-footer,
  .history-row {
    align-items: stretch;
    flex-direction: column;
  }
}
</style>
