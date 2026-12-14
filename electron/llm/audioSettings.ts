/**
 * New World - 音频模型配置（inc-343 入站语音理解面）
 * ═══════════════════════════════════════════════════════════════
 * 入站语音转写需要支持 ASR 的模型,通常与文本模型不同
 * （OpenAI gpt-4o-mini-transcribe / 本地 whisper.cpp server / faster-whisper server 的
 * OpenAI 兼容面）。这里存用户显式选择的音频 provider + model 名；API Key 仍复用
 * LlmConfigStore 里同 provider 已配好的密钥 —— 不重复存密钥,不扩大攻击面。
 *
 * 缺省行为：不配置时 provider/model 为空 → hasAudioConfig() false → 入站语音卸载
 * 不执行(诚实降级, 事实行仍覆盖信息面); 不回落文本 provider —— 转写 API 面仅与
 * openai / openai-compatible 同构, anthropic/zhipu 面挂账。
 * 与 visionSettings(inc-342 图片卸载门控)同构同纪律。
 */
import { ConfigStore } from '../core/ConfigStore'
import type { ProviderNormalizeFormat } from '../core/media/FfmpegMedia'
import type { LlmProvider } from './types'

const KEY_PROVIDER = 'nova.audio.provider'
const KEY_MODEL = 'nova.audio.model'
/** [inc-382] 转写限制用户可配置面: 0 或缺失 = 跟随默认常量(laravel OPENAI_AUDIO_FILE_SIZE_LIMIT_MB 可配置先例) */
const KEY_MAX_DURATION = 'nova.audio.maxDurationSeconds'
const KEY_MAX_BYTES_MB = 'nova.audio.maxBytesMb'
const KEY_MAX_CHARS = 'nova.audio.maxChars'
/** [inc-383] provider 面预归一格式('' 或缺失 = 原样直传; riffado#383 端点格式挑剔证据) */
const KEY_NORMALIZE_FORMAT = 'nova.audio.providerNormalizeFormat'
/** [inc-386] 超限音频分块上传开关('off' = 关闭; 其余值 = 启用缺省 —— zeroclaw#11764 超限丢弃痛点) */
const KEY_CHUNKED_UPLOAD = 'nova.audio.providerChunkedUpload'
/** [inc-387] VAD 静音感知分段模式('time' = 仅固定时长分段; 其余值 = vad 缺省, 失败回退) */
const KEY_SEGMENT_MODE = 'nova.audio.providerSegmentMode'
/** [inc-395] VAD 噪声容差(dB)用户可配置面: 未设或越界 = 跟随默认常量(-35; whisperX vad_parameters 灵敏度可调先例) */
const KEY_VAD_NOISE_DB = 'nova.audio.providerVadNoiseDb'
/** [inc-395] VAD 最小静音时长(秒)用户可配置面: 未设或越界 = 跟随默认常量(0.3; whisperX min_silence_duration_ms 同方向) */
const KEY_VAD_MIN_SILENCE_SECONDS = 'nova.audio.providerVadMinSilenceSeconds'
/** [inc-396] VAD 灵敏度预设档: clean/noisy 一键具名档(WhisperJAV Sensitivity presets 同向先例); '' 或未设 = 无预设 */
const KEY_VAD_PRESET = 'nova.audio.vadPreset'

