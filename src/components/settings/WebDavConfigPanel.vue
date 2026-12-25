<template>
  <div class="webdav-config">
    <header class="webdav-config__header">
      <div>
        <h2>{{ t('settings.webdavTitle') }}</h2>
        <p>{{ t('settings.webdavDesc') }}</p>
      </div>
      <span v-if="loading" class="webdav-config__badge">{{ t('common.loading') }}</span>
      <span v-else-if="configured" class="webdav-config__badge">{{ t('settings.webdavConfigured') }}</span>
      <span v-else class="webdav-config__badge is-empty">{{ t('settings.webdavUnconfigured') }}</span>
    </header>

    <div class="webdav-config__master">
      <el-switch v-model="enabled" :aria-label="t('settings.webdavEnabled')" @change="onToggleEnabled" />
      <span>{{ t('settings.webdavEnabled') }}</span>
      <button
        v-if="configured && !loading"
        type="button"
        class="webdav-config__danger"
        data-testid="webdav-revoke"
        :disabled="revoking"
        @click="revokeAccount"
      >
        {{ revoking ? t('common.loading') : t('settings.webdavRevoke') }}
      </button>
    </div>

    <div v-if="loading" class="webdav-config__empty">{{ t('common.loading') }}</div>

    <!-- inc-454: 降级环境提示(替代挂载 IPC 失败的裸报错) -->
    <div v-else-if="!apiAvailable" class="webdav-config__empty">
      {{ t('settings.webdavApiUnavailable') }}
    </div>

    <form
      v-else
      class="webdav-config__editor"
      data-testid="webdav-account-editor"
      @submit.prevent="saveFromForm"
    >
      <div class="webdav-config__editor-head">
        <div>
          <h3>{{ t('settings.webdavAccount') }}</h3>
          <p>{{ t('settings.webdavHint') }}</p>
        </div>
      </div>

      <div class="webdav-config__fields">
        <label class="webdav-config__field--wide">
          <span>{{ t('settings.webdavServerUrl') }}</span>
          <input
            v-model.trim="form.serverUrl"
            type="text"
            inputmode="url"
            :placeholder="t('settings.webdavServerUrlPlaceholder')"
            autocomplete="off"
            spellcheck="false"
            required
          />
        </label>
        <label>
          <span>{{ t('settings.webdavUsername') }}</span>
          <input
            v-model.trim="form.username"
            type="text"
            inputmode="email"
            :placeholder="t('settings.webdavUsernamePlaceholder')"
            autocomplete="off"
            spellcheck="false"
            required
          />
        </label>
        <label>
          <span>{{ t('settings.webdavLabel') }}</span>
          <input v-model.trim="form.label" type="text" :placeholder="t('settings.webdavLabelPlaceholder')" maxlength="128" />
        </label>
        <label class="webdav-config__field--wide">
          <span>{{ t('settings.webdavPassword') }}</span>
          <input
            v-model="form.password"
            type="password"
            :placeholder="t('settings.webdavPasswordPlaceholder')"
            autocomplete="new-password"
            spellcheck="false"
          />
          <small>{{ hasPassword ? t('settings.webdavPasswordKeep') : t('settings.webdavPasswordHint') }}</small>
        </label>
      </div>

      <p v-if="formError" class="webdav-config__error" role="alert">{{ formError }}</p>
      <p v-if="testResult" class="webdav-config__test-result">{{ testResult }}</p>

      <div class="webdav-config__editor-actions">
        <button type="button" class="webdav-config__secondary" :disabled="testing || saving" @click="runTest">
          {{ testing ? t('common.loading') : t('settings.webdavTest') }}
        </button>
        <button type="submit" class="webdav-config__primary" :disabled="saving">
          {{ saving ? t('settings.webdavSaving') : t('settings.webdavSave') }}
        </button>
      </div>
    </form>

    <p class="webdav-config__boundary">{{ t('settings.webdavBoundary') }}</p>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { ElMessage } from 'element-plus/es/components/message/index'
import { ElMessageBox } from 'element-plus/es/components/message-box/index'
import type { WebDavAccountView } from '@/types/electron-api'

const { t } = useI18n()

