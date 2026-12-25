<template>
  <div class="calendar-config">
    <header class="calendar-config__header">
      <div>
        <h2>{{ t('settings.calendarTitle') }}</h2>
        <p>{{ t('settings.calendarDesc') }}</p>
      </div>
      <button class="calendar-config__primary" type="button" @click="openCreate">
        <el-icon aria-hidden="true"><Plus /></el-icon>
        {{ t('settings.calendarAdd') }}
      </button>
    </header>

    <div class="calendar-config__master">
      <el-switch v-model="enabled" :aria-label="t('settings.calendarEnabled')" @change="onToggleEnabled" />
      <span>{{ t('settings.calendarEnabled') }}</span>
      <button
        v-if="sources.length > 0 && !loading"
        type="button"
        class="calendar-config__danger"
        data-testid="calendar-revoke"
        :disabled="revoking"
        @click="revokeAccess"
      >
        {{ revoking ? t('common.loading') : t('settings.calendarRevoke') }}
      </button>
    </div>

    <form
      v-if="apiAvailable && editorOpen"
      class="calendar-config__editor"
      data-testid="calendar-source-editor"
      @submit.prevent="saveFromEditor"
    >
      <div class="calendar-config__editor-head">
        <div>
          <h3>{{ isEditing ? t('settings.calendarEdit') : t('settings.calendarAdd') }}</h3>
          <p>{{ t('settings.calendarUrlHint') }}</p>
        </div>
        <button type="button" class="calendar-config__icon-button" :aria-label="t('common.cancel')" @click="closeEditor">
          <el-icon><Close /></el-icon>
        </button>
      </div>

      <div class="calendar-config__fields">
        <label class="calendar-config__field--wide">
          <span>{{ t('settings.calendarUrl') }}</span>
          <input
            v-model.trim="form.url"
            type="url"
            inputmode="url"
            :placeholder="t('settings.calendarUrlPlaceholder')"
            autocomplete="off"
            spellcheck="false"
            required
          />
        </label>
        <label>
          <span>{{ t('settings.calendarLabel') }}</span>
          <input v-model.trim="form.label" :placeholder="t('settings.calendarLabelPlaceholder')" maxlength="128" />
        </label>
        <label>
          <span>{{ t('settings.calendarUsername') }}</span>
          <input
            v-model.trim="form.username"
            :placeholder="t('settings.calendarUsernamePlaceholder')"
            autocomplete="off"
            spellcheck="false"
          />
        </label>
        <label class="calendar-config__field--wide">
          <span>{{ t('settings.calendarPassword') }}</span>
          <input
            v-model="form.password"
            type="password"
            :placeholder="t('settings.calendarPasswordPlaceholder')"
            autocomplete="new-password"
            spellcheck="false"
          />
          <small>{{ editingHasPassword ? t('settings.calendarPasswordKeep') : t('settings.calendarPasswordHint') }}</small>
        </label>
      </div>

      <p v-if="editorError" class="calendar-config__error" role="alert">{{ editorError }}</p>
      <p v-if="testResult" class="calendar-config__test-result">{{ testResult }}</p>

      <div class="calendar-config__editor-actions">
        <button type="button" class="calendar-config__secondary" :disabled="testing" @click="testFromEditor">
          {{ testing ? t('common.loading') : t('settings.calendarTest') }}
        </button>
        <button type="button" class="calendar-config__secondary" @click="closeEditor">
          {{ t('common.cancel') }}
        </button>
        <button type="submit" class="calendar-config__primary" :disabled="saving">
          {{ saving ? t('settings.calendarSaving') : t('settings.calendarSave') }}
        </button>
      </div>
    </form>

    <div v-if="loading" class="calendar-config__empty">{{ t('common.loading') }}</div>
    <!-- inc-454: 降级环境提示 -->
    <div v-else-if="!apiAvailable" class="calendar-config__empty">
      {{ t('settings.calendarApiUnavailable') }}
    </div>
    <div v-else-if="sources.length === 0" class="calendar-config__empty">
      <el-icon :size="22" aria-hidden="true"><Calendar /></el-icon>
      <span>{{ t('settings.calendarEmpty') }}</span>
    </div>
    <div v-else class="calendar-config__list">
      <article v-for="(source, index) in sources" :key="source.id || source.url" class="calendar-config__item">
        <div class="calendar-config__item-head">
          <div class="calendar-config__item-title">
            <el-icon aria-hidden="true"><Calendar /></el-icon>
            <strong>{{ source.label || source.url }}</strong>
            <span v-if="source.hasPassword">{{ t('settings.calendarPasswordSet') }}</span>
          </div>
          <div class="calendar-config__item-actions">
            <button type="button" :title="t('settings.calendarTest')" :disabled="testing" @click="testSource(index)">
              <el-icon><Connection /></el-icon>
            </button>
            <button type="button" :title="t('settings.calendarEdit')" @click="openEdit(index)">
              <el-icon><Edit /></el-icon>
            </button>
            <button type="button" class="is-danger" :title="t('settings.calendarDelete')" @click="removeSource(index)">
              <el-icon><Delete /></el-icon>
            </button>
          </div>
        </div>
        <p class="calendar-config__item-url">{{ source.url }}</p>
        <p v-if="testResults[index]" class="calendar-config__item-test">{{ testResults[index] }}</p>
      </article>
    </div>

    <p class="calendar-config__boundary">{{ t('settings.calendarBoundary') }}</p>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { ElMessage } from 'element-plus/es/components/message/index'
