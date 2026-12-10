<template>
  <el-dialog
    :model-value="modelValue"
    :title="dialogTitle"
    width="560px"
    @update:model-value="handleVisibleChange"
  >
    <div v-if="loading" class="mcp-tools__state">加载能力目录…</div>
    <el-tabs v-else v-model="activeTab" class="mcp-tools__tabs">
      <el-tab-pane label="工具" name="tools">
        <div v-if="tools.length === 0" class="mcp-tools__state">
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
      </el-tab-pane>
      <el-tab-pane label="提示词" name="prompts">
        <div v-if="prompts.length === 0" class="mcp-tools__state">
          该服务器当前未运行或未提供提示词
        </div>
        <div v-else class="mcp-tools__list">
          <article v-for="prompt in prompts" :key="prompt.name" class="mcp-tools__item">
            <div class="mcp-tools__item-head">
              <code class="mcp-tools__name">{{ prompt.name }}</code>
              <span v-if="promptArgsOf(prompt).length > 0" class="mcp-tools__required">
                参数:{{ promptArgsOf(prompt).join('、') }}
              </span>
            </div>
            <p v-if="prompt.description" class="mcp-tools__desc">{{ prompt.description }}</p>
          </article>
        </div>
      </el-tab-pane>
      <el-tab-pane label="资源" name="resources">
        <div v-if="resources.length === 0" class="mcp-tools__state">
          该服务器当前未运行或未提供资源
        </div>
        <div v-else class="mcp-tools__list">
          <article v-for="resource in resources" :key="resource.uri || resource.name" class="mcp-tools__item">
            <div class="mcp-tools__item-head">
              <code class="mcp-tools__name">{{ resource.name || resource.uri }}</code>
              <span v-if="resource.mimeType" class="mcp-tools__required">{{ resource.mimeType }}</span>
            </div>
            <p v-if="resource.uri" class="mcp-tools__uri">{{ resource.uri }}</p>
            <p v-if="resource.description" class="mcp-tools__desc">{{ resource.description }}</p>
          </article>
        </div>
      </el-tab-pane>
    </el-tabs>
    <template #footer>
      <el-button @click="handleVisibleChange(false)">关闭</el-button>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue';
import type { McpToolItem, McpPromptItem, McpResourceItem } from '@/composables/useMcpServers';

/**
 * MCP 能力检视图(inc-180 工具 + inc-182 提示词/资源)。
 *
 * McpManager 的发现链(tools/list、prompts/list、resources/list → listAll* → IPC → preload 投影)
 * 早已齐备,但渲染端零消费者——卡片只呈现「工具:N」一个数字,用户装了 MCP server 却看不到它到底
 * 提供哪些工具/提示词/资源。本检视图补齐这一透明性缺口:按 server 分三页签列出工具(名/描述/必填参数)、
 * 提示词(名/描述/参数)、资源(uri/名/描述/mimeType),均为只读发现,不涉工具执行(invoke 仍属审批边界),
 * 资源内容读取与提示词渲染后续切片。数据由 useMcpServers.handleInspectServer 三目录并行预取并经 props
 * 注入(卡片保持呈现式,不在卡片内取数);逐字段防御归一在 composable 完成。文案硬编码中文,与 MCP 管理簇一致。
 */
const props = defineProps<{
  modelValue: boolean;
  serverName: string;
  tools: McpToolItem[];
  prompts: McpPromptItem[];
  resources: McpResourceItem[];
  loading: boolean;
}>();

const emit = defineEmits<{ (e: 'update:modelValue', value: boolean): void }>();

const activeTab = ref('tools');

const dialogTitle = computed<string>(() =>
  props.serverName ? `MCP 能力 — ${props.serverName}` : 'MCP 能力',
);

function requiredOf(tool: McpToolItem): string[] {
  const req = tool.inputSchema?.required;
  if (!Array.isArray(req)) return [];
  return req.filter((x): x is string => typeof x === 'string');
}

function promptArgsOf(prompt: McpPromptItem): string[] {
  return prompt.arguments.map((a) => (a.required ? `${a.name}*` : a.name));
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

.mcp-tools__uri {
  margin: 4px 0 0;
  color: var(--fg-tertiary);
  font-size: 11px;
  overflow-wrap: anywhere;
}

.mcp-tools__desc {
  margin: 6px 0 0;
  color: var(--fg-secondary);
  font-size: 12px;
  line-height: 1.5;
  overflow-wrap: anywhere;
}
</style>
