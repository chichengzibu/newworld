<template>
  <el-dialog
    :model-value="modelValue"
    :title="isEdit ? t('settingsPanels.mcpForm.titleEdit') : t('settingsPanels.mcpForm.titleAdd')"
    width="600px"
    :close-on-click-modal="false"
    @update:model-value="handleDialogClose"
  >
    <el-form ref="formRef" :model="formData" :rules="formRules" label-width="120px">
      <el-form-item :label="t('settingsPanels.mcpForm.name')" prop="name">
        <el-input v-model="formData.name" :placeholder="t('settingsPanels.mcpForm.namePlaceholder')" />
      </el-form-item>

      <el-form-item :label="t('settingsPanels.mcpForm.transport')">
        <el-select v-model="formData.transport" style="width: 100%">
          <el-option :label="t('settingsPanels.mcpForm.stdio')" value="stdio" />
          <el-option label="Streamable HTTP" value="http" />
          <el-option :label="t('settingsPanels.mcpForm.sse')" value="sse" />
        </el-select>
      </el-form-item>

      <el-form-item v-if="formData.transport === 'stdio'" :label="t('settingsPanels.mcpForm.command')" prop="command">
        <el-input v-model="formData.command" :placeholder="t('settingsPanels.mcpForm.commandPlaceholder')" />
      </el-form-item>

      <el-form-item v-if="formData.transport === 'stdio'" :label="t('settingsPanels.mcpForm.args')">
        <div class="args-container">
          <div class="args-list">
            <div class="arg-row" v-for="(arg, index) in formData.args" :key="index">
              <el-input v-model="formData.args[index]" :placeholder="t('settingsPanels.mcpForm.argPlaceholder', { n: index + 1 })" class="arg-input" />
              <el-button size="small" @click="removeArg(index)">
                <el-icon><Delete /></el-icon>
              </el-button>
            </div>
          </div>
          <el-button size="small" type="primary" text @click="addArg">
            <el-icon><Plus /></el-icon>
            {{ t('settingsPanels.mcpForm.addArg') }}
          </el-button>
        </div>
      </el-form-item>

      <el-form-item v-if="formData.transport === 'stdio'" :label="t('settingsPanels.mcpForm.env')">
        <div class="env-container">
          <div class="env-list">
            <div class="env-row" v-for="(value, key) in formData.env" :key="key">
              <el-input v-model="formData.envKeys[key]" :placeholder="t('settingsPanels.mcpForm.key')" class="env-key" />
              <el-input v-model="formData.env[key]" :placeholder="t('settingsPanels.mcpForm.value')" class="env-value" />
              <el-button size="small" @click="removeEnv(key)">
                <el-icon><Delete /></el-icon>
              </el-button>
            </div>
          </div>
          <el-button size="small" type="primary" text @click="addEnv">
            <el-icon><Plus /></el-icon>
            {{ t('settingsPanels.mcpForm.addEnv') }}
          </el-button>
        </div>
      </el-form-item>

      <el-form-item v-else :label="t('settingsPanels.mcpForm.url')" prop="url">
        <el-input v-model="formData.url" placeholder="https://example.com/mcp" />
      </el-form-item>

      <el-form-item v-if="formData.transport !== 'stdio'" :label="t('settingsPanels.mcpForm.headers')">
        <el-input
          v-model="headersText"
          type="textarea"
          :rows="3"
          :placeholder="t('settingsPanels.mcpForm.headersPlaceholder')"
        />
      </el-form-item>

      <el-form-item
        v-if="formData.transport === 'stdio' || formData.exposeRoots"
        :label="t('settingsPanels.mcpForm.allowedPaths')"
      >
        <el-input
          v-model="allowedPathsText"
          type="textarea"
          :rows="3"
          :placeholder="t('settingsPanels.mcpForm.allowedPathsPlaceholder')"
        />
        <div class="dir-empty">
          {{ t('settingsPanels.mcpForm.pathSandbox') }}
        </div>
      </el-form-item>

      <el-form-item v-if="formData.transport === 'stdio'" :label="t('settingsPanels.mcpForm.network')">
        <div class="network-toggle">
          <el-switch v-model="formData.networkAccess" />
          <span>{{ t('settingsPanels.mcpForm.networkHint') }}</span>
        </div>
      </el-form-item>

      <el-form-item :label="t('settingsPanels.mcpForm.capabilities')">
        <div class="capability-list">
          <div class="capability-row">
            <el-switch v-model="formData.exposeRoots" />
            <div class="capability-copy">
              <strong>{{ t('settingsPanels.mcpForm.rootsTitle') }}</strong>
              <span>{{ t('settingsPanels.mcpForm.rootsDesc') }}</span>
            </div>
          </div>
          <div class="capability-row">
            <el-switch v-model="formData.samplingEnabled" />
            <div class="capability-copy">
              <strong>{{ t('settingsPanels.mcpForm.samplingTitle') }}</strong>
              <span>{{ t('settingsPanels.mcpForm.samplingDesc') }}</span>
            </div>
          </div>
          <div class="capability-row">
            <el-switch v-model="formData.elicitationEnabled" />
            <div class="capability-copy">
              <strong>{{ t('settingsPanels.mcpForm.elicitationTitle') }}</strong>
              <span>{{ t('settingsPanels.mcpForm.elicitationDesc') }}</span>
            </div>
          </div>
        </div>
      </el-form-item>

      <el-form-item :label="t('settingsPanels.mcpForm.enable')">
        <el-switch v-model="formData.enabled" />
      </el-form-item>
    </el-form>

    <template #footer>
      <el-button @click="handleDialogClose">{{ t('settingsPanels.mcpForm.cancel') }}</el-button>
      <el-button type="primary" :loading="submitting" @click="handleSubmit">
        {{ isEdit ? t('settingsPanels.mcpForm.save') : t('settingsPanels.mcpForm.add') }}
      </el-button>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { ref, reactive, computed, watch } from 'vue';
