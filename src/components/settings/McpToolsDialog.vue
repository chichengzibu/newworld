<template>
  <el-dialog
    :model-value="modelValue"
    :title="dialogTitle"
    width="560px"
    @update:model-value="handleVisibleChange"
  >
    <!-- 提示词渲染模式(inc-184):参数表单与消息结果,替代三页签目录 -->
    <template v-if="promptDetail">
      <div class="mcp-tools__detail-head">
        <span class="mcp-tools__detail-title">{{ promptDetail.name }}</span>
      </div>
      <p v-if="promptDetail.description" class="mcp-tools__desc">{{ promptDetail.description }}</p>
      <div v-if="promptDetail.arguments.length > 0" class="mcp-tools__form">
        <div v-for="arg in promptDetail.arguments" :key="arg.name" class="mcp-tools__form-row">
          <span class="mcp-tools__form-label">
            {{ arg.name }}<span v-if="arg.required" class="mcp-tools__required"> *</span>
          </span>
          <el-input v-model="formValues[arg.name]" size="small" :placeholder="arg.name" />
        </div>
      </div>
      <p v-if="formError" class="mcp-tools__state mcp-tools__state--error">{{ formError }}</p>
      <el-button size="small" type="primary" @click="handleGenerate">{{ t('settingsPanels.mcpTools.generate') }}</el-button>
      <div v-if="promptDetail.loading" class="mcp-tools__state">{{ t('settingsPanels.mcpTools.rendering') }}</div>
      <div v-else-if="promptDetail.error" class="mcp-tools__state mcp-tools__state--error">{{ promptDetail.error }}</div>
      <div v-else-if="!promptDetail.generated" class="mcp-tools__state">{{ t('settingsPanels.mcpTools.clickGenerate') }}</div>
      <div v-else class="mcp-tools__messages">
        <section v-for="(message, index) in promptDetail.messages" :key="index" class="mcp-tools__message">
          <span class="mcp-tools__message-role">{{ message.role === 'assistant' ? t('settingsPanels.mcpTools.roleAssistant') : t('settingsPanels.mcpTools.roleUser') }}</span>
          <pre v-if="message.text" class="mcp-tools__content-text">{{ message.text }}</pre>
          <p v-if="message.truncated" class="mcp-tools__state">{{ t('settingsPanels.mcpTools.truncated') }}</p>
          <div v-if="message.image" class="mcp-tools__state">{{ t('settingsPanels.mcpTools.imageContent', { mime: message.image.mimeType || t('settingsPanels.mcpTools.unknownMime') }) }}</div>
          <div v-if="message.resource">
            <pre v-if="message.resource.text" class="mcp-tools__content-text">{{ message.resource.text }}</pre>
            <div class="mcp-tools__state">{{ t('settingsPanels.mcpTools.resourceContent', { uri: message.resource.uri || t('settingsPanels.mcpTools.unknownUri') }) }}</div>
          </div>
        </section>
      </div>
    </template>
    <!-- 详情模式(inc-183):资源内容检阅,替代三页签目录 -->
    <template v-else-if="detail">
      <div class="mcp-tools__detail-head">
        <span class="mcp-tools__detail-title" :title="detail.uri">{{ detail.title }}</span>
      </div>
      <div v-if="detail.loading" class="mcp-tools__state">{{ t('settingsPanels.mcpTools.readContent') }}</div>
      <div v-else-if="detail.error" class="mcp-tools__state mcp-tools__state--error">{{ detail.error }}</div>
      <div v-else-if="detail.contents.length === 0" class="mcp-tools__state">{{ t('settingsPanels.mcpTools.noResourceContent') }}</div>
      <div v-else class="mcp-tools__content-list">
        <section v-for="(content, index) in detail.contents" :key="index" class="mcp-tools__content">
          <div v-if="content.mimeType" class="mcp-tools__content-mime">{{ content.mimeType }}</div>
          <pre v-if="content.text" class="mcp-tools__content-text">{{ content.text }}</pre>
          <div v-else-if="content.blob" class="mcp-tools__state">{{ t('settingsPanels.mcpTools.binaryContent', { mime: content.mimeType || t('settingsPanels.mcpTools.unknownMime') }) }}</div>
        </section>
        <p v-if="detail.truncated" class="mcp-tools__state">{{ t('settingsPanels.mcpTools.truncated') }}</p>
      </div>
    </template>
    <!-- 列表模式:三页签能力目录 -->
    <template v-else>
      <div v-if="loading" class="mcp-tools__state">{{ t('settingsPanels.mcpTools.loadingCatalog') }}</div>
      <el-tabs v-else v-model="activeTab" class="mcp-tools__tabs">
        <el-tab-pane :label="t('settingsPanels.mcpTools.tabTools')" name="tools">
          <div v-if="tools.length === 0" class="mcp-tools__state">
            {{ t('settingsPanels.mcpTools.noTools') }}
          </div>
          <div v-else class="mcp-tools__list">
            <article v-for="tool in tools" :key="tool.name" class="mcp-tools__item">
              <div class="mcp-tools__item-head">
                <code class="mcp-tools__name">{{ tool.name }}</code>
                <span v-if="requiredOf(tool).length > 0" class="mcp-tools__required">
                  {{ t('settingsPanels.mcpTools.required', { names: requiredOf(tool).join(listSeparator()) }) }}
                </span>
              </div>
              <p v-if="tool.description" class="mcp-tools__desc">{{ tool.description }}</p>
            </article>
          </div>
        </el-tab-pane>
        <el-tab-pane :label="t('settingsPanels.mcpTools.tabPrompts')" name="prompts">
          <div v-if="prompts.length === 0" class="mcp-tools__state">
            {{ t('settingsPanels.mcpTools.noPrompts') }}
          </div>
          <div v-else class="mcp-tools__list">
            <article v-for="prompt in prompts" :key="prompt.name" class="mcp-tools__item">
              <div class="mcp-tools__item-head">
                <code class="mcp-tools__name">{{ prompt.name }}</code>
                <span v-if="promptArgsOf(prompt).length > 0" class="mcp-tools__required">
                  {{ t('settingsPanels.mcpTools.args', { names: promptArgsOf(prompt).join(listSeparator()) }) }}
                </span>
              </div>
              <p v-if="prompt.description" class="mcp-tools__desc">{{ prompt.description }}</p>
              <el-button
                size="small"
                text
                type="primary"
                class="mcp-tools__view"
                @click="emit('render-prompt', prompt)"
              >
                {{ t('settingsPanels.mcpTools.render') }}
              </el-button>
            </article>
          </div>
        </el-tab-pane>
        <el-tab-pane :label="t('settingsPanels.mcpTools.tabResources')" name="resources">
          <div v-if="resources.length === 0" class="mcp-tools__state">
            {{ t('settingsPanels.mcpTools.noResources') }}
          </div>
          <div v-else class="mcp-tools__list">
            <article v-for="resource in resources" :key="resource.uri || resource.name" class="mcp-tools__item">
              <div class="mcp-tools__item-head">
                <code class="mcp-tools__name">{{ resource.name || resource.uri }}</code>
                <span v-if="resource.mimeType" class="mcp-tools__required">{{ resource.mimeType }}</span>
              </div>
              <p v-if="resource.uri" class="mcp-tools__uri">{{ resource.uri }}</p>
              <p v-if="resource.description" class="mcp-tools__desc">{{ resource.description }}</p>
              <el-button
                size="small"
                text
                type="primary"
                class="mcp-tools__view"
                @click="emit('view-resource', resource)"
              >
                {{ t('settingsPanels.mcpTools.viewContent') }}
              </el-button>
            </article>
          </div>
        </el-tab-pane>
      </el-tabs>
    </template>
    <template #footer>
      <el-button v-if="promptDetail || detail" @click="handleBack">{{ t('settingsPanels.mcpTools.back') }}</el-button>
      <el-button v-else @click="handleVisibleChange(false)">{{ t('settingsPanels.mcpTools.close') }}</el-button>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type {
  McpToolItem,
  McpPromptItem,
  McpResourceItem,
  McpResourceDetail,
  McpPromptDetail,
} from '@/composables/useMcpServers';
import { useI18n } from 'vue-i18n';
import { listSeparator } from '@/utils/localeFormat';

