<template>
  <section class="webhook-panel">
    <div class="webhook-head">
      <div>
        <h3>{{ t('imWebhook.title') }}</h3>
        <p>
          {{ t('imWebhook.desc') }}
        </p>
      </div>
      <el-tag :type="webhookStatus.running ? 'success' : 'info'" size="small">
        {{ webhookStatus.running ? t('imWebhook.running') : t('imWebhook.notRunning') }}
      </el-tag>
    </div>

    <el-form :model="webhookConfig" label-width="132px" class="webhook-form">
      <el-form-item :label="t('imWebhook.enabledLabel')">
        <el-switch v-model="webhookConfig.enabled" />
      </el-form-item>
      <el-form-item :label="t('imWebhook.hostLabel')">
        <el-input v-model="webhookConfig.host" placeholder="127.0.0.1" />
      </el-form-item>
      <el-form-item :label="t('imWebhook.portLabel')">
        <el-input-number v-model="webhookConfig.port" :min="1" :max="65535" />
      </el-form-item>
      <el-form-item :label="t('imWebhook.basePathLabel')">
        <el-input v-model="webhookConfig.basePath" placeholder="/hooks/im" />
      </el-form-item>
      <el-form-item :label="t('imWebhook.tlsLabel')">
        <div class="webhook-tls-control">
          <el-switch v-model="webhookConfig.tlsEnabled" />
          <el-tag
            v-if="webhookConfig.tlsConfigured"
            type="success"
            size="small"
          >
            {{ t('imWebhook.tlsConfigured') }}
          </el-tag>
          <span v-else class="webhook-tls-hint">{{ t('imWebhook.tlsHint') }}</span>
        </div>
      </el-form-item>
      <template v-if="webhookConfig.tlsEnabled">
        <el-form-item :label="t('imWebhook.certLabel')">
          <el-input
            v-model="webhookConfig.tlsCertificatePath"
            :placeholder="t('imWebhook.certPlaceholder')"
            show-password
          />
        </el-form-item>
        <el-form-item :label="t('imWebhook.keyLabel')">
          <el-input
            v-model="webhookConfig.tlsPrivateKeyPath"
            :placeholder="t('imWebhook.keyPlaceholder')"
            show-password
          />
        </el-form-item>
      </template>
      <el-form-item>
        <el-button type="primary" :loading="webhookSaving" @click="saveWebhookSettings">
          {{ t('imWebhook.saveReload') }}
        </el-button>
        <el-button :loading="webhookLoading" @click="loadWebhook">{{ t('imWebhook.refreshStatus') }}</el-button>
      </el-form-item>
    </el-form>

    <div class="webhook-status-line">
      <span>{{ t('imWebhook.accepted', { n: webhookStatus.accepted }) }}</span>
      <span>{{ t('imWebhook.rejected', { n: webhookStatus.rejected }) }}</span>
      <span v-if="webhookStatus.lastErrorCode">{{ t('imWebhook.lastError', { code: webhookStatus.lastErrorCode }) }}</span>
    </div>
    <div v-if="webhookPersistenceWarning" class="webhook-persistence-warning">
      {{ webhookPersistenceWarning }}
    </div>

    <div class="webhook-channel-bar">
      <el-select v-model="webhookSelectedKind" :placeholder="t('imWebhook.selectChannel')">
        <el-option
          v-for="channel in props.channels"
          :key="channel.kind"
          :label="channel.displayName"
          :value="channel.kind"
        />
      </el-select>
      <el-button
        :disabled="!webhookSelectedKind"
        @click="toggleWebhookChannel(!selectedWebhookChannel?.enabled)"
      >
        {{ selectedWebhookChannel?.enabled ? t('imWebhook.disableChannel') : t('imWebhook.enableChannel') }}
      </el-button>
      <el-button
        type="primary"
        :disabled="!webhookSelectedKind"
        @click="rotateWebhookKey"
      >
        {{ t('imWebhook.rotateKey') }}
      </el-button>
    </div>

    <div v-if="webhookSelectedKind" class="webhook-endpoint">
      <span>{{ t('imWebhook.endpointLabel') }}</span>
      <code>{{ webhookEndpoint }}</code>
    </div>

    <el-table :data="webhookKeys" stripe :empty-text="t('imWebhook.keysEmpty')">
      <el-table-column :label="t('imWebhook.keyIdLabel')" prop="id" min-width="220" />
      <el-table-column :label="t('imWebhook.stateLabel')" width="110">
        <template #default="scope">
          <el-tag
            :type="scope.row.state === 'active' ? 'success' : scope.row.state === 'grace' ? 'warning' : 'info'"
            size="small"
          >
            {{ webhookKeyStateLabel(scope.row.state) }}
          </el-tag>
        </template>
      </el-table-column>
      <el-table-column :label="t('imWebhook.createdAtLabel')" width="180">
        <template #default="scope">{{ formatTime(scope.row.createdAt) }}</template>
      </el-table-column>
      <el-table-column :label="t('imWebhook.expireAtLabel')" width="180">
        <template #default="scope">{{ formatTime(scope.row.notAfter || scope.row.revokedAt) }}</template>
      </el-table-column>
      <el-table-column :label="t('imWebhook.actionsLabel')" width="120">
        <template #default="scope">
          <el-button
            size="small"
            type="danger"
            :disabled="scope.row.state === 'revoked' || scope.row.state === 'expired'"
            @click="revokeWebhookKey(scope.row.id)"
          >
            {{ t('imWebhook.revoke') }}
          </el-button>
        </template>
      </el-table-column>
    </el-table>

    <el-dialog v-model="webhookSecretVisible" :title="t('imWebhook.secretDialogTitle')" width="620px">
      <p class="webhook-secret-warning">
        {{ t('imWebhook.secretDialogWarning') }}
      </p>
      <el-form label-width="100px">
        <el-form-item :label="t('imWebhook.keyIdLabel')">
          <el-input :model-value="rotatedWebhookKey?.keyId" readonly />
        </el-form-item>
        <el-form-item :label="t('imWebhook.secretLabel')">
          <el-input :model-value="rotatedWebhookKey?.secret" readonly show-password />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button type="primary" @click="webhookSecretVisible = false">{{ t('imWebhook.savedBtn') }}</el-button>
      </template>
    </el-dialog>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { ElMessage } from 'element-plus/es/components/message/index'
