/**
 * New World - 音频模型配置 composable（inc-343 入站语音理解面）
 *
 * 自 useVisionSettings 机械镜像: 入站语音转写的 provider + model 选择。只存 provider
 * + model 名到通用 ConfigStore(明文 JSON,绝不存 Key);API Key 由主进程 audioSettings →
 * LlmClient 从 LlmConfigStore 同名 provider 复用。转写面仅与 openai / openai-compatible
 * 同构(anthropic/zhipu 语音面挂账)—— 选项列表如实只列两家。消息文案经 t 注入 —— i18n 同口径。
 */
import { computed, ref } from 'vue';
import { ElMessage } from 'element-plus/es/components/message/index';

/** [inc-382] 正有限数透传; 其余 undefined(空/0 = 跟随默认限制)。 */
function positiveNumberOrUndefined(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
}

/** [inc-395] VAD 噪声容差诚实归一: 有限数且 [-90, -5] 内 → 值; 其余 undefined(与主进程 audioSettings 同区间, 0 = 跟随默认)。 */
function vadNoiseDbOrUndefined(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= -90 && value <= -5 ? value : undefined;
}

/** [inc-395] VAD 最小静音时长诚实归一: 有限数且 (0, 10] 内 → 值; 其余 undefined(与主进程 audioSettings 同区间)。 */
function vadMinSilenceOrUndefined(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= 10 ? value : undefined;
}

/** [inc-396] VAD 灵敏度预设档诚实归一: 'clean'/'noisy' 透传; 其余 ''(与主进程 audioSettings 同纪律)。 */
function vadPresetOrString(value: unknown): string {
  return value === 'clean' || value === 'noisy' ? value : '';
}

export interface UseAudioSettingsOptions {
  /** i18n 翻译函数(与 Settings.vue 同一 t 实例)。 */
  t: (key: string, named?: Record<string, unknown>) => string;
}

export function useAudioSettings(options: UseAudioSettingsOptions) {
  const { t } = options;

  // ===== inc-343 入站语音转写配置 =====
  // 【inc-427】computed 化: 语言切换时选项标签响应式重算(inc-426 sandbox 同型)
  const audioProviderOptions = computed(() => [
    { value: 'openai', label: 'OpenAI' },
    { value: 'openai-compatible', label: t('models.audioProviderCompatible') },
  ]);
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
  // [inc-395] VAD 灵敏度参数可调面: 噪声容差(dB) / 最小静音时长(秒); 空 = 跟随默认(-35dB / 0.3s)
  const audioVadNoiseDb = ref<number | undefined>(undefined);
  const audioVadMinSilenceSeconds = ref<number | undefined>(undefined);
  // [inc-396] VAD 灵敏度预设档('' = 无预设; 显式旋钮优先于预设, 预设优先于默认常量)
  const audioVadPreset = ref<string>('');
  // [inc-400] 字幕翻译目标语言('' = 关闭; 非空 = CLI 字幕 sidecar 落盘后模型逐行翻译译文 sidecar)
  const subtitleTranslateTarget = ref<string>('');

  async function loadAudioSettings() {
    try {
    const [p, m, d, s, c, n, k, v, vadDb, vadSec, vadPre, subT] = await Promise.all([
        window.electronAPI?.config?.get?.('nova.audio.provider'),
        window.electronAPI?.config?.get?.('nova.audio.model'),
        window.electronAPI?.config?.get?.('nova.audio.maxDurationSeconds'),
        window.electronAPI?.config?.get?.('nova.audio.maxBytesMb'),
        window.electronAPI?.config?.get?.('nova.audio.maxChars'),
        window.electronAPI?.config?.get?.('nova.audio.providerNormalizeFormat'),
        window.electronAPI?.config?.get?.('nova.audio.providerChunkedUpload'),
        window.electronAPI?.config?.get?.('nova.audio.providerSegmentMode'),
        window.electronAPI?.config?.get?.('nova.audio.providerVadNoiseDb'),
        window.electronAPI?.config?.get?.('nova.audio.providerVadMinSilenceSeconds'),
        window.electronAPI?.config?.get?.('nova.audio.vadPreset'),
        window.electronAPI?.config?.get?.('nova.audio.subtitle.translateTo'),
      ]);
      audioProvider.value = typeof p?.data === 'string' ? p.data : '';
      audioModel.value = typeof m?.data === 'string' ? m.data : '';
      audioMaxDurationSeconds.value = positiveNumberOrUndefined(d?.data);
      audioMaxBytesMb.value = positiveNumberOrUndefined(s?.data);
      audioMaxChars.value = positiveNumberOrUndefined(c?.data);
      audioProviderNormalizeFormat.value = typeof n?.data === 'string' && (n.data === 'wav' || n.data === 'mp3') ? n.data : '';
      audioProviderChunkedUpload.value = k?.data === 'off' ? 'off' : 'auto';
      audioProviderSegmentMode.value = v?.data === 'time' ? 'time' : 'auto';
      audioVadNoiseDb.value = vadNoiseDbOrUndefined(vadDb?.data);
      audioVadMinSilenceSeconds.value = vadMinSilenceOrUndefined(vadSec?.data);
      audioVadPreset.value = vadPresetOrString(vadPre?.data);
      subtitleTranslateTarget.value = typeof subT?.data === 'string' ? subT.data : '';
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
        window.electronAPI?.config?.set?.('nova.audio.providerVadNoiseDb', audioVadNoiseDb.value ?? 0),
        window.electronAPI?.config?.set?.('nova.audio.providerVadMinSilenceSeconds', audioVadMinSilenceSeconds.value ?? 0),
        window.electronAPI?.config?.set?.('nova.audio.vadPreset', audioVadPreset.value),
        window.electronAPI?.config?.set?.('nova.audio.subtitle.translateTo', subtitleTranslateTarget.value.trim()),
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
    audioVadNoiseDb,
    audioVadMinSilenceSeconds,
    audioVadPreset,
    subtitleTranslateTarget,
    loadAudioSettings,
    saveAudioSettings,
  };
}