const account = ref<WebDavAccountView | null>(null)
const enabled = ref(true)
const loading = ref(true)
// inc-454: Web 预览(window.electronAPI 缺失)降级判定 —— 挂载守卫与模板开关同源
const apiAvailable = computed(() => typeof window.electronAPI?.connectorWebDav?.get === 'function')
const saving = ref(false)
const testing = ref(false)
const revoking = ref(false)
const formError = ref('')
const testResult = ref('')
const form = reactive({ serverUrl: '', username: '', password: '', label: '' })

const hasPassword = computed(() => Boolean(account.value && account.value.hasPassword))
const configured = computed(() => Boolean(account.value && account.value.configured))

function applyView(view: WebDavAccountView): void {
  account.value = view
  enabled.value = view.enabled !== false
  form.serverUrl = view.serverUrl ?? ''
  form.username = view.username ?? ''
  form.label = view.label ?? ''
  form.password = ''
}

async function loadConfig(): Promise<void> {
  // inc-454: 降级环境不发 IPC, 避免裸 TypeError 与误导错误文案
  if (!apiAvailable.value) {
    loading.value = false
    return
  }
  loading.value = true
  try {
    const result = await window.electronAPI.connectorWebDav.get()
    if (result.success && result.data) {
      applyView(result.data)
    } else if (!result.success) {
      formError.value = result.error ?? t('settings.webdavLoadFailed')
    }
  } catch (error) {
    formError.value = error instanceof Error ? error.message : t('settings.webdavLoadFailed')
  } finally {
    loading.value = false
  }
}

/** 保存输入：字段全部可选；省略字段由后端保留已存值（与 connectorWebDav.save 签名对齐） */
interface WebDavSaveInput {
  enabled?: boolean
  serverUrl?: string
  username?: string
  password?: string
  label?: string
}

async function persist(input: WebDavSaveInput): Promise<boolean> {
  saving.value = true
  try {
    const result = await window.electronAPI.connectorWebDav.save(input)
    if (!result.success) {
      formError.value = result.error ?? t('settings.webdavSaveFailed')
      ElMessage.error(formError.value)
      return false
    }
    if (result.data) {
      applyView(result.data)
      testResult.value = ''
    }
    return true
  } catch (error) {
    formError.value = error instanceof Error ? error.message : t('settings.webdavSaveFailed')
    ElMessage.error(formError.value)
    return false
  } finally {
    saving.value = false
  }
}

async function saveFromForm(): Promise<void> {
  if (saving.value) return
  formError.value = ''
  const serverUrl = form.serverUrl.trim()
  const username = form.username.trim()
  if (!serverUrl || !username) {
    formError.value = t('settings.webdavRequired')
    return
  }
  if (!hasPassword.value && !form.password) {
    formError.value = t('settings.webdavPasswordRequired')
    return
  }
  const input: WebDavSaveInput = {
    enabled: enabled.value,
    serverUrl,
    username,
    ...(form.password ? { password: form.password } : {}),
    ...(form.label.trim() ? { label: form.label.trim() } : {}),
  }
  const ok = await persist(input)
  if (ok) {
    ElMessage.success(t('settings.webdavSaved'))
  }
}

async function onToggleEnabled(next: boolean): Promise<void> {
  // 仅开关保存：不携带账号字段，后端保留已存账号与口令
  const ok = await persist({ enabled: next })
  if (!ok) enabled.value = !next
}

async function runTest(): Promise<void> {
  testing.value = true
  formError.value = ''
  try {
    const serverUrl = form.serverUrl.trim()
    const username = form.username.trim()
    if (!serverUrl || !username) {
      testResult.value = t('settings.webdavRequired')
      return
    }
    const result = await window.electronAPI.connectorWebDav.test({
      serverUrl,
      username,
      ...(form.password ? { password: form.password } : {}),
    })
    if (result.success && result.data) {
      testResult.value = t('settings.webdavTestOk', { count: result.data.entryCount })
    } else {
      testResult.value = result.error ?? t('settings.webdavTestFailed')
    }
  } catch (error) {
    testResult.value = error instanceof Error ? error.message : t('settings.webdavTestFailed')
  } finally {
    testing.value = false
  }
}

