/**
 * New World - 模型 Provider 管理 composable
 *
 * 自 Settings.vue 机械抽出(代码结构整理):provider 对话框状态 / 表单数据与校验规则 /
 * provider 增删改与启停 / 连通测试与远端模型拉取 / 模型列表编辑(增删与 chat 能力兜底)/
 * 火山引擎形态判定 / provider 图标与类型名映射。modelsStore 经 useModelsStore() 在
 * composable 内获取(与 Settings.vue 同一单例),状态由 composable 持有并整体返回,
 * 消息文案经 t 注入 —— 行为与 i18n 口径不变;模板绑定名保持原样。
 */
import { ref, reactive, computed } from 'vue';
import { ElMessage } from 'element-plus/es/components/message/index';
import { ElMessageBox } from 'element-plus/es/components/message-box/index';
import { useModelsStore, PROVIDER_DEFAULTS, type ProviderConfig, type ProviderFormData } from '@/stores/models';

export interface UseProviderManagerOptions {
  /** i18n 翻译函数(与 Settings.vue 同一 t 实例)。 */
  t: (key: string, named?: Record<string, unknown>) => string;
}

export function useProviderManager(options: UseProviderManagerOptions) {
  const { t } = options;
  const modelsStore = useModelsStore();

  // 模型管理相关
  const modelDialogVisible = ref(false);
  const modelTestDialogVisible = ref(false);
  const modelSubmitting = ref(false);
  const isEditingModel = ref(false);
  const editingModelId = ref('');
  const modelFormRef = ref();
  const modelTestResult = ref<{ success: boolean; latency?: number; error?: string } | null>(null);
  const togglingProviders = ref<Set<string>>(new Set());

  const modelFormData = reactive<ProviderFormData & { modelId: string }>({
    name: '',
    type: 'openai',
    enabled: true,
    baseUrl: '',
    apiKey: '',
    organization: '',
    deploymentName: '',
    apiVersion: '',
    timeout: 60000,
    maxRetries: 3,
    modelId: ''
  });

  // 管理模型对话框相关
  const manageModelsDialogVisible = ref(false);
  const currentProvider = ref<ProviderConfig | null>(null);
  const editingModels = ref<any[]>([]);
  const newModelId = ref('');

  function isVolcEngineProvider(provider: ProviderConfig): boolean {
    return provider.type === 'volc_ark' || Boolean(provider.baseUrl && provider.baseUrl.includes('coding/v3'));
  }

  function isVolcEngineForm(): boolean {
    return modelFormData.type === 'volc_ark' || Boolean(modelFormData.baseUrl && modelFormData.baseUrl.includes('coding/v3'));
  }

  const modelFormRules = computed(() => ({
    name: [{ required: true, message: t('models.pleaseEnterName'), trigger: 'blur' }],
    type: [{ required: true, message: t('models.pleaseSelectType'), trigger: 'change' }],
    baseUrl: [{ required: true, message: t('models.pleaseEnterApiUrl'), trigger: 'blur' }]
  }));

  function getProviderIcon(type: string): string {
    const icons: Record<string, string> = {
      openai: 'MagicStick',
      anthropic: 'Memo',
      deepseek: 'Connection',
      azure: 'Sunny',
      ollama: 'Box',
      openrouter: 'Connection',
      volc_ark: 'Lightning',
      custom: 'Setting'
    };
    return icons[type] || 'Box';
  }

  function getProviderTypeName(type: string): string {
    const map: Record<string, string> = {
      openai: t('models.typeOpenai'),
      anthropic: t('models.typeAnthropic'),
      deepseek: t('models.typeDeepseek'),
      azure: t('models.typeAzure'),
      ollama: t('models.typeOllama'),
      openrouter: t('models.typeOpenrouter'),
      volc_ark: t('models.typeVolcArk'),
      custom: t('models.typeCustom')
    };
    return map[type] || type;
  }

  function handleTypeChange(type: string): void {
    const selectedTemplate = modelsStore.providerTemplates.find(t => t.type === type);
    if (selectedTemplate) {
      modelFormData.name = selectedTemplate.defaultConfig.name || '';
      modelFormData.baseUrl = selectedTemplate.defaultConfig.baseUrl || '';
      modelFormData.timeout = selectedTemplate.defaultConfig.timeout || 60000;
      modelFormData.maxRetries = selectedTemplate.defaultConfig.maxRetries || 3;
    } else if (type === 'custom') {
      modelFormData.name = '';
      modelFormData.baseUrl = '';
    } else {
      const defaults = PROVIDER_DEFAULTS[type as keyof typeof PROVIDER_DEFAULTS];
      if (defaults) {
        modelFormData.baseUrl = defaults.baseUrl || '';
        modelFormData.timeout = defaults.timeout || 60000;
        modelFormData.maxRetries = defaults.maxRetries || 3;
        if (defaults.name) {
          modelFormData.name = modelFormData.name || defaults.name;
        }
      }
    }
  }

  async function handleAddProvider(): Promise<void> {
    isEditingModel.value = false;
    editingModelId.value = '';

    // 确保 providerTemplates 数据已加载
    if (modelsStore.providerTemplates.length === 0) {
      await modelsStore.fetchProviderTemplates();
    }

    Object.assign(modelFormData, {
      name: '',
      type: 'openai',
      enabled: true,
      baseUrl: 'https://api.openai.com/v1',
      apiKey: '',
      organization: '',
      deploymentName: '',
      apiVersion: '',
      timeout: 60000,
      maxRetries: 3,
      modelId: ''
    });
    modelDialogVisible.value = true;
  }

  function handleEditProvider(provider: ProviderConfig): void {
    isEditingModel.value = true;
    editingModelId.value = provider.id;
    Object.assign(modelFormData, {
      name: provider.name,
      type: provider.type,
      enabled: provider.enabled,
      baseUrl: provider.baseUrl || '',
      apiKey: provider.apiKey || '',
      organization: provider.organization || '',
      deploymentName: provider.deploymentName || '',
      apiVersion: provider.apiVersion || '',
      timeout: provider.timeout || 60000,
      maxRetries: provider.maxRetries || 3,
      modelId: provider.models && provider.models.length > 0 ? provider.models[0].id : ''
    });
    modelDialogVisible.value = true;
  }

  async function handleModelSubmit(): Promise<void> {
    if (!modelFormRef.value) return;

    await modelFormRef.value.validate(async (valid: boolean) => {
      if (!valid) return;

      modelSubmitting.value = true;
      try {
        // 构建要提交的数据
        const models = modelFormData.modelId ? [{
          id: modelFormData.modelId,
          name: modelFormData.modelId,
          capabilities: ['chat']
        }] : [];

        const submitData = {
          ...modelFormData,
          models
        };

        // 深拷贝表单数据，避免 Vue 响应式对象无法被 Electron IPC 序列化
        const clonedFormData = JSON.parse(JSON.stringify(submitData));

        if (isEditingModel.value) {
          const result = await modelsStore.updateProvider(editingModelId.value, clonedFormData);
          if (result) {
            ElMessage.success(t('models.providerSaved'));
            modelDialogVisible.value = false;
          }
        } else {
          const result = await modelsStore.addProvider(clonedFormData);
          if (result) {
            ElMessage.success(t('models.providerAdded'));
            modelDialogVisible.value = false;
          }
        }
      } finally {
        modelSubmitting.value = false;
      }
    });
  }

  async function handleToggleProvider(id: string, enabled: boolean): Promise<void> {
    togglingProviders.value.add(id);
    try {
      await modelsStore.toggleProvider(id, enabled);
      ElMessage.success(enabled ? t('models.enabled') : t('models.disabled'));
    } finally {
      togglingProviders.value.delete(id);
    }
  }

  function isTogglingProvider(id: string): boolean {
    return togglingProviders.value.has(id);
  }

  async function handleTestProvider(id: string): Promise<void> {
    const result = await modelsStore.testProvider(id);
    modelTestResult.value = result;
    modelTestDialogVisible.value = true;
  }

  async function handleFetchModels(id: string): Promise<void> {
    const result = await modelsStore.fetchModels(id);
    if (result.success) {
      if (result.models.length > 0) {
        ElMessage.success(t('models.modelsFound', { count: result.models.length }));
      } else if (result.error) {
        ElMessage.warning(result.error);
      }
    } else if (result.error) {
      ElMessage.error(t('models.fetchFailed', { error: result.error }));
    }
  }

  function handleManageModels(provider: ProviderConfig): void {
    currentProvider.value = provider;
    editingModels.value = JSON.parse(JSON.stringify(provider.models));
    newModelId.value = '';
    manageModelsDialogVisible.value = true;
  }

  function addModel(): void {
    if (!newModelId.value.trim()) return;

    editingModels.value.push({
      id: newModelId.value.trim(),
      name: newModelId.value.trim(),
      capabilities: ['chat']
    });

    newModelId.value = '';
  }

  function removeModel(index: number): void {
    editingModels.value.splice(index, 1);
  }

  function ensureChatCapability(model: { capabilities: string[] }): void {
    if (!model.capabilities.includes('chat')) {
      model.capabilities.unshift('chat');
    }
  }

  async function saveModels(): Promise<void> {
    if (!currentProvider.value) return;

    try {
      await modelsStore.updateProvider(currentProvider.value.id, {
        ...currentProvider.value,
        models: editingModels.value
      });
      ElMessage.success(t('models.providerSaved'));
      manageModelsDialogVisible.value = false;
    } catch (error) {
      ElMessage.error(t('settings.saveFailed'));
    }
  }

  async function handleDeleteProvider(id: string, name: string): Promise<void> {
    try {
      await ElMessageBox.confirm(
        t('models.deleteConfirmText', { name }),
        t('models.deleteConfirmTitle'),
        {
          confirmButtonText: t('dialog.deleteButton'),
          cancelButtonText: t('dialog.cancelButton'),
          type: t('dialog.warningType') as 'warning'
        }
      );

      const success = await modelsStore.deleteProvider(id);
      if (success) {
        ElMessage.success(t('models.providerDeleted'));
      }
    } catch {}
  }

  return {
    modelDialogVisible,
    modelTestDialogVisible,
    modelSubmitting,
    isEditingModel,
    editingModelId,
    modelFormRef,
    modelTestResult,
    togglingProviders,
    modelFormData,
    manageModelsDialogVisible,
    currentProvider,
    editingModels,
    newModelId,
    modelFormRules,
    isVolcEngineProvider,
    isVolcEngineForm,
    getProviderIcon,
    getProviderTypeName,
    handleTypeChange,
    handleAddProvider,
    handleEditProvider,
    handleModelSubmit,
    handleToggleProvider,
    isTogglingProvider,
    handleTestProvider,
    handleFetchModels,
    handleManageModels,
    addModel,
    removeModel,
    ensureChatCapability,
    saveModels,
    handleDeleteProvider,
  };
}
