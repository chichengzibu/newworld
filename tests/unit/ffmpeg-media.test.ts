/**
 * inc-339: ffmpeg 媒体内核单测 —— openclaw media-runtime 纪律的融合等价。
 * 取证: .tmp-build-logs/inc339-openclaw-{ffmpeg-limits,audio-transcode,ffmpeg-exec}.ts
 * + inc321-openclaw-feishu-media.ts(isOggOpusAudio 精确算法/时长探测诚实缺位纪律)。
 * DI 缝: fake runner 注入; default runner 仅验证二进制缺位(ENOENT)诚实拒绝路径。
 */

import { describe, it, expect } from 'vitest'
import * as os from 'node:os'
import * as path from 'node:path'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import {
  extractVideoCoverFrame,
  isOggOpusAudio,
  probeMediaDurationMs,
  transcodeAudioToOpus,
  normalizeAudioForProvider,
  segmentAudioForProvider,
  parseSilencedetectOutput,
  detectAudioSilences,
  sliceAudioSegments,
  extractVideoFrames,
  extractAudioTrack,
  probeHasAudioStream,
  defaultMediaCommandRunner,
  MEDIA_FFPROBE_TIMEOUT_MS,
  MEDIA_FFMPEG_TIMEOUT_MS,
  MEDIA_FFMPEG_MAX_AUDIO_DURATION_SECS,
  MEDIA_VIDEO_COVER_TIMEOUT_MS,
  OPUS_DEFAULT_SAMPLE_RATE_HZ,
  OPUS_DEFAULT_BITRATE,
  OPUS_DEFAULT_CHANNELS,
  VIDEO_COVER_SCALE_FILTER,
  MEDIA_SEGMENT_TIMEOUT_MS,
  PROVIDER_SEGMENT_MAX_CHUNKS,
  PROVIDER_SEGMENT_SIZE_SAFETY,
  PROVIDER_VAD_NOISE_DB,
  PROVIDER_VAD_MIN_SILENCE_SECONDS,
  PROVIDER_VAD_MAX_SILENCES,
  type MediaCommandResult,
  type MediaCommandRunner,
} from '../../electron/core/media/FfmpegMedia'

/** 合成合法 OggS+OpusHead 缓冲(openclaw isOggOpusAudio 算法的正例形态) */
function synthOggOpus(segmentCount = 1): Buffer {
  const packetOffset = 27 + segmentCount
  const buffer = Buffer.alloc(packetOffset + 24)
  buffer.write('OggS', 0, 4, 'latin1')
  buffer[26] = segmentCount
  buffer.write('OpusHead', packetOffset, 8, 'latin1')
  return buffer
}

function okResult(stdout = ''): MediaCommandResult {
  return { stdout, stderr: '', code: 0, timedOut: false }
}

interface CallRecord {
  bin: string
  args: string[]
  timeoutMs: number
}

describe('inc-339: 内核常量钉死(openclaw ffmpeg-limits 等价)', () => {
  it('超时/时长上限/Opus 缺省逐项等价', () => {
    expect(MEDIA_FFPROBE_TIMEOUT_MS).toBe(10_000)
    expect(MEDIA_FFMPEG_TIMEOUT_MS).toBe(45_000)
    expect(MEDIA_FFMPEG_MAX_AUDIO_DURATION_SECS).toBe(20 * 60)
    expect(OPUS_DEFAULT_SAMPLE_RATE_HZ).toBe(48_000)
    expect(OPUS_DEFAULT_BITRATE).toBe('64k')
    expect(OPUS_DEFAULT_CHANNELS).toBe(1)
  })
})

describe('inc-339: isOggOpusAudio(openclaw 精确算法等价)', () => {
  it('合法 OggS + 非零段数 + 正确偏移 OpusHead → true', () => {
    expect(isOggOpusAudio(synthOggOpus(1))).toBe(true)
    expect(isOggOpusAudio(synthOggOpus(5))).toBe(true)
  })

  it('负例: 无 OggS 魔数/段数零/OpusHead 损毁/过短/空 → false', () => {
    expect(isOggOpusAudio(Buffer.from('RIFFxxxxWAVE'))).toBe(false)
    const noMagic = synthOggOpus(1)
    noMagic.write('XXXX', 0, 4, 'latin1')
    expect(isOggOpusAudio(noMagic)).toBe(false)
    const zeroSegments = synthOggOpus(1)
    zeroSegments[26] = 0
    expect(isOggOpusAudio(zeroSegments)).toBe(false)
    const brokenHead = synthOggOpus(1)
    brokenHead.write('XXXXXXXX', 28, 8, 'latin1')
    expect(isOggOpusAudio(brokenHead)).toBe(false)
    expect(isOggOpusAudio(Buffer.alloc(10))).toBe(false)
    expect(isOggOpusAudio(undefined)).toBe(false)
    expect(isOggOpusAudio(null)).toBe(false)
  })

  it('段数偏移纪律: OpusHead 必须在 27+segmentCount, 固定 27 不算', () => {
    const buffer = Buffer.alloc(60)
    buffer.write('OggS', 0, 4, 'latin1')
    buffer[26] = 3
    buffer.write('OpusHead', 27, 8, 'latin1')
    expect(isOggOpusAudio(buffer)).toBe(false)
    buffer.write('OpusHead', 30, 8, 'latin1')
    expect(isOggOpusAudio(buffer)).toBe(true)
  })
})

