/**
 * New World - subtitleTranslateSettings 单测(inc-400 字幕翻译产物面配置)
 *
 * ConfigStore 全替身(Map 存储): 未配置/非字符串/空白/超长归一 + set 往返 + 抛错防御。
 * 与 audio-cli-settings.test.ts 同构同纪律。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'

const store = vi.hoisted(() => ({ data: new Map<string, unknown>() }))
const getSpy = vi.hoisted(() => vi.fn())
const setSpy = vi.hoisted(() => vi.fn())

vi.mock('../../electron/core/ConfigStore', () => ({
  ConfigStore: {
    getInstance: () => ({
      get: (key: string) => getSpy(key),
      set: (key: string, value: unknown) => setSpy(key, value),
    }),
  },
}))

import {
  getSubtitleTranslateTarget,
  setSubtitleTranslateTarget,
  SUBTITLE_TRANSLATE_TARGET_MAX_CHARS,
} from '../../electron/llm/subtitleTranslateSettings'

const KEY_TARGET = 'nova.audio.subtitle.translateTo'

beforeEach(() => {
  store.data.clear()
  getSpy.mockReset()
  setSpy.mockReset()
  getSpy.mockImplementation((key: string) => store.data.get(key))
  setSpy.mockImplementation((key: string, value: unknown) => {
    store.data.set(key, value)
    return true
  })
})

describe('getSubtitleTranslateTarget', () => {
  it('未配置 → 空串(翻译面不执行)', () => {
    expect(getSubtitleTranslateTarget()).toBe('')
  })

  it('非字符串 → 空串(诚实归一)', () => {
    store.data.set(KEY_TARGET, 42)
    expect(getSubtitleTranslateTarget()).toBe('')
  })

  it('纯空白 → 空串', () => {
    store.data.set(KEY_TARGET, '   ')
    expect(getSubtitleTranslateTarget()).toBe('')
  })

  it('正常值 → trim 透传', () => {
    store.data.set(KEY_TARGET, '  zh  ')
    expect(getSubtitleTranslateTarget()).toBe('zh')
  })

  it('超长(> ' + String(SUBTITLE_TRANSLATE_TARGET_MAX_CHARS) + ') → 空串(视同未配置, 不截断)', () => {
    store.data.set(KEY_TARGET, 'x'.repeat(SUBTITLE_TRANSLATE_TARGET_MAX_CHARS + 1))
    expect(getSubtitleTranslateTarget()).toBe('')
  })

  it('ConfigStore 抛错 → 空串防御', () => {
    getSpy.mockImplementation(() => {
      throw new Error('store boom')
    })
    expect(getSubtitleTranslateTarget()).toBe('')
  })
})

describe('setSubtitleTranslateTarget', () => {
  it('set 往返: trim 后存储, get 读回', () => {
    expect(setSubtitleTranslateTarget('  en  ')).toBe(true)
    expect(store.data.get(KEY_TARGET)).toBe('en')
    expect(getSubtitleTranslateTarget()).toBe('en')
  })

  it('非字符串 → 空串存储(关闭语义)', () => {
    setSubtitleTranslateTarget(undefined as unknown as string)
    expect(store.data.get(KEY_TARGET)).toBe('')
    expect(getSubtitleTranslateTarget()).toBe('')
  })

  it('ConfigStore 抛错 → false 防御', () => {
    setSpy.mockImplementation(() => {
      throw new Error('store boom')
    })
    expect(setSubtitleTranslateTarget('zh')).toBe(false)
  })
})
