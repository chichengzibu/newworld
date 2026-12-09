<template>
  <section class="webhook-panel">
    <div class="webhook-head">
      <div>
        <h3>签名回调入口</h3>
        <p>
          面向原生 TLS、反向代理或企业网关的中继回调。默认只监听本机；启用 TLS 后不会退回明文。
          每个请求必须携带 New World 密钥 ID、时间戳、随机数和 HMAC-SHA256 签名。
        </p>
      </div>
      <el-tag :type="webhookStatus.running ? 'success' : 'info'" size="small">
        {{ webhookStatus.running ? '监听中' : '未运行' }}
      </el-tag>
    </div>

    <el-form :model="webhookConfig" label-width="132px" class="webhook-form">
      <el-form-item label="启用回调入口">
        <el-switch v-model="webhookConfig.enabled" />
      </el-form-item>
      <el-form-item label="监听地址">
        <el-input v-model="webhookConfig.host" placeholder="127.0.0.1" />
      </el-form-item>
      <el-form-item label="监听端口">
        <el-input-number v-model="webhookConfig.port" :min="1" :max="65535" />
      </el-form-item>
      <el-form-item label="路径前缀">
        <el-input v-model="webhookConfig.basePath" placeholder="/hooks/im" />
      </el-form-item>
      <el-form-item label="原生 TLS">
        <div class="webhook-tls-control">
          <el-switch v-model="webhookConfig.tlsEnabled" />
          <el-tag
            v-if="webhookConfig.tlsConfigured"
            type="success"
            size="small"
          >
            证书与私钥已配置
          </el-tag>
          <span v-else class="webhook-tls-hint">需要绝对路径；已保存的路径不会回显</span>
        </div>
      </el-form-item>
      <template v-if="webhookConfig.tlsEnabled">
        <el-form-item label="证书文件">
          <el-input
            v-model="webhookConfig.tlsCertificatePath"
            placeholder="C:\certs\fullchain.pem（留空保持现有配置）"
            show-password
          />
        </el-form-item>
        <el-form-item label="私钥文件">
          <el-input
            v-model="webhookConfig.tlsPrivateKeyPath"
            placeholder="C:\certs\private-key.pem（留空保持现有配置）"
            show-password
          />
        </el-form-item>
      </template>
      <el-form-item>
        <el-button type="primary" :loading="webhookSaving" @click="saveWebhookSettings">
          保存并重载
        </el-button>
        <el-button :loading="webhookLoading" @click="loadWebhook">刷新状态</el-button>
      </el-form-item>
    </el-form>

    <div class="webhook-status-line">
      <span>接收 {{ webhookStatus.accepted }}</span>
      <span>拒绝 {{ webhookStatus.rejected }}</span>
      <span v-if="webhookStatus.lastErrorCode">最近错误 {{ webhookStatus.lastErrorCode }}</span>
    </div>
    <div v-if="webhookPersistenceWarning" class="webhook-persistence-warning">
      {{ webhookPersistenceWarning }}
    </div>

    <div class="webhook-channel-bar">
      <el-select v-model="webhookSelectedKind" placeholder="选择通道">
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
        {{ selectedWebhookChannel?.enabled ? '停用回调通道' : '启用回调通道' }}
      </el-button>
      <el-button
        type="primary"
        :disabled="!webhookSelectedKind"
        @click="rotateWebhookKey"
      >
        生成新密钥
      </el-button>
    </div>

    <div v-if="webhookSelectedKind" class="webhook-endpoint">
      <span>中继投递地址</span>
      <code>{{ webhookEndpoint }}</code>
    </div>

    <el-table :data="webhookKeys" stripe empty-text="尚未生成签名密钥">
      <el-table-column label="密钥 ID" prop="id" min-width="220" />
      <el-table-column label="状态" width="110">
        <template #default="scope">
          <el-tag
            :type="scope.row.state === 'active' ? 'success' : scope.row.state === 'grace' ? 'warning' : 'info'"
            size="small"
          >
            {{ webhookKeyStateLabel(scope.row.state) }}
          </el-tag>
        </template>
      </el-table-column>
      <el-table-column label="创建时间" width="180">
        <template #default="scope">{{ formatTime(scope.row.createdAt) }}</template>
      </el-table-column>
      <el-table-column label="失效时间" width="180">
        <template #default="scope">{{ formatTime(scope.row.notAfter || scope.row.revokedAt) }}</template>
      </el-table-column>
      <el-table-column label="操作" width="120">
        <template #default="scope">
          <el-button
            size="small"
            type="danger"
            :disabled="scope.row.state === 'revoked' || scope.row.state === 'expired'"
            @click="revokeWebhookKey(scope.row.id)"
          >
            撤销
          </el-button>
        </template>
      </el-table-column>
    </el-table>

    <el-dialog v-model="webhookSecretVisible" title="新密钥仅显示一次" width="620px">
      <p class="webhook-secret-warning">
        关闭此窗口后无法再次读取密钥。请立即写入企业网关或密钥管理系统。
      </p>
      <el-form label-width="100px">
        <el-form-item label="密钥 ID">
          <el-input :model-value="rotatedWebhookKey?.keyId" readonly />
        </el-form-item>
        <el-form-item label="签名密钥">
          <el-input :model-value="rotatedWebhookKey?.secret" readonly show-password />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button type="primary" @click="webhookSecretVisible = false">已保存</el-button>
      </template>
    </el-dialog>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { ElMessage } from 'element-plus/es/components/message/index'
