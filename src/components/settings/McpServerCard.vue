<template>
  <el-card class="mcp-server-card" shadow="hover">
    <div class="card-header">
      <div class="server-info">
        <div class="server-icon">
          <el-icon class="icon-emoji" :size="24"><Connection /></el-icon>
        </div>
        <div class="server-details">
          <h4 class="server-name">{{ server.name }}</h4>
          <span class="server-command">{{ endpointDisplay }}</span>
        </div>
      </div>
      <div class="status-indicator">
        <el-tag
          v-if="status"
          :type="runtimeTagType"
          size="small"
          effect="plain"
        >
          {{ runtimeStateLabel }}
        </el-tag>
        <el-tag :type="server.enabled ? 'success' : 'info'" size="small" effect="plain">
          {{ server.enabled ? t('settingsPanels.mcpCard.enabled') : t('settingsPanels.mcpCard.disabled') }}
        </el-tag>
      </div>
    </div>

    <div class="card-body">
      <div class="meta-row">
        <span class="meta-label">{{ t('settingsPanels.mcpCard.transport') }}</span>
        <span class="meta-value">{{ server.transport || 'stdio' }}</span>
      </div>
      <div class="meta-row">
        <span class="meta-label">{{ t('settingsPanels.mcpCard.args') }}</span>
        <span class="meta-value">{{ argsDisplay }}</span>
      </div>
      <div class="meta-row" v-if="server.env && Object.keys(server.env).length > 0">
        <span class="meta-label">{{ t('settingsPanels.mcpCard.env') }}</span>
        <span class="meta-value">{{ Object.keys(server.env).join(', ') }}</span>
      </div>
      <div class="meta-row" v-if="clientCapabilityLabels.length > 0">
        <span class="meta-label">{{ t('settingsPanels.mcpCard.capabilities') }}</span>
        <span class="meta-value capability-tags">
          <el-tag
            v-for="label in clientCapabilityLabels"
            :key="label"
            size="small"
            effect="plain"
          >
            {{ label }}
          </el-tag>
        </span>
      </div>
      <div class="meta-row" v-if="status">
        <span class="meta-label">{{ t('settingsPanels.mcpCard.tools') }}</span>
        <span class="meta-value">{{ status.toolCount }}</span>
      </div>
      <div class="meta-row" v-if="status && status.lastError">
        <span class="meta-label">{{ t('settingsPanels.mcpCard.lastError') }}</span>
        <span class="meta-value meta-error" :title="status.lastError">{{ truncatedLastError }}</span>
      </div>
    </div>

    <template #footer>
      <div class="card-actions">
        <el-button size="small" @click="handleTest">
          {{ t('settingsPanels.mcpCard.test') }}
        </el-button>
        <el-button v-if="status" size="small" @click="handleInspect">
          {{ t('settingsPanels.mcpCard.inspect') }}
        </el-button>
        <el-button
          v-if="controlState === 'start'"
          size="small"
          :disabled="controlBusy"
          @click="handleStart"
        >
          {{ t('settingsPanels.mcpCard.start') }}
        </el-button>
        <el-button
          v-else-if="controlState === 'stop'"
          size="small"
          type="warning"
          text
          :disabled="controlBusy"
          @click="handleStop"
        >
          {{ t('settingsPanels.mcpCard.stop') }}
        </el-button>
        <el-button v-else-if="controlState === 'busy'" size="small" text disabled>
          {{ controlLabel }}
        </el-button>
        <el-button size="small" @click="handleEdit">
          {{ t('settingsPanels.mcpCard.edit') }}
        </el-button>
        <el-button size="small" type="danger" text @click="handleDelete">
          {{ t('settingsPanels.mcpCard.delete') }}
        </el-button>
      </div>
    </template>
  </el-card>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { Connection } from '@element-plus/icons-vue';
import type { McpServerRuntimeStatus } from '@/composables/useMcpServers';
import { useI18n } from 'vue-i18n';

const { t } = useI18n();

interface McpServer {
  name: string;
  transport?: 'stdio' | 'http' | 'sse';
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  enabled: boolean;
  clientCapabilities?: {
    roots?: { enabled?: boolean };
    sampling?: { enabled?: boolean };
    elicitation?: { enabled?: boolean };
  };
}

const props = defineProps<{
  server: McpServer;
  /** 运行态(inc-172);无运行实例或加载失败时为 undefined/null,卡片不呈现运行态 */
  status?: McpServerRuntimeStatus | null;
  /** 运行时控制忙碌(inc-174);忙碌期间启动/停止按钮禁用 */
  controlBusy?: boolean;
}>();

const argsDisplay = computed<string>(() => {
  const args = props.server.args;
  return args && args.length > 0 ? args.join(', ') : '-';
});

const endpointDisplay = computed<string>(() => {
  const value = props.server.transport === 'http' || props.server.transport === 'sse'
    ? props.server.url ?? ''
    : props.server.command ?? ''
  return truncateCommand(value || '-')
});

