<template>
  <div class="git-credentials">
    <header class="git-credentials__header">
      <div>
        <h2>{{ t('settings.gitCredentialsTitle') }}</h2>
        <p>{{ t('settings.gitCredentialsDesc') }}</p>
      </div>
      <button class="git-credentials__primary" type="button" @click="openCreate">
        <el-icon aria-hidden="true"><Plus /></el-icon>
        {{ t('settings.gitCredentialAdd') }}
      </button>
    </header>

    <p v-if="status && !status.encryptionAvailable" class="git-credentials__warning">
      {{ t('settings.gitCredentialEncryptionUnavailable') }}
    </p>
    <p v-else-if="status?.persistence?.status === 'protected'" class="git-credentials__warning">
      {{ t('settings.gitCredentialStoreProtected') }}
      <span v-if="status.persistence.error">{{ status.persistence.error }}</span>
    </p>

    <form
      v-if="apiAvailable && editorOpen"
      class="git-credentials__editor"
      data-testid="git-credential-editor"
      @submit.prevent="saveCredential"
    >
      <div class="git-credentials__editor-head">
        <div>
          <h3>{{ isEditing ? t('settings.gitCredentialRotate') : t('settings.gitCredentialAdd') }}</h3>
          <p>{{ t('settings.gitCredentialEditorHint') }}</p>
        </div>
        <button type="button" class="git-credentials__icon-button" :aria-label="t('common.cancel')" @click="closeEditor">
          <el-icon><Close /></el-icon>
        </button>
      </div>

      <div class="git-credentials__fields">
        <label>
          <span>{{ t('settings.gitCredentialLabel') }}</span>
          <input v-model.trim="form.label" :placeholder="t('settings.gitCredentialLabelPlaceholder')" maxlength="128" />
        </label>
        <label>
          <span>{{ t('settings.gitCredentialOrigin') }}</span>
          <input
            v-model.trim="form.origin"
            type="url"
            inputmode="url"
            placeholder="https://github.com"
            autocomplete="off"
            spellcheck="false"
            required
          />
        </label>
        <label>
          <span>{{ t('settings.gitCredentialPath') }}</span>
          <input
            v-model.trim="form.pathPrefix"
            placeholder="/organization/repository"
            autocomplete="off"
            spellcheck="false"
          />
          <small>{{ t('settings.gitCredentialPathHint') }}</small>
        </label>
        <label>
          <span>{{ t('settings.gitCredentialUsername') }}</span>
          <input
            v-model.trim="form.username"
            placeholder="x-access-token"
            autocomplete="username"
            spellcheck="false"
            required
          />
        </label>
        <label class="git-credentials__field--wide">
          <span>{{ t('settings.gitCredentialSecret') }}</span>
          <input
            v-model="form.secret"
            type="password"
            autocomplete="new-password"
            spellcheck="false"
            required
          />
          <small>{{ t('settings.gitCredentialSecretHint') }}</small>
        </label>
      </div>

      <p v-if="editorError" class="git-credentials__error" role="alert">{{ editorError }}</p>

      <div class="git-credentials__editor-actions">
        <button type="button" class="git-credentials__secondary" @click="closeEditor">
          {{ t('common.cancel') }}
        </button>
        <button
          type="submit"
          class="git-credentials__primary"
          :disabled="saving || status?.encryptionAvailable === false"
        >
          {{ saving ? t('settings.gitCredentialSaving') : t('settings.gitCredentialSave') }}
        </button>
      </div>
    </form>

    <div v-if="loading" class="git-credentials__empty">{{ t('common.loading') }}</div>
    <!-- inc-454: 降级环境提示 -->
    <div v-else-if="!apiAvailable" class="git-credentials__empty">
      {{ t('settings.gitCredentialApiUnavailable') }}
    </div>
    <div v-else-if="credentials.length === 0" class="git-credentials__empty">
      <el-icon :size="22" aria-hidden="true"><Key /></el-icon>
      <span>{{ t('settings.gitCredentialEmpty') }}</span>
    </div>
    <div v-else class="git-credentials__list">
      <article v-for="credential in credentials" :key="credential.id" class="git-credentials__item">
        <div class="git-credentials__item-head">
          <div class="git-credentials__item-title">
            <el-icon aria-hidden="true"><Key /></el-icon>
            <strong>{{ credential.label || credential.origin }}</strong>
            <span>{{ t('settings.gitCredentialStored') }}</span>
          </div>
          <div class="git-credentials__item-actions">
            <button type="button" :title="t('settings.gitCredentialRotate')" @click="openRotate(credential)">
              <el-icon><RefreshRight /></el-icon>
            </button>
            <button
              type="button"
              class="is-danger"
              :title="t('settings.gitCredentialRevoke')"
              @click="removeCredential(credential)"
            >
              <el-icon><Delete /></el-icon>
            </button>
          </div>
        </div>
        <dl>
          <div>
            <dt>{{ t('settings.gitCredentialScope') }}</dt>
            <dd>{{ credential.origin }}{{ credential.pathPrefix }}</dd>
          </div>
          <div>
            <dt>{{ t('settings.gitCredentialUsername') }}</dt>
            <dd>{{ credential.username }}</dd>
          </div>
          <div>
            <dt>{{ t('settings.gitCredentialUpdated') }}</dt>
            <dd>{{ formatTime(credential.updatedAt) }}</dd>
          </div>
        </dl>
      </article>
    </div>

    <p class="git-credentials__boundary">{{ t('settings.gitCredentialBoundary') }}</p>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { ElMessage } from 'element-plus/es/components/message/index'
