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
import type { LlmProvider } from './types'

const KEY_PROVIDER = 'nova.audio.provider'
const KEY_MODEL = 'nova.audio.model'

export interface AudioSettings {
  /** 空 = 未配置(语音卸载不执行, 不回落文本 provider) */
  provider: LlmProvider | ''
  /** 空 = 跟随该 provider 的默认模型 */
  model: string
}

export function getAudioSettings(): AudioSettings {
  try {
    const cs = ConfigStore.getInstance()
    return {
      provider: (cs.get(KEY_PROVIDER) as LlmProvider | '') || '',
      model: (cs.get(KEY_MODEL) as string) || '',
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