import { ElMessageBox } from 'element-plus/es/components/message-box/index'
import { useI18n } from 'vue-i18n'

interface ChannelOption {
  kind: string
  displayName: string
  enabled: boolean
}

interface WebhookKeyView {
  id: string
  state: 'active' | 'grace' | 'revoked' | 'expired'
  createdAt: number
  notAfter?: number
  revokedAt?: number
}

interface WebhookChannelView {
  kind: string
  enabled: boolean
  keys: WebhookKeyView[]
}

interface WebhookConfigView {
  enabled: boolean
  host: string
  port: number
  basePath: string
  tlsEnabled: boolean
  tlsConfigured: boolean
  maxBodyBytes: number
  clockSkewMs: number
  replayWindowMs: number
  channels: WebhookChannelView[]
  updatedAt: number
  persistence?: { status: string; error?: string } | null
}

interface WebhookStatusView {
  running: boolean
  host: string
  port: number
  basePath: string
  protocol: 'http' | 'https'
  accepted: number
  rejected: number
  lastAcceptedAt?: number
  lastRejectedAt?: number
  lastErrorCode?: string
}

const { t } = useI18n()

const props = defineProps<{ channels: ChannelOption[] }>()
const emit = defineEmits<{ changed: [] }>()

const webhookConfig = reactive({
  enabled: false,
  host: '127.0.0.1',
  port: 18790,
  basePath: '/hooks/im',
  tlsEnabled: false,
  tlsConfigured: false,
  tlsCertificatePath: '',
  tlsPrivateKeyPath: '',
})
const webhookStatus = reactive<WebhookStatusView>({
  running: false,
  host: '127.0.0.1',
  port: 18790,
  basePath: '/hooks/im',
  protocol: 'http',
  accepted: 0,
  rejected: 0,
})
const webhookChannels = ref<WebhookChannelView[]>([])
const webhookSelectedKind = ref('')
const webhookLoading = ref(false)
const webhookSaving = ref(false)
const webhookSecretVisible = ref(false)
const rotatedWebhookKey = ref<{ keyId: string; secret: string } | null>(null)
const webhookPersistence = ref<WebhookConfigView['persistence']>(null)