import { ElMessageBox } from 'element-plus/es/components/message-box/index'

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
  const host = rawHost === '0.0.0.0' || rawHost === '::' ? '<本机IP>' : rawHost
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
    return '尚未保存回调配置。启用入口并生成密钥后，配置会使用系统安全存储加密落盘。'
  }
  return `回调配置当前处于保护状态，运行时会安全停用：${persistence.error || persistence.status}`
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
      throw new Error(result?.error || '读取回调配置失败')
    }
    applyWebhookSnapshot(result.data)
    if (!webhookSelectedKind.value && webhookChannels.value.length > 0) {
      webhookSelectedKind.value = webhookChannels.value[0].kind
    }
  } catch (error) {
    ElMessage.error('读取回调配置失败：' + String(error))
  } finally {
    webhookLoading.value = false
  }
}

async function saveWebhookSettings(): Promise<void> {
  const host = webhookConfig.host.trim()
  const basePath = webhookConfig.basePath.trim()
  if (!host) {
    ElMessage.warning('监听地址不能为空')
    return
  }
  if (!basePath.startsWith('/') || basePath.endsWith('/')) {
    ElMessage.warning('路径前缀必须以 / 开头且不能以 / 结尾')
    return
  }
  const tlsCertificatePath = webhookConfig.tlsCertificatePath.trim()
  const tlsPrivateKeyPath = webhookConfig.tlsPrivateKeyPath.trim()
  if (
    webhookConfig.tlsEnabled &&
    !webhookConfig.tlsConfigured &&
    (!tlsCertificatePath || !tlsPrivateKeyPath)
  ) {
    ElMessage.warning('启用原生 TLS 前必须同时填写证书和私钥绝对路径')
    return
  }
  if (Boolean(tlsCertificatePath) !== Boolean(tlsPrivateKeyPath)) {
    ElMessage.warning('证书和私钥路径必须同时填写')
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
    if (!result?.success) throw new Error(result?.error || '保存失败')
    await loadWebhook()
    emit('changed')
    ElMessage.success(webhookStatus.running ? '回调入口已保存并启动' : '回调配置已保存')
  } catch (error) {
    ElMessage.error('保存回调配置失败：' + String(error))
  } finally {
    webhookSaving.value = false
  }
}

