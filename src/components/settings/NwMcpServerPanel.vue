<template>
  <div class="nw-mcp-panel">
    <div class="nw-mcp-head">
      <div class="nw-mcp-titles">
        <h3 class="nw-mcp-title">将 NW 暴露为 MCP Server</h3>
        <p class="nw-mcp-sub">v1 只读三工具 · 默认关闭 · 调用仍走 OpenClaw 权限校验与审计</p>
      </div>
      <el-switch
        :model-value="enabled"
        :loading="saving"
        aria-label="MCP 暴露开关"
        @update:model-value="toggle"
      />
    </div>

    <el-alert
      v-if="!enabled"
      type="info"
      :closable="false"
      show-icon
      title="开关关闭:外部 MCP 客户端的调用会被拒绝(fail-closed)"
    />
    <el-alert
      v-else-if="status?.scriptPath === null"
      type="warning"
      :closable="false"
      show-icon
      title="桥脚本 nw-mcp-server.mjs 未找到:请确认安装包完整(vite copy 插件应复制 electron/mcp/bin)"
    />

    <template v-if="enabled && status?.scriptPath">
      <div class="nw-mcp-row">
        <span class="nw-mcp-label">网关端口</span>
        <code class="nw-mcp-code">{{ status.gatewayPort }}</code>
        <span class="nw-mcp-label">令牌</span>
        <template v-if="token">
          <code class="nw-mcp-code nw-mcp-token">{{ token ? token.slice(0, 8) + '…' + token.slice(-4) : '' }}</code>
          <el-button size="small" text @click="copyToken">复制令牌</el-button>
        </template>
        <el-button v-else size="small" text :loading="tokenLoading" @click="loadToken">读取令牌</el-button>
      </div>

      <div class="nw-mcp-label">接入片段(MCP 客户端通用)</div>
      <pre class="nw-mcp-snippet">{{ snippet }}</pre>

      <div class="nw-mcp-disclose">
        信任披露:暴露面 v1 仅 read_file / list_directory / file_exists 三个只读工具,
        写与执行类操作不在暴露面内;每次调用仍经 OpenClaw 网关逐操作权限校验与审计。
        令牌等同本机只读文件面的控制凭据,请勿外泄或提交入库。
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
  const script = status.value?.scriptPath ?? '<nw-mcp-server.mjs 路径>';
  const port = status.value?.gatewayPort ?? 18789;
  return JSON.stringify(
    {
      mcpServers: {
        newworld: {
          command: 'node',
          args: [script],
          env: {
            NW_MCP_TOKEN: token.value || '<粘贴令牌>',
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
    else ElMessage.error(res?.error || '读取令牌失败');
  } catch {
    ElMessage.error('读取令牌失败');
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
      ElMessage.success(next ? 'MCP 暴露已开启(默认只读三工具)' : 'MCP 暴露已关闭');
    } else {
      ElMessage.error(res?.error || '切换失败');
    }
  } catch {
    ElMessage.error('切换失败');
  } finally {
    saving.value = false;
  }
}

async function copyToken(): Promise<void> {
  try {
    await navigator.clipboard.writeText(token.value);
    ElMessage.success('令牌已复制');
  } catch {
    ElMessage.error('复制失败');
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
  font-size: 14px;
  font-weight: 600;
}

.nw-mcp-sub {
  margin: 4px 0 0;
  font-size: 12px;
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
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.nw-mcp-code {
  font-family: var(--font-family-mono, monospace);
  font-size: 12px;
}

.nw-mcp-snippet {
  margin: 8px 0 0;
  padding: 12px;
  overflow-x: auto;
  border: 1px solid var(--el-border-color-light);
  border-radius: 8px;
  background: var(--el-fill-color-light);
  font-family: var(--font-family-mono, monospace);
  font-size: 12px;
  line-height: 1.6;
}

.nw-mcp-disclose {
  margin-top: 12px;
  font-size: 12px;
  line-height: 1.7;
  color: var(--el-text-color-secondary);
}
</style>
