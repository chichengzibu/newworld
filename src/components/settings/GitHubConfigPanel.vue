<template>
  <div class="github-config">
    <header class="github-config__header">
      <div>
        <h2>{{ t('settings.githubTitle') }}</h2>
        <p>{{ t('settings.githubDesc') }}</p>
      </div>
      <span v-if="loading" class="github-config__badge">{{ t('common.loading') }}</span>
      <span v-else-if="configured" class="github-config__badge">{{ t('settings.githubConfigured') }}</span>
      <span v-else class="github-config__badge is-empty">{{ t('settings.githubUnconfigured') }}</span>
    </header>

    <div class="github-config__master">
      <el-switch v-model="enabled" :aria-label="t('settings.githubEnabled')" @change="onToggleEnabled" />
      <span>{{ t('settings.githubEnabled') }}</span>
      <button
        v-if="configured && !loading"
        type="button"
        class="github-config__danger"
        data-testid="github-revoke"
        :disabled="revoking"
        @click="revokeAccount"
      >
        {{ revoking ? t('common.loading') : t('settings.githubRevoke') }}
      </button>
    </div>

    <div v-if="loading" class="github-config__empty">{{ t('common.loading') }}</div>

    <!-- inc-454: 降级环境提示 -->
    <div v-else-if="!apiAvailable" class="github-config__empty">
      {{ t('settings.githubApiUnavailable') }}
    </div>

    <form
      v-else
      class="github-config__editor"
      data-testid="github-account-editor"
      @submit.prevent="saveFromForm"
    >
      <div class="github-config__editor-head">
        <div>
          <h3>{{ t('settings.githubAccount') }}</h3>
          <p>{{ t('settings.githubHint') }}</p>
        </div>
      </div>

      <div class="github-config__fields">
        <label class="github-config__field--wide">
          <span>{{ t('settings.githubToken') }}</span>
          <input
            v-model="form.token"
            type="password"
            :placeholder="t('settings.githubTokenPlaceholder')"
            autocomplete="new-password"
            spellcheck="false"
          />
          <small>{{ hasToken ? t('settings.githubTokenKeep') : t('settings.githubTokenHint') }}</small>
        </label>
        <label>
          <span>{{ t('settings.githubLabel') }}</span>
          <input v-model.trim="form.label" type="text" :placeholder="t('settings.githubLabelPlaceholder')" maxlength="128" />
        </label>
        <label>
          <span>{{ t('settings.githubDefaultOwner') }}</span>
          <input
            v-model.trim="form.defaultOwner"
            type="text"
            :placeholder="t('settings.githubDefaultOwnerPlaceholder')"
            autocomplete="off"
            spellcheck="false"
          />
        </label>
        <label class="github-config__field--wide">
          <span>{{ t('settings.githubDefaultRepo') }}</span>
          <input
            v-model.trim="form.defaultRepo"
            type="text"
            :placeholder="t('settings.githubDefaultRepoPlaceholder')"
            autocomplete="off"
            spellcheck="false"
          />
        </label>
      </div>

      <p v-if="formError" class="github-config__error" role="alert">{{ formError }}</p>
      <p v-if="testResult" class="github-config__test-result">{{ testResult }}</p>

      <div class="github-config__editor-actions">
        <button type="button" class="github-config__secondary" :disabled="testing || saving" @click="runTest">
          {{ testing ? t('common.loading') : t('settings.githubTest') }}
        </button>
        <button type="submit" class="github-config__primary" :disabled="saving">
          {{ saving ? t('settings.githubSaving') : t('settings.githubSave') }}
        </button>
      </div>
    </form>

    <p class="github-config__boundary">{{ t('settings.githubBoundary') }}</p>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { ElMessage } from 'element-plus/es/components/message/index'
import { ElMessageBox } from 'element-plus/es/components/message-box/index'
import type { GitHubAccountView } from '@/types/electron-api'

const { t } = useI18n()

