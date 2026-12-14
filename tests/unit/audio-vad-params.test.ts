/**
 * New World - inc-395 VAD 灵敏度参数透传面单测(provider 面)
 *
 * transcribeAudioWithConfig opts.vadNoiseDb/vadMinSilenceSeconds →
 * defaultProviderSilenceDetect 闭包 → FfmpegMedia.detectAudioSilences 参数。
 * detectAudioSilences 以 spy 替代(importActual 保留其余真实导出),
 * 验证生产闭包接线(DI 缝 silenceDetectImpl 走另一路, 不经此文件)。
 * 证据: inc395-evidence-vad-params.json(whisperX vad_parameters /
 * faster-whisper vad_parameters / silero threshold —— 业界收敛于
 * 用户可配 VAD 灵敏度)。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

const detectSpy = vi.hoisted(() => vi.fn())

vi.mock('../../electron/core/media/FfmpegMedia', async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>
  return { ...actual, detectAudioSilences: detectSpy }
})

import { transcribeAudioWithConfig } from '../../electron/llm/AudioTranscription'
import type { LlmConfig } from '../../electron/llm/types'
import * as path from 'node:path'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import * as os from 'node:os'

const baseConfig: LlmConfig = {
  provider: 'openai-compatible',
  apiKey: 'test-key',
  apiBaseUrl: 'http://asr.local/v1',
  enabled: true,
  updatedAt: 0,
}

const audioParams = { bytes: new Uint8Array([65, 66]), fileName: 'a.opus', mime: 'audio/ogg' }

const okFetch = async () => {
  return { ok: true, json: async () => ({ text: 'x' }), text: async () => '' } as unknown as Response
}

const makeSegments = async (outputDir: string, count: number, byteLength = 8) => {
  const paths: string[] = []
  for (let i = 0; i < count; i += 1) {
    const p = path.join(outputDir, 'segment-' + String(i).padStart(3, '0') + '.mp3')
    await writeFile(p, new Uint8Array(byteLength).fill(65))
    paths.push(p)
  }
  return paths
}

describe('inc-395: provider 面 VAD 灵敏度参数透传', () => {
  let root = ''

  beforeEach(async () => {
    detectSpy.mockClear()
    detectSpy.mockResolvedValue([{ start: 3.8, end: 4.2 }])
    root = await mkdtemp(path.join(os.tmpdir(), 'piclaw-inc395-'))
  })

  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  it('vadNoiseDb/vadMinSilenceSeconds → detectAudioSilences 收 noiseDb/minSilenceSeconds', async () => {
    const r = await transcribeAudioWithConfig(
      baseConfig,
      { ...audioParams, bytes: new Uint8Array(2000), model: 'whisper-1' },
      {
        fetchImpl: okFetch as unknown as typeof fetch,
        maxBytes: 1000,
        maxDurationSeconds: 1200,
        probeImpl: async () => 10_000,
        chunkStagingRoot: root,
        segmentMode: 'vad',
        vadNoiseDb: -50,
        vadMinSilenceSeconds: 0.5,
        sliceImpl: async (params: { outputDir: string }) => makeSegments(params.outputDir, 3),
        segmentImpl: async () => {
          throw new Error('must not use time segmentation')
        },
      },
    )
    expect(r.ok).toBe(true)
    expect(detectSpy).toHaveBeenCalledTimes(1)
    const call = detectSpy.mock.calls[0][0] as { filePath: string; noiseDb?: number; minSilenceSeconds?: number }
    expect(typeof call.filePath).toBe('string')
    expect(call.noiseDb).toBe(-50)
    expect(call.minSilenceSeconds).toBe(0.5)
  })

  it('未设 → detectAudioSilences 收 undefined(跟随 PROVIDER_VAD_* 默认常量)', async () => {
    const r = await transcribeAudioWithConfig(
      baseConfig,
      { ...audioParams, bytes: new Uint8Array(2000), model: 'whisper-1' },
      {
        fetchImpl: okFetch as unknown as typeof fetch,
        maxBytes: 1000,
        maxDurationSeconds: 1200,
        probeImpl: async () => 10_000,
        chunkStagingRoot: root,
        segmentMode: 'vad',
        sliceImpl: async (params: { outputDir: string }) => makeSegments(params.outputDir, 2),
        segmentImpl: async () => {
          throw new Error('must not use time segmentation')
        },
      },
    )
    expect(r.ok).toBe(true)
    expect(detectSpy).toHaveBeenCalledTimes(1)
    const call = detectSpy.mock.calls[0][0] as { noiseDb?: number; minSilenceSeconds?: number }
    expect(call.noiseDb).toBeUndefined()
    expect(call.minSilenceSeconds).toBeUndefined()
  })

  it('segmentMode time → detectAudioSilences 不调用(零回归)', async () => {
    const r = await transcribeAudioWithConfig(
      baseConfig,
      { ...audioParams, bytes: new Uint8Array(2000), model: 'whisper-1' },
      {
        fetchImpl: okFetch as unknown as typeof fetch,
        maxBytes: 1000,
        maxDurationSeconds: 1200,
        probeImpl: async () => 10_000,
        chunkStagingRoot: root,
        segmentMode: 'time',
        vadNoiseDb: -50,
        segmentImpl: async (params: { outputDir: string }) => makeSegments(params.outputDir, 2),
      },
    )
    expect(r.ok).toBe(true)
    expect(detectSpy).not.toHaveBeenCalled()
  })
})
