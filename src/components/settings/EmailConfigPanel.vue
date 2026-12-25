<template>
  <div class="email-config">
    <header class="email-config__header">
      <div>
        <h2>{{ t('settings.emailTitle') }}</h2>
        <p>{{ t('settings.emailDesc') }}</p>
      </div>
      <span v-if="loading" class="email-config__badge">{{ t('common.loading') }}</span>
      <span v-else-if="configured" class="email-config__badge">{{ t('settings.emailConfigured') }}</span>
      <span v-else class="email-config__badge is-empty">{{ t('settings.emailUnconfigured') }}</span>
    </header>

    <div class="email-config__master">
      <el-switch v-model="enabled" :aria-label="t('settings.emailEnabled')" @change="onToggleEnabled" />
      <span>{{ t('settings.emailEnabled') }}</span>
      <button
        v-if="configured && !loading"
        type="button"
        class="email-config__primary"
        data-testid="email-inbox-open"
        @click="inboxVisible = true"
      >
        {{ t('settings.emailInbox') }}
      </button>
      <button
        v-if="configured && !loading"
        type="button"
        class="email-config__danger"
        data-testid="email-revoke"
        :disabled="revoking"
        @click="revokeAccount"
      >
        {{ revoking ? t('common.loading') : t('settings.emailRevoke') }}
      </button>
    </div>

    <div v-if="loading" class="email-config__empty">{{ t('common.loading') }}</div>

    <!-- inc-454: 降级环境提示 -->
    <div v-else-if="!apiAvailable" class="email-config__empty">
      {{ t('settings.emailApiUnavailable') }}
    </div>

    <form
      v-else
      class="email-config__editor"
      data-testid="email-account-editor"
      @submit.prevent="saveFromForm"
    >
      <div class="email-config__editor-head">
        <div>
          <h3>{{ t('settings.emailAccount') }}</h3>
          <p>{{ t('settings.emailHint') }}</p>
        </div>
      </div>

      <div class="email-config__fields">
        <label class="email-config__field--wide">
          <span>{{ t('settings.emailHost') }}</span>
          <input
            v-model.trim="form.host"
            type="text"
            inputmode="text"
            :placeholder="t('settings.emailHostPlaceholder')"
            autocomplete="off"
            spellcheck="false"
            required
          />
        </label>
        <label>
          <span>{{ t('settings.emailPort') }}</span>
          <input
            v-model.trim="form.port"
            type="number"
            min="1"
            max="65535"
            :placeholder="t('settings.emailPortPlaceholder')"
            autocomplete="off"
          />
        </label>
        <label>
          <span>{{ t('settings.emailUsername') }}</span>
          <input
            v-model.trim="form.username"
            type="text"
            inputmode="email"
            :placeholder="t('settings.emailUsernamePlaceholder')"
            autocomplete="off"
            spellcheck="false"
            required
          />
        </label>
        <label class="email-config__field--wide">
          <span>{{ t('settings.emailPassword') }}</span>
          <input
            v-model="form.password"
            type="password"
            :placeholder="t('settings.emailPasswordPlaceholder')"
            autocomplete="new-password"
            spellcheck="false"
          />
          <small>{{ hasPassword ? t('settings.emailPasswordKeep') : t('settings.emailPasswordHint') }}</small>
        </label>
        <label>
          <span>{{ t('settings.emailMailbox') }}</span>
          <input
            v-model.trim="form.mailbox"
            type="text"
            :placeholder="t('settings.emailMailboxPlaceholder')"
            autocomplete="off"
            spellcheck="false"
          />
        </label>
        <label>
          <span>{{ t('settings.emailLabel') }}</span>
          <input v-model.trim="form.label" type="text" :placeholder="t('settings.emailLabelPlaceholder')" maxlength="128" />
        </label>
        <label>
          <span>{{ t('settings.emailSmtpHost') }}</span>
          <input
            v-model.trim="form.smtpHost"
            type="text"
            inputmode="text"
            :placeholder="t('settings.emailSmtpHostPlaceholder')"
            autocomplete="off"
            spellcheck="false"
          />
          <small>{{ t('settings.emailSmtpHostHint') }}</small>
        </label>
        <label>
          <span>{{ t('settings.emailSmtpPort') }}</span>
          <input
            v-model.trim="form.smtpPort"
            type="number"
            min="1"
            max="65535"
            :placeholder="t('settings.emailSmtpPortPlaceholder')"
            autocomplete="off"
          />
        </label>
      </div>

      <p v-if="formError" class="email-config__error" role="alert">{{ formError }}</p>
      <p v-if="testResult" class="email-config__test-result">{{ testResult }}</p>

      <div class="email-config__editor-actions">
        <button type="button" class="email-config__secondary" :disabled="testing || saving" @click="runTest">
          {{ testing ? t('common.loading') : t('settings.emailTest') }}
        </button>
        <button type="submit" class="email-config__primary" :disabled="saving">
          {{ saving ? t('settings.emailSaving') : t('settings.emailSave') }}
        </button>
      </div>
    </form>

    <p class="email-config__boundary">{{ t('settings.emailBoundary') }}</p>

    <!-- inc-66 邮箱查看：收件箱列举与单封正文（只读；HTML 经消毒渲染） -->
    <EmailInboxDialog v-model="inboxVisible" />
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { ElMessage } from 'element-plus/es/components/message/index'
import { ElMessageBox } from 'element-plus/es/components/message-box/index'
import type { EmailAccountView } from '@/types/electron-api'
import EmailInboxDialog from './EmailInboxDialog.vue'