import type { FormInstance, FormRules } from 'element-plus';
import { Plus, Delete } from '@element-plus/icons-vue';
import { useI18n } from 'vue-i18n';

const { t } = useI18n();

const props = defineProps<{
  modelValue: boolean;
  server?: {
    name: string;
    transport?: 'stdio' | 'http' | 'sse';
    command?: string;
    args?: string[];
    env?: Record<string, string>;
    url?: string;
    headers?: Record<string, string>;
    enabled: boolean;
    /** 路径白名单(文件类 MCP Server 只能碰这些目录) */
    allowedPaths?: string[];
    networkAccess?: boolean;
    clientCapabilities?: {
      roots?: { enabled?: boolean };
      sampling?: {
        enabled?: boolean;
        maxRequestsPerMinute?: number;
        maxConcurrent?: number;
        maxTokens?: number;
      };
      elicitation?: {
        enabled?: boolean;
        maxRequestsPerMinute?: number;
        maxConcurrent?: number;
        timeoutMs?: number;
        maxFields?: number;
      };
    };
  };
}>();

const emit = defineEmits<{
  'update:modelValue': [value: boolean];
  'save': [data: {
    name: string;
    transport: 'stdio' | 'http' | 'sse';
    command: string;
    args: string[];
    env: Record<string, string>;
    url: string;
    headers: Record<string, string>;
    allowedPaths: string[];
    networkAccess: boolean;
    clientCapabilities: {
      roots: { enabled: boolean };
      sampling: {
        enabled: boolean;
        maxRequestsPerMinute: number;
        maxConcurrent: number;
        maxTokens: number;
      };
      elicitation: {
        enabled: boolean;
      };
    };
    enabled: boolean;
    isEdit: boolean;
  }];
}>();

const formRef = ref<FormInstance>();
const submitting = ref(false);

const formData = reactive({
  name: '',
  transport: 'stdio' as 'stdio' | 'http' | 'sse',
  command: '',
  args: [] as string[],
  env: {} as Record<string, string>,
  envKeys: {} as Record<string, string>,
  url: '',
  networkAccess: false,
  exposeRoots: false,
  samplingEnabled: false,
  elicitationEnabled: false,
  enabled: true,
});

/** 「允许路径」输入框的文本(每行一个路径) */
const allowedPathsText = ref('');
const headersText = ref('');
const samplingPolicy = reactive({
  maxRequestsPerMinute: 10,
  maxConcurrent: 1,
  maxTokens: 1024,
});

const formRules = computed<FormRules>(() => ({
  name: [
    { required: true, message: t('settingsPanels.mcpForm.ruleName'), trigger: 'blur' }
  ],
  command: formData.transport === 'stdio'
    ? [{ required: true, message: t('settingsPanels.mcpForm.ruleCommand'), trigger: 'blur' }]
    : [],
  url: formData.transport === 'stdio'
    ? []
    : [{ required: true, message: t('settingsPanels.mcpForm.ruleUrl'), trigger: 'blur' }],
}));

const isEdit = computed(() => !!props.server);