const account = ref<GitHubAccountView | null>(null)
const enabled = ref(true)
const loading = ref(true)
// inc-454: Web 预览降级判定 —— 挂载守卫与模板开关同源
const apiAvailable = computed(() => typeof window.electronAPI?.connectorGitHub?.get === 'function')
const saving = ref(false)
const testing = ref(false)
const revoking = ref(false)
const formError = ref('')
const testResult = ref('')
const form = reactive({ token: '', label: '', defaultOwner: '', defaultRepo: '' })

const hasToken = computed(() => Boolean(account.value && account.value.hasToken))
const configured = computed(() => Boolean(account.value && account.value.configured))

function applyView(view: GitHubAccountView): void {
  account.value = view
  enabled.value = view.enabled !== false
  form.label = view.label ?? ''
  form.defaultOwner = view.defaultOwner ?? ''
  form.defaultRepo = view.defaultRepo ?? ''
  form.token = ''
}

async function loadConfig(): Promise<void> {
  // inc-454: 降级环境不发 IPC
  if (!apiAvailable.value) {
    loading.value = false
    return
  }
  loading.value = true
  try {
    const result = await window.electronAPI.connectorGitHub.get()
    if (result.success && result.data) {
      applyView(result.data)
      testResult.value = ''
    } else if (!result.success) {
      formError.value = result.error ?? t('settings.githubLoadFailed')
    }
  } catch (error) {
    formError.value = error instanceof Error ? error.message : t('settings.githubLoadFailed')
  } finally {
    loading.value = false
  }
}

/** 保存输入：字段全部可选；省略字段由后端保留已存值（与 connectorGitHub.save 签名对齐） */
interface GitHubSaveInput {
  enabled?: boolean
  token?: string
  label?: string
  defaultOwner?: string
  defaultRepo?: string
}

async function persist(input: GitHubSaveInput): Promise<boolean> {
  saving.value = true
  try {
    const result = await window.electronAPI.connectorGitHub.save(input)
    if (!result.success) {
      formError.value = result.error ?? t('settings.githubSaveFailed')
      ElMessage.error(formError.value)
      return false
    }
    if (result.data) {
      applyView(result.data)
      testResult.value = ''
    }
    return true
  } catch (error) {
    formError.value = error instanceof Error ? error.message : t('settings.githubSaveFailed')
    ElMessage.error(formError.value)
    return false
  } finally {
    saving.value = false
  }
}

async function saveFromForm(): Promise<void> {
  if (saving.value) return
  formError.value = ''
  if (!hasToken.value && !form.token.trim()) {
    formError.value = t('settings.githubTokenRequired')
    return
  }
  const input: GitHubSaveInput = {
    enabled: enabled.value,
    ...(form.token.trim() ? { token: form.token.trim() } : {}),
    ...(form.label.trim() ? { label: form.label.trim() } : {}),
    ...(form.defaultOwner.trim() ? { defaultOwner: form.defaultOwner.trim() } : {}),
    ...(form.defaultRepo.trim() ? { defaultRepo: form.defaultRepo.trim() } : {}),
  }
  const ok = await persist(input)
  if (ok) {
    ElMessage.success(t('settings.githubSaved'))
  }
}

async function onToggleEnabled(next: boolean): Promise<void> {
  // 仅开关保存：不携带账号字段，后端保留已存账号与令牌
  const ok = await persist({ enabled: next })
  if (!ok) enabled.value = !next
}

async function runTest(): Promise<void> {
  testing.value = true
  formError.value = ''
  try {
    if (!form.token.trim() && !hasToken.value) {
      testResult.value = t('settings.githubTokenRequired')
      return
    }
    // 令牌留空时不回传 —— 后端回退已存令牌（脱敏视图下渲染端从不见明文）
    const result = await window.electronAPI.connectorGitHub.test({
      ...(form.token.trim() ? { token: form.token.trim() } : {}),
    })
    if (result.success && result.data) {
      testResult.value = t('settings.githubTestOk', { count: result.data.repoCount })
    } else {
      testResult.value = result.error ?? t('settings.githubTestFailed')
    }
  } catch (error) {
    testResult.value = error instanceof Error ? error.message : t('settings.githubTestFailed')
  } finally {
    testing.value = false
  }
}

