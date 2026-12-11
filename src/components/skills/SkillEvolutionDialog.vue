<template>
  <el-dialog
    :model-value="modelValue"
    :title="skill ? `版本与修订 · ${skill.name}` : '版本与修订'"
    width="720px"
    destroy-on-close
    @update:model-value="emit('update:modelValue', $event)"
    @open="loadHistory"
  >
    <div v-if="skill" class="evolution-dialog">
      <section class="revision-form">
        <div class="section-heading">
          <div>
            <h3>追加修订</h3>
            <p>只补充新的步骤，不覆盖已有内容。</p>
          </div>
          <el-tag v-if="currentRevision > 0" size="small" type="info">
            最近快照 rev-{{ currentRevision }}
          </el-tag>
        </div>

        <el-input
          v-model="additionsText"
          type="textarea"
          :rows="4"
          maxlength="8000"
          show-word-limit
          placeholder="每行一条要补充的操作步骤"
        />
        <el-input
          v-model="note"
          maxlength="500"
          show-word-limit
          placeholder="为什么修订，例如：补充了漏掉的登录状态检查"
        />
        <div class="form-footer">
          <span class="form-hint">修订前会自动保存当前版本，可随时回滚。</span>
          <el-button
            type="primary"
            :loading="revising"
            :disabled="!canRevise"
            @click="submitRevision"
          >
            <el-icon><Plus /></el-icon>
            保存修订
          </el-button>
        </div>
      </section>

      <el-divider />

      <section class="history-section">
        <div class="section-heading">
          <div>
            <h3>历史版本</h3>
            <p>回滚也会生成一个新版本，因此回滚本身仍可撤销。</p>
          </div>
          <el-button size="small" text :loading="loadingHistory" @click="loadHistory">
            <el-icon><Refresh /></el-icon>
            刷新
          </el-button>
        </div>

        <div v-if="loadingHistory && history.length === 0" class="history-empty">
          正在读取历史版本...
        </div>
        <div v-else-if="history.length === 0" class="history-empty">
          暂无历史版本。完成第一次修订后会出现在这里。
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
              回滚到此版本
            </el-button>
          </div>
        </div>
      </section>
    </div>
  </el-dialog>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Plus, Refresh, RefreshLeft } from '@element-plus/icons-vue'
import { ElMessage } from 'element-plus/es/components/message/index'
import { ElMessageBox } from 'element-plus/es/components/message-box/index'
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
  return new Intl.DateTimeFormat('zh-CN', {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(timestamp))
}

async function loadHistory(): Promise<void> {
  if (!props.skill) return
  loadingHistory.value = true
  try {
    const result = await window.electronAPI.learning.getSkillHistory(props.skill.id)
    if (result.success) {
      history.value = result.data ?? []
    } else {
      ElMessage.error(result.error || '读取历史版本失败')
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
      ElMessage.error(result.error || '保存修订失败')
      return
    }
    additionsText.value = ''
    note.value = ''
    ElMessage.success(`已保存 rev-${result.data?.revision ?? ''}`)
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
      `恢复到 rev-${entry.revision}（${formatTime(entry.at)}）？当前内容会先保存为新的历史版本。`,
      '确认回滚',
      {
        confirmButtonText: '回滚',
        cancelButtonText: '取消',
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
      ElMessage.error(result.error || '回滚失败')
      return
    }
    ElMessage.success(`已回滚，并记录为 rev-${result.data?.revision ?? ''}`)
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
  font-size: 16px;
  color: var(--fg-primary);
}

.section-heading p,
.form-hint {
  margin: 0;
  color: var(--fg-secondary);
  font-size: 13px;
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
  border: 1px solid var(--border-color);
  border-radius: 8px;
}

.history-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  min-height: 52px;
  padding: 8px 12px;
  border-bottom: 1px solid var(--border-color);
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
  font-size: 13px;
}

.history-empty {
  padding: 24px;
  text-align: center;
  border: 1px dashed var(--border-color);
  border-radius: 8px;
}

@media (max-width: 720px) {
  .form-footer,
  .history-row {
    align-items: stretch;
    flex-direction: column;
  }
}
</style>