describe('inc-339: probeMediaDurationMs(fake runner DI)', () => {
  it('秒 → 毫秒(12.345 → 12345); ffprobe 参数形状与缺省超时钉死', async () => {
    const calls: CallRecord[] = []
    const runner: MediaCommandRunner = async (bin, args, options) => {
      calls.push({ bin, args, timeoutMs: options.timeoutMs })
      return okResult('12.345\n')
    }
    const duration = await probeMediaDurationMs({ filePath: '/tmp/a.mp3', runner })
    expect(duration).toBe(12345)
    expect(calls).toHaveLength(1)
    expect(calls[0].bin).toBe('ffprobe')
    expect(calls[0].args).toEqual([
      '-v',
      'error',
      '-show_entries',
      'format=duration',
      '-of',
      'csv=p=0',
      '/tmp/a.mp3',
    ])
    expect(calls[0].timeoutMs).toBe(MEDIA_FFPROBE_TIMEOUT_MS)
  })

  it('亚秒时长换算: 0.5 → 500; 0.0004 → 1(Math.max(1, round) 纪律)', async () => {
    const runner: MediaCommandRunner = async (_bin, _args) => okResult('0.5\n')
    expect(await probeMediaDurationMs({ filePath: 'a', runner })).toBe(500)
    const tinyRunner: MediaCommandRunner = async () => okResult('0.0004\n')
    expect(await probeMediaDurationMs({ filePath: 'a', runner: tinyRunner })).toBe(1)
  })

  it('NaN/非正/垃圾输出 → undefined 诚实缺位(openclaw 纪律等价)', async () => {
    for (const garbage of ['N/A\n', '-3\n', '0\n', '']) {
      const runner: MediaCommandRunner = async () => okResult(garbage)
      expect(await probeMediaDurationMs({ filePath: 'a', runner })).toBeUndefined()
    }
  })

  it('code≠0/超时/runner 异常 → undefined 且不抛(warn + 缺位纪律)', async () => {
    const failRunner: MediaCommandRunner = async () => ({
      stdout: '',
      stderr: 'boom',
      code: 1,
      timedOut: false,
    })
    expect(await probeMediaDurationMs({ filePath: 'a', runner: failRunner })).toBeUndefined()
    const timeoutRunner: MediaCommandRunner = async () => ({
      stdout: '5',
      stderr: '',
      code: null,
      timedOut: true,
    })
    expect(await probeMediaDurationMs({ filePath: 'a', runner: timeoutRunner })).toBeUndefined()
    const throwRunner: MediaCommandRunner = async () => {
      throw new Error('spawn ENOENT')
    }
    expect(await probeMediaDurationMs({ filePath: 'a', runner: throwRunner })).toBeUndefined()
  })

  it('自定义 timeoutMs 透传', async () => {
    const calls: CallRecord[] = []
    const runner: MediaCommandRunner = async (bin, args, options) => {
      calls.push({ bin, args, timeoutMs: options.timeoutMs })
      return okResult('1\n')
    }
    await probeMediaDurationMs({ filePath: 'a', runner, timeoutMs: 1234 })
    expect(calls[0].timeoutMs).toBe(1234)
  })
})

