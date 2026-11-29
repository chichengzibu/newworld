/**
 * New World - 视觉模型配置（v4.14）
 *
 * 屏幕理解 / 浏览器截图理解需要一个支持图片输入的模型，它通常与文本模型不同
 * （Ollama llava / qwen-vl、OpenAI gpt-4o、Anthropic Claude Vision、智谱 glm-4v）。
 * 这里存用户显式选择的视觉 provider + model 名；API Key 仍复用 LlmConfigStore
 * 里同 provider 已配好的密钥 —— 不重复存密钥，不扩大攻击面。
 *
 * 缺省行为：不配置时 provider/model 为空 → LlmClient.visionComplete 走当前激活
 * 的 provider（要求它支持图片）。调用方 understandFrame 失败时降级 available:false，
 * 并提示去设置视觉模型。
 */
import { ConfigStore } from '../core/ConfigStore'
import type { LlmProvider } from './types'

const KEY_PROVIDER = 'nova.vision.provider'
const KEY_MODEL = 'nova.vision.model'

export interface VisionSettings {
  /** 空 = 跟随当前激活的文本 provider */
  provider: LlmProvider | ''
  /** 空 = 跟随该 provider 的默认模型（需本身支持视觉） */
  model: string
}

export function getVisionSettings(): VisionSettings {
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

export function setVisionSettings(settings: VisionSettings): boolean {
  try {
    const cs = ConfigStore.getInstance()
    cs.set(KEY_PROVIDER, settings.provider ?? '')
    cs.set(KEY_MODEL, settings.model ?? '')
    return true
  } catch {
    return false
  }
}

/** 是否已显式配置了视觉模型 */
export function hasVisionConfig(): boolean {
  const s = getVisionSettings()
  return !!(s.provider && s.model)
}
