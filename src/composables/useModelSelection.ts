/**
 * New World - 模型选择簇(自 Chat.vue 抽出)
 *
 * composer 的 provider/model 联动选择:当前选择绑定会话、无会话时回退全局最后使用;
 * 上下文预算随所选模型同步到 Orb 计量(声明窗口缺失或小于 2048 时按 provider 类型回退,
 * ollama 8192 / 其他 128000);所选模型不在可用列表时自动重置并提示;
 * 切换 provider 时清空并自动选择默认或首个模型。
 * chatStore / modelsStore / orbStore 均为单例, 在函数内获取。
 */
import { computed, watch } from 'vue';
import { ElMessage } from "element-plus/es/components/message/index"
import { useChatStore } from '@/stores/chat';
import { useModelsStore } from '@/stores/models';
import { useOrbStore } from '@/stores/orb';
import i18n from '@/locales';

export function useModelSelection() {
  const chatStore = useChatStore();
  const modelsStore = useModelsStore();
  const orbStore = useOrbStore();

  const enabledProviders = computed(() => {
    const result = modelsStore.enabledProviders;
    console.log('[Chat] enabledProviders:', result.map(p => ({
      id: p.id,
      name: p.name,
      type: p.type,
      enabled: p.enabled,
      models: p.models
    })));
    return result;
  });

  /**
   * 当前选择的 Provider ID
   * 直接绑定到当前会话的 providerId，如果没有则使用全局最后使用的
   */
  const currentProviderId = computed({
    get: () => chatStore.currentConversation?.providerId || chatStore.lastProviderId,
    set: (val: string | null) => {
      if (val && chatStore.currentConversationId) {
        console.log('[Chat] 切换供应商: provider=' + val);
        chatStore.setCurrentModel(val, '');
      } else if (val) {
        chatStore.lastProviderId = val;
      }
    }
  });

  const currentModelId = computed({
    get: () => chatStore.currentConversation?.modelId || chatStore.lastModelId,
    set: (val: string | null) => {
      if (val && chatStore.currentProviderId && chatStore.currentConversationId) {
        console.log('[Chat] 切换模型: provider=' + chatStore.currentProviderId + ', model=' + val);
        chatStore.setCurrentModel(chatStore.currentProviderId, val);
      } else if (val && chatStore.currentProviderId) {
        chatStore.lastModelId = val;
      }
    }
  });

  /**
   * 当前 Provider 下的模型列表
   */
  const currentModels = computed(() => {
    if (!currentProviderId.value) return [];
    const provider = modelsStore.getProviderById(currentProviderId.value);
    return provider?.models || [];
  });

  // Keep the visible budget aligned with the model selected in the composer.
  // The usage event also carries the actual run budget, so auto-routing and
  // restarted runs cannot leave the meter showing a stale provider default.
  watch([currentProviderId, currentModelId, currentModels], () => {
    const provider = modelsStore.getProviderById(currentProviderId.value || '');
    const model = currentModels.value.find(candidate => candidate.id === currentModelId.value);
    const declared = Number(model?.contextWindow);
    const fallback = provider?.type === 'ollama' ? 8192 : 128000;
    orbStore.setContextLimit(
      Number.isFinite(declared) && declared >= 2048 ? Math.trunc(declared) : fallback,
    );
  }, { immediate: true });

  /**
   * 是否可以选择模型
   */
  const canSelectModel = computed(() => !!currentProviderId.value);

  // 检查当前选择的模型是否在可用模型列表中
  watch([currentProviderId, currentModels], () => {
    if (currentProviderId.value && currentModelId.value) {
      const modelExists = currentModels.value.some(m => m.id === currentModelId.value);
      if (!modelExists) {
        // 当前选择的模型不在可用列表中，需要重置
        console.log('[Chat] 当前选择的模型不再可用，重置选择');
        if (currentModels.value.length > 0) {
          const provider = modelsStore.getProviderById(currentProviderId.value);
          if (provider?.defaultModel && currentModels.value.some(m => m.id === provider.defaultModel)) {
            currentModelId.value = provider.defaultModel;
          } else {
            currentModelId.value = currentModels.value[0].id;
          }
        } else {
          currentModelId.value = null;
        }
        ElMessage.warning(i18n.global.t('models.selectedModelGone'));
      }
    }
  });

  function getModelName(providerId?: string, modelId?: string): string {
    if (!providerId || !modelId) return i18n.global.t('models.unknownModel');
    const provider = modelsStore.getProviderById(providerId);
    if (!provider) return modelId;
    const model = provider.models.find(m => m.id === modelId);
    return model?.name || modelId;
  }

  function handleProviderChange(): void {
    // 切换 Provider 时自动清空 Model 选择
    currentModelId.value = null;

    // 获取当前 provider
    if (!currentProviderId.value) return;
    const provider = modelsStore.getProviderById(currentProviderId.value);

    // 如果该 provider 有模型并且有默认模型，则自动选择
    if (provider?.models && provider.models.length > 0) {
      if (provider.defaultModel && provider.models.some(m => m.id === provider.defaultModel)) {
        currentModelId.value = provider.defaultModel;
      } else {
        // 没有有效的默认模型，选择第一个模型
        currentModelId.value = provider.models[0].id;
      }
    } else if (provider?.models.length === 0) {
      // 如果该 provider 没有模型，给出提示
      ElMessage.warning(i18n.global.t('models.providerNoModels', { provider: provider.name }));
    }
  }

  return {
    enabledProviders,
    currentProviderId,
    currentModelId,
    currentModels,
    canSelectModel,
    getModelName,
    handleProviderChange,
  };
}