const selectedWebhookChannel = computed(
  () => webhookChannels.value.find((channel) => channel.kind === webhookSelectedKind.value),
)
const webhookKeys = computed(() => selectedWebhookChannel.value?.keys ?? [])
const webhookEndpoint = computed(() => {
  if (!webhookSelectedKind.value) return ''
  const rawHost = webhookStatus.running ? webhookStatus.host : webhookConfig.host
  const host = rawHost === '0.0.0.0' || rawHost === '::' ? t('imWebhook.localIpPlaceholder') : rawHost
  const port = webhookStatus.running ? webhookStatus.port : webhookConfig.port
  const basePath = (webhookStatus.running ? webhookStatus.basePath : webhookConfig.basePath)
    .replace(/\/+$/, '')
  const protocol = webhookStatus.running
    ? webhookStatus.protocol
    : webhookConfig.tlsEnabled ? 'https' : 'http'
  return `${protocol}://${host}:${port}${basePath}/${webhookSelectedKind.value}`
})
const webhookPersistenceWarning = computed(() => {
  const persistence = webhookPersistence.value
  if (!persistence || persistence.status === 'healthy') return ''
  if (persistence.status === 'missing') {
    return t('imWebhook.persistenceMissing')
  }
  return t('imWebhook.persistenceUnhealthy', { reason: persistence.error || persistence.status })
})

function applyWebhookSnapshot(payload: {
  config?: Partial<WebhookConfigView>
  status?: Partial<WebhookStatusView>
} | null): void {
  const config = payload?.config
  if (config) {
    webhookConfig.enabled = config.enabled === true
    if (typeof config.host === 'string') webhookConfig.host = config.host
    if (typeof config.port === 'number') webhookConfig.port = config.port
    if (typeof config.basePath === 'string') webhookConfig.basePath = config.basePath
    webhookConfig.tlsEnabled = config.tlsEnabled === true
    webhookConfig.tlsConfigured = config.tlsConfigured === true
    webhookConfig.tlsCertificatePath = ''
    webhookConfig.tlsPrivateKeyPath = ''
    webhookChannels.value = Array.isArray(config.channels)
      ? config.channels.map((channel) => ({
          kind: channel.kind,
          enabled: channel.enabled === true,
          keys: Array.isArray(channel.keys) ? channel.keys : [],
        }))
      : []
    webhookPersistence.value = config.persistence ?? null
  }
  const status = payload?.status
  if (status) {
    webhookStatus.running = status.running === true
    webhookStatus.host = typeof status.host === 'string' ? status.host : webhookConfig.host
    webhookStatus.port = typeof status.port === 'number' ? status.port : webhookConfig.port
    webhookStatus.basePath = typeof status.basePath === 'string' ? status.basePath : webhookConfig.basePath
    webhookStatus.protocol = status.protocol === 'https' ? 'https' : 'http'
    webhookStatus.accepted = typeof status.accepted === 'number' ? status.accepted : 0
    webhookStatus.rejected = typeof status.rejected === 'number' ? status.rejected : 0
    webhookStatus.lastAcceptedAt = status.lastAcceptedAt
    webhookStatus.lastRejectedAt = status.lastRejectedAt
    webhookStatus.lastErrorCode = status.lastErrorCode
  }
}