import { ElMessageBox } from 'element-plus/es/components/message-box/index'
import { Close, Delete, Key, Plus, RefreshRight } from '@element-plus/icons-vue'
import type { GitCredentialStatus, GitCredentialSummary } from '@/types/electron-api'

const { t } = useI18n()

const credentials = ref<GitCredentialSummary[]>([])
const status = ref<GitCredentialStatus | null>(null)
const loading = ref(true)
// inc-454: Web 预览降级判定 —— 挂载守卫与模板开关同源
const apiAvailable = computed(() => typeof window.electronAPI?.gitCredentials?.list === 'function')
const saving = ref(false)
const editorOpen = ref(false)
const editorError = ref('')
const form = reactive({
  id: '',
  origin: '',
  pathPrefix: '/',
  username: 'x-access-token',
  secret: '',
  label: '',
})

const isEditing = computed(() => Boolean(form.id))

function resetForm(): void {
  form.id = ''
  form.origin = ''
  form.pathPrefix = '/'
  form.username = 'x-access-token'
  form.secret = ''
  form.label = ''
  editorError.value = ''
}

function openCreate(): void {
  resetForm()
  editorOpen.value = true
}

function openRotate(credential: GitCredentialSummary): void {
  resetForm()
  form.id = credential.id
  form.origin = credential.origin
  form.pathPrefix = credential.pathPrefix
  form.username = credential.username
  form.label = credential.label ?? ''
  editorOpen.value = true
}

function closeEditor(): void {
  editorOpen.value = false
  resetForm()
}

async function loadCredentials(): Promise<void> {
  // inc-454: 降级环境不发 IPC
  if (!apiAvailable.value) {
    loading.value = false
    return
  }
  loading.value = true
  try {
    const [listResult, statusResult] = await Promise.all([
      window.electronAPI.gitCredentials.list(),
      window.electronAPI.gitCredentials.status(),
    ])
    if (listResult.success && listResult.data) credentials.value = listResult.data
    if (statusResult.success && statusResult.data) status.value = statusResult.data
    if (!listResult.success && !statusResult.success) {
      editorError.value = listResult.error ?? statusResult.error ?? t('settings.gitCredentialLoadFailed')
    }
  } catch (error) {
    editorError.value = error instanceof Error ? error.message : t('settings.gitCredentialLoadFailed')
  } finally {
    loading.value = false
  }
}

async function saveCredential(): Promise<void> {
  if (saving.value) return
  editorError.value = ''
  if (!form.origin || !form.username || !form.secret) {
    editorError.value = t('settings.gitCredentialRequired')
    return
  }
  saving.value = true
  try {
    const result = await window.electronAPI.gitCredentials.save({
      ...(form.id ? { id: form.id } : {}),
      origin: form.origin,
      pathPrefix: form.pathPrefix || '/',
      username: form.username,
      secret: form.secret,
      ...(form.label ? { label: form.label } : {}),
    })
    if (!result.success) {
      editorError.value = result.error ?? t('settings.gitCredentialSaveFailed')
      return
    }
    closeEditor()
    await loadCredentials()
    ElMessage.success(t('settings.gitCredentialSaved'))
  } catch (error) {
    editorError.value = error instanceof Error ? error.message : t('settings.gitCredentialSaveFailed')
  } finally {
    saving.value = false
  }
}