const { t } = useI18n();

/**
 * MCP 能力检视图(inc-180 工具 + inc-182 提示词/资源 + inc-183 资源内容检阅 + inc-184 提示词渲染)。
 *
 * McpManager 的发现链(tools/list、prompts/list、resources/list、resources/read → listAll* → IPC →
 * preload 投影)早已齐备,但渲染端零消费者——卡片只呈现「工具:N」一个数字,用户装了 MCP server 却看不到
 * 它到底提供哪些工具/提示词/资源,更看不到资源内容。本检视图补齐透明性缺口:列表模式按 server 分三页签
 * 列出工具(名/描述/必填参数)、提示词(名/描述/参数)、资源(uri/名/描述/mimeType);资源经「查看内容」
 * 进入详情模式呈内容(文本截断、二进制占位);提示词经「渲染」进入表单模式,填参生成并呈现消息(文本/
 * 图像/资源占位)。均为只读发现,不涉工具执行(invoke 仍属审批边界)。数据由 useMcpServers 预取并经 props 注入(卡片保持呈现式);
 * 逐字段防御归一在 composable 完成。文案硬编码中文,与 MCP 管理簇一致。
 */
const props = defineProps<{
  modelValue: boolean;
  serverName: string;
  tools: McpToolItem[];
  prompts: McpPromptItem[];
  resources: McpResourceItem[];
  loading: boolean;
  detail: McpResourceDetail | null;
  promptDetail: McpPromptDetail | null;
}>();

