/**
 * New World - 视觉模型配置 composable
 *
 * 自 Settings.vue 机械抽出(代码结构整理):screen / 浏览器截图理解的 provider + model
 * 选择。只存 provider + model 名到通用 ConfigStore(明文 JSON,绝不存 Key);API Key
 * 由主进程 visionSettings → LlmClient 从 LlmConfigStore 同名 provider 复用。
 * 消息文案经 t 注入 —— 行为与 i18n 口径不变;模板绑定名保持原样。
 */
import { computed, ref } from 'vue';
import { ElMessage } from 'element-plus/es/components/message/index';

export interface UseVisionSettingsOptions {
  /** i18n 翻译函数(与 Settings.vue 同一 t 实例)。 */
  t: (key: string, named?: Record<string, unknown>) => string;
}

export function useVisionSettings(options: UseVisionSettingsOptions) {
  const { t } = options;

  // ===== v4.14 视觉模型配置（screen / 浏览器截图理解）=====
  // 只存 provider + model 名到通用 ConfigStore（明文 JSON，绝不存 Key）；
  // API Key 由主进程 visionSettings → LlmClient 从 LlmConfigStore 同名 provider 复用。
  // 【inc-427】computed 化保语言切换重渲染; 智谱 GLM 为品牌名保留原文
  const visionProviderOptions = computed(() => [
    { value: 'openai', label: 'OpenAI' },
    { value: 'anthropic', label: 'Anthropic' },
    { value: 'zhipu', label: '智谱 GLM' },
    { value: 'openai-compatible', label: t('models.visionProviderCompatible') },
  ]);
  const visionProvider = ref<string>('');
  const visionModel = ref<string>('');

  async function loadVisionSettings() {
    try {
      const [p, m] = await Promise.all([
        window.electronAPI?.config?.get?.('nova.vision.provider'),
        window.electronAPI?.config?.get?.('nova.vision.model'),
      ]);
      visionProvider.value = typeof p?.data === 'string' ? p.data : '';
      visionModel.value = typeof m?.data === 'string' ? m.data : '';
    } catch {
      // 读不到就用空（跟随当前文本模型），不阻塞设置页
    }
  }

  async function saveVisionSettings() {
    try {
      await Promise.all([
        window.electronAPI?.config?.set?.('nova.vision.provider', visionProvider.value),
        window.electronAPI?.config?.set?.('nova.vision.model', visionModel.value.trim()),
      ]);
      ElMessage.success(t('models.visionSaved'));
    } catch (e) {
      ElMessage.error(t('models.visionSaveFail', { error: String(e) }));
    }
  }

  return {
    visionProviderOptions,
    visionProvider,
    visionModel,
    loadVisionSettings,
    saveVisionSettings,
  };
}