const { t } = useI18n()

const account = ref<EmailAccountView | null>(null)
const enabled = ref(true)
const loading = ref(true)
// inc-454: Web 预览降级判定 —— 挂载守卫与模板开关同源
const apiAvailable = computed(() => typeof window.electronAPI?.connectorEmail?.get === 'function')
const saving = ref(false)
const testing = ref(false)
const revoking = ref(false)
const inboxVisible = ref(false)
const formError = ref('')
const testResult = ref('')
const form = reactive({ host: '', port: '', username: '', password: '', mailbox: '', label: '', smtpHost: '', smtpPort: '' })

const hasPassword = computed(() => Boolean(account.value && account.value.hasPassword))
const configured = computed(() => Boolean(account.value && account.value.configured))

/** 端口解析（IMAP/SMTP 同规则）：空 → undefined；非法 → 返回 null（调用方报错，不静默丢弃） */
function parsePort(rawInput: string): number | null | undefined {
  const raw = rawInput.trim()
  if (!raw) return undefined
  const n = Number(raw)
  if (!Number.isInteger(n) || n < 1 || n > 65535) return null
  return n
}

function applyView(view: EmailAccountView): void {
  account.value = view
  enabled.value = view.enabled !== false
  form.host = view.host ?? ''
  form.port = view.port !== undefined ? String(view.port) : ''
  form.username = view.username ?? ''
  form.mailbox = view.mailbox ?? ''
  form.label = view.label ?? ''
  form.smtpHost = view.smtpHost ?? ''
  form.smtpPort = view.smtpPort !== undefined ? String(view.smtpPort) : ''
  form.password = ''
}

async function loadConfig(): Promise<void> {
  // inc-454: 降级环境不发 IPC
  if (!apiAvailable.value) {
    loading.value = false
    return
  }
  loading.value = true
  try {
    const result = await window.electronAPI.connectorEmail.get()
    if (result.success && result.data) {
      applyView(result.data)
    } else if (!result.success) {
      formError.value = result.error ?? t('settings.emailLoadFailed')
    }
  } catch (error) {
    formError.value = error instanceof Error ? error.message : t('settings.emailLoadFailed')
  } finally {
    loading.value = false
  }
}

/** 保存输入：字段全部可选；省略字段由后端保留已存值（与 connectorEmail.save 签名对齐） */
interface EmailSaveInput {
  enabled?: boolean
  host?: string
  port?: number
  username?: string
  password?: string
  mailbox?: string
  label?: string
  smtpHost?: string
  smtpPort?: number
}

async function persist(input: EmailSaveInput): Promise<boolean> {
  saving.value = true
  try {
    const result = await window.electronAPI.connectorEmail.save(input)
    if (!result.success) {
      formError.value = result.error ?? t('settings.emailSaveFailed')
      ElMessage.error(formError.value)
      return false
    }
    if (result.data) {
      applyView(result.data)
      testResult.value = ''
    }
    return true
  } catch (error) {
    formError.value = error instanceof Error ? error.message : t('settings.emailSaveFailed')
    ElMessage.error(formError.value)
    return false
  } finally {
    saving.value = false
  }
}

async function saveFromForm(): Promise<void> {
  if (saving.value) return
  formError.value = ''
  const host = form.host.trim()
  const username = form.username.trim()
  if (!host || !username) {
    formError.value = t('settings.emailRequired')
    return
  }
  if (!hasPassword.value && !form.password) {
    formError.value = t('settings.emailPasswordRequired')
    return
  }
  const port = parsePort(form.port)
  if (port === null) {
    formError.value = t('settings.emailPortInvalid')
    return
  }
  const smtpPort = parsePort(form.smtpPort)
  if (smtpPort === null) {
    formError.value = t('settings.emailSmtpPortInvalid')
    return
  }
  const input: EmailSaveInput = {
    enabled: enabled.value,
    host,
    username,
    ...(port !== undefined ? { port } : {}),
    ...(form.password ? { password: form.password } : {}),
    ...(form.mailbox.trim() ? { mailbox: form.mailbox.trim() } : {}),
    ...(form.label.trim() ? { label: form.label.trim() } : {}),
    ...(form.smtpHost.trim() ? { smtpHost: form.smtpHost.trim() } : {}),
    ...(smtpPort !== undefined ? { smtpPort } : {}),
  }
  const ok = await persist(input)
  if (ok) {
    ElMessage.success(t('settings.emailSaved'))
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
    const host = form.host.trim()
    const username = form.username.trim()
    if (!host || !username) {
      testResult.value = t('settings.emailRequired')
      return
    }
    const port = parsePort(form.port)
    if (port === null) {
      testResult.value = t('settings.emailPortInvalid')
      return
    }
    const result = await window.electronAPI.connectorEmail.test({
      host,
      username,
      ...(port !== undefined ? { port } : {}),
      ...(form.password ? { password: form.password } : {}),
      ...(form.mailbox.trim() ? { mailbox: form.mailbox.trim() } : {}),
    })
    if (result.success && result.data) {
      testResult.value = t('settings.emailTestOk', { count: result.data.messageCount })
    } else {
      testResult.value = result.error ?? t('settings.emailTestFailed')
    }
  } catch (error) {
    testResult.value = error instanceof Error ? error.message : t('settings.emailTestFailed')
  } finally {
    testing.value = false
  }
}