import { ElMessageBox } from 'element-plus/es/components/message-box/index'
import { Calendar, Close, Connection, Delete, Edit, Plus } from '@element-plus/icons-vue'
import type { CalendarSourceView } from '@/types/electron-api'

const { t } = useI18n()

const sources = ref<CalendarSourceView[]>([])
const enabled = ref(true)
const cacheTtlMs = ref<number | undefined>(undefined)
const loading = ref(true)
// inc-454: Web 预览降级判定 —— 挂载守卫与模板开关同源
const apiAvailable = computed(() => typeof window.electronAPI?.connectorCalendar?.get === 'function')
const saving = ref(false)
const testing = ref(false)
const revoking = ref(false)
const editorOpen = ref(false)
const editingIndex = ref(-1)
const editorError = ref('')
const testResult = ref('')
const testResults = ref<Record<number, string>>({})
const form = reactive({ url: '', label: '', username: '', password: '' })

const isEditing = computed(() => editingIndex.value >= 0)
const editingHasPassword = computed(() => {
  const s = sources.value[editingIndex.value]
  return Boolean(s && s.hasPassword)
})

function resetForm(): void {
  form.url = ''
  form.label = ''
  form.username = ''
  form.password = ''
  editorError.value = ''
  testResult.value = ''
  editingIndex.value = -1
}

function openCreate(): void {
  resetForm()
  editorOpen.value = true
}

function openEdit(index: number): void {
  const s = sources.value[index]
  if (!s) return
  resetForm()
  form.url = s.url
  form.label = s.label ?? ''
  form.username = s.username ?? ''
  editingIndex.value = index
  editorOpen.value = true
}

function closeEditor(): void {
  editorOpen.value = false
  resetForm()
}

/** 脱敏视图转保存入参：去掉 hasPassword，口令交由后端按 url 合并 */
function toInput(s: CalendarSourceView): { id?: string; url: string; label?: string; username?: string } {
  return {
    ...(s.id ? { id: s.id } : {}),
    url: s.url,
    ...(s.label ? { label: s.label } : {}),
    ...(s.username ? { username: s.username } : {}),
  }
}