describe('inc-339: transcodeAudioToOpus(openclaw 参数逐项等价)', () => {
  it('缺省参数序列钉死(-t 缺位时无时长截断)', async () => {
    const calls: CallRecord[] = []
    const runner: MediaCommandRunner = async (bin, args, options) => {
      calls.push({ bin, args, timeoutMs: options.timeoutMs })
      return okResult()
    }
    const inputPath = 'in-audio.mp3'
    const output = await transcodeAudioToOpus({ inputPath, runner })
    expect(calls[0].bin).toBe('ffmpeg')
    expect(calls[0].args).toEqual([
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-i',
      inputPath,
      '-vn',
      '-sn',
      '-dn',
      '-c:a',
      'libopus',
      '-b:a',
      OPUS_DEFAULT_BITRATE,
      '-ar',
      String(OPUS_DEFAULT_SAMPLE_RATE_HZ),
      '-ac',
      String(OPUS_DEFAULT_CHANNELS),
      '-f',
      'opus',
      output,
    ])
    expect(calls[0].timeoutMs).toBe(MEDIA_FFMPEG_TIMEOUT_MS)
    expect(output.startsWith(path.join(os.tmpdir(), 'nw-voice-'))).toBe(true)
    expect(output.endsWith('.ogg')).toBe(true)
  })

  it('maxDurationSeconds → -t 插在 -dn 之后(openclaw 位置等价)', async () => {
    const calls: CallRecord[] = []
    const runner: MediaCommandRunner = async (bin, args, options) => {
      calls.push({ bin, args, timeoutMs: options.timeoutMs })
      return okResult()
    }
    await transcodeAudioToOpus({
      inputPath: 'a.mp3',
      runner,
      maxDurationSeconds: MEDIA_FFMPEG_MAX_AUDIO_DURATION_SECS,
    })
    const args = calls[0].args
    const dnIndex = args.indexOf('-dn')
    expect(args[dnIndex + 1]).toBe('-t')
    expect(args[dnIndex + 2]).toBe(String(MEDIA_FFMPEG_MAX_AUDIO_DURATION_SECS))
    expect(args[dnIndex + 3]).toBe('-c:a')
  })

  it('sampleRate/bitrate/channels 自定义透传', async () => {
    const calls: CallRecord[] = []
    const runner: MediaCommandRunner = async (bin, args, options) => {
      calls.push({ bin, args, timeoutMs: options.timeoutMs })
      return okResult()
    }
    await transcodeAudioToOpus({
      inputPath: 'a.mp3',
      runner,
      sampleRateHz: 24_000,
      bitrate: '32k',
      channels: 2,
    })
    const args = calls[0].args
    expect(args[args.indexOf('-b:a') + 1]).toBe('32k')
    expect(args[args.indexOf('-ar') + 1]).toBe('24000')
    expect(args[args.indexOf('-ac') + 1]).toBe('2')
  })

  it('非法 maxDurationSeconds(0/负/NaN/Infinity) → throw 且不调 runner', async () => {
    let called = false
    const runner: MediaCommandRunner = async () => {
      called = true
      return okResult()
    }
    for (const bad of [0, -5, Number.NaN, Number.POSITIVE_INFINITY]) {
      await expect(
        transcodeAudioToOpus({ inputPath: 'a.mp3', runner, maxDurationSeconds: bad }),
      ).rejects.toThrow('maxDurationSeconds must be a positive finite number')
    }
    expect(called).toBe(false)
  })

  it('code≠0 → throw(stderr 前 300 字符); timedOut → throw', async () => {
    const failRunner: MediaCommandRunner = async () => ({
      stdout: '',
      stderr: 'x'.repeat(400),
      code: 1,
      timedOut: false,
    })
    const failure = await transcodeAudioToOpus({ inputPath: 'a.mp3', runner: failRunner }).catch(
      (error: Error) => error,
    )
    expect(failure).toBeInstanceOf(Error)
    expect((failure as Error).message).toBe('x'.repeat(300))
    const timeoutRunner: MediaCommandRunner = async () => ({
      stdout: '',
      stderr: '',
      code: null,
      timedOut: true,
    })
    await expect(
      transcodeAudioToOpus({ inputPath: 'a.mp3', runner: timeoutRunner }),
    ).rejects.toThrow('timed out')
  })

  it('显式 outputPath 原样返回; 缺省命名连续调用不重复', async () => {
    const runner: MediaCommandRunner = async () => okResult()
    const output = await transcodeAudioToOpus({ inputPath: 'a.mp3', runner, outputPath: 'fixed.ogg' })
    expect(output).toBe('fixed.ogg')
    const first = await transcodeAudioToOpus({ inputPath: 'a.mp3', runner })
    const second = await transcodeAudioToOpus({ inputPath: 'a.mp3', runner })
    expect(first).not.toBe(second)
  })

  it('default runner: 二进制缺位(ENOENT) → 诚实拒绝', async () => {
    await expect(
      defaultMediaCommandRunner('definitely-not-a-real-bin-xyz-9468', [], { timeoutMs: 5000 }),
    ).rejects.toThrow()
  })
})

describe('inc-340: extractVideoCoverFrame(openclaw prepareVideoCover 参数逐项等价)', () => {
  it('默认参数序列钉死: -y -i <in> -frames:v 1 -vf <scale> -c:v mjpeg -f image2 -fs <maxBytes+1> <out>', async () => {
    const calls: CallRecord[] = []
    const runner: MediaCommandRunner = async (bin, args, options) => {
      calls.push({ bin, args, timeoutMs: options.timeoutMs })
      return okResult()
    }
    const inputPath = 'in-clip.mp4'
    const maxBytes = 10 * 1024 * 1024
    const output = await extractVideoCoverFrame({ inputPath, runner, maxBytes })
    expect(calls[0].bin).toBe('ffmpeg')
    expect(calls[0].args).toEqual([
      '-y',
      '-i',
      inputPath,
      '-frames:v',
      '1',
      '-vf',
      VIDEO_COVER_SCALE_FILTER,
      '-c:v',
      'mjpeg',
      '-f',
      'image2',
      '-fs',
      String(maxBytes + 1),
      output,
    ])
    expect(calls[0].timeoutMs).toBe(MEDIA_VIDEO_COVER_TIMEOUT_MS)
    expect(output.startsWith(path.join(os.tmpdir(), 'nw-cover-'))).toBe(true)
    expect(output.endsWith('.jpg')).toBe(true)
  })

  it('code≠0 → throw(stderr 前 300 字符); timedOut → throw', async () => {
    const failRunner: MediaCommandRunner = async () => ({
      stdout: '',
      stderr: 'y'.repeat(400),
      code: 1,
      timedOut: false,
    })
    const failure = await extractVideoCoverFrame({ inputPath: 'a.mp4', runner: failRunner, maxBytes: 1024 }).catch(
      (error: Error) => error,
    )
    expect(failure).toBeInstanceOf(Error)
    expect((failure as Error).message).toBe('y'.repeat(300))
    const timeoutRunner: MediaCommandRunner = async () => ({
      stdout: '',
      stderr: '',
      code: null,
      timedOut: true,
    })
    await expect(
      extractVideoCoverFrame({ inputPath: 'a.mp4', runner: timeoutRunner, maxBytes: 1024 }),
    ).rejects.toThrow('timed out')
  })

  it('显式 outputPath 原样返回; 缺省命名连续调用不重复', async () => {
    const runner: MediaCommandRunner = async () => okResult()
    const output = await extractVideoCoverFrame({ inputPath: 'a.mp4', runner, maxBytes: 1024, outputPath: 'fixed.jpg' })
    expect(output).toBe('fixed.jpg')
    const first = await extractVideoCoverFrame({ inputPath: 'a.mp4', runner, maxBytes: 1024 })
    const second = await extractVideoCoverFrame({ inputPath: 'a.mp4', runner, maxBytes: 1024 })
    expect(first).not.toBe(second)
  })
})