export interface AudioSettings {
  /** 空 = 未配置(语音卸载不执行, 不回落文本 provider) */
  provider: LlmProvider | ''
  /** 空 = 跟随该 provider 的默认模型 */
  model: string
  /** [inc-382] 转写时长上限(秒); 未设或非正 = 跟随默认常量(AUDIO_TRANSCRIPTION_MAX_DURATION_SECONDS) */
  maxDurationSeconds?: number
  /** [inc-382] 转写大小上限(MB); 未设或非正 = 跟随默认常量(AUDIO_TRANSCRIPTION_PROVIDER_MAX_BYTES 25MB); laravel OPENAI_AUDIO_FILE_SIZE_LIMIT_MB 同口径 */
  maxBytesMb?: number
  /** [inc-382] 转写字数上限(字); 未设或非正 = 跟随默认常量(INBOUND_AUDIO_OFFLOAD_MAX_CHARS 500) */
  maxChars?: number
  /** [inc-383] provider 面预归一格式; 未设 = 原样直传(零回归, 显式门控) */
  providerNormalizeFormat?: ProviderNormalizeFormat
  /** [inc-386] 超限音频分块上传开关; 未设 = 启用(缺省, 超限分段转写严格更优于丢弃); false = 关闭(旧拒绝行为, 零回归) */
  providerChunkedUpload?: boolean
  /** [inc-387] VAD 静音感知分段模式; 未设 = vad(缺省, 静音中点切分严格更优于词切割, 失败回退固定分段); 'time' = 固定时长分段 */
  providerSegmentMode?: 'vad' | 'time'
  /** [inc-395] VAD 噪声容差(dB); 未设或越界 [-90, -5] = 跟随默认常量(-35; 越负越严格, 仅更安静处算静音) */
  vadNoiseDb?: number
  /** [inc-395] VAD 最小静音时长(秒); 未设或越界 (0, 10] = 跟随默认常量(0.3; 越小越敏感) */
  vadMinSilenceSeconds?: number
  /** [inc-396] VAD 灵敏度预设档; 未设或非法 = 无预设(显式旋钮 > 预设 > 默认常量, resolveVadParams 单点解析) */
  vadPreset?: VadPreset
}

/** [inc-382] 正有限数透传; 0/负/NaN/非数 → undefined(跟随默认, 诚实归一) */
function positiveOrUndefined(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined
}

/** [inc-383] 归一格式诚实归一: 'wav'/'mp3' 透传; 其余(空/垃圾/非字符串) → undefined */
function normalizeFormatOrUndefined(value: unknown): ProviderNormalizeFormat | undefined {
  return value === 'wav' || value === 'mp3' ? value : undefined
}

/** [inc-395] VAD 噪声容差(dB)有效区间: -90 以下近乎全静音, -5 以上近乎全判语音切分 —— 诚实区间, 越界 = 跟随默认 */
const VAD_NOISE_DB_MIN = -90
const VAD_NOISE_DB_MAX = -5
/** [inc-395] VAD 最小静音时长(秒)有效上界: 超 10 秒有整段误判静音风险(whisperX min_silence_duration 缺省 1000ms 同量级, 帽防御) */
const VAD_MIN_SILENCE_SECONDS_MAX = 10
/** [inc-395] VAD 噪声容差诚实归一: 有限数且区间内 → 值; 其余 → undefined(跟随默认) */
function vadNoiseDbOrUndefined(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= VAD_NOISE_DB_MIN && value <= VAD_NOISE_DB_MAX ? value : undefined
}
/** [inc-395] VAD 最小静音时长诚实归一: 有限数且 (0, 10] 内 → 值; 其余 → undefined(跟随默认) */
function vadMinSilenceOrUndefined(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= VAD_MIN_SILENCE_SECONDS_MAX ? value : undefined
}

/** [inc-396] VAD 灵敏度预设档(WhisperJAV Sensitivity presets 具名档先例; whisperX vad_onset/vad_offset 预设思想同向) */
export type VadPreset = 'clean' | 'noisy'

/**
 * [inc-396] 预设档参数表 —— 数值为本方定义的诚实取值(无业界标准, 调研报告如实声明):
 *  clean(安静/录音棚): 底噪极低, 默认 -35dB 会把低音量语音误判静音(inc-395 问题陈述),
 *    收紧到 -50dB 仅近数字静音算静音; 干净素材静音边界干脆, 最小静音保持默认 0.3s。
 *  noisy(街景/办公噪声): 底噪高于 -35dB 时默认阈值几乎探不到静音 → 回退固定切分,
 *    放宽到 -25dB 使噪声级片段计为静音; 瞬态噪声易碎片化, 最小静音加长到 0.5s
 *    (whisperX min_silence_duration_ms 缺省 1000ms 同"更长更稳"方向)。
 */