/** inc-63 撤销授权：确认后清除主进程凭据并回空视图（configured=false），需重新配置才能恢复 */
async function revokeAccount(): Promise<void> {
  try {
    await ElMessageBox.confirm(
      t('settings.webdavRevokeConfirm'),
      t('settings.webdavRevoke'),
      {
        type: 'warning',
        confirmButtonText: t('settings.webdavRevoke'),
        cancelButtonText: t('common.cancel'),
      },
    )
  } catch {
    return
  }
  revoking.value = true
  try {
    const result = await window.electronAPI.connectorWebDav.revoke()
    if (result.success && result.data) {
      applyView(result.data)
      formError.value = ''
      testResult.value = ''
      ElMessage.success(t('settings.webdavRevoked'))
    } else {
      ElMessage.error(result.error ?? t('settings.webdavRevokeFailed'))
    }
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : t('settings.webdavRevokeFailed'))
  } finally {
    revoking.value = false
  }
}

onMounted(() => {
  void loadConfig()
})
</script>

<style lang="scss" scoped>
.webdav-config {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  max-width: 760px;
}

.webdav-config__header,
.webdav-config__editor-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-3);
}

.webdav-config__header {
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

.webdav-config__badge {
  flex: none;
  padding: 2px 9px;
  border: 1px solid var(--border-base);
  border-radius: var(--radius-pill);
  background: var(--bg-secondary);
  font-size: var(--font-size-caption-2);
  color: var(--fg-secondary);
}

.webdav-config__badge.is-empty {
  color: var(--fg-tertiary);
}

.webdav-config__master {
  display: flex;
  align-items: center;
  gap: var(--space-sm);
  font-size: var(--font-size-callout);
  color: var(--fg-secondary);
}

.webdav-config__danger {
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

.webdav-config__danger:disabled {
  cursor: not-allowed;
  opacity: 0.55;
}

.webdav-config__primary,
.webdav-config__secondary {
  font: inherit;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-height: 32px;
  padding: 0 13px;
  border-radius: var(--radius-md);
  white-space: nowrap;
}

.webdav-config__primary {
  border: 1px solid var(--accent-base);
  background: var(--accent-base);
  color: #fff;
}

.webdav-config__primary:disabled,
.webdav-config__secondary:disabled {
  cursor: not-allowed;
  opacity: 0.55;
}

.webdav-config__secondary {
  border: 1px solid var(--border-base);
  background: var(--bg-elevated);
  color: var(--fg-primary);
}

.webdav-config__error,
.webdav-config__test-result {
  margin: 0;
  padding: 9px 11px;
  border-radius: var(--radius-md);
  font-size: var(--font-size-caption-1);
  line-height: 1.55;
}

.webdav-config__error {
  border: 1px solid color-mix(in srgb, var(--danger) 35%, transparent);
  background: color-mix(in srgb, var(--danger) 10%, transparent);
  color: var(--danger);
}

.webdav-config__test-result {
  border: 1px solid var(--border-base);
  background: var(--bg-secondary);
  color: var(--fg-secondary);
}

.webdav-config__editor {
  padding: var(--space-3);
  border: 1px solid var(--border-base);
  border-radius: var(--radius-md);
  background: var(--bg-elevated);
}

.webdav-config__editor-head {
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

.webdav-config__fields {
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

.webdav-config__field--wide {
  grid-column: 1 / -1;
}

.webdav-config__editor-actions {
  display: flex;
  justify-content: flex-end;
  gap: var(--space-sm);
  margin-top: var(--space-3);

  .webdav-config__secondary {
    margin-right: auto;
  }
}

.webdav-config__empty {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 120px;
  border: 1px dashed var(--border-base);
  border-radius: var(--radius-md);
  color: var(--fg-tertiary);
  font-size: var(--font-size-caption-1);
}

.webdav-config__boundary {
  margin: 0;
  font-size: var(--font-size-caption-2);
  line-height: 1.6;
  color: var(--fg-tertiary);
}

@media (max-width: 720px) {
  .webdav-config__fields {
    grid-template-columns: 1fr;
  }

  .webdav-config__field--wide {
    grid-column: auto;
  }
}
</style>