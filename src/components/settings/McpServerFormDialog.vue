<template>
  <el-dialog
    :model-value="modelValue"
    :title="isEdit ? '编辑 MCP Server' : '添加 MCP Server'"
    width="600px"
    :close-on-click-modal="false"
    @update:model-value="handleDialogClose"
  >
    <el-form ref="formRef" :model="formData" :rules="formRules" label-width="120px">
      <el-form-item label="名称" prop="name">
        <el-input v-model="formData.name" placeholder="请输入名称" />
      </el-form-item>

      <el-form-item label="传输方式">
        <el-select v-model="formData.transport" style="width: 100%">
          <el-option label="本地进程 (stdio)" value="stdio" />
          <el-option label="Streamable HTTP" value="http" />
          <el-option label="旧版 SSE" value="sse" />
        </el-select>
      </el-form-item>

      <el-form-item v-if="formData.transport === 'stdio'" label="命令" prop="command">
        <el-input v-model="formData.command" placeholder="例如: npx -y @modelcontextprotocol/server-filesystem" />
      </el-form-item>

      <el-form-item v-if="formData.transport === 'stdio'" label="参数">
        <div class="args-container">
          <div class="args-list">
            <div class="arg-row" v-for="(arg, index) in formData.args" :key="index">
              <el-input v-model="formData.args[index]" :placeholder="'参数 ' + (index + 1)" class="arg-input" />
              <el-button size="small" @click="removeArg(index)">
                <el-icon><Delete /></el-icon>
              </el-button>
            </div>
          </div>
          <el-button size="small" type="primary" text @click="addArg">
            <el-icon><Plus /></el-icon>
            添加参数
          </el-button>
        </div>
      </el-form-item>

      <el-form-item v-if="formData.transport === 'stdio'" label="环境变量">
        <div class="env-container">
          <div class="env-list">
            <div class="env-row" v-for="(value, key) in formData.env" :key="key">
              <el-input v-model="formData.envKeys[key]" placeholder="键" class="env-key" />
              <el-input v-model="formData.env[key]" placeholder="值" class="env-value" />
              <el-button size="small" @click="removeEnv(key)">
                <el-icon><Delete /></el-icon>
              </el-button>
            </div>
          </div>
          <el-button size="small" type="primary" text @click="addEnv">
            <el-icon><Plus /></el-icon>
            添加环境变量
          </el-button>
        </div>
      </el-form-item>

      <el-form-item v-else label="服务地址" prop="url">
        <el-input v-model="formData.url" placeholder="https://example.com/mcp" />
      </el-form-item>

      <el-form-item v-if="formData.transport !== 'stdio'" label="HTTP 请求头">
        <el-input
          v-model="headersText"
          type="textarea"
          :rows="3"
          placeholder="每行一个 Header，例如：&#10;Authorization: Bearer ..."
        />
      </el-form-item>

      <el-form-item
        v-if="formData.transport === 'stdio' || formData.exposeRoots"
        label="允许路径"
      >
        <el-input
          v-model="allowedPathsText"
          type="textarea"
          :rows="3"
          placeholder="每行一个目录,例如:&#10;D:\MyProject&#10;留空 = 只允许访问应用自己的沙箱目录"
        />
        <div class="dir-empty">
          路径沙箱:文件类 MCP Server 只能访问这里列出的目录。未列出的目录一律拒绝 ——
          留空则只允许应用自己的沙箱目录(不包含程序的工作目录)。
        </div>
      </el-form-item>

      <el-form-item v-if="formData.transport === 'stdio'" label="网络访问">
        <div class="network-toggle">
          <el-switch v-model="formData.networkAccess" />
          <span>默认关闭；仅在此 server 确需联网时开启</span>
        </div>
      </el-form-item>

      <el-form-item label="客户端能力">
        <div class="capability-list">
          <div class="capability-row">
            <el-switch v-model="formData.exposeRoots" />
            <div class="capability-copy">
              <strong>暴露 Roots</strong>
              <span>仅将上方允许路径提供给此 server，不会暴露其他工作区。</span>
            </div>
          </div>
          <div class="capability-row">
            <el-switch v-model="formData.samplingEnabled" />
            <div class="capability-copy">
              <strong>允许模型采样</strong>
              <span>server 可发起额外模型请求，可能产生费用；默认限流并禁止工具调用。</span>
            </div>
          </div>
          <div class="capability-row">
            <el-switch v-model="formData.elicitationEnabled" />
            <div class="capability-copy">
              <strong>允许请求用户输入</strong>
              <span>server 可显示结构化表单；内容不落盘，超时或无人操作会自动取消。</span>
            </div>
          </div>
        </div>
      </el-form-item>

      <el-form-item label="启用">
        <el-switch v-model="formData.enabled" />
      </el-form-item>
    </el-form>

    <template #footer>
      <el-button @click="handleDialogClose">取消</el-button>
      <el-button type="primary" :loading="submitting" @click="handleSubmit">
        {{ isEdit ? '保存' : '添加' }}
      </el-button>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { ref, reactive, computed, watch } from 'vue';
import type { FormInstance, FormRules } from 'element-plus';
import { Plus, Delete } from '@element-plus/icons-vue';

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
    { required: true, message: '请输入名称', trigger: 'blur' }
  ],
  command: formData.transport === 'stdio'
    ? [{ required: true, message: '请输入命令', trigger: 'blur' }]
    : [],
  url: formData.transport === 'stdio'
    ? []
    : [{ required: true, message: '请输入服务地址', trigger: 'blur' }],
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
  font-size: 13px;
}

.capability-copy strong {
  color: var(--el-text-color-primary);
}
</style>
