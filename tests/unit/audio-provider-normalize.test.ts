/**
 * New World - audio-provider-normalize 单测(inc-383 provider 面预归一)
 * 两面: transcribeAudioWithConfig 归一面(fetchImpl/normalizeImpl 注入缝, 无真实网络/ffmpeg)
 * + audioSettings 归一格式旋钮(ConfigStore 全替身, audio-settings-limits 范式)。
 * 取证: whisper.cpp server 默认 WAV-only / riffado#383 Ollama 仅 WAV+MP3 字节 /
 * openclaw provider 面原样直传(本面超越点) —— .tmp-build-logs/inc383-*。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import * as os from 'node:os'
import * as path from 'node:path'
import { mkdtemp, writeFile, rm, readdir } from 'node:fs/promises'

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

import { transcribeAudioWithConfig } from '../../electron/llm/AudioTranscription'
import { getAudioSettings, setAudioSettings } from '../../electron/llm/audioSettings'
import type { LlmConfig } from '../../electron/llm/types'

const CRLF = String.fromCharCode(13, 10)
const DQ = String.fromCharCode(34)

const baseConfig: LlmConfig = {
  provider: 'openai-compatible',
  apiKey: 'test-key',
  apiBaseUrl: 'http://asr.local/v1',
  enabled: true,
  updatedAt: 0,
}

/** 原始字节: BEL 控制字符序列(multipart 头部不可能出现, 缺席断言可靠) */
const originalBytes = new Uint8Array([7, 7, 7, 7, 7, 7])
/** 归一产物字节(合法 UTF-8 控制字符, 解码回断言可靠) */
const normalizedBytes = new Uint8Array([1, 2, 3, 4, 5])

const audioParams = { bytes: originalBytes, fileName: 'voice.opus', mime: 'audio/ogg' }

function okFetch(captured: { body: string }): typeof fetch {
  const fakeFetch = async (_url: unknown, init: unknown) => {
    captured.body = new TextDecoder().decode((init as { body: Uint8Array }).body)
    return { ok: true, status: 200, json: async () => ({ text: 'normalized transcript' }), text: async () => '' } as unknown as Response
  }
  return fakeFetch
}

/** 归一替身: 写出归一产物字节; 记录调用参数 */
function makeNormalizeImpl(calls: Array<{ inputPath: string; outputPath: string; format: string }>, write = true) {
  return async (inputPath: string, outputPath: string, format: string) => {
    calls.push({ inputPath, outputPath, format })
    if (write) await writeFile(outputPath, normalizedBytes)
  }
}