async function loadWebhook(): Promise<void> {
  webhookLoading.value = true
  try {
    const result = await window.electronAPI.channelWebhook.status()
    if (!result?.success || !result.data) {
      throw new Error(result?.error || t('imWebhook.loadFailed'))
    }
    applyWebhookSnapshot(result.data)
    if (!webhookSelectedKind.value && webhookChannels.value.length > 0) {
      webhookSelectedKind.value = webhookChannels.value[0].kind
    }
  } catch (error) {
    ElMessage.error(t('imWebhook.loadFailedDetail', { error: String(error) }))
  } finally {
    webhookLoading.value = false
  }
}

async function saveWebhookSettings(): Promise<void> {
  const host = webhookConfig.host.trim()
  const basePath = webhookConfig.basePath.trim()
  if (!host) {
    ElMessage.warning(t('imWebhook.hostRequired'))
    return
  }
  if (!basePath.startsWith('/') || basePath.endsWith('/')) {
    ElMessage.warning(t('imWebhook.basePathInvalid'))
    return
  }
  const tlsCertificatePath = webhookConfig.tlsCertificatePath.trim()
  const tlsPrivateKeyPath = webhookConfig.tlsPrivateKeyPath.trim()
  if (
    webhookConfig.tlsEnabled &&
    !webhookConfig.tlsConfigured &&
    (!tlsCertificatePath || !tlsPrivateKeyPath)
  ) {
    ElMessage.warning(t('imWebhook.tlsPathsRequired'))
    return
  }
  if (Boolean(tlsCertificatePath) !== Boolean(tlsPrivateKeyPath)) {
    ElMessage.warning(t('imWebhook.tlsPairRequired'))
    return
  }

  webhookSaving.value = true
  try {
    const result = await window.electronAPI.channelWebhook.saveSettings({
      enabled: webhookConfig.enabled,
      host,
      port: webhookConfig.port,
      basePath,
      tlsEnabled: webhookConfig.tlsEnabled,
      ...(tlsCertificatePath
        ? { tlsCertificatePath, tlsPrivateKeyPath }
        : {}),
    })
    if (!result?.success) throw new Error(result?.error || t('imWebhook.saveFailed'))
    await loadWebhook()
    emit('changed')
    ElMessage.success(webhookStatus.running ? t('imWebhook.savedStarted') : t('imWebhook.savedOnly'))
  } catch (error) {
    ElMessage.error(t('imWebhook.saveFailedDetail', { error: String(error) }))
  } finally {
    webhookSaving.value = false
  }
}

async function toggleWebhookChannel(enabled: boolean): Promise<void> {
  const kind = webhookSelectedKind.value
  if (!kind) return
  const channel = props.channels.find((entry) => entry.kind === kind)
  if (enabled && !channel?.enabled) {
    ElMessage.warning(t('imWebhook.channelNotEnabledFirst'))
    return
  }
  webhookSaving.value = true
  try {
    const result = await window.electronAPI.channelWebhook.setChannel({
      channelKind: kind,
      enabled,
    })
    if (!result?.success) throw new Error(result?.error || t('imWebhook.toggleFailed'))
    await loadWebhook()
    emit('changed')
    ElMessage.success(enabled ? t('imWebhook.channelEnabled') : t('imWebhook.channelDisabled'))
  } catch (error) {
    ElMessage.error(t('imWebhook.toggleFailedDetail', { error: String(error) }))
  } finally {
    webhookSaving.value = false
  }
}

async function rotateWebhookKey(): Promise<void> {
  const kind = webhookSelectedKind.value
  if (!kind) return
  webhookSaving.value = true
  try {
    const result = await window.electronAPI.channelWebhook.rotateKey({ channelKind: kind })
    if (!result?.success || !result.data?.secret) {
      throw new Error(result?.error || t('imWebhook.rotateFailed'))
    }
    rotatedWebhookKey.value = {
      keyId: result.data.keyId,
      secret: result.data.secret,
    }
    webhookSecretVisible.value = true
    await loadWebhook()
    emit('changed')
    ElMessage.success(t('imWebhook.rotatedOk'))
  } catch (error) {
    ElMessage.error(t('imWebhook.rotateFailedDetail', { error: String(error) }))
  } finally {
    webhookSaving.value = false
  }
}

