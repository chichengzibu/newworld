<template>
  <!-- 【inc-442】自定义模型快速接入弹窗: 会话工具栏模型面板的「添加自定义 API」入口打开。
       与 设置-模型管理 的完整表单互补 —— 这里只收最小必填集(名称/类型/地址/Key/模型ID),
       高级字段(超时/重试/组织等)仍回设置页调整; 保存成功即进 models store, 选择面板即时可见。
       append-to-body: 空态输入卡宿主 .empty-input-host 的入场动画(nw-fade-rise,
       fill both)会在节点上留下生效的 transform, 使 fixed 遮罩以它为包含块被压成
       局部区域(实测 624×120 贴在输入卡上) —— 与 RewindUX 同款处理, teleport 到 body -->
  <el-dialog
    v-model="visible"
    :title="t('chat.customModelDialogTitle')"
    width="520px"
    :close-on-click-modal="false"
    append-to-body
    @closed="handleClosed"
  >
    <el-form ref="formRef" :model="formData" :rules="formRules" label-width="96px">
      <el-form-item :label="t('models.providerName')" prop="name">
        <el-input v-model="formData.name" :placeholder="t('models.providerNamePlaceholder')" data-testid="custom-model-name" />
      </el-form-item>
      <el-form-item :label="t('models.type')" prop="type">
        <el-select
          v-model="formData.type"
          :placeholder="t('models.selectType')"
          data-testid="custom-model-type"
          @change="handleTypeChange"
        >
          <el-option
            v-for="template in typeOptions"
            :key="template.type"
            :value="template.type"
            :label="template.name"
          />
        </el-select>
      </el-form-item>
      <el-form-item :label="t('models.apiUrl')" prop="baseUrl">
        <el-input v-model="formData.baseUrl" :placeholder="t('models.apiUrlPlaceholder')" data-testid="custom-model-url" />
      </el-form-item>
      <el-form-item :label="t('models.apiKey')" prop="apiKey">
        <el-input
          v-model="formData.apiKey"
          type="password"
          show-password
          :placeholder="t('models.apiKeyPlaceholder')"
          data-testid="custom-model-key"
        />
      </el-form-item>
      <template v-if="formData.type === 'azure'">
        <el-form-item :label="t('models.deploymentName')" prop="deploymentName">
          <el-input v-model="formData.deploymentName" :placeholder="t('models.deploymentPlaceholder')" />
        </el-form-item>
        <el-form-item :label="t('models.apiVersion')" prop="apiVersion">
          <el-input v-model="formData.apiVersion" :placeholder="t('models.apiVersionPlaceholder')" />
        </el-form-item>
      </template>
      <el-form-item :label="t('models.modelId')" prop="modelId">
        <el-input v-model="formData.modelId" :placeholder="t('models.modelIdPlaceholderNormal')" data-testid="custom-model-id" />
      </el-form-item>
    </el-form>
    <template #footer>
      <el-button @click="visible = false">{{ t('common.cancel') }}</el-button>
      <el-button type="primary" :loading="submitting" data-testid="custom-model-save" @click="handleSave">
        {{ t('common.save') }}
      </el-button>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue';
import { ElMessage } from "element-plus/es/components/message/index";
import type { FormInstance } from 'element-plus';
import { useI18n } from 'vue-i18n';
import { useModelsStore } from '@/stores/models';
import type { ProviderConfig, ProviderFormData, ProviderType } from '@/stores/models';

const props = defineProps<{
  /** 弹窗可见性 (v-model) */
  modelValue: boolean;
}>();

const emit = defineEmits<{
  (e: 'update:modelValue', v: boolean): void;
  /** 保存成功 — 新 provider 已进 store(models 列表即时刷新), 父组件可据此自动选中 */
  (e: 'saved', provider: ProviderConfig): void;
}>();

const { t } = useI18n();
const modelsStore = useModelsStore();

const visible = computed({
  get: () => props.modelValue,
  set: v => emit('update:modelValue', v),
});

const formRef = ref<FormInstance>();
const submitting = ref(false);

function emptyFormData() {
  return {
    name: '',
    type: 'custom' as ProviderType,
    baseUrl: '',
    apiKey: '',
    deploymentName: '',
    apiVersion: '',
    modelId: '',
  };
}

const formData = reactive(emptyFormData());

const formRules = computed(() => ({
  name: [{ required: true, message: t('models.pleaseEnterName'), trigger: 'blur' }],
  type: [{ required: true, message: t('models.pleaseSelectType'), trigger: 'change' }],
  baseUrl: [{ required: true, message: t('models.pleaseEnterApiUrl'), trigger: 'blur' }],
  modelId: [{ required: true, message: t('models.pleaseEnterModelId'), trigger: 'blur' }],
}));

/** 类型选项: 主进程模板列表(无桥时 store 回退本地默认模板) + 兜底补一个 custom */
const typeOptions = computed(() => {
  const templates = [...modelsStore.providerTemplates];
  if (!templates.find(tmpl => tmpl.type === 'custom')) {
    templates.push({ name: t('models.customOption'), type: 'custom', defaultConfig: {} });
  }
  return templates;
});

watch(visible, (open) => {
  if (open) {
    Object.assign(formData, emptyFormData());
    formRef.value?.clearValidate();
    if (modelsStore.providerTemplates.length === 0) {
      void modelsStore.fetchProviderTemplates();
    }
  }
});

/** 与 设置-模型管理 的 handleTypeChange 同语义: 选模板即回填名称/地址默认值 */
function handleTypeChange(type: string): void {
  const template = modelsStore.providerTemplates.find(tmpl => tmpl.type === type);
  if (template) {
    formData.name = template.defaultConfig.name || '';
    formData.baseUrl = template.defaultConfig.baseUrl || '';
  } else if (type === 'custom') {
    formData.name = '';
    formData.baseUrl = '';
  }
}

async function handleSave(): Promise<void> {
  const valid = await formRef.value?.validate().catch(() => false);
  if (!valid) return;
  submitting.value = true;
  try {
    const name = formData.name.trim();
    const modelId = formData.modelId.trim();
    const data: ProviderFormData = {
      name,
      type: formData.type,
      enabled: true,
      baseUrl: formData.baseUrl.trim(),
      apiKey: formData.apiKey.trim(),
      organization: '',
      deploymentName: formData.deploymentName.trim(),
      apiVersion: formData.apiVersion.trim(),
      timeout: 60000,
      maxRetries: 3,
    };
    // 模型ID 即新 provider 的首个可用模型 — addProvider 透传 models 数组进主进程持久化
    const created = await modelsStore.addProvider({
      ...data,
      models: [{ id: modelId, name: modelId, provider: name, capabilities: ['chat'] }],
    } as ProviderFormData);
    if (!created) {
      // 无桥(纯浏览器预览)或主进程拒绝: 如实报错, 保留表单内容供修正重试
      ElMessage.error(t('models.addModelFailed'));
      return;
    }
    ElMessage.success(t('models.providerAdded'));
    visible.value = false;
    emit('saved', created);
  } finally {
    submitting.value = false;
  }
}

function handleClosed(): void {
  formRef.value?.clearValidate();
}
</script>