async function loadConfig(): Promise<void> {
  // inc-454: 降级环境不发 IPC
  if (!apiAvailable.value) {
    loading.value = false
    return
  }
  loading.value = true
  try {
    const result = await window.electronAPI.connectorCalendar.get()
    if (result.success && result.data) {
      sources.value = result.data.sources ?? []
      enabled.value = result.data.enabled !== false
      cacheTtlMs.value = result.data.cacheTtlMs
    } else if (!result.success) {
      editorError.value = result.error ?? t('settings.calendarLoadFailed')
    }
  } catch (error) {
    editorError.value = error instanceof Error ? error.message : t('settings.calendarLoadFailed')
  } finally {
    loading.value = false
  }
}

async function persist(
  nextSources: Array<{ id?: string; url: string; label?: string; username?: string; password?: string }>,
  nextEnabled?: boolean,
): Promise<boolean> {
  saving.value = true
  try {
    const result = await window.electronAPI.connectorCalendar.save({
      enabled: nextEnabled ?? enabled.value,
      ...(cacheTtlMs.value ? { cacheTtlMs: cacheTtlMs.value } : {}),
      sources: nextSources,
    })
    if (!result.success) {
      editorError.value = result.error ?? t('settings.calendarSaveFailed')
      ElMessage.error(editorError.value)
      return false
    }
    if (result.data) {
      sources.value = result.data.sources ?? []
      enabled.value = result.data.enabled !== false
      cacheTtlMs.value = result.data.cacheTtlMs
      testResults.value = {}
    }
    return true
  } catch (error) {
    editorError.value = error instanceof Error ? error.message : t('settings.calendarSaveFailed')
    ElMessage.error(editorError.value)
    return false
  } finally {
    saving.value = false
  }
}

async function saveFromEditor(): Promise<void> {
  if (saving.value) return
  editorError.value = ''
  const url = form.url.trim()
  if (!url) {
    editorError.value = t('settings.calendarRequired')
    return
  }
  const next = sources.value.map(toInput)
  const entry = {
    url,
    ...(form.label.trim() ? { label: form.label.trim() } : {}),
    ...(form.username.trim() ? { username: form.username.trim() } : {}),
    ...(form.password ? { password: form.password } : {}),
  }
  if (editingIndex.value >= 0) {
    const prev = sources.value[editingIndex.value]
    next[editingIndex.value] = { ...(prev && prev.id ? { id: prev.id } : {}), ...entry }
  } else {
    next.push(entry)
  }
  const ok = await persist(next)
  if (ok) {
    closeEditor()
    ElMessage.success(t('settings.calendarSaved'))
  }
}

async function onToggleEnabled(next: boolean): Promise<void> {
  const target = sources.value.map(toInput)
  const ok = await persist(target, next)
  if (!ok) enabled.value = !next
}

async function removeSource(index: number): Promise<void> {
  const s = sources.value[index]
  if (!s) return
  try {
    await ElMessageBox.confirm(
      t('settings.calendarDeleteConfirm', { label: s.label || s.url }),
      t('settings.calendarDelete'),
      {
        type: 'warning',
        confirmButtonText: t('settings.calendarDelete'),
        cancelButtonText: t('common.cancel'),
      },
    )
  } catch {
    return
  }
  const next = sources.value.filter((_, i) => i !== index).map(toInput)
  const ok = await persist(next)
  if (ok) {
    if (editingIndex.value === index) closeEditor()
    else if (editingIndex.value > index) editingIndex.value -= 1
    ElMessage.success(t('settings.calendarSaved'))
  }
}

async function runTest(url: string, username?: string, password?: string): Promise<string> {
  testing.value = true
  try {
    const result = await window.electronAPI.connectorCalendar.test({
      url,
      ...(username ? { username } : {}),
      ...(password ? { password } : {}),
    })
    if (result.success && result.data) {
      return t('settings.calendarTestOk', { count: result.data.eventCount })
    }
    return result.error ?? t('settings.calendarTestFailed')
  } catch (error) {
    return error instanceof Error ? error.message : t('settings.calendarTestFailed')
  } finally {
    testing.value = false
  }
}

