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

/** [inc-382] 正有限数透传; 其余 undefined(空/0 = 跟随默认限制)。 */
function positiveNumberOrUndefined(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
}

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
  // [inc-382] 转写限制用户可配置面: 空/0 = 默认限制(时长秒 / 大小 MB / 字数)
  const audioMaxDurationSeconds = ref<number | undefined>(undefined);
  const audioMaxBytesMb = ref<number | undefined>(undefined);
  const audioMaxChars = ref<number | undefined>(undefined);
  // [inc-383] provider 面预归一格式('' = 关闭/原样直传; 'wav' | 'mp3')
  const audioProviderNormalizeFormat = ref<string>('');
  // [inc-386] 超限音频分块上传('auto' = 缺省启用; 'off' = 关闭 → 旧拒绝行为)
  const audioProviderChunkedUpload = ref<string>('auto');
  // [inc-387] VAD 静音感知分段('auto' = 缺省 vad, 失败回退; 'time' = 固定时长分段)
  const audioProviderSegmentMode = ref<string>('auto');

  async function loadAudioSettings() {
    try {
    const [p, m, d, s, c, n, k, v] = await Promise.all([
        window.electronAPI?.config?.get?.('nova.audio.provider'),
        window.electronAPI?.config?.get?.('nova.audio.model'),
        window.electronAPI?.config?.get?.('nova.audio.maxDurationSeconds'),
        window.electronAPI?.config?.get?.('nova.audio.maxBytesMb'),
        window.electronAPI?.config?.get?.('nova.audio.maxChars'),
        window.electronAPI?.config?.get?.('nova.audio.providerNormalizeFormat'),
        window.electronAPI?.config?.get?.('nova.audio.providerChunkedUpload'),
        window.electronAPI?.config?.get?.('nova.audio.providerSegmentMode'),
      ]);
      audioProvider.value = typeof p?.data === 'string' ? p.data : '';
      audioModel.value = typeof m?.data === 'string' ? m.data : '';
      audioMaxDurationSeconds.value = positiveNumberOrUndefined(d?.data);
      audioMaxBytesMb.value = positiveNumberOrUndefined(s?.data);
      audioMaxChars.value = positiveNumberOrUndefined(c?.data);
      audioProviderNormalizeFormat.value = typeof n?.data === 'string' && (n.data === 'wav' || n.data === 'mp3') ? n.data : '';
      audioProviderChunkedUpload.value = k?.data === 'off' ? 'off' : 'auto';
      audioProviderSegmentMode.value = v?.data === 'time' ? 'time' : 'auto';
    } catch {
      // 读不到就用空(语音卸载不执行, 事实行兜底), 不阻塞设置页
    }
  }

  async function saveAudioSettings() {
    try {
      await Promise.all([
        window.electronAPI?.config?.set?.('nova.audio.provider', audioProvider.value),
        window.electronAPI?.config?.set?.('nova.audio.model', audioModel.value.trim()),
        window.electronAPI?.config?.set?.('nova.audio.maxDurationSeconds', audioMaxDurationSeconds.value ?? 0),
        window.electronAPI?.config?.set?.('nova.audio.maxBytesMb', audioMaxBytesMb.value ?? 0),
        window.electronAPI?.config?.set?.('nova.audio.maxChars', audioMaxChars.value ?? 0),
        window.electronAPI?.config?.set?.('nova.audio.providerNormalizeFormat', audioProviderNormalizeFormat.value),
        window.electronAPI?.config?.set?.('nova.audio.providerChunkedUpload', audioProviderChunkedUpload.value === 'off' ? 'off' : ''),
        window.electronAPI?.config?.set?.('nova.audio.providerSegmentMode', audioProviderSegmentMode.value === 'time' ? 'time' : ''),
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
    audioMaxDurationSeconds,
    audioMaxBytesMb,
    audioMaxChars,
    audioProviderNormalizeFormat,
    audioProviderChunkedUpload,
    audioProviderSegmentMode,
    loadAudioSettings,
    saveAudioSettings,
  };
}