describe('inc-383: normalizeAudioForProvider(provider 面预归一)', () => {
  it('wav 归一参数钉死(whisper.cpp 官方配方: 16kHz 单声道 pcm_s16le wav)', async () => {
    const calls: CallRecord[] = []
    const runner: MediaCommandRunner = async (bin, args, options) => {
      calls.push({ bin, args, timeoutMs: options.timeoutMs })
      return okResult()
    }
    const out = await normalizeAudioForProvider({ inputPath: 'a.ogg', outputPath: 'b.wav', format: 'wav', runner })
    expect(out).toBe('b.wav')
    expect(calls.length).toBe(1)
    expect(calls[0].bin).toBe('ffmpeg')
    expect(calls[0].args).toEqual([
      '-hide_banner', '-loglevel', 'error', '-y', '-i', 'a.ogg',
      '-vn', '-sn', '-dn', '-ar', '16000', '-ac', '1',
      '-c:a', 'pcm_s16le', '-f', 'wav', 'b.wav',
    ])
    expect(calls[0].timeoutMs).toBe(MEDIA_FFMPEG_TIMEOUT_MS)
  })

  it('mp3 归一参数钉死(libmp3lame 64k mp3 容器)', async () => {
    const calls: CallRecord[] = []
    const runner: MediaCommandRunner = async (bin, args, options) => {
      calls.push({ bin, args, timeoutMs: options.timeoutMs })
      return okResult()
    }
    await normalizeAudioForProvider({ inputPath: 'a.webm', outputPath: 'b.mp3', format: 'mp3', runner })
    expect(calls[0].args).toEqual([
      '-hide_banner', '-loglevel', 'error', '-y', '-i', 'a.webm',
      '-vn', '-sn', '-dn', '-ar', '16000', '-ac', '1',
      '-c:a', 'libmp3lame', '-b:a', '64k', '-f', 'mp3', 'b.mp3',
    ])
  })

  it('超时 → throw(timedOut 标记, 调用方诚实降级)', async () => {
    const runner: MediaCommandRunner = async () => ({ stdout: '', stderr: '', code: null, timedOut: true })
    await expect(
      normalizeAudioForProvider({ inputPath: 'a', outputPath: 'b', format: 'wav', runner }),
    ).rejects.toThrow(/timed out/)
  })

  it('非零退出 → throw(stderr 截断, 如 libmp3lame 缺位点名)', async () => {
    const runner: MediaCommandRunner = async () => ({ stdout: '', stderr: 'Unknown encoder', code: 1, timedOut: false })
    await expect(
      normalizeAudioForProvider({ inputPath: 'a', outputPath: 'b', format: 'mp3', runner }),
    ).rejects.toThrow(/Unknown encoder/)
  })
})