async function testSource(index: number): Promise<void> {
  const s = sources.value[index]
  if (!s) return
  const message = await runTest(s.url, s.username)
  testResults.value = { ...testResults.value, [index]: message }
}

async function testFromEditor(): Promise<void> {
  const url = form.url.trim()
  if (!url) {
    editorError.value = t('settings.calendarRequired')
    return
  }
  editorError.value = ''
  testResult.value = await runTest(url, form.username.trim() || undefined, form.password || undefined)
}

/** inc-63 撤销授权：确认后清空全部订阅源与口令（唯一主动清除凭据入口），回空列表并关闭编辑器 */
async function revokeAccess(): Promise<void> {
  try {
    await ElMessageBox.confirm(
      t('settings.calendarRevokeConfirm'),
      t('settings.calendarRevoke'),
      {
        type: 'warning',
        confirmButtonText: t('settings.calendarRevoke'),
        cancelButtonText: t('common.cancel'),
      },
    )
  } catch {
    return
  }
  revoking.value = true
  try {
    const result = await window.electronAPI.connectorCalendar.revoke()
    if (result.success && result.data) {
      sources.value = result.data.sources ?? []
      enabled.value = result.data.enabled !== false
      cacheTtlMs.value = result.data.cacheTtlMs
      closeEditor()
      testResults.value = {}
      ElMessage.success(t('settings.calendarRevoked'))
    } else {
      ElMessage.error(result.error ?? t('settings.calendarRevokeFailed'))
    }
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : t('settings.calendarRevokeFailed'))
  } finally {
    revoking.value = false
  }
}

onMounted(() => {
  void loadConfig()
})
</script>

<style lang="scss" scoped>
.calendar-config {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  max-width: 760px;
}

.calendar-config__header,
.calendar-config__editor-head,
.calendar-config__item-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-3);
}

.calendar-config__header {
  align-items: center;

  h2 {
    margin: 0 0 4px;
    font-size: var(--font-size-title-3);
    font-weight: var(--font-weight-semibold);
    color: var(--fg-primary);
  }

  p {
    margin: 0;
    font-size: var(--font-size-caption-1);
    line-height: 1.6;
    color: var(--fg-tertiary);
  }
}

.calendar-config__master {
  display: flex;
  align-items: center;
  gap: var(--space-sm);
  font-size: var(--font-size-callout);
  color: var(--fg-secondary);
}

.calendar-config__danger {
  margin-left: auto;
  font: inherit;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 30px;
  padding: 0 12px;
  border: 1px solid color-mix(in srgb, var(--danger) 35%, transparent);
  border-radius: var(--radius-md);
  background: transparent;
  color: var(--danger);
  white-space: nowrap;
}

.calendar-config__danger:disabled {
  cursor: not-allowed;
  opacity: 0.55;
}

.calendar-config__primary,
.calendar-config__secondary,
.calendar-config__icon-button {
  font: inherit;
  cursor: pointer;
}

.calendar-config__primary,
.calendar-config__secondary {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-height: 32px;
  padding: 0 13px;
  border-radius: var(--radius-md);
  white-space: nowrap;
}

.calendar-config__primary {
  border: 1px solid var(--accent-base);
  background: var(--accent-base);
  color: #fff;
}

.calendar-config__primary:disabled {
  cursor: not-allowed;
  opacity: 0.55;
}

.calendar-config__secondary {
  border: 1px solid var(--border-base);
  background: var(--bg-elevated);
  color: var(--fg-primary);
}

.calendar-config__secondary:disabled {
  cursor: not-allowed;
  opacity: 0.55;
}

.calendar-config__error,
.calendar-config__test-result {
  margin: 0;
  padding: 9px 11px;
  border-radius: var(--radius-md);
  font-size: var(--font-size-caption-1);
  line-height: 1.55;
}

.calendar-config__error {
  border: 1px solid color-mix(in srgb, var(--danger) 35%, transparent);
  background: color-mix(in srgb, var(--danger) 10%, transparent);
  color: var(--danger);
}