export const VAD_PRESETS: Record<VadPreset, { noiseDb: number; minSilenceSeconds: number }> = {
  clean: { noiseDb: -50, minSilenceSeconds: 0.3 },
  noisy: { noiseDb: -25, minSilenceSeconds: 0.5 },
}

/** [inc-396] 预设档诚实归一: 'clean'/'noisy' 透传; 其余(空/垃圾/非字符串) → undefined(无预设) */
function vadPresetOrUndefined(value: unknown): VadPreset | undefined {
  return value === 'clean' || value === 'noisy' ? value : undefined
}

/** [inc-396] 有效 VAD 参数单点解析(优先级: 显式旋钮 > 预设档 > undefined 跟随默认常量):
 *  逐参数独立 —— 显式 noiseDb 未设时取预设 noiseDb, 显式 minSilenceSeconds 未设时取预设值,
 *  两者互不牵连(用户可预设 + 单参数微调)。 */
export function resolveVadParams(s: {
  vadPreset?: VadPreset
  vadNoiseDb?: number
  vadMinSilenceSeconds?: number
}): { noiseDb?: number; minSilenceSeconds?: number } {
  const preset = s.vadPreset ? VAD_PRESETS[s.vadPreset] : undefined
  return {
    noiseDb: s.vadNoiseDb ?? preset?.noiseDb,
    minSilenceSeconds: s.vadMinSilenceSeconds ?? preset?.minSilenceSeconds,
  }
}

export function getAudioSettings(): AudioSettings {
  try {
    const cs = ConfigStore.getInstance()
    return {
      provider: (cs.get(KEY_PROVIDER) as LlmProvider | '') || '',
      model: (cs.get(KEY_MODEL) as string) || '',
      maxDurationSeconds: positiveOrUndefined(cs.get(KEY_MAX_DURATION)),
      maxBytesMb: positiveOrUndefined(cs.get(KEY_MAX_BYTES_MB)),
      maxChars: positiveOrUndefined(cs.get(KEY_MAX_CHARS)),
      providerNormalizeFormat: normalizeFormatOrUndefined(cs.get(KEY_NORMALIZE_FORMAT)),
      providerChunkedUpload: cs.get(KEY_CHUNKED_UPLOAD) !== 'off',
      providerSegmentMode: cs.get(KEY_SEGMENT_MODE) === 'time' ? 'time' : 'vad',
      vadNoiseDb: vadNoiseDbOrUndefined(cs.get(KEY_VAD_NOISE_DB)),
      vadMinSilenceSeconds: vadMinSilenceOrUndefined(cs.get(KEY_VAD_MIN_SILENCE_SECONDS)),
      vadPreset: vadPresetOrUndefined(cs.get(KEY_VAD_PRESET)),
    }
  } catch {
    return { provider: '', model: '' }
  }
}

export function setAudioSettings(settings: AudioSettings): boolean {
  try {
    const cs = ConfigStore.getInstance()
    cs.set(KEY_PROVIDER, settings.provider ?? '')
    cs.set(KEY_MODEL, settings.model ?? '')
    cs.set(KEY_MAX_DURATION, settings.maxDurationSeconds ?? 0)
    cs.set(KEY_MAX_BYTES_MB, settings.maxBytesMb ?? 0)
    cs.set(KEY_MAX_CHARS, settings.maxChars ?? 0)
    cs.set(KEY_NORMALIZE_FORMAT, settings.providerNormalizeFormat ?? '')
    cs.set(KEY_CHUNKED_UPLOAD, settings.providerChunkedUpload === false ? 'off' : '')
    cs.set(KEY_SEGMENT_MODE, settings.providerSegmentMode === 'time' ? 'time' : '')
    cs.set(KEY_VAD_NOISE_DB, settings.vadNoiseDb ?? 0)
    cs.set(KEY_VAD_MIN_SILENCE_SECONDS, settings.vadMinSilenceSeconds ?? 0)
    cs.set(KEY_VAD_PRESET, settings.vadPreset ?? '')
    return true
  } catch {
    return false
  }
}

/** 是否已显式配置了音频转写模型 */
export function hasAudioConfig(): boolean {
  const s = getAudioSettings()
  return !!(s.provider && s.model)
}
