<template>
  <el-dialog
    :model-value="modelValue"
    :title="dialogTitle"
    width="560px"
    @update:model-value="handleVisibleChange"
  >
    <div v-if="loading" class="mcp-tools__state">加载工具列表…</div>
    <div v-else-if="tools.length === 0" class="mcp-tools__state">
      该服务器当前未运行或未提供工具
    </div>
    <div v-else class="mcp-tools__list">
      <article v-for="tool in tools" :key="tool.name" class="mcp-tools__item">
        <div class="mcp-tools__item-head">
          <code class="mcp-tools__name">{{ tool.name }}</code>
          <span v-if="requiredOf(tool).length > 0" class="mcp-tools__required">
            必填:{{ requiredOf(tool).join('、') }}
          </span>
        </div>
        <p v-if="tool.description" class="mcp-tools__desc">{{ tool.description }}</p>
      </article>
    </div>
    <template #footer>
      <el-button @click="handleVisibleChange(false)">关闭</el-button>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import type { McpToolItem } from '@/composables/useMcpServers';

/**
 * MCP 工具检视图(inc-180:mcp:list-tools 转活)。
 *
 * McpManager 的 tools/list 发现链(listAllTools → listTools IPC → preload 投影)早已齐备,
 * 但渲染端零消费者——卡片只呈现「工具:N」一个数字,用户装了 MCP server 却看不到它到底
 * 提供哪些工具,审批 ToolGate 弹窗里也只有工具名没有语义。本检视图补齐这一透明性缺口:
 * 按 server 列出工具名/描述/必填参数(只读发现,不涉工具执行;invoke 仍属审批边界另行评估)。
 * 数据由 useMcpServers.handleInspectServer 预取并经 props 注入(卡片保持呈现式,不在卡片内取数);
 * 必填参数对 inputSchema.required 做防御归一(缺失/非数组/混入非字符串一律过滤)。
 * 文案硬编码中文,与 MCP 管理簇既有口径一致。
 */
const props = defineProps<{
  modelValue: boolean;
  serverName: string;
  tools: McpToolItem[];
  loading: boolean;
}>();

const emit = defineEmits<{ (e: 'update:modelValue', value: boolean): void }>();

const dialogTitle = computed<string>(() =>
  props.serverName ? `MCP 工具 — ${props.serverName}` : 'MCP 工具',
);

function requiredOf(tool: McpToolItem): string[] {
  const req = tool.inputSchema?.required;
  if (!Array.isArray(req)) return [];
  return req.filter((x): x is string => typeof x === 'string');
}

function handleVisibleChange(value: boolean): void {
  emit('update:modelValue', value);
}
</script>

<style scoped>
.mcp-tools__state {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 72px;
  color: var(--fg-tertiary);
  font-size: 12px;
}

.mcp-tools__list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  max-height: 50vh;
  overflow-y: auto;
}

.mcp-tools__item {
  padding: 10px 12px;
  border: 1px solid var(--border-color);
  border-radius: 6px;
  background: var(--bg-secondary);
}

.mcp-tools__item-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.mcp-tools__name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--fg-primary);
  font-size: 13px;
  font-weight: 600;
}

.mcp-tools__required {
  flex: 0 0 auto;
  color: var(--fg-tertiary);
  font-size: 11px;
}

.mcp-tools__desc {
  margin: 6px 0 0;
  color: var(--fg-secondary);
  font-size: 12px;
  line-height: 1.5;
  overflow-wrap: anywhere;
}
</style>