async function removeCredential(credential: GitCredentialSummary): Promise<void> {
  try {
    await ElMessageBox.confirm(
      t('settings.gitCredentialRevokeConfirm', {
        label: credential.label || `${credential.origin}${credential.pathPrefix}`,
      }),
      t('settings.gitCredentialRevoke'),
      {
        type: 'warning',
        confirmButtonText: t('settings.gitCredentialRevoke'),
        cancelButtonText: t('common.cancel'),
      },
    )
  } catch {
    return
  }

  try {
    const result = await window.electronAPI.gitCredentials.remove(credential.id)
    if (!result.success) {
      ElMessage.error(result.error ?? t('settings.gitCredentialRemoveFailed'))
      return
    }
    if (form.id === credential.id) closeEditor()
    await loadCredentials()
    ElMessage.success(t('settings.gitCredentialRevoked'))
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : t('settings.gitCredentialRemoveFailed'))
  }
}

function formatTime(value: number): string {
  try {
    return new Date(value).toLocaleString()
  } catch {
    return String(value)
  }
}

onMounted(() => {
  void loadCredentials()
})
</script>

<style lang="scss" scoped>
.git-credentials {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  max-width: 760px;
}

.git-credentials__header,
.git-credentials__editor-head,
.git-credentials__item-head,
.git-credentials__editor-actions {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-3);
}

.git-credentials__header {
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

.git-credentials__primary,
.git-credentials__secondary,
.git-credentials__icon-button {
  font: inherit;
  cursor: pointer;
}

.git-credentials__primary,
.git-credentials__secondary {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-height: 32px;
  padding: 0 13px;
  border-radius: var(--radius-md);
  white-space: nowrap;
}

.git-credentials__primary {
  border: 1px solid var(--accent-base);
  background: var(--accent-base);
  color: #fff;
}

.git-credentials__primary:disabled {
  cursor: not-allowed;
  opacity: 0.55;
}

.git-credentials__secondary {
  border: 1px solid var(--border-base);
  background: var(--bg-elevated);
  color: var(--fg-primary);
}

.git-credentials__warning,
.git-credentials__error {
  margin: 0;
  padding: 9px 11px;
  border-radius: var(--radius-md);
  font-size: var(--font-size-caption-1);
  line-height: 1.55;
}

.git-credentials__warning {
  border: 1px solid color-mix(in srgb, var(--warning) 35%, transparent);
  background: color-mix(in srgb, var(--warning) 8%, transparent);
  color: var(--warning);
}

.git-credentials__error {
  border: 1px solid color-mix(in srgb, var(--danger) 35%, transparent);
  background: color-mix(in srgb, var(--danger) 10%, transparent);
  color: var(--danger);
}

.git-credentials__editor {
  padding: var(--space-3);
  border: 1px solid var(--border-base);
  border-radius: var(--radius-md);
  background: var(--bg-elevated);
}

.git-credentials__editor-head {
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

.git-credentials__icon-button,
.git-credentials__item-actions button {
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

.git-credentials__icon-button:hover,
.git-credentials__item-actions button:hover {
  border-color: var(--border-base);
  background: var(--bg-secondary);
  color: var(--fg-primary);
}

.git-credentials__item-actions {
  display: flex;
  gap: 2px;
}

.git-credentials__item-actions button.is-danger:hover {
  color: var(--danger);
}

.git-credentials__fields {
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

.git-credentials__field--wide {
  grid-column: 1 / -1;
}

.git-credentials__editor-actions {
  justify-content: flex-end;
  margin-top: var(--space-3);
}

.git-credentials__empty {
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

.git-credentials__list {
  display: flex;
  flex-direction: column;
  gap: var(--space-sm);
}

.git-credentials__item {
  padding: var(--space-3);
  border: 1px solid var(--border-base);
  border-radius: var(--radius-md);
  background: var(--bg-elevated);

  dl {
    display: grid;
    grid-template-columns: minmax(0, 2fr) minmax(100px, 1fr) minmax(120px, 1fr);
    gap: var(--space-3);
    margin: var(--space-3) 0 0;
  }

  dt {
    margin-bottom: 3px;
    font-size: var(--font-size-caption-2);
    color: var(--fg-tertiary);
    text-transform: uppercase;
    letter-spacing: 0.04em;
  }

  dd {
    margin: 0;
    overflow-wrap: anywhere;
    font-family: var(--font-family-mono);
    font-size: var(--font-size-caption-2);
    line-height: 1.5;
    color: var(--fg-secondary);
  }
}

.git-credentials__item-title {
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

.git-credentials__boundary {
  margin: 0;
  font-size: var(--font-size-caption-2);
  line-height: 1.6;
  color: var(--fg-tertiary);
}

@media (max-width: 720px) {
  .git-credentials__fields,
  .git-credentials__item dl {
    grid-template-columns: 1fr;
  }

  .git-credentials__field--wide {
    grid-column: auto;
  }
}
</style>