const clientCapabilityLabels = computed<string[]>(() => {
  const labels: string[] = [];
  if (props.server.clientCapabilities?.roots?.enabled) labels.push('Roots');
  if (props.server.clientCapabilities?.sampling?.enabled) labels.push('Sampling');
  if (props.server.clientCapabilities?.elicitation?.enabled) labels.push('Elicitation');
  return labels;
});

/** 运行态标签/类型映射(inc-172);未知状态值原样呈现(防御,后端枚举为闭合联合) */
const RUNTIME_STATE_KEYS: Record<string, string> = {
  ready: 'ready',
  starting: 'starting',
  stopped: 'stopped',
  crashed: 'crashed',
  stopping: 'stopping',
};

const RUNTIME_TAG_TYPES: Record<string, 'success' | 'info' | 'warning' | 'danger'> = {
  ready: 'success',
  starting: 'warning',
  stopped: 'info',
  crashed: 'danger',
  stopping: 'warning',
};

const runtimeStateLabel = computed<string>(() => {
  const state = props.status?.state;
  if (!state) return '';
  const key = RUNTIME_STATE_KEYS[state];
  return key ? t(`settingsPanels.mcpCard.${key}`) : state;
});

const runtimeTagType = computed<'success' | 'info' | 'warning' | 'danger'>(() => {
  const state = props.status?.state;
  return (state && RUNTIME_TAG_TYPES[state]) || 'info';
});

const truncatedLastError = computed<string>(() => {
  const e = props.status?.lastError;
  if (!e) return '';
  return e.length <= 80 ? e : e.substring(0, 80) + '...';
});

/** 运行时控制按钮态(inc-174):仅就绪呈「停止」、仅已停止/崩溃呈「启动」、
 *  启动中/停止中呈禁用态忙碌按钮;运行态未知(无 status 或未知状态值)不呈控制入口
 *  (如实,不臆造——与运行态标签的防御口径一致) */
const controlState = computed<'start' | 'stop' | 'busy' | 'none'>(() => {
  const state = props.status?.state;
  if (!state) return 'none';
  if (state === 'ready') return 'stop';
  if (state === 'stopped' || state === 'crashed') return 'start';
  if (state === 'starting' || state === 'stopping') return 'busy';
  return 'none';
});

const controlLabel = computed<string>(() => {
  if (controlState.value === 'start') return t('settingsPanels.mcpCard.start');
  if (controlState.value === 'stop') return t('settingsPanels.mcpCard.stop');
  const state = props.status?.state;
  if (state === 'starting') return t('settingsPanels.mcpCard.starting');
  if (state === 'stopping') return t('settingsPanels.mcpCard.stopping');
  return '';
});

const emit = defineEmits<{
  edit: [];
  delete: [];
  test: [];
  start: [];
  stop: [];
  inspect: [];
}>();

function truncateCommand(command: string): string {
  if (command.length <= 40) return command;
  return command.substring(0, 40) + '...';
}

function handleEdit(): void {
  emit('edit');
}

function handleDelete(): void {
  emit('delete');
}

function handleTest(): void {
  emit('test');
}

function handleStart(): void {
  emit('start');
}

function handleStop(): void {
  emit('stop');
}

function handleInspect(): void {
  emit('inspect');
}
</script>

<style lang="scss" scoped>

.mcp-server-card {
  transition: box-shadow var(--duration-base) var(--ease-standard);
}

.card-header {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 16px;
}

.server-info {
  display: flex;
  gap: 12px;
  flex: 1;
}

.server-icon {
  width: 48px;
  height: 48px;
  border-radius: var(--radius-lg);
  background: var(--el-color-primary-light-9);
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.icon-emoji {
  color: var(--el-color-primary);
}

.server-details {
  flex: 1;
  min-width: 0;
}

.server-name {
  font-size: var(--font-size-title-3);
  font-weight: 600;
  color: var(--fg-primary);
  margin: 0 0 4px 0;
}

.server-command {
  font-size: var(--font-size-callout);
  color: var(--fg-secondary);
  font-family: var(--font-family-mono);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  display: block;
}

.status-indicator {
  display: flex;
  align-items: center;
  gap: 8px;
}

.card-body {
  margin-top: 12px;
  padding-top: 12px;
  border-top: 1px solid var(--border-base);
}

.meta-row {
  display: flex;
  gap: 8px;
  align-items: flex-start;
  margin-bottom: 8px;
  font-size: var(--font-size-callout);
}

.meta-label {
  color: var(--fg-secondary);
  font-weight: 500;
  flex-shrink: 0;
}

.meta-value {
  color: var(--fg-primary);
  word-break: break-all;
}

.meta-error {
  color: var(--el-color-danger);
}

.capability-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.card-actions {
  display: flex;
  gap: 8px;
  justify-content: flex-end;
}
</style>
