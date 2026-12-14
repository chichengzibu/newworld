/**
 * New World - audioSettings 主进程模块单测(inc-382 转写限制用户可配置面)
 * 全分支: 未配置 / 正值透传 / 0/负/NaN 归一 undefined / set 往返 / ConfigStore 抛错防御。
 * ConfigStore.getInstance 全替身(Map 存储)。渲染端 composable 测试见 audio-settings.test.ts(inc-343)。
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
  getAudioSettings,
  setAudioSettings,
  hasAudioConfig,
} from '../../electron/llm/audioSettings'

const KEY_PROVIDER = 'nova.audio.provider'
const KEY_MODEL = 'nova.audio.model'
const KEY_MAX_DURATION = 'nova.audio.maxDurationSeconds'
const KEY_MAX_BYTES_MB = 'nova.audio.maxBytesMb'
const KEY_MAX_CHARS = 'nova.audio.maxChars'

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

describe('getAudioSettings', () => {
  it('未配置 → provider/model 空, 三限制 undefined(跟随默认)', () => {
    const s = getAudioSettings()
    expect(s.provider).toBe('')
    expect(s.model).toBe('')
    expect(s.maxDurationSeconds).toBeUndefined()
    expect(s.maxBytesMb).toBeUndefined()
    expect(s.maxChars).toBeUndefined()
    expect(hasAudioConfig()).toBe(false)
  })

  it('正值 → 原样返回', () => {
    store.data.set(KEY_PROVIDER, 'openai')
    store.data.set(KEY_MODEL, 'whisper-1')
    store.data.set(KEY_MAX_DURATION, 600)
    store.data.set(KEY_MAX_BYTES_MB, 10)
    store.data.set(KEY_MAX_CHARS, 200)
    const s = getAudioSettings()
    expect(s.maxDurationSeconds).toBe(600)
    expect(s.maxBytesMb).toBe(10)
    expect(s.maxChars).toBe(200)
    expect(hasAudioConfig()).toBe(true)
  })

  it('0 / 负 / NaN → undefined(跟随默认)', () => {
    store.data.set(KEY_MAX_DURATION, 0)
    store.data.set(KEY_MAX_BYTES_MB, -5)
    store.data.set(KEY_MAX_CHARS, NaN)
    store.data.set(KEY_PROVIDER, 'openai')
    store.data.set(KEY_MODEL, 'whisper-1')
    const s = getAudioSettings()
    expect(s.maxDurationSeconds).toBeUndefined()
    expect(s.maxBytesMb).toBeUndefined()
    expect(s.maxChars).toBeUndefined()
    expect(hasAudioConfig()).toBe(true)
  })

  it('ConfigStore 抛错 → 回落空配置(限制 undefined)', () => {
    getSpy.mockImplementation(() => { throw new Error('store down') })
    const s = getAudioSettings()
    expect(s).toEqual({ provider: '', model: '' })
  })
})

describe('setAudioSettings', () => {
  it('写入 → 三限制持久化(未设存 0 = 默认标记)', () => {
    const ok = setAudioSettings({ provider: 'openai-compatible', model: 'whisper-1' })
    expect(ok).toBe(true)
    expect(store.data.get(KEY_PROVIDER)).toBe('openai-compatible')
    expect(store.data.get(KEY_MODEL)).toBe('whisper-1')
    expect(store.data.get(KEY_MAX_DURATION)).toBe(0)
    expect(store.data.get(KEY_MAX_BYTES_MB)).toBe(0)
    expect(store.data.get(KEY_MAX_CHARS)).toBe(0)
  })

  it('带限制 → 往返一致', () => {
    setAudioSettings({ provider: 'openai', model: 'm', maxDurationSeconds: 60, maxBytesMb: 5, maxChars: 100 })
    const s = getAudioSettings()
    expect(s.maxDurationSeconds).toBe(60)
    expect(s.maxBytesMb).toBe(5)
    expect(s.maxChars).toBe(100)
  })

  it('ConfigStore 抛错 → false(诚实失败)', () => {
    setSpy.mockImplementation(() => { throw new Error('store down') })
    expect(setAudioSettings({ provider: 'openai', model: 'm' })).toBe(false)
  })
})

describe('inc-386: providerChunkedUpload 旋钮', () => {
  const KEY_CHUNKED = 'nova.audio.providerChunkedUpload'

  it('未配置 → true(缺省启用, 超限分段转写严格更优于丢弃)', () => {
    expect(getAudioSettings().providerChunkedUpload).toBe(true)
  })

  it('垃圾值 → true(诚实归一: 仅 off 视为关闭)', () => {
    store.data.set(KEY_CHUNKED, 'garbage')
    expect(getAudioSettings().providerChunkedUpload).toBe(true)
  })

  it('off → false', () => {
    store.data.set(KEY_CHUNKED, 'off')
    expect(getAudioSettings().providerChunkedUpload).toBe(false)
  })

  it('set false → off 持久化; 未设 → 空串(默认标记)', () => {
    setAudioSettings({ provider: 'openai', model: 'm', providerChunkedUpload: false })
    expect(store.data.get(KEY_CHUNKED)).toBe('off')
    setAudioSettings({ provider: 'openai', model: 'm' })
    expect(store.data.get(KEY_CHUNKED)).toBe('')
    expect(getAudioSettings().providerChunkedUpload).toBe(true)
  })
})

describe('inc-387: providerSegmentMode 旋钮', () => {
  const KEY_SEGMENT_MODE = 'nova.audio.providerSegmentMode'

  it('未配置 → vad(缺省 VAD 静音感知分段)', () => {
    expect(getAudioSettings().providerSegmentMode).toBe('vad')
  })

  it('垃圾值 → vad(诚实归一: 仅 time 生效)', () => {
    store.data.set(KEY_SEGMENT_MODE, 'garbage')
    expect(getAudioSettings().providerSegmentMode).toBe('vad')
  })

  it('time → time', () => {
    store.data.set(KEY_SEGMENT_MODE, 'time')
    expect(getAudioSettings().providerSegmentMode).toBe('time')
  })

  it('set time → 持久化 time; 未设 → 空串(默认标记)', () => {
    setAudioSettings({ provider: 'openai', model: 'm', providerSegmentMode: 'time' })
    expect(store.data.get(KEY_SEGMENT_MODE)).toBe('time')
    setAudioSettings({ provider: 'openai', model: 'm' })
    expect(store.data.get(KEY_SEGMENT_MODE)).toBe('')
    expect(getAudioSettings().providerSegmentMode).toBe('vad')
  })
})

describe('inc-395: vadNoiseDb / vadMinSilenceSeconds 旋钮', () => {
  const KEY_VAD_NOISE_DB = 'nova.audio.providerVadNoiseDb'
  const KEY_VAD_MIN_SILENCE = 'nova.audio.providerVadMinSilenceSeconds'

  it('未配置 → 双 undefined(跟随默认常量)', () => {
    const s = getAudioSettings()
    expect(s.vadNoiseDb).toBeUndefined()
    expect(s.vadMinSilenceSeconds).toBeUndefined()
  })

  it('有效区间 → 原样透传(-35/0.3; 边界 -90/-5/10)', () => {
    store.data.set(KEY_VAD_NOISE_DB, -35)
    store.data.set(KEY_VAD_MIN_SILENCE, 0.3)
    let s = getAudioSettings()
    expect(s.vadNoiseDb).toBe(-35)
    expect(s.vadMinSilenceSeconds).toBe(0.3)
    store.data.set(KEY_VAD_NOISE_DB, -90)
    store.data.set(KEY_VAD_MIN_SILENCE, 10)
    s = getAudioSettings()
    expect(s.vadNoiseDb).toBe(-90)
    expect(s.vadMinSilenceSeconds).toBe(10)
    store.data.set(KEY_VAD_NOISE_DB, -5)
    s = getAudioSettings()
    expect(s.vadNoiseDb).toBe(-5)
  })

  it('越界 / 垃圾值 → undefined(诚实归一: 0/-3/-91/11/-1/NaN/字符串)', () => {
    store.data.set(KEY_VAD_NOISE_DB, 0)
    store.data.set(KEY_VAD_MIN_SILENCE, 0)
    let s = getAudioSettings()
    expect(s.vadNoiseDb).toBeUndefined()
    expect(s.vadMinSilenceSeconds).toBeUndefined()
    store.data.set(KEY_VAD_NOISE_DB, -3)
    store.data.set(KEY_VAD_MIN_SILENCE, 11)
    s = getAudioSettings()
    expect(s.vadNoiseDb).toBeUndefined()
    expect(s.vadMinSilenceSeconds).toBeUndefined()
    store.data.set(KEY_VAD_NOISE_DB, -91)
    store.data.set(KEY_VAD_MIN_SILENCE, -1)
    s = getAudioSettings()
    expect(s.vadNoiseDb).toBeUndefined()
    expect(s.vadMinSilenceSeconds).toBeUndefined()
    store.data.set(KEY_VAD_NOISE_DB, NaN)
    store.data.set(KEY_VAD_MIN_SILENCE, 'garbage')
    s = getAudioSettings()
    expect(s.vadNoiseDb).toBeUndefined()
    expect(s.vadMinSilenceSeconds).toBeUndefined()
  })

  it('set 往返: -50/0.5 持久化; 未设 → 0 默认标记 → undefined', () => {
    setAudioSettings({ provider: 'openai', model: 'm', vadNoiseDb: -50, vadMinSilenceSeconds: 0.5 })
    expect(store.data.get(KEY_VAD_NOISE_DB)).toBe(-50)
    expect(store.data.get(KEY_VAD_MIN_SILENCE)).toBe(0.5)
    const s = getAudioSettings()
    expect(s.vadNoiseDb).toBe(-50)
    expect(s.vadMinSilenceSeconds).toBe(0.5)
    setAudioSettings({ provider: 'openai', model: 'm' })
    expect(store.data.get(KEY_VAD_NOISE_DB)).toBe(0)
    expect(store.data.get(KEY_VAD_MIN_SILENCE)).toBe(0)
    const s2 = getAudioSettings()
    expect(s2.vadNoiseDb).toBeUndefined()
    expect(s2.vadMinSilenceSeconds).toBeUndefined()
  })
})