describe('inc-383: transcribeAudioWithConfig provider 面预归一', () => {
  it('wav 归一 → fetch 收归一字节 + .wav 文件名 + audio/wav mime', async () => {
    const captured = { body: '' }
    const calls: Array<{ inputPath: string; outputPath: string; format: string }> = []
    const res = await transcribeAudioWithConfig(
      baseConfig,
      { ...audioParams, model: 'whisper-1' },
      { fetchImpl: okFetch(captured), normalizeFormat: 'wav', normalizeImpl: makeNormalizeImpl(calls) },
    )
    expect(res.ok).toBe(true)
    expect(res.content).toBe('normalized transcript')
    expect(calls.length).toBe(1)
    expect(calls[0].format).toBe('wav')
    expect(calls[0].outputPath.endsWith('.wav')).toBe(true)
    expect(captured.body.includes('filename=' + DQ + 'voice.wav' + DQ)).toBe(true)
    expect(captured.body.includes('Content-Type: audio/wav' + CRLF)).toBe(true)
    expect(captured.body.includes(String.fromCharCode(1, 2, 3, 4, 5))).toBe(true)
    expect(captured.body.includes(String.fromCharCode(7, 7, 7, 7, 7, 7))).toBe(false)
  })

  it('mp3 归一 → .mp3 文件名 + audio/mpeg mime', async () => {
    const captured = { body: '' }
    const calls: Array<{ inputPath: string; outputPath: string; format: string }> = []
    const res = await transcribeAudioWithConfig(
      baseConfig,
      { ...audioParams, model: 'whisper-1' },
      { fetchImpl: okFetch(captured), normalizeFormat: 'mp3', normalizeImpl: makeNormalizeImpl(calls) },
    )
    expect(res.ok).toBe(true)
    expect(calls[0].format).toBe('mp3')
    expect(captured.body.includes('filename=' + DQ + 'voice.mp3' + DQ)).toBe(true)
    expect(captured.body.includes('Content-Type: audio/mpeg' + CRLF)).toBe(true)
    expect(captured.body.includes(String.fromCharCode(1, 2, 3, 4, 5))).toBe(true)
  })

  it('归一失败(ffmpeg 缺位/非零退出形态) → ok:false 点名, fetch 不调用', async () => {
    let fetched = false
    const fetchImpl = (async () => {
      fetched = true
      return { ok: true, status: 200, json: async () => ({ text: 'x' }), text: async () => '' } as unknown as Response
    }) as unknown as typeof fetch
    const res = await transcribeAudioWithConfig(
      baseConfig,
      { ...audioParams, model: 'whisper-1' },
      {
        fetchImpl,
        normalizeFormat: 'wav',
        normalizeImpl: async () => {
          throw new Error('spawn ffmpeg ENOENT')
        },
      },
    )
    expect(res.ok).toBe(false)
    expect(res.error).toContain('provider audio normalization failed')
    expect(res.error).toContain('ENOENT')
    expect(fetched).toBe(false)
  })

  it('归一产物未生成(空输出防御) → ok:false, fetch 不调用', async () => {
    let fetched = false
    const fetchImpl = (async () => {
      fetched = true
      return { ok: true, status: 200, json: async () => ({ text: 'x' }), text: async () => '' } as unknown as Response
    }) as unknown as typeof fetch
    const res = await transcribeAudioWithConfig(
      baseConfig,
      { ...audioParams, model: 'whisper-1' },
      { fetchImpl, normalizeFormat: 'wav', normalizeImpl: makeNormalizeImpl([], false) },
    )
    expect(res.ok).toBe(false)
    expect(res.error).toContain('provider audio normalization failed')
    expect(fetched).toBe(false)
  })

  it('归一后大小复检: 归一膨胀超上限 → ok:false 点名 normalized size, fetch 不调用', async () => {
    let fetched = false
    const fetchImpl = (async () => {
      fetched = true
      return { ok: true, status: 200, json: async () => ({ text: 'x' }), text: async () => '' } as unknown as Response
    }) as unknown as typeof fetch
    const res = await transcribeAudioWithConfig(
      baseConfig,
      { ...audioParams, model: 'whisper-1', bytes: new Uint8Array([7, 7]) },
      {
        fetchImpl,
        normalizeFormat: 'wav',
        normalizeImpl: makeNormalizeImpl([]),
        maxBytes: 3,
      },
    )
    expect(res.ok).toBe(false)
    expect(res.error).toContain('normalized audio size 5 bytes exceeds transcription cap 3 bytes')
    expect(fetched).toBe(false)
  })

  it('未设归一格式 → normalizeImpl 不调用, 原始字节/文件名/mime 原样直传(零回归)', async () => {
    const captured = { body: '' }
    const calls: Array<{ inputPath: string; outputPath: string; format: string }> = []
    const res = await transcribeAudioWithConfig(
      baseConfig,
      { ...audioParams, model: 'whisper-1' },
      { fetchImpl: okFetch(captured), normalizeImpl: makeNormalizeImpl(calls) },
    )
    expect(res.ok).toBe(true)
    expect(calls.length).toBe(0)
    expect(captured.body.includes('filename=' + DQ + 'voice.opus' + DQ)).toBe(true)
    expect(captured.body.includes('Content-Type: audio/ogg' + CRLF)).toBe(true)
    expect(captured.body.includes(String.fromCharCode(7, 7, 7, 7, 7, 7))).toBe(true)
  })

  it('暂存目录确定性清理: 调用后 normalizeStagingRoot 内无残留', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'piclaw-inc383-test-'))
    try {
      const captured = { body: '' }
      const res = await transcribeAudioWithConfig(
        baseConfig,
        { ...audioParams, model: 'whisper-1' },
        {
          fetchImpl: okFetch(captured),
          normalizeFormat: 'wav',
          normalizeImpl: makeNormalizeImpl([]),
          normalizeStagingRoot: root,
        },
      )
      expect(res.ok).toBe(true)
      const entries = await readdir(root)
      expect(entries.length).toBe(0)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})

describe('inc-383: audioSettings 归一格式旋钮', () => {
  const KEY_NORMALIZE_FORMAT = 'nova.audio.providerNormalizeFormat'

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

  it('未配置 → providerNormalizeFormat undefined(原样直传)', () => {
    const s = getAudioSettings()
    expect(s.providerNormalizeFormat).toBeUndefined()
  })

  it("'wav'/'mp3' 透传; 大小写/垃圾/非字符串 → undefined(诚实归一)", () => {
    store.data.set(KEY_NORMALIZE_FORMAT, 'wav')
    expect(getAudioSettings().providerNormalizeFormat).toBe('wav')
    store.data.set(KEY_NORMALIZE_FORMAT, 'mp3')
    expect(getAudioSettings().providerNormalizeFormat).toBe('mp3')
    store.data.set(KEY_NORMALIZE_FORMAT, 'WAV')
    expect(getAudioSettings().providerNormalizeFormat).toBeUndefined()
    store.data.set(KEY_NORMALIZE_FORMAT, 2)
    expect(getAudioSettings().providerNormalizeFormat).toBeUndefined()
    store.data.set(KEY_NORMALIZE_FORMAT, 'ogg')
    expect(getAudioSettings().providerNormalizeFormat).toBeUndefined()
  })

  it('set 持久化: 显式格式透传; 未设 → 空串标记', () => {
    expect(setAudioSettings({ provider: 'openai', model: 'whisper-1', providerNormalizeFormat: 'mp3' })).toBe(true)
    expect(setSpy).toHaveBeenCalledWith(KEY_NORMALIZE_FORMAT, 'mp3')
    expect(setAudioSettings({ provider: '', model: '' })).toBe(true)
    expect(setSpy).toHaveBeenCalledWith(KEY_NORMALIZE_FORMAT, '')
  })
})