async function toggleWebhookChannel(enabled: boolean): Promise<void> {
  const kind = webhookSelectedKind.value
  if (!kind) return
  const channel = props.channels.find((entry) => entry.kind === kind)
  if (enabled && !channel?.enabled) {
    ElMessage.warning('请先在“通道配置”中启用该 IM 通道，否则回调通过签名校验后仍无法投递给 Agent。')
    return
  }
  webhookSaving.value = true
  try {
    const result = await window.electronAPI.channelWebhook.setChannel({
      channelKind: kind,
      enabled,
    })
    if (!result?.success) throw new Error(result?.error || '切换失败')
    await loadWebhook()
    emit('changed')
    ElMessage.success(enabled ? '回调通道已启用' : '回调通道已停用')
  } catch (error) {
    ElMessage.error('切换回调通道失败：' + String(error))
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
      throw new Error(result?.error || '生成密钥失败')
    }
    rotatedWebhookKey.value = {
      keyId: result.data.keyId,
      secret: result.data.secret,
    }
    webhookSecretVisible.value = true
    await loadWebhook()
    emit('changed')
    ElMessage.success('新密钥已生成，旧密钥按轮换宽限期继续有效')
  } catch (error) {
    ElMessage.error('生成回调密钥失败：' + String(error))
  } finally {
    webhookSaving.value = false
  }
}

async function revokeWebhookKey(keyId: string): Promise<void> {
  const kind = webhookSelectedKind.value
  if (!kind || !keyId) return
  try {
    await ElMessageBox.confirm(
      '撤销后该密钥立即失效。使用它的上游回调会收到 401，确定继续？',
      '撤销回调密钥',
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
      throw new Error(result?.error || '密钥不存在或已被撤销')
    }
    await loadWebhook()
    emit('changed')
    ElMessage.success('回调密钥已撤销')
  } catch (error) {
    ElMessage.error('撤销回调密钥失败：' + String(error))
  } finally {
    webhookSaving.value = false
  }
}

function formatTime(value: number | undefined): string {
  if (!value || !Number.isFinite(value)) return '—'
  return new Date(value).toLocaleString()
}

function webhookKeyStateLabel(state: WebhookKeyView['state']): string {
  const labels: Record<WebhookKeyView['state'], string> = {
    active: '有效',
    grace: '宽限期',
    revoked: '已撤销',
    expired: '已过期',
  }
  return labels[state] || state
}

onMounted(() => {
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
    font-size: 15px;
    font-weight: 600;
  }

  p {
    max-width: 760px;
    margin: 0;
    color: var(--text-secondary, #666);
    font-size: 12px;
    line-height: 1.7;
  }
}

.webhook-form {
  max-width: 720px;
  margin-bottom: 8px;
  padding: 16px;
  border: 1px solid var(--border-color, #e4e7ed);
  border-radius: 8px;
  background: var(--card-bg, #fff);
}

.webhook-status-line {
  display: flex;
  flex-wrap: wrap;
  gap: 16px;
  margin: 12px 0;
  color: var(--text-secondary, #666);
  font-size: 12px;
}

.webhook-tls-control {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
}

.webhook-tls-hint {
  color: var(--text-secondary, #666);
  font-size: 12px;
}

.webhook-persistence-warning {
  margin: 10px 0;
  padding: 10px 12px;
  border: 1px solid color-mix(in srgb, var(--warning-base, #e6a23c) 35%, transparent);
  border-radius: 8px;
  background: color-mix(in srgb, var(--warning-base, #e6a23c) 8%, transparent);
  color: var(--text-secondary, #666);
  font-size: 12px;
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
  color: var(--text-secondary, #666);
  font-size: 12px;

  code {
    padding: 5px 9px;
    border: 1px solid var(--border-color, #e4e7ed);
    border-radius: 6px;
    background: var(--bg-secondary, #f7f8fa);
    color: var(--text-primary, #303133);
    overflow-wrap: anywhere;
  }
}

.webhook-secret-warning {
  margin: 0 0 16px;
  padding: 10px 12px;
  border-radius: 6px;
  background: color-mix(in srgb, var(--warning-base, #e6a23c) 10%, transparent);
  color: var(--text-secondary, #666);
  font-size: 12px;
  line-height: 1.6;
}
</style>