describe('inc-386: segmentAudioForProvider(provider 面分块分段)', () => {
  it('常量钉死: 300s 超时 / 30 段帽 / 0.8 安全系数', () => {
    expect(MEDIA_SEGMENT_TIMEOUT_MS).toBe(300_000)
    expect(PROVIDER_SEGMENT_MAX_CHUNKS).toBe(30)
    expect(PROVIDER_SEGMENT_SIZE_SAFETY).toBe(0.8)
  })

  it('wav → 参数逐项等价(16kHz 单声道 pcm_s16le + segment muxer + pattern 带扩展名)', async () => {
    const calls: CallRecord[] = []
    const runner: MediaCommandRunner = async (bin, args, options) => {
      calls.push({ bin, args, timeoutMs: options.timeoutMs })
      return okResult()
    }
    const dir = await mkdtemp(path.join(os.tmpdir(), 'piclaw-inc386-wav-'))
    try {
      await writeFile(path.join(dir, 'segment-000.wav'), Buffer.from('a'))
      await writeFile(path.join(dir, 'segment-001.wav'), Buffer.from('b'))
      await writeFile(path.join(dir, 'notes.txt'), Buffer.from('ignore'))
      const out = await segmentAudioForProvider({ inputPath: 'in.opus', outputDir: dir, segmentSeconds: 120, format: 'wav', runner })
      expect(calls).toHaveLength(1)
      expect(calls[0].bin).toBe('ffmpeg')
      expect(calls[0].timeoutMs).toBe(MEDIA_SEGMENT_TIMEOUT_MS)
      expect(calls[0].args).toEqual([
        '-hide_banner', '-loglevel', 'error', '-y', '-i', 'in.opus', '-vn', '-sn', '-dn', '-ar', '16000', '-ac', '1',
        '-c:a', 'pcm_s16le', '-f', 'segment', '-segment_time', '120',
        path.join(dir, 'segment-%03d.wav'),
      ])
      expect(out).toEqual([path.join(dir, 'segment-000.wav'), path.join(dir, 'segment-001.wav')])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('mp3 → libmp3lame 64k 参数逐项等价', async () => {
    const calls: CallRecord[] = []
    const runner: MediaCommandRunner = async (bin, args, options) => {
      calls.push({ bin, args, timeoutMs: options.timeoutMs })
      return okResult()
    }
    const dir = await mkdtemp(path.join(os.tmpdir(), 'piclaw-inc386-mp3-'))
    try {
      await writeFile(path.join(dir, 'segment-000.mp3'), Buffer.from('a'))
      await segmentAudioForProvider({ inputPath: 'in.opus', outputDir: dir, segmentSeconds: 60, format: 'mp3', runner })
      expect(calls[0].args).toEqual([
        '-hide_banner', '-loglevel', 'error', '-y', '-i', 'in.opus', '-vn', '-sn', '-dn', '-ar', '16000', '-ac', '1',
        '-c:a', 'libmp3lame', '-b:a', '64k', '-f', 'segment', '-segment_time', '60',
        path.join(dir, 'segment-%03d.mp3'),
      ])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('排序稳定(segment-010 在 segment-002 后)且非段文件被过滤', async () => {
    const runner: MediaCommandRunner = async () => okResult()
    const dir = await mkdtemp(path.join(os.tmpdir(), 'piclaw-inc386-sort-'))
    try {
      await writeFile(path.join(dir, 'segment-010.mp3'), Buffer.from('a'))
      await writeFile(path.join(dir, 'segment-002.mp3'), Buffer.from('b'))
      await writeFile(path.join(dir, 'segment_list.csv'), Buffer.from('ignore'))
      const out = await segmentAudioForProvider({ inputPath: 'in.opus', outputDir: dir, segmentSeconds: 60, format: 'mp3', runner })
      expect(out.map((p) => path.basename(p))).toEqual(['segment-002.mp3', 'segment-010.mp3'])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('零段 → throw produced no segments', async () => {
    const runner: MediaCommandRunner = async () => okResult()
    const dir = await mkdtemp(path.join(os.tmpdir(), 'piclaw-inc386-empty-'))
    try {
      await expect(
        segmentAudioForProvider({ inputPath: 'in.opus', outputDir: dir, segmentSeconds: 60, format: 'mp3', runner }),
      ).rejects.toThrow('segmentation produced no segments')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('超时 → throw segmentation timed out', async () => {
    const runner: MediaCommandRunner = async () => ({ stdout: '', stderr: '', code: null, timedOut: true })
    const dir = await mkdtemp(path.join(os.tmpdir(), 'piclaw-inc386-timeout-'))
    try {
      await expect(
        segmentAudioForProvider({ inputPath: 'in.opus', outputDir: dir, segmentSeconds: 60, format: 'mp3', runner }),
      ).rejects.toThrow('ffmpeg segmentation timed out after 300000ms')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('非零退出 → throw stderr 截断点名', async () => {
    const runner: MediaCommandRunner = async () => ({ stdout: '', stderr: 'invalid data', code: 1, timedOut: false })
    const dir = await mkdtemp(path.join(os.tmpdir(), 'piclaw-inc386-fail-'))
    try {
      await expect(
        segmentAudioForProvider({ inputPath: 'in.opus', outputDir: dir, segmentSeconds: 60, format: 'mp3', runner }),
      ).rejects.toThrow('invalid data')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('非正 segmentSeconds → 诚实 throw', async () => {
    const runner: MediaCommandRunner = async () => okResult()
    const dir = await mkdtemp(path.join(os.tmpdir(), 'piclaw-inc386-bad-'))
    try {
      await expect(
        segmentAudioForProvider({ inputPath: 'in.opus', outputDir: dir, segmentSeconds: 0, format: 'mp3', runner }),
      ).rejects.toThrow('segmentSeconds must be positive')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})

describe('inc-387: parseSilencedetectOutput stderr 解析', () => {
  it('start/end 顺序配对(leon 纪律)', () => {
    const stderr = [
      '[silencedetect @ 0x1] silence_start: 1.5',
      '[silencedetect @ 0x1] silence_end: 3.25 | silence_duration: 1.75',
      '[silencedetect @ 0x1] silence_start: 10',
      '[silencedetect @ 0x1] silence_end: 12 | silence_duration: 2',
    ].join(String.fromCharCode(10))
    expect(parseSilencedetectOutput(stderr)).toEqual([
      { start: 1.5, end: 3.25 },
      { start: 10, end: 12 },
    ])
  })

  it('缺失 silence_start → end - duration 反推(lossless-cut 纪律)', () => {
    const stderr = '[silencedetect @ 0x1] silence_end: 5.5 | silence_duration: 1.25'
    expect(parseSilencedetectOutput(stderr)).toEqual([{ start: 4.25, end: 5.5 }])
  })

  it('NaN 守卫 / end <= start 丢弃 / 空输入 → 空数组', () => {
    const stderr = [
      'silence_start: abc',
      'silence_end: def | silence_duration: 1',
      'silence_start: 5',
      'silence_end: 5 | silence_duration: 0',
      'silence_start: 6',
      'silence_end: 4 | silence_duration: 2',
    ].join(String.fromCharCode(10))
    expect(parseSilencedetectOutput(stderr)).toEqual([])
    expect(parseSilencedetectOutput('')).toEqual([])
  })
})

describe('inc-387: detectAudioSilences(VAD 探测内核)', () => {
  it('参数逐项等价(-nostdin + silencedetect + null 输出)', async () => {
    const calls: CallRecord[] = []
    const runner: MediaCommandRunner = async (bin, args, options) => {
      calls.push({ bin, args, timeoutMs: options.timeoutMs })
      return { stdout: '', stderr: 'silence_start: 1' + String.fromCharCode(10) + 'silence_end: 2 | silence_duration: 1' + String.fromCharCode(10), code: 0, timedOut: false }
    }
    const out = await detectAudioSilences({ filePath: 'in.opus', runner })
    expect(calls).toHaveLength(1)
    expect(calls[0].bin).toBe('ffmpeg')
    expect(calls[0].args).toEqual([
      '-hide_banner', '-nostdin', '-loglevel', 'info', '-i', 'in.opus', '-vn',
      '-af', 'silencedetect=noise=-35dB:d=0.3', '-f', 'null', '-',
    ])
    expect(out).toEqual([{ start: 1, end: 2 }])
  })

  it('常量钉死 + 自定义参数覆盖', async () => {
    expect(PROVIDER_VAD_NOISE_DB).toBe(-35)
    expect(PROVIDER_VAD_MIN_SILENCE_SECONDS).toBe(0.3)
    expect(PROVIDER_VAD_MAX_SILENCES).toBe(10_000)
    const calls: CallRecord[] = []
    const runner: MediaCommandRunner = async (bin, args, options) => {
      calls.push({ bin, args, timeoutMs: options.timeoutMs })
      return { stdout: '', stderr: '', code: 0, timedOut: false }
    }
    await detectAudioSilences({ filePath: 'in.opus', runner, noiseDb: -50, minSilenceSeconds: 1 })
    expect(calls[0].args).toContain('silencedetect=noise=-50dB:d=1')
    expect(calls[0].timeoutMs).toBe(MEDIA_SEGMENT_TIMEOUT_MS)
  })

  it('非零退出 / 超时 → 诚实 throw', async () => {
    const failRunner: MediaCommandRunner = async () => ({ stdout: '', stderr: 'bad', code: 1, timedOut: false })
    await expect(detectAudioSilences({ filePath: 'in.opus', runner: failRunner })).rejects.toThrow('bad')
    const timeoutRunner: MediaCommandRunner = async () => ({ stdout: '', stderr: '', code: null, timedOut: true })
    await expect(detectAudioSilences({ filePath: 'in.opus', runner: timeoutRunner })).rejects.toThrow('ffmpeg silence detection timed out after 300000ms')
  })
})

describe('inc-387: sliceAudioSegments(VAD 切点分段内核)', () => {
  it('参数逐项等价(-ss 输入侧 + -t 输出时长 + 配方同源)', async () => {
    const calls: CallRecord[] = []
    const runner: MediaCommandRunner = async (bin, args, options) => {
      calls.push({ bin, args, timeoutMs: options.timeoutMs })
      return okResult()
    }
    const dir = await mkdtemp(path.join(os.tmpdir(), 'piclaw-inc387-slice-'))
    try {
      await writeFile(path.join(dir, 'segment-000.mp3'), Buffer.from('a'))
      await writeFile(path.join(dir, 'segment-001.mp3'), Buffer.from('b'))
      await writeFile(path.join(dir, 'segment-002.mp3'), Buffer.from('c'))
      const out = await sliceAudioSegments({ inputPath: 'in.opus', outputDir: dir, cutPoints: [10.5, 20.25], totalSeconds: 30, format: 'mp3', runner })
      expect(calls).toHaveLength(3)
      expect(calls[0].args).toEqual([
        '-hide_banner', '-nostdin', '-loglevel', 'error', '-y', '-ss', '0', '-i', 'in.opus', '-vn', '-sn', '-dn',
        '-ar', '16000', '-ac', '1', '-c:a', 'libmp3lame', '-b:a', '64k', '-t', '10.5',
        path.join(dir, 'segment-000.mp3'),
      ])
      expect(calls[1].args).toContain('10.5')
      expect(calls[1].args).toContain('9.75')
      expect(calls[1].args).toContain(path.join(dir, 'segment-001.mp3'))
      expect(calls[2].args).toContain('20.25')
      expect(calls[2].args).toContain('9.75')
      expect(calls[2].args).toContain(path.join(dir, 'segment-002.mp3'))
      expect(out).toEqual([path.join(dir, 'segment-000.mp3'), path.join(dir, 'segment-001.mp3'), path.join(dir, 'segment-002.mp3')])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('wav 格式配方(pcm_s16le + .wav 扩展名)', async () => {
    const calls: CallRecord[] = []
    const runner: MediaCommandRunner = async (bin, args, options) => {
      calls.push({ bin, args, timeoutMs: options.timeoutMs })
      return okResult()
    }
    const dir = await mkdtemp(path.join(os.tmpdir(), 'piclaw-inc387-wav-'))
    try {
      await writeFile(path.join(dir, 'segment-000.wav'), Buffer.from('a'))
      await sliceAudioSegments({ inputPath: 'in.opus', outputDir: dir, cutPoints: [5], totalSeconds: 10, format: 'wav', runner })
      expect(calls[0].args).toContain('-c:a')
      expect(calls[0].args).toContain('pcm_s16le')
      expect(calls[0].args[calls[0].args.length - 1]).toBe(path.join(dir, 'segment-000.wav'))
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('非法切点(非单调/越界)/非正 totalSeconds → throw', async () => {
    const runner: MediaCommandRunner = async () => okResult()
    const dir = await mkdtemp(path.join(os.tmpdir(), 'piclaw-inc387-bad-'))
    try {
      await expect(sliceAudioSegments({ inputPath: 'i', outputDir: dir, cutPoints: [20, 10], totalSeconds: 30, format: 'mp3', runner })).rejects.toThrow('strictly increasing')
      await expect(sliceAudioSegments({ inputPath: 'i', outputDir: dir, cutPoints: [40], totalSeconds: 30, format: 'mp3', runner })).rejects.toThrow('strictly increasing')
      await expect(sliceAudioSegments({ inputPath: 'i', outputDir: dir, cutPoints: [], totalSeconds: 0, format: 'mp3', runner })).rejects.toThrow('totalSeconds must be positive')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('逐段失败 / 零段 → 诚实 throw', async () => {
    const failRunner: MediaCommandRunner = async () => ({ stdout: '', stderr: 'slice fail', code: 1, timedOut: false })
    const dir = await mkdtemp(path.join(os.tmpdir(), 'piclaw-inc387-fail-'))
    try {
      await expect(sliceAudioSegments({ inputPath: 'i', outputDir: dir, cutPoints: [10], totalSeconds: 20, format: 'mp3', runner: failRunner })).rejects.toThrow('slice fail')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
    const dir2 = await mkdtemp(path.join(os.tmpdir(), 'piclaw-inc387-empty-'))
    try {
      const okRunner: MediaCommandRunner = async () => okResult()
      await expect(sliceAudioSegments({ inputPath: 'i', outputDir: dir2, cutPoints: [10], totalSeconds: 20, format: 'mp3', runner: okRunner })).rejects.toThrow('segmentation produced no segments')
    } finally {
      await rm(dir2, { recursive: true, force: true })
    }
  })
})

describe('inc-389: extractVideoFrames(视频抽帧内核)', () => {
  it('参数逐项等价(fps = maxFrames/durationSec + -frames:v 帽 + pattern)', async () => {
    const calls: CallRecord[] = []
    const runner: MediaCommandRunner = async (bin, args, options) => {
      calls.push({ bin, args, timeoutMs: options.timeoutMs })
      return okResult()
    }
    const dir = await mkdtemp(path.join(os.tmpdir(), 'piclaw-inc389-frames-'))
    try {
      await writeFile(path.join(dir, 'frame-000.jpg'), Buffer.from('a'))
      await writeFile(path.join(dir, 'frame-001.jpg'), Buffer.from('b'))
      await writeFile(path.join(dir, 'notes.txt'), Buffer.from('junk'))
      const out = await extractVideoFrames({
        inputPath: 'in.mp4',
        outputDir: dir,
        maxFrames: 4,
        runner,
        probeImpl: async () => 8000,
      })
      expect(calls).toHaveLength(1)
      expect(calls[0].bin).toBe('ffmpeg')
      expect(calls[0].args).toEqual([
        '-hide_banner', '-nostdin', '-loglevel', 'error', '-y', '-i', 'in.mp4', '-vf', 'fps=0.5',
        '-frames:v', '4',
        path.join(dir, 'frame-%03d.jpg'),
      ])
      expect(calls[0].timeoutMs).toBe(MEDIA_SEGMENT_TIMEOUT_MS)
      expect(out).toEqual([path.join(dir, 'frame-000.jpg'), path.join(dir, 'frame-001.jpg')])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('探测失败 → 1fps 诚实缺位; 显式 fps 覆盖', async () => {
    const calls: CallRecord[] = []
    const runner: MediaCommandRunner = async (bin, args, options) => {
      calls.push({ bin, args, timeoutMs: options.timeoutMs })
      return okResult()
    }
    const dir = await mkdtemp(path.join(os.tmpdir(), 'piclaw-inc389-fps-'))
    try {
      await writeFile(path.join(dir, 'frame-000.jpg'), Buffer.from('a'))
      await extractVideoFrames({ inputPath: 'in.mp4', outputDir: dir, maxFrames: 4, runner, probeImpl: async () => undefined })
      expect(calls[0].args).toContain('fps=1')
      await extractVideoFrames({ inputPath: 'in.mp4', outputDir: dir, maxFrames: 4, fps: 2, runner })
      expect(calls[1].args).toContain('fps=2')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('maxFrames 非正 → throw', async () => {
    const runner: MediaCommandRunner = async () => okResult()
    await expect(extractVideoFrames({ inputPath: 'i', outputDir: 'd', maxFrames: 0, runner })).rejects.toThrow('maxFrames must be a positive integer')
  })

  it('非零退出 / 超时 → 诚实 throw', async () => {
    const failRunner: MediaCommandRunner = async () => ({ stdout: '', stderr: 'frame bad', code: 1, timedOut: false })
    await expect(extractVideoFrames({ inputPath: 'i', outputDir: 'd', maxFrames: 4, runner: failRunner })).rejects.toThrow('frame bad')
    const timeoutRunner: MediaCommandRunner = async () => ({ stdout: '', stderr: '', code: null, timedOut: true })
    await expect(extractVideoFrames({ inputPath: 'i', outputDir: 'd', maxFrames: 4, runner: timeoutRunner })).rejects.toThrow('ffmpeg frame extraction timed out after 300000ms')
  })

  it('零帧 → throw', async () => {
    const runner: MediaCommandRunner = async () => okResult()
    const dir = await mkdtemp(path.join(os.tmpdir(), 'piclaw-inc389-empty-'))
    try {
      await expect(extractVideoFrames({ inputPath: 'i', outputDir: dir, maxFrames: 4, runner })).rejects.toThrow('frame extraction produced no frames')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})

describe('inc-390: extractAudioTrack(视频音轨抽取内核)', () => {
  it('参数逐项等价(-vn -sn -dn + 16k 单声道 + mp3 64k + 产物校验)', async () => {
    const calls: CallRecord[] = []
    const runner: MediaCommandRunner = async (bin, args, options) => {
      calls.push({ bin, args, timeoutMs: options.timeoutMs })
      return okResult()
    }
    const dir = await mkdtemp(path.join(os.tmpdir(), 'piclaw-inc390-track-'))
    try {
      const outPath = path.join(dir, 'track.mp3')
      await writeFile(outPath, Buffer.from('mp3data'))
      const out = await extractAudioTrack({ inputPath: 'in.mp4', outputPath: outPath, runner })
      expect(calls).toHaveLength(1)
      expect(calls[0].bin).toBe('ffmpeg')
      expect(calls[0].args).toEqual([
        '-hide_banner', '-nostdin', '-loglevel', 'error', '-y', '-i', 'in.mp4',
        '-vn', '-sn', '-dn',
        '-ar', '16000', '-ac', '1',
        '-c:a', 'libmp3lame', '-b:a', '64k',
        outPath,
      ])
      expect(calls[0].timeoutMs).toBe(MEDIA_SEGMENT_TIMEOUT_MS)
      expect(out).toBe(outPath)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('wav 格式 → pcm_s16le 配方', async () => {
    const calls: CallRecord[] = []
    const runner: MediaCommandRunner = async (bin, args, options) => {
      calls.push({ bin, args, timeoutMs: options.timeoutMs })
      return okResult()
    }
    const dir = await mkdtemp(path.join(os.tmpdir(), 'piclaw-inc390-wav-'))
    try {
      const outPath = path.join(dir, 'track.wav')
      await writeFile(outPath, Buffer.from('wavedata'))
      await extractAudioTrack({ inputPath: 'in.mp4', outputPath: outPath, format: 'wav', runner })
      expect(calls[0].args).toContain('pcm_s16le')
      expect(calls[0].args).not.toContain('libmp3lame')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('非零退出 / 超时 → 诚实 throw', async () => {
    const failRunner: MediaCommandRunner = async () => ({ stdout: '', stderr: 'track bad', code: 1, timedOut: false })
    await expect(extractAudioTrack({ inputPath: 'i', outputPath: 'o', runner: failRunner })).rejects.toThrow('track bad')
    const timeoutRunner: MediaCommandRunner = async () => ({ stdout: '', stderr: '', code: null, timedOut: true })
    await expect(extractAudioTrack({ inputPath: 'i', outputPath: 'o', runner: timeoutRunner })).rejects.toThrow('ffmpeg audio extraction timed out after 300000ms')
  })

  it('产物缺失 / 0 字节 → throw(无音轨诚实缺位)', async () => {
    const runner: MediaCommandRunner = async () => okResult()
    const dir = await mkdtemp(path.join(os.tmpdir(), 'piclaw-inc390-miss-'))
    try {
      await expect(extractAudioTrack({ inputPath: 'i', outputPath: path.join(dir, 'missing.mp3'), runner })).rejects.toThrow('audio extraction produced no output')
      const emptyPath = path.join(dir, 'empty.mp3')
      await writeFile(emptyPath, Buffer.alloc(0))
      await expect(extractAudioTrack({ inputPath: 'i', outputPath: emptyPath, runner })).rejects.toThrow('audio extraction produced no output')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})

describe('inc-391: probeHasAudioStream(音频流存在性探测内核)', () => {
  it('有音轨 → true(非空 stdout)', async () => {
    const runner: MediaCommandRunner = async () => okResult('1,audio')
    expect(await probeHasAudioStream({ filePath: 'v.mp4', runner })).toBe(true)
  })

  it('无音轨 → false(空 stdout + 零退出)', async () => {
    const runner: MediaCommandRunner = async () => okResult('')
    expect(await probeHasAudioStream({ filePath: 'v.mp4', runner })).toBe(false)
  })

  it('非零退出 → undefined(探测失败诚实缺位)', async () => {
    const runner: MediaCommandRunner = async () => ({ stdout: '', stderr: 'Invalid data', code: 1, timedOut: false })
    expect(await probeHasAudioStream({ filePath: 'v.mp4', runner })).toBeUndefined()
  })

  it('超时 → undefined', async () => {
    const runner: MediaCommandRunner = async () => ({ stdout: '', stderr: '', code: null, timedOut: true })
    expect(await probeHasAudioStream({ filePath: 'v.mp4', runner })).toBeUndefined()
  })

  it('runner reject(ENOENT) → undefined(二进制缺位诚实缺位)', async () => {
    const runner: MediaCommandRunner = async () => {
      throw new Error('spawn ffprobe ENOENT')
    }
    expect(await probeHasAudioStream({ filePath: 'v.mp4', runner })).toBeUndefined()
  })

  it('参数逐项钉死: -select_streams a + csv=p=0 + ffprobe 超时缺省', async () => {
    const calls: CallRecord[] = []
    const runner: MediaCommandRunner = async (bin, args, options) => {
      calls.push({ bin, args, timeoutMs: options.timeoutMs })
      return okResult('1,audio')
    }
    await probeHasAudioStream({ filePath: 'v.mp4', runner })
    expect(calls[0].bin).toBe('ffprobe')
    expect(calls[0].args).toEqual([
      '-v', 'error', '-select_streams', 'a',
      '-show_entries', 'stream=index,codec_type',
      '-of', 'csv=p=0', 'v.mp4',
    ])
    expect(calls[0].timeoutMs).toBe(MEDIA_FFPROBE_TIMEOUT_MS)
  })
})