/** inc-63 撤销授权：确认后清除主进程凭据并回空视图（configured=false），需重新配置才能恢复 */
async function revokeAccount(): Promise<void> {
  try {
    await ElMessageBox.confirm(
      t('settings.emailRevokeConfirm'),
      t('settings.emailRevoke'),
      {
        type: 'warning',
        confirmButtonText: t('settings.emailRevoke'),
        cancelButtonText: t('common.cancel'),
      },
    )
  } catch {
    return
  }
  revoking.value = true
  try {
    const result = await window.electronAPI.connectorEmail.revoke()
    if (result.success && result.data) {
      applyView(result.data)
      formError.value = ''
      testResult.value = ''
      ElMessage.success(t('settings.emailRevoked'))
    } else {
      ElMessage.error(result.error ?? t('settings.emailRevokeFailed'))
    }
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : t('settings.emailRevokeFailed'))
  } finally {
    revoking.value = false
  }
}

onMounted(() => {
  void loadConfig()
})
</script>

<style lang="scss" scoped>
.email-config {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  max-width: 760px;
}

.email-config__header,
.email-config__editor-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-3);
}

.email-config__header {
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

.email-config__badge {
  flex: none;
  padding: 2px 9px;
  border: 1px solid var(--border-base);
  border-radius: var(--radius-pill);
  background: var(--bg-secondary);
  font-size: var(--font-size-caption-2);
  color: var(--fg-secondary);
}

.email-config__badge.is-empty {
  color: var(--fg-tertiary);
}

.email-config__master {
  display: flex;
  align-items: center;
  gap: var(--space-sm);
  font-size: var(--font-size-callout);
  color: var(--fg-secondary);
}

.email-config__danger {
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

.email-config__danger:disabled {
  cursor: not-allowed;
  opacity: 0.55;
}

.email-config__primary,
.email-config__secondary {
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

.email-config__primary {
  border: 1px solid var(--accent-base);
  background: var(--accent-base);
  color: #fff;
}

.email-config__primary:disabled,
.email-config__secondary:disabled {
  cursor: not-allowed;
  opacity: 0.55;
}

.email-config__secondary {
  border: 1px solid var(--border-base);
  background: var(--bg-elevated);
  color: var(--fg-primary);
}

.email-config__error,
.email-config__test-result {
  margin: 0;
  padding: 9px 11px;
  border-radius: var(--radius-md);
  font-size: var(--font-size-caption-1);
  line-height: 1.55;
}

.email-config__error {
  border: 1px solid color-mix(in srgb, var(--danger) 35%, transparent);
  background: color-mix(in srgb, var(--danger) 10%, transparent);
  color: var(--danger);
}

.email-config__test-result {
  border: 1px solid var(--border-base);
  background: var(--bg-secondary);
  color: var(--fg-secondary);
}

.email-config__editor {
  padding: var(--space-3);
  border: 1px solid var(--border-base);
  border-radius: var(--radius-md);
  background: var(--bg-elevated);
}

.email-config__editor-head {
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

.email-config__fields {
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

.email-config__field--wide {
  grid-column: 1 / -1;
}

.email-config__editor-actions {
  display: flex;
  justify-content: flex-end;
  gap: var(--space-sm);
  margin-top: var(--space-3);

  .email-config__secondary {
    margin-right: auto;
  }
}

.email-config__empty {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 120px;
  border: 1px dashed var(--border-base);
  border-radius: var(--radius-md);
  color: var(--fg-tertiary);
  font-size: var(--font-size-caption-1);
}

.email-config__boundary {
  margin: 0;
  font-size: var(--font-size-caption-2);
  line-height: 1.6;
  color: var(--fg-tertiary);
}

@media (max-width: 720px) {
  .email-config__fields {
    grid-template-columns: 1fr;
  }

  .email-config__field--wide {
    grid-column: auto;
  }
}
</style>