.calendar-config__test-result {
  border: 1px solid var(--border-base);
  background: var(--bg-secondary);
  color: var(--fg-secondary);
}

.calendar-config__editor {
  padding: var(--space-3);
  border: 1px solid var(--border-base);
  border-radius: var(--radius-md);
  background: var(--bg-elevated);
}

.calendar-config__editor-head {
  margin-bottom: var(--space-3);

  h3 {
    margin: 0 0 3px;
    font-size: var(--font-size-body);
    color: var(--fg-primary);
  }

  p {
    margin: 0;
    font-size: var(--font-size-caption-1);
    line-height: 1.6;
    color: var(--fg-tertiary);
  }
}

.calendar-config__icon-button,
.calendar-config__item-actions button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--fg-tertiary);
}

.calendar-config__icon-button:hover,
.calendar-config__item-actions button:hover {
  border-color: var(--border-base);
  background: var(--bg-secondary);
  color: var(--fg-primary);
}

.calendar-config__item-actions {
  display: flex;
  gap: 2px;
}

.calendar-config__item-actions button:disabled {
  cursor: not-allowed;
  opacity: 0.55;
}

.calendar-config__item-actions button.is-danger:hover {
  color: var(--danger);
}

.calendar-config__fields {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--space-3);

  label {
    display: flex;
    flex-direction: column;
    gap: 5px;
    min-width: 0;
    font-size: var(--font-size-caption-1);
    color: var(--fg-secondary);
  }

  input {
    width: 100%;
    min-height: 34px;
    padding: 0 10px;
    border: 1px solid var(--border-base);
    border-radius: var(--radius-sm);
    outline: none;
    background: var(--bg-secondary);
    color: var(--fg-primary);
    font: inherit;
    box-sizing: border-box;
  }

  input:focus {
    border-color: var(--accent-base);
    box-shadow: 0 0 0 1px var(--accent-base);
  }

  small {
    font-size: var(--font-size-caption-2);
    line-height: 1.5;
    color: var(--fg-tertiary);
  }
}

.calendar-config__field--wide {
  grid-column: 1 / -1;
}

.calendar-config__editor-actions {
  display: flex;
  justify-content: flex-end;
  gap: var(--space-sm);
  margin-top: var(--space-3);

  .calendar-config__secondary:first-child {
    margin-right: auto;
  }
}

.calendar-config__empty {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  min-height: 120px;
  border: 1px dashed var(--border-base);
  border-radius: var(--radius-md);
  color: var(--fg-tertiary);
  font-size: var(--font-size-caption-1);
}

.calendar-config__list {
  display: flex;
  flex-direction: column;
  gap: var(--space-sm);
}

.calendar-config__item {
  padding: var(--space-3);
  border: 1px solid var(--border-base);
  border-radius: var(--radius-md);
  background: var(--bg-elevated);
}

.calendar-config__item-title {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;

  strong {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: var(--font-size-callout);
    color: var(--fg-primary);
  }

  span {
    flex: none;
    padding: 1px 6px;
    border: 1px solid var(--border-base);
    border-radius: var(--radius-pill);
    font-size: var(--font-size-caption-2);
    color: var(--fg-tertiary);
  }
}

.calendar-config__item-url {
  margin: var(--space-sm) 0 0;
  overflow-wrap: anywhere;
  font-family: var(--font-family-mono);
  font-size: var(--font-size-caption-2);
  line-height: 1.5;
  color: var(--fg-secondary);
}

.calendar-config__item-test {
  margin: var(--space-sm) 0 0;
  font-size: var(--font-size-caption-2);
  line-height: 1.5;
  color: var(--fg-tertiary);
}

.calendar-config__boundary {
  margin: 0;
  font-size: var(--font-size-caption-2);
  line-height: 1.6;
  color: var(--fg-tertiary);
}

@media (max-width: 720px) {
  .calendar-config__fields {
    grid-template-columns: 1fr;
  }

  .calendar-config__field--wide {
    grid-column: auto;
  }
}
</style>
