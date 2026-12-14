/**
 * New World - 音频模型配置 composable（inc-343 入站语音理解面）
 *
 * 自 useVisionSettings 机械镜像: 入站语音转写的 provider + model 选择。只存 provider
 * + model 名到通用 ConfigStore(明文 JSON,绝不存 Key);API Key 由主进程 audioSettings →
 * LlmClient 从 LlmConfigStore 同名 provider 复用。转写面仅与 openai / openai-compatible
 * 同构(anthropic/zhipu 语音面挂账)—— 选项列表如实只列两家。消息文案经 t 注入 —— i18n 同口径。
 */
import { ref } from 'vue';
import { ElMessage } from 'element-plus/es/components/message/index';

export interface UseAudioSettingsOptions {
  /** i18n 翻译函数(与 Settings.vue 同一 t 实例)。 */
  t: (key: string, named?: Record<string, unknown>) => string;
}

export function useAudioSettings(options: UseAudioSettingsOptions) {
  const { t } = options;

  // ===== inc-343 入站语音转写配置 =====
  const audioProviderOptions = [
    { value: 'openai', label: 'OpenAI' },
    { value: 'openai-compatible', label: 'OpenAI 兼容（whisper.cpp / faster-whisper / 自定义）' },
  ];
  const audioProvider = ref<string>('');
  const audioModel = ref<string>('');

  async function loadAudioSettings() {
    try {
      const [p, m] = await Promise.all([
        window.electronAPI?.config?.get?.('nova.audio.provider'),
        window.electronAPI?.config?.get?.('nova.audio.model'),
      ]);
      audioProvider.value = typeof p?.data === 'string' ? p.data : '';
      audioModel.value = typeof m?.data === 'string' ? m.data : '';
    } catch {
      // 读不到就用空(语音卸载不执行, 事实行兜底), 不阻塞设置页
    }
  }

  async function saveAudioSettings() {
    try {
      await Promise.all([
        window.electronAPI?.config?.set?.('nova.audio.provider', audioProvider.value),
        window.electronAPI?.config?.set?.('nova.audio.model', audioModel.value.trim()),
      ]);
      ElMessage.success(t('models.audioSaved'));
    } catch (e) {
      ElMessage.error(t('models.audioSaveFail', { error: String(e) }));
    }
  }

  return {
    audioProviderOptions,
    audioProvider,
    audioModel,
    loadAudioSettings,
    saveAudioSettings,
  };
}