/** inc-63 撤销授权：确认后清除主进程凭据并回空视图（configured=false），需重新配置才能恢复 */
async function revokeAccount(): Promise<void> {
  try {
    await ElMessageBox.confirm(
      t('settings.githubRevokeConfirm'),
      t('settings.githubRevoke'),
      {
        type: 'warning',
        confirmButtonText: t('settings.githubRevoke'),
        cancelButtonText: t('common.cancel'),
      },
    )
  } catch {
    return
  }
  revoking.value = true
  try {
    const result = await window.electronAPI.connectorGitHub.revoke()
    if (result.success && result.data) {
      applyView(result.data)
      formError.value = ''
      testResult.value = ''
      ElMessage.success(t('settings.githubRevoked'))
    } else {
      ElMessage.error(result.error ?? t('settings.githubRevokeFailed'))
    }
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : t('settings.githubRevokeFailed'))
  } finally {
    revoking.value = false
  }
}

onMounted(() => {
  void loadConfig()
})
</script>

<style lang="scss" scoped>
.github-config {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  max-width: 760px;
}

.github-config__header,
.github-config__editor-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-3);
}

.github-config__header {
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

.github-config__badge {
  flex: none;
  padding: 2px 9px;
  border: 1px solid var(--border-base);
  border-radius: var(--radius-pill);
  background: var(--bg-secondary);
  font-size: var(--font-size-caption-2);
  color: var(--fg-secondary);
}

.github-config__badge.is-empty {
  color: var(--fg-tertiary);
}

.github-config__master {
  display: flex;
  align-items: center;
  gap: var(--space-sm);
  font-size: var(--font-size-callout);
  color: var(--fg-secondary);
}

.github-config__danger {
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

.github-config__danger:disabled {
  cursor: not-allowed;
  opacity: 0.55;
}

.github-config__primary,
.github-config__secondary {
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

.github-config__primary {
  border: 1px solid var(--accent-base);
  background: var(--accent-base);
  color: #fff;
}

.github-config__primary:disabled,
.github-config__secondary:disabled {
  cursor: not-allowed;
  opacity: 0.55;
}

.github-config__secondary {
  border: 1px solid var(--border-base);
  background: var(--bg-elevated);
  color: var(--fg-primary);
}

.github-config__error,
.github-config__test-result {
  margin: 0;
  padding: 9px 11px;
  border-radius: var(--radius-md);
  font-size: var(--font-size-caption-1);
  line-height: 1.55;
}

.github-config__error {
  border: 1px solid color-mix(in srgb, var(--danger) 35%, transparent);
  background: color-mix(in srgb, var(--danger) 10%, transparent);
  color: var(--danger);
}

.github-config__test-result {
  border: 1px solid var(--border-base);
  background: var(--bg-secondary);
  color: var(--fg-secondary);
}

.github-config__editor {
  padding: var(--space-3);
  border: 1px solid var(--border-base);
  border-radius: var(--radius-md);
  background: var(--bg-elevated);
}

.github-config__editor-head {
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

.github-config__fields {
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

.github-config__field--wide {
  grid-column: 1 / -1;
}

.github-config__editor-actions {
  display: flex;
  justify-content: flex-end;
  gap: var(--space-sm);
  margin-top: var(--space-3);

  .github-config__secondary {
    margin-right: auto;
  }
}

.github-config__empty {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 120px;
  border: 1px dashed var(--border-base);
  border-radius: var(--radius-md);
  color: var(--fg-tertiary);
  font-size: var(--font-size-caption-1);
}

.github-config__boundary {
  margin: 0;
  font-size: var(--font-size-caption-2);
  line-height: 1.6;
  color: var(--fg-tertiary);
}

@media (max-width: 720px) {
  .github-config__fields {
    grid-template-columns: 1fr;
  }

  .github-config__field--wide {
    grid-column: auto;
  }
}
</style>
