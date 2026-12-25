<template>
  <div class="nw-mcp-panel">
    <div class="nw-mcp-head">
      <div class="nw-mcp-titles">
        <h3 class="nw-mcp-title">{{ t('settingsPanels.nwMcp.title') }}</h3>
        <p class="nw-mcp-sub">{{ t('settingsPanels.nwMcp.sub') }}</p>
      </div>
      <el-switch
        :model-value="enabled"
        :loading="saving"
        :aria-label="t('settingsPanels.nwMcp.switchLabel')"
        @update:model-value="toggle"
      />
    </div>

    <el-alert
      v-if="!enabled"
      type="info"
      :closable="false"
      show-icon
      :title="t('settingsPanels.nwMcp.alertOff')"
    />
    <el-alert
      v-else-if="status?.scriptPath === null"
      type="warning"
      :closable="false"
      show-icon
      :title="t('settingsPanels.nwMcp.alertNoScript')"
    />

    <template v-if="enabled && status?.scriptPath">
      <div class="nw-mcp-row">
        <span class="nw-mcp-label">{{ t('settingsPanels.nwMcp.port') }}</span>
        <code class="nw-mcp-code">{{ status.gatewayPort }}</code>
        <span class="nw-mcp-label">{{ t('settingsPanels.nwMcp.token') }}</span>
        <template v-if="token">
          <code class="nw-mcp-code nw-mcp-token">{{ token ? token.slice(0, 8) + '…' + token.slice(-4) : '' }}</code>
          <el-button size="small" text @click="copyToken">{{ t('settingsPanels.nwMcp.copyToken') }}</el-button>
        </template>
        <el-button v-else size="small" text :loading="tokenLoading" @click="loadToken">{{ t('settingsPanels.nwMcp.loadToken') }}</el-button>
      </div>

      <div class="nw-mcp-label">{{ t('settingsPanels.nwMcp.snippetLabel') }}</div>
      <pre class="nw-mcp-snippet">{{ snippet }}</pre>

      <div class="nw-mcp-disclose">
        {{ t('settingsPanels.nwMcp.disclose') }}
      </div>
    </template>
  </div>
</template>

<script setup lang="ts">
/**
 * New World — MCP 暴露面板(inc-416,G3 生态三件套之 MCP server 暴露)
 *
 * 开关默认关闭;开启后给出桥脚本路径 + 网关端口 + 令牌 + 接入片段。
 * 信任披露如实:v1 只读三工具、仍走 OpenClaw 权限与审计、令牌敏感。
 * 开关真源在主进程 ConfigStore 'mcpExposure';桥侧每次调用经 /health 读同一值。
 */
import { computed, onMounted, ref } from 'vue';
import { ElMessage } from 'element-plus/es/components/message/index';
import { useI18n } from 'vue-i18n';

const { t } = useI18n();

interface McpExposureStatus {
  enabled: boolean;
  updatedAt: number | null;
  scriptPath: string | null;
  gatewayPort: number;
}

const status = ref<McpExposureStatus | null>(null);
const saving = ref(false);
const token = ref('');
const tokenLoading = ref(false);

const enabled = computed(() => status.value?.enabled === true);

const snippet = computed(() => {
  const script = status.value?.scriptPath ?? t('settingsPanels.nwMcp.scriptPathPlaceholder');
  const port = status.value?.gatewayPort ?? 18789;
  return JSON.stringify(
    {
      mcpServers: {
        newworld: {
          command: 'node',
          args: [script],
          env: {
            NW_MCP_TOKEN: token.value || t('settingsPanels.nwMcp.tokenPlaceholder'),
            NW_MCP_GATEWAY_URL: `http://127.0.0.1:${port}`,
          },
        },
      },
    },
    null,
    2,
  );
});

async function loadStatus(): Promise<void> {
  try {
    const res = await (window as any).electronAPI?.mcpExposure?.status?.();
    if (res?.success) status.value = res.data ?? null;
  } catch (e) {
    console.error('mcpExposure status failed', e);
  }
}

async function loadToken(): Promise<void> {
  tokenLoading.value = true;
  try {
    const res = await (window as any).electronAPI?.gateway?.getAuthToken?.();
    if (res?.success) token.value = res.data?.token ?? '';
    else ElMessage.error(res?.error || t('settingsPanels.nwMcp.tokenReadFailed'));
  } catch {
    ElMessage.error(t('settingsPanels.nwMcp.tokenReadFailed'));
  } finally {
    tokenLoading.value = false;
  }
}

async function toggle(next: unknown): Promise<void> {
  if (typeof next !== 'boolean') return;
  saving.value = true;
  try {
    const res = await (window as any).electronAPI?.mcpExposure?.setEnabled?.(next);
    if (res?.success) {
      status.value = res.data ? { ...(status.value as McpExposureStatus), ...res.data } : status.value;
      ElMessage.success(next ? t('settingsPanels.nwMcp.onToast') : t('settingsPanels.nwMcp.offToast'));
    } else {
      ElMessage.error(res?.error || t('settingsPanels.nwMcp.toggleFailed'));
    }
  } catch {
    ElMessage.error(t('settingsPanels.nwMcp.toggleFailed'));
  } finally {
    saving.value = false;
  }
}

async function copyToken(): Promise<void> {
  try {
    await navigator.clipboard.writeText(token.value);
    ElMessage.success(t('settingsPanels.nwMcp.copied'));
  } catch {
    ElMessage.error(t('settingsPanels.nwMcp.copyFailed'));
  }
}

onMounted(loadStatus);
</script>

<style scoped lang="scss">
.nw-mcp-panel {
  margin-top: 24px;
  padding-top: 16px;
  border-top: 1px solid var(--el-border-color-light);
}

.nw-mcp-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
}

.nw-mcp-title {
  margin: 0;
  font-size: var(--font-size-body);
  font-weight: 600;
}

.nw-mcp-sub {
  margin: 4px 0 0;
  font-size: var(--font-size-caption-1);
  color: var(--el-text-color-secondary);
}

.nw-mcp-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 12px;
}

.nw-mcp-label {
  font-size: var(--font-size-caption-1);
  color: var(--el-text-color-secondary);
}

.nw-mcp-code {
  font-family: var(--font-family-mono);
  font-size: var(--font-size-caption-1);
}

.nw-mcp-snippet {
  margin: 8px 0 0;
  padding: 12px;
  overflow-x: auto;
  border: 1px solid var(--el-border-color-light);
  border-radius: var(--radius-md);
  background: var(--el-fill-color-light);
  font-family: var(--font-family-mono);
  font-size: var(--font-size-caption-1);
  line-height: 1.6;
}

.nw-mcp-disclose {
  margin-top: 12px;
  font-size: var(--font-size-caption-1);
  line-height: 1.7;
  color: var(--el-text-color-secondary);
}
</style>