async function revokeWebhookKey(keyId: string): Promise<void> {
  const kind = webhookSelectedKind.value
  if (!kind || !keyId) return
  try {
    await ElMessageBox.confirm(
      t('imWebhook.revokeConfirmText'),
      t('imWebhook.revokeConfirmTitle'),
      { type: 'warning' },
    )
  } catch {
    return
  }
  webhookSaving.value = true
  try {
    const result = await window.electronAPI.channelWebhook.revokeKey({
      channelKind: kind,
      keyId,
    })
    if (!result?.success || result.data?.revoked !== true) {
      throw new Error(result?.error || t('imWebhook.keyGone'))
    }
    await loadWebhook()
    emit('changed')
    ElMessage.success(t('imWebhook.revokedOk'))
  } catch (error) {
    ElMessage.error(t('imWebhook.revokeFailedDetail', { error: String(error) }))
  } finally {
    webhookSaving.value = false
  }
}

function formatTime(value: number | undefined): string {
  if (!value || !Number.isFinite(value)) return '—'
  return new Date(value).toLocaleString()
}

const WEBHOOK_KEY_STATES: WebhookKeyView['state'][] = ['active', 'grace', 'revoked', 'expired']

function webhookKeyStateLabel(state: WebhookKeyView['state']): string {
  return WEBHOOK_KEY_STATES.includes(state) ? t(`imWebhook.states.${state}`) : state
}

onMounted(() => {
  // 非 Electron 环境(纯浏览器预览)无 preload 桥:跳过加载,避免挂载期弹错误 toast
  if (!window.electronAPI?.channelWebhook) return
  void loadWebhook()
})
</script>

<style lang="scss" scoped>
.webhook-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 16px;

  h3 {
    margin: 0 0 6px;
    font-size: var(--font-size-body);
    font-weight: 600;
  }

  p {
    max-width: 760px;
    margin: 0;
    color: var(--fg-secondary);
    font-size: var(--font-size-caption-1);
    line-height: 1.7;
  }
}

.webhook-form {
  max-width: 720px;
  margin-bottom: 8px;
  padding: 16px;
  border: 1px solid var(--border-base);
  border-radius: var(--radius-md);
  background: var(--bg-elevated);
}

.webhook-status-line {
  display: flex;
  flex-wrap: wrap;
  gap: 16px;
  margin: 12px 0;
  color: var(--fg-secondary);
  font-size: var(--font-size-caption-1);
}

.webhook-tls-control {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
}

.webhook-tls-hint {
  color: var(--fg-secondary);
  font-size: var(--font-size-caption-1);
}

.webhook-persistence-warning {
  margin: 10px 0;
  padding: 10px 12px;
  border: 1px solid color-mix(in srgb, var(--warning) 35%, transparent);
  border-radius: var(--radius-md);
  background: color-mix(in srgb, var(--warning) 8%, transparent);
  color: var(--fg-secondary);
  font-size: var(--font-size-caption-1);
  line-height: 1.6;
}

.webhook-channel-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  margin: 16px 0 10px;

  .el-select {
    width: 220px;
  }
}

.webhook-endpoint {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  margin-bottom: 16px;
  color: var(--fg-secondary);
  font-size: var(--font-size-caption-1);

  code {
    padding: 5px 9px;
    border: 1px solid var(--border-base);
    border-radius: var(--radius-sm);
    background: var(--bg-secondary);
    color: var(--fg-primary);
    overflow-wrap: anywhere;
  }
}

.webhook-secret-warning {
  margin: 0 0 16px;
  padding: 10px 12px;
  border-radius: var(--radius-sm);
  background: color-mix(in srgb, var(--warning) 10%, transparent);
  color: var(--fg-secondary);
  font-size: var(--font-size-caption-1);
  line-height: 1.6;
}
</style>
