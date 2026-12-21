/**
 * New World - useAudioSettings 单测(机械镜像 useVisionSettings, inc-343)
 *
 * 语音转写配置簇的直接单测:初始状态与选项 / 加载(成功-非字符串防御-异常) /
 * 保存(成功含 model trim 与提示-异常含错误信息)。electronAPI.config 全替身,
 * ElMessage 深路径桩,t 为键直通桩(named.error 拼入便于断言)。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

const ui = vi.hoisted(() => ({
  success: [] as string[],
  errors: [] as string[],
}))

vi.mock('element-plus/es/components/message/index', () => ({
  ElMessage: {
    success: (m: string) => { ui.success.push(String(m)) },
    error: (m: string) => { ui.errors.push(String(m)) },
  },
}))

const configApi = vi.hoisted(() => ({
  get: vi.fn(),
  set: vi.fn(),
}))

import { useAudioSettings } from '../../src/composables/useAudioSettings'

const t = (key: string, named?: Record<string, unknown>) => {
  if (named && typeof named.error === 'string') return key + ':' + named.error
  return key
}

function setup() {
  return useAudioSettings({ t })
}

beforeEach(() => {
  ui.success = []
  ui.errors = []
  for (const fn of Object.values(configApi)) fn.mockReset()
  ;(globalThis as any).window = (globalThis as any).window || {}
  ;(globalThis as any).window.electronAPI = { config: configApi }
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('useAudioSettings: 初始状态与选项', () => {
  it('初始: provider/model 为空, 选项仅转写同构两家(如实)', () => {
    const m = setup()
    expect(m.audioProvider.value).toBe('')
    expect(m.audioModel.value).toBe('')
    expect(m.audioProviderOptions.value.map(o => o.value)).toEqual(['openai', 'openai-compatible'])
  })
})

describe('useAudioSettings: 加载', () => {
  it('loadAudioSettings 成功填充 provider 与 model', async () => {
    configApi.get.mockImplementation((key: string) =>
      Promise.resolve({ data: key === 'nova.audio.provider' ? 'openai-compatible' : 'whisper-1' }),
    )
    const m = setup()
    await m.loadAudioSettings()
    expect(m.audioProvider.value).toBe('openai-compatible')
    expect(m.audioModel.value).toBe('whisper-1')
  })

  it('loadAudioSettings 非字符串数据回退为空', async () => {
    configApi.get.mockResolvedValue({ data: 42 })
    const m = setup()
    await m.loadAudioSettings()
    expect(m.audioProvider.value).toBe('')
    expect(m.audioModel.value).toBe('')
  })

  it('loadAudioSettings 异常保持为空不上抛', async () => {
    configApi.get.mockRejectedValue(new Error('boom'))
    const m = setup()
    await m.loadAudioSettings()
    expect(m.audioProvider.value).toBe('')
    expect(m.audioModel.value).toBe('')
  })
})

describe('useAudioSettings: 保存', () => {
  it('saveAudioSettings 成功: 写入 provider 与 trim 后的 model, 成功提示', async () => {
    configApi.set.mockResolvedValue({ success: true })
    const m = setup()
    m.audioProvider.value = 'openai'
    m.audioModel.value = '  whisper-1  '
    await m.saveAudioSettings()
    expect(configApi.set).toHaveBeenCalledWith('nova.audio.provider', 'openai')
    expect(configApi.set).toHaveBeenCalledWith('nova.audio.model', 'whisper-1')
    expect(ui.success).toEqual(['models.audioSaved'])
    expect(ui.errors).toEqual([])
  })

  it('saveAudioSettings 异常: 失败提示携带错误信息', async () => {
    configApi.set.mockRejectedValue(new Error('disk full'))
    const m = setup()
    await m.saveAudioSettings()
    expect(ui.errors.length).toBe(1)
    expect(ui.errors[0]).toContain('models.audioSaveFail')
    expect(ui.errors[0]).toContain('disk full')
  })
})

describe('useAudioSettings: inc-386 分块上传旋钮', () => {
  it('初始缺省 auto', () => {
    const m = setup()
    expect(m.audioProviderChunkedUpload.value).toBe('auto')
  })

  it('load off → off; 其他值 → auto', async () => {
    configApi.get.mockImplementation((key: string) =>
      Promise.resolve({ data: key === 'nova.audio.providerChunkedUpload' ? 'off' : 'whisper-1' }),
    )
    const m = setup()
    await m.loadAudioSettings()
    expect(m.audioProviderChunkedUpload.value).toBe('off')
    configApi.get.mockImplementation((key: string) =>
      Promise.resolve({ data: key === 'nova.audio.providerChunkedUpload' ? 'auto' : 'whisper-1' }),
    )
    const m2 = setup()
    await m2.loadAudioSettings()
    expect(m2.audioProviderChunkedUpload.value).toBe('auto')
  })

  it('save off → 写入 off', async () => {
    configApi.set.mockResolvedValue({ success: true })
    const m = setup()
    m.audioProviderChunkedUpload.value = 'off'
    await m.saveAudioSettings()
    expect(configApi.set).toHaveBeenCalledWith('nova.audio.providerChunkedUpload', 'off')
  })
})

describe('useAudioSettings: inc-387 VAD 分段旋钮', () => {
  it('初始缺省 auto', () => {
    const m = setup()
    expect(m.audioProviderSegmentMode.value).toBe('auto')
  })

  it('load time → time; 其他值 → auto', async () => {
    configApi.get.mockImplementation((key: string) =>
      Promise.resolve({ data: key === 'nova.audio.providerSegmentMode' ? 'time' : 'whisper-1' }),
    )
    const m = setup()
    await m.loadAudioSettings()
    expect(m.audioProviderSegmentMode.value).toBe('time')
    configApi.get.mockImplementation((key: string) =>
      Promise.resolve({ data: key === 'nova.audio.providerSegmentMode' ? 'garbage' : 'whisper-1' }),
    )
    const m2 = setup()
    await m2.loadAudioSettings()
    expect(m2.audioProviderSegmentMode.value).toBe('auto')
  })

  it('save time → 写入 time', async () => {
    configApi.set.mockResolvedValue({ success: true })
    const m = setup()
    m.audioProviderSegmentMode.value = 'time'
    await m.saveAudioSettings()
    expect(configApi.set).toHaveBeenCalledWith('nova.audio.providerSegmentMode', 'time')
  })
})

describe('useAudioSettings: inc-395 VAD 灵敏度参数旋钮', () => {
  it('初始: 双 undefined(跟随默认)', () => {
    const m = setup()
    expect(m.audioVadNoiseDb.value).toBeUndefined()
    expect(m.audioVadMinSilenceSeconds.value).toBeUndefined()
  })

  it('load: 有效值透传; 越界归一 undefined', async () => {
    configApi.get.mockImplementation((key: string) =>
      Promise.resolve({ data: key === 'nova.audio.providerVadNoiseDb' ? -50 : key === 'nova.audio.providerVadMinSilenceSeconds' ? 0.5 : 'whisper-1' }),
    )
    const m = setup()
    await m.loadAudioSettings()
    expect(m.audioVadNoiseDb.value).toBe(-50)
    expect(m.audioVadMinSilenceSeconds.value).toBe(0.5)
    configApi.get.mockImplementation((key: string) =>
      Promise.resolve({ data: key === 'nova.audio.providerVadNoiseDb' ? -3 : key === 'nova.audio.providerVadMinSilenceSeconds' ? 0 : 'whisper-1' }),
    )
    const m2 = setup()
    await m2.loadAudioSettings()
    expect(m2.audioVadNoiseDb.value).toBeUndefined()
    expect(m2.audioVadMinSilenceSeconds.value).toBeUndefined()
  })

  it('save: 值原样写入; undefined 写 0(默认标记)', async () => {
    configApi.set.mockResolvedValue({ success: true })
    const m = setup()
    m.audioVadNoiseDb.value = -50
    m.audioVadMinSilenceSeconds.value = 0.5
    await m.saveAudioSettings()
    expect(configApi.set).toHaveBeenCalledWith('nova.audio.providerVadNoiseDb', -50)
    expect(configApi.set).toHaveBeenCalledWith('nova.audio.providerVadMinSilenceSeconds', 0.5)
    const m2 = setup()
    await m2.saveAudioSettings()
    expect(configApi.set).toHaveBeenCalledWith('nova.audio.providerVadNoiseDb', 0)
    expect(configApi.set).toHaveBeenCalledWith('nova.audio.providerVadMinSilenceSeconds', 0)
  })
})

describe('useAudioSettings: inc-396 VAD 灵敏度预设', () => {
  it('初始: 空串(无预设)', () => {
    const m = setup()
    expect(m.audioVadPreset.value).toBe('')
  })

  it('load clean 透传; 非法值 → 空串', async () => {
    configApi.get.mockImplementation((key: string) =>
      Promise.resolve({ data: key === 'nova.audio.vadPreset' ? 'clean' : undefined }),
    )
    const m = setup()
    await m.loadAudioSettings()
    expect(m.audioVadPreset.value).toBe('clean')
    configApi.get.mockImplementation((key: string) =>
      Promise.resolve({ data: key === 'nova.audio.vadPreset' ? 'studio' : undefined }),
    )
    const m2 = setup()
    await m2.loadAudioSettings()
    expect(m2.audioVadPreset.value).toBe('')
  })

  it('save 写入 nova.audio.vadPreset', async () => {
    configApi.set.mockResolvedValue({ success: true })
    const m = setup()
    m.audioVadPreset.value = 'noisy'
    await m.saveAudioSettings()
    expect(configApi.set).toHaveBeenCalledWith('nova.audio.vadPreset', 'noisy')
  })
})