watch(() => props.modelValue, (visible) => {
  if (visible && props.server) {
    formData.name = props.server.name;
    formData.transport = props.server.transport ?? 'stdio';
    formData.command = props.server.command ?? '';
    formData.args = props.server.args ? [...props.server.args] : [];
    formData.enabled = props.server.enabled;
    formData.url = props.server.url ?? '';
    formData.networkAccess = props.server.networkAccess === true;
    formData.exposeRoots = props.server.clientCapabilities?.roots?.enabled === true;
    formData.samplingEnabled = props.server.clientCapabilities?.sampling?.enabled === true;
    formData.elicitationEnabled =
      props.server.clientCapabilities?.elicitation?.enabled === true;
    samplingPolicy.maxRequestsPerMinute =
      props.server.clientCapabilities?.sampling?.maxRequestsPerMinute ?? 10;
    samplingPolicy.maxConcurrent =
      props.server.clientCapabilities?.sampling?.maxConcurrent ?? 1;
    samplingPolicy.maxTokens =
      props.server.clientCapabilities?.sampling?.maxTokens ?? 1024;
    allowedPathsText.value = (props.server.allowedPaths ?? []).join(String.fromCharCode(10));
    headersText.value = Object.entries(props.server.headers ?? {})
      .map(([key, value]) => `${key}: ${value}`)
      .join(String.fromCharCode(10));

    formData.env = {};
    formData.envKeys = {};
    if (props.server.env) {
      for (const key in props.server.env) {
        formData.env[key] = props.server.env[key];
        formData.envKeys[key] = key;
      }
    }
  } else if (visible) {
    resetForm();
  }
});

function resetForm(): void {
  formData.name = '';
  formData.transport = 'stdio';
  formData.command = '';
  formData.args = [];
  formData.env = {};
  formData.envKeys = {};
  formData.enabled = true;
  formData.url = '';
  formData.networkAccess = false;
  formData.exposeRoots = false;
  formData.samplingEnabled = false;
  formData.elicitationEnabled = false;
  samplingPolicy.maxRequestsPerMinute = 10;
  samplingPolicy.maxConcurrent = 1;
  samplingPolicy.maxTokens = 1024;
  allowedPathsText.value = '';
  headersText.value = '';
}

function addArg(): void {
  formData.args.push('');
}

function removeArg(index: number): void {
  formData.args.splice(index, 1);
}

function addEnv(): void {
  const key = `NEW_KEY_${Date.now()}`;
  formData.envKeys[key] = '';
  formData.env[key] = '';
}

function removeEnv(key: string): void {
  delete formData.envKeys[key];
  delete formData.env[key];
}

function handleDialogClose(): void {
  emit('update:modelValue', false);
  formRef.value?.resetFields();
}

function handleSubmit(): void {
  formRef.value?.validate(async (valid: boolean) => {
    if (!valid) return;

    submitting.value = true;
    try {
      const finalEnv: Record<string, string> = {};
      for (const tempKey in formData.envKeys) {
        const finalKey = formData.envKeys[tempKey];
        if (finalKey && finalKey.trim()) {
          finalEnv[finalKey.trim()] = formData.env[tempKey];
        }
      }
      const finalHeaders: Record<string, string> = {};
      for (const line of headersText.value.split(String.fromCharCode(10))) {
        const idx = line.indexOf(':');
        if (idx <= 0) continue;
        const key = line.slice(0, idx).trim();
        const value = line.slice(idx + 1).trim();
        if (key) finalHeaders[key] = value;
      }

      emit('save', {
        name: formData.name,
        transport: formData.transport,
        command: formData.command,
        args: formData.args.filter(arg => arg.trim() !== ''),
        env: finalEnv,
        url: formData.url.trim(),
        headers: finalHeaders,
        allowedPaths: allowedPathsText.value
          .split(String.fromCharCode(10))
          .map(line => line.trim())
          .filter(line => line !== ''),
        networkAccess: formData.transport === 'stdio' && formData.networkAccess,
        clientCapabilities: {
          roots: { enabled: formData.exposeRoots },
          sampling: {
            enabled: formData.samplingEnabled,
            ...samplingPolicy,
          },
          elicitation: {
            enabled: formData.elicitationEnabled,
          },
        },
        enabled: formData.enabled,
        isEdit: isEdit.value,
      });
    } finally {
      submitting.value = false;
    }
  });
}
</script>

<style lang="scss" scoped>
.args-container, .env-container {
  display: flex;
  flex-direction: column;
  gap: 8px;
  width: 100%;
}

.args-list, .env-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.arg-row, .env-row {
  display: flex;
  gap: 8px;
  align-items: center;
}

.arg-input {
  flex: 1;
}

.env-key, .env-value {
  flex: 1;
}

.network-toggle {
  display: flex;
  align-items: center;
  gap: 12px;
  color: var(--el-text-color-secondary);
}

.capability-list {
  display: flex;
  flex-direction: column;
  gap: 14px;
  width: 100%;
}

.capability-row {
  display: flex;
  gap: 12px;
  align-items: flex-start;
}

.capability-copy {
  display: flex;
  flex-direction: column;
  gap: 2px;
  color: var(--el-text-color-secondary);
  font-size: var(--font-size-callout);
}

.capability-copy strong {
  color: var(--el-text-color-primary);
}
</style>