const emit = defineEmits<{
  (e: 'update:modelValue', value: boolean): void;
  (e: 'view-resource', resource: McpResourceItem): void;
  (e: 'close-detail'): void;
  (e: 'render-prompt', prompt: McpPromptItem): void;
  (e: 'generate-prompt', args: Record<string, string>): void;
  (e: 'close-prompt-detail'): void;
}>();

const activeTab = ref('tools');

// 提示词参数表单(inc-184):表单值属纯 UI 态,归对话框本地;切换提示词即重置。
const formValues = ref<Record<string, string>>({});
const formError = ref('');
watch(
  () => props.promptDetail?.name,
  () => {
    formValues.value = {};
    formError.value = '';
  },
);

function handleBack(): void {
  if (props.promptDetail) emit('close-prompt-detail');
  else emit('close-detail');
}

function handleGenerate(): void {
  const spec = props.promptDetail;
  if (!spec) return;
  const missing = spec.arguments.filter((a) => a.required && !(formValues.value[a.name] ?? '').trim());
  if (missing.length > 0) {
    formError.value = t('settingsPanels.mcpTools.formError', { names: missing.map((m) => m.name).join(listSeparator()) });
    return;
  }
  formError.value = '';
  emit('generate-prompt', { ...formValues.value });
}

const dialogTitle = computed<string>(() =>
  props.serverName ? t('settingsPanels.mcpTools.titleWith', { name: props.serverName }) : t('settingsPanels.mcpTools.titlePlain'),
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
  font-size: var(--font-size-caption-1);
}

.mcp-tools__state--error {
  color: var(--danger);
}

.mcp-tools__detail-head {
  display: flex;
  align-items: center;
  margin-bottom: 10px;
}

.mcp-tools__detail-title {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--fg-primary);
  font-size: var(--font-size-callout);
  font-weight: 600;
}

.mcp-tools__content-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
  max-height: 50vh;
  overflow-y: auto;
}

.mcp-tools__content {
  padding: 10px 12px;
  border: 1px solid var(--border-base);
  border-radius: var(--radius-sm);
  background: var(--bg-secondary);
}

.mcp-tools__content-mime {
  margin-bottom: 6px;
  color: var(--fg-tertiary);
  font-size: var(--font-size-caption-2);
}

.mcp-tools__content-text {
  margin: 0;
  max-height: 40vh;
  overflow: auto;
  color: var(--fg-secondary);
  font-family: var(--font-family-mono);
  font-size: var(--font-size-caption-1);
  line-height: 1.5;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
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
  border: 1px solid var(--border-base);
  border-radius: var(--radius-sm);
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
  font-size: var(--font-size-callout);
  font-weight: 600;
}

.mcp-tools__required {
  flex: 0 0 auto;
  color: var(--fg-tertiary);
  font-size: var(--font-size-caption-2);
}

.mcp-tools__uri {
  margin: 4px 0 0;
  color: var(--fg-tertiary);
  font-size: var(--font-size-caption-2);
  overflow-wrap: anywhere;
}

.mcp-tools__view {
  margin-top: 6px;
}

.mcp-tools__desc {
  margin: 6px 0 0;
  color: var(--fg-secondary);
  font-size: var(--font-size-caption-1);
  line-height: 1.5;
  overflow-wrap: anywhere;
}

.mcp-tools__form {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin: 10px 0;
}

.mcp-tools__form-row {
  display: flex;
  align-items: center;
  gap: 10px;
}

.mcp-tools__form-label {
  flex: 0 0 120px;
  overflow: hidden;
  color: var(--fg-secondary);
  font-size: var(--font-size-caption-1);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.mcp-tools__messages {
  display: flex;
  flex-direction: column;
  gap: 10px;
  max-height: 50vh;
  margin-top: 10px;
  overflow-y: auto;
}

.mcp-tools__message {
  padding: 10px 12px;
  border: 1px solid var(--border-base);
  border-radius: var(--radius-sm);
  background: var(--bg-secondary);
}

.mcp-tools__message-role {
  display: inline-block;
  margin-bottom: 6px;
  color: var(--fg-tertiary);
  font-size: var(--font-size-caption-2);
}
</style>
