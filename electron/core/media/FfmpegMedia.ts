/**
 * New World - electron/core/media/FfmpegMedia (inc-339/inc-340)
 * ═══════════════════════════════════════════════════════════════
 * ffmpeg 媒体内核 —— openclaw media-runtime(ffmpeg-exec + audio-transcode
 * + ffmpeg-limits)纪律的融合等价, 为飞书语音气泡(inc-339)/视频封面(inc-340)
 * 与后续媒体面供数。
 *
 * 【对标取证(归档 .tmp-build-logs/)】
 *  - inc339-openclaw-ffmpeg-limits.ts: MEDIA_FFPROBE_TIMEOUT_MS=10s /
 *    MEDIA_FFMPEG_TIMEOUT_MS=45s / MEDIA_FFMPEG_MAX_AUDIO_DURATION_SECS=20min /
 *    MEDIA_FFMPEG_MAX_BUFFER_BYTES=10MB。
 *  - inc339-openclaw-audio-transcode.ts: 转码参数逐项一致 ——
 *    -hide_banner -loglevel error -y -i <in> -vn -sn -dn [-t <secs>]
 *    -c:a libopus -b:a 64k -ar 48000 -ac 1 -f opus <out>;
 *    maxDurationSeconds 校验(非正有限数 throw)。
 *  - inc339-openclaw-ffmpeg-exec.ts: ffprobe 时长参数 -v error
 *    -show_entries format=duration -of csv=p=0; 超时/kill 纪律。
 *  - inc321-openclaw-feishu-media.ts: isOggOpusAudio 精确算法、时长探测纪律
 *    (NaN/≤0 → undefined; 探测失败 warn + 诚实缺位)与 prepareVideoCover 封面提取
 *    参数(-frames:v 1 -vf scale -c:v mjpeg -f image2 -fs)及 5s 超时/失败诚实缺位。
 *
 * 【设计偏离(如实声明)】openclaw 的 buffer IO 经临时工作区(withTempWorkspace);
 * 此处为路径版: 输入/输出即真实文件路径, 避免双份缓冲拷贝;
 * requireSystemBin 信任目录语义退化为 spawn ENOENT → 调用方诚实降级。
 */

import { spawn } from 'node:child_process'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { LogManager } from '../LogManager'

/** ffprobe 探测超时(openclaw MEDIA_FFPROBE_TIMEOUT_MS 等价) */
export const MEDIA_FFPROBE_TIMEOUT_MS = 10_000
/** ffmpeg 转码超时(openclaw MEDIA_FFMPEG_TIMEOUT_MS 等价) */
export const MEDIA_FFMPEG_TIMEOUT_MS = 45_000
/** 音频转码时长上限(openclaw MEDIA_FFMPEG_MAX_AUDIO_DURATION_SECS 等价: 20 分钟) */
export const MEDIA_FFMPEG_MAX_AUDIO_DURATION_SECS = 20 * 60
/** 输出捕获上限(openclaw MEDIA_FFMPEG_MAX_BUFFER_BYTES 等价: 10MB; 超限 kill) */
export const MEDIA_FFMPEG_MAX_BUFFER_BYTES = 10 * 1024 * 1024
/** Opus 默认采样率(openclaw DEFAULT_OPUS_SAMPLE_RATE_HZ 等价) */
export const OPUS_DEFAULT_SAMPLE_RATE_HZ = 48_000
/** Opus 默认码率(openclaw DEFAULT_OPUS_BITRATE 等价) */
export const OPUS_DEFAULT_BITRATE = '64k'
/** Opus 默认声道(openclaw DEFAULT_OPUS_CHANNELS 等价: 单声道) */
export const OPUS_DEFAULT_CHANNELS = 1
/** 视频封面提取超时(openclaw prepareVideoCover 5s 等价) */
export const MEDIA_VIDEO_COVER_TIMEOUT_MS = 5_000
/** 视频封面缩放滤镜(openclaw scale=1280:720:force_original_aspect_ratio=decrease 等价) */
export const VIDEO_COVER_SCALE_FILTER = 'scale=1280:720:force_original_aspect_ratio=decrease'

/** 子进程执行结果: stdout/stderr 已捕获; 超时以 timedOut 标记 */
export interface MediaCommandResult {
  stdout: string
  stderr: string
  code: number | null
  timedOut: boolean
}

/** DI 缝: 单测注入 fake runner; 生产缺省 defaultMediaCommandRunner */
export type MediaCommandRunner = (
  bin: string,
  args: string[],
  options: { timeoutMs: number },
) => Promise<MediaCommandResult>

/**
 * 缺省 runner: spawn + windowsHide + 超时 kill + 输出上限。
 * 二进制缺位(ENOENT) → reject, 由调用方决定诚实降级。
 */
export const defaultMediaCommandRunner: MediaCommandRunner = (bin, args, { timeoutMs }) => {
  return new Promise<MediaCommandResult>((resolve, reject) => {
    const child = spawn(bin, args, { windowsHide: true })
    let stdout = ''
    let stderr = ''
    let settled = false
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      child.kill('SIGKILL')
    }, timeoutMs)
    if (typeof timer.unref === 'function') timer.unref()
    child.stdout?.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8')
      if (stdout.length > MEDIA_FFMPEG_MAX_BUFFER_BYTES) child.kill('SIGKILL')
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8')
      if (stderr.length > MEDIA_FFMPEG_MAX_BUFFER_BYTES) child.kill('SIGKILL')
    })
    child.on('error', (error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      reject(error)
    })
    child.on('close', (code) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve({ stdout, stderr, code, timedOut })
    })
  })
}

/**
 * Ogg/Opus 容器嗅探(openclaw isOggOpusAudio 精确算法等价):
 * OggS 魔数 + 首页段计数非零 + 27+段数偏移处 OpusHead 标识。
 */
export function isOggOpusAudio(buffer: Buffer | undefined | null): boolean {
  if (!buffer || buffer.length < 27) return false
  const segmentCount = buffer[26]
  if (!segmentCount || buffer.toString('latin1', 0, 4) !== 'OggS') {
    return false
  }
  const packetOffset = 27 + segmentCount
  return (
    buffer.length >= packetOffset + 19 &&
    buffer.toString('latin1', packetOffset, packetOffset + 8) === 'OpusHead'
  )
}

/**
 * 媒体时长探测(毫秒; 路径版, 差异见头注释)。纪律与 openclaw 等价:
 * NaN/≤0 → undefined; 探测失败 → warn + undefined, 上传方诚实缺位。
 */
export async function probeMediaDurationMs(params: {
  filePath: string
  runner?: MediaCommandRunner
  timeoutMs?: number
}): Promise<number | undefined> {
  const runner = params.runner ?? defaultMediaCommandRunner
  const timeoutMs = params.timeoutMs ?? MEDIA_FFPROBE_TIMEOUT_MS
  try {
    const result = await runner(
      'ffprobe',
      [
        '-v',
        'error',
        '-show_entries',
        'format=duration',
        '-of',
        'csv=p=0',
        params.filePath,
      ],
      { timeoutMs },
    )
    if (result.timedOut) throw new Error(`ffprobe timed out after ${timeoutMs}ms`)
    if (result.code !== 0) {
      throw new Error(result.stderr.slice(0, 300) || `ffprobe exited ${result.code ?? 'unknown'}`)
    }
    const seconds = Number.parseFloat(result.stdout.trim())
    if (!Number.isFinite(seconds) || seconds <= 0) return undefined
    return Math.max(1, Math.round(seconds * 1000))
  } catch (error) {
    LogManager.getInstance().warn('[FfmpegMedia] media duration probe failed; upload will omit duration:', error)
    return undefined
  }
}

/**
 * [inc-391] 音频流存在性探测(hasAudio 前置探测守卫面, Nomi 纪律对齐):
 * ffprobe -v error -select_streams a -show_entries stream=index,codec_type -of csv=p=0 <file>
 * 官方语义(ffprobe.texi L104-112 活体: -select_streams 仅选取指定流,
 * 官方例 ffprobe -show_streams -select_streams a INPUT); csv=p=0 与 probeMediaDurationMs 同源。
 * 判据(inc391 活体验证): 非空 stdout → true(有音轨);
 * 空 stdout 且零退出 → false(无音轨 —— 不是错误,
 * Nomi hasAudio:false → 跳过转写非错误纪律融合);
 * 超时/非零/其他异常 → warn + undefined(探测失败诚实缺位,
 * 调用方照旧走抽取 —— 探测失败不等于无音轨, 永不编造)。
 */
export async function probeHasAudioStream(params: {
  filePath: string
  runner?: MediaCommandRunner
  timeoutMs?: number
}): Promise<boolean | undefined> {
  const runner = params.runner ?? defaultMediaCommandRunner
  const timeoutMs = params.timeoutMs ?? MEDIA_FFPROBE_TIMEOUT_MS
  try {
    const result = await runner(
      'ffprobe',
      [
        '-v',
        'error',
        '-select_streams',
        'a',
        '-show_entries',
        'stream=index,codec_type',
        '-of',
        'csv=p=0',
        params.filePath,
      ],
      { timeoutMs },
    )
    if (result.timedOut) throw new Error('ffprobe timed out after ' + timeoutMs + 'ms')
    if (result.code !== 0) {
      throw new Error(result.stderr.slice(0, 300) || 'ffprobe exited ' + (result.code ?? 'unknown'))
    }
    return result.stdout.trim().length > 0
  } catch (error) {
    LogManager.getInstance().warn('[FfmpegMedia] audio stream probe failed; extraction will proceed without guard:', error)
    return undefined
  }
}

let defaultOutputSeq = 0

function removeFileQuietly(filePath: string): void {
  try {
    fs.unlinkSync(filePath)
  } catch {
    // 尽力清理: 失败仅系统临时目录残留
  }
}

/**
 * 音频 → Opus 转码(openclaw transcodeAudioBufferToOpus 参数逐项等价; 路径版)。
 * 输出缺省 os.tmpdir() 唯一命名; 失败(code≠0/超时/ENOENT) → throw, 由调用方
 * 诚实降级; 缺省生成的输出文件失败时尽力清理。
 */
export async function transcodeAudioToOpus(params: {
  inputPath: string
  outputPath?: string
  runner?: MediaCommandRunner
  timeoutMs?: number
  sampleRateHz?: number
  bitrate?: string
  channels?: number
  maxDurationSeconds?: number
}): Promise<string> {
  const maxDurationSeconds = params.maxDurationSeconds
  if (
    maxDurationSeconds !== undefined &&
    (!Number.isFinite(maxDurationSeconds) || maxDurationSeconds <= 0)
  ) {
    throw new Error('maxDurationSeconds must be a positive finite number')
  }
  const runner = params.runner ?? defaultMediaCommandRunner
  const timeoutMs = params.timeoutMs ?? MEDIA_FFMPEG_TIMEOUT_MS
  const ownsOutput = params.outputPath === undefined
  const outputPath =
    params.outputPath ??
    path.join(
      os.tmpdir(),
      `nw-voice-${Date.now()}-${process.pid}-${(defaultOutputSeq += 1)}.ogg`,
    )
  const args = [
    '-hide_banner',
    '-loglevel',
    'error',
    '-y',
    '-i',
    params.inputPath,
    '-vn',
    '-sn',
    '-dn',
    ...(maxDurationSeconds === undefined ? [] : ['-t', String(maxDurationSeconds)]),
    '-c:a',
    'libopus',
    '-b:a',
    params.bitrate ?? OPUS_DEFAULT_BITRATE,
    '-ar',
    String(params.sampleRateHz ?? OPUS_DEFAULT_SAMPLE_RATE_HZ),
    '-ac',
    String(params.channels ?? OPUS_DEFAULT_CHANNELS),
    '-f',
    'opus',
    outputPath,
  ]
  try {
    const result = await runner('ffmpeg', args, { timeoutMs })
    if (result.timedOut) throw new Error(`ffmpeg transcode timed out after ${timeoutMs}ms`)
    if (result.code !== 0) {
      throw new Error(result.stderr.slice(0, 300) || `ffmpeg exited ${result.code ?? 'unknown'}`)
    }
    return outputPath
  } catch (error) {
    if (ownsOutput) removeFileQuietly(outputPath)
    throw error
  }
}

/**
 * 视频封面提取(openclaw prepareVideoCover ffmpeg 参数逐项等价; 路径版)。
 * -y -i <in> -frames:v 1 -vf <scale> -c:v mjpeg -f image2 -fs <maxBytes+1> <out>;
 * 失败(code≠0/超时/ENOENT) → throw, 由调用方诚实降级;
 * 缺省生成的输出文件失败时尽力清理。
 */
export async function extractVideoCoverFrame(params: {
  inputPath: string
  outputPath?: string
  runner?: MediaCommandRunner
  timeoutMs?: number
  maxBytes: number
}): Promise<string> {
  const runner = params.runner ?? defaultMediaCommandRunner
  const timeoutMs = params.timeoutMs ?? MEDIA_VIDEO_COVER_TIMEOUT_MS
  const ownsOutput = params.outputPath === undefined
  const outputPath =
    params.outputPath ??
    path.join(
      os.tmpdir(),
      `nw-cover-${Date.now()}-${process.pid}-${(defaultOutputSeq += 1)}.jpg`,
    )
  const args = [
    '-y',
    '-i',
    params.inputPath,
    '-frames:v',
    '1',
    '-vf',
    VIDEO_COVER_SCALE_FILTER,
    '-c:v',
    'mjpeg',
    '-f',
    'image2',
    '-fs',
    String(params.maxBytes + 1),
    outputPath,
  ]
  try {
    const result = await runner('ffmpeg', args, { timeoutMs })
    if (result.timedOut) throw new Error(`ffmpeg cover extraction timed out after ${timeoutMs}ms`)
    if (result.code !== 0) {
      throw new Error(result.stderr.slice(0, 300) || `ffmpeg exited ${result.code ?? 'unknown'}`)
    }
    return outputPath
  } catch (error) {
    if (ownsOutput) removeFileQuietly(outputPath)
    throw error
  }
}

/**
 * [inc-383] provider 转写面预归一格式(wav 转码兼容面):
 * - wav: 16-bit PCM WAV(whisper.cpp 官方 README 配方, 与 inc-345 CLI 面
 *   buildNormalizeArgs 同参数; whisper.cpp server 默认仅收 WAV, riffado#383
 *   Ollama 仅识别 WAV/MP3 字节 —— 16-bit WAV 为自建端点全集兼容格式);
 * - mp3: libmp3lame 最小通用容器(riffado 证据: MP3 过 Ollama 嗅探;
 *   体积约为 wav 的 1/4, 不破坏接受 Ogg 端点的压缩路径)。
 * 两者均归一为 16kHz 单声道(whisper 甜点区; 转码不改变时长语义)。
 */
export type ProviderNormalizeFormat = 'wav' | 'mp3'

/** [inc-383] 归一采样率(whisper.cpp 官方配方 16kHz) */
export const PROVIDER_NORMALIZE_SAMPLE_RATE_HZ = 16_000
/** [inc-383] 归一声道(单声道) */
export const PROVIDER_NORMALIZE_CHANNELS = 1
/** [inc-383] MP3 归一码率(语音充分; openclaw OPUS_DEFAULT_BITRATE 同量级) */
export const PROVIDER_NORMALIZE_MP3_BITRATE = '64k'

/**
 * [inc-383] provider 面音频预归一(路径版; inc-339 内核 runner/超时纪律)。
 * -hide_banner -loglevel error -y -i <in> -vn -sn -dn -ar 16000 -ac 1
 * [-c:a pcm_s16le -f wav | -c:a libmp3lame -b:a 64k -f mp3] <out>
 * 输出路径必给(调用方管理暂存与清理 —— 与 transcodeAudioToOpus 可选输出不同);
 * 失败(ENOENT/超时/非零退出) → throw, 由调用方诚实降级(不静默回退原样)。
 */
export async function normalizeAudioForProvider(params: {
  inputPath: string
  outputPath: string
  format: ProviderNormalizeFormat
  runner?: MediaCommandRunner
  timeoutMs?: number
}): Promise<string> {
  const runner = params.runner ?? defaultMediaCommandRunner
  const timeoutMs = params.timeoutMs ?? MEDIA_FFMPEG_TIMEOUT_MS
  const isWav = params.format === 'wav'
  const args = [
    '-hide_banner',
    '-loglevel',
    'error',
    '-y',
    '-i',
    params.inputPath,
    '-vn',
    '-sn',
    '-dn',
    '-ar',
    String(PROVIDER_NORMALIZE_SAMPLE_RATE_HZ),
    '-ac',
    String(PROVIDER_NORMALIZE_CHANNELS),
    ...(isWav ? ['-c:a', 'pcm_s16le', '-f', 'wav'] : ['-c:a', 'libmp3lame', '-b:a', PROVIDER_NORMALIZE_MP3_BITRATE, '-f', 'mp3']),
    params.outputPath,
  ]
  const result = await runner('ffmpeg', args, { timeoutMs })
  if (result.timedOut) {
    throw new Error('ffmpeg normalize timed out after ' + timeoutMs + 'ms')
  }
  if (result.code !== 0) {
    throw new Error(result.stderr.slice(0, 300) || 'ffmpeg exited ' + (result.code ?? 'unknown'))
  }
  return params.outputPath
}

/** [inc-386] 分块分段超时(长音频重编码分段; gbrain transcribeLargeFile 生产先例同量级) */
export const MEDIA_SEGMENT_TIMEOUT_MS = 300_000
/** [inc-386] 分块段数上限(防御性: 期望段数超限 → ffmpeg 前拒绝; gbrain 无上限, 本方加帽如实声明) */
export const PROVIDER_SEGMENT_MAX_CHUNKS = 30
/** [inc-386] 段大小安全系数(gbrain 20MB 目标 / 25MB 上限 = 0.8 等价) */
export const PROVIDER_SEGMENT_SIZE_SAFETY = 0.8

/**
 * [inc-386] provider 面长音频分块分段(路径版; gbrain transcribeLargeFile 生产先例融合):
 * 重编码配方与 normalizeAudioForProvider 同源(16kHz 单声道), 经 ffmpeg segment muxer 切分 ——
 * -hide_banner -loglevel error -y -i <in> -vn -sn -dn -ar 16000 -ac 1
 * [-c:a pcm_s16le | -c:a libmp3lame -b:a 64k] -f segment -segment_time <N> <dir>/segment-%03d.<ext>
 * v1 一律重编码(gbrain -c copy 无损分段挂账 inc-387): 规避 copy 模式容器推断与端点兼容问题。
 * 返回按名排序的段文件路径; 空结果/超时/非零退出 → throw(调用方诚实降级)。
 * ffmpeg segment muxer 纪律(官方文档 inc385-ffmpeg-formats.html): splitting 非帧精确,
 * 每段自关键帧起; 容器格式按文件名扩展名推断(故 pattern 必须带扩展名)。
 */
export async function segmentAudioForProvider(params: {
  inputPath: string
  outputDir: string
  segmentSeconds: number
  format: ProviderNormalizeFormat
  runner?: MediaCommandRunner
  timeoutMs?: number
}): Promise<string[]> {
  if (!(params.segmentSeconds > 0)) throw new Error('segmentSeconds must be positive')
  const runner = params.runner ?? defaultMediaCommandRunner
  const timeoutMs = params.timeoutMs ?? MEDIA_SEGMENT_TIMEOUT_MS
  const isWav = params.format === 'wav'
  const ext = isWav ? 'wav' : 'mp3'
  const args = [
    '-hide_banner',
    '-loglevel',
    'error',
    '-y',
    '-i',
    params.inputPath,
    '-vn',
    '-sn',
    '-dn',
    '-ar',
    String(PROVIDER_NORMALIZE_SAMPLE_RATE_HZ),
    '-ac',
    String(PROVIDER_NORMALIZE_CHANNELS),
    ...(isWav ? ['-c:a', 'pcm_s16le'] : ['-c:a', 'libmp3lame', '-b:a', PROVIDER_NORMALIZE_MP3_BITRATE]),
    '-f',
    'segment',
    '-segment_time',
    String(params.segmentSeconds),
    path.join(params.outputDir, 'segment-%03d.' + ext),
  ]
  const result = await runner('ffmpeg', args, { timeoutMs })
  if (result.timedOut) {
    throw new Error('ffmpeg segmentation timed out after ' + timeoutMs + 'ms')
  }
  if (result.code !== 0) {
    throw new Error(result.stderr.slice(0, 300) || 'ffmpeg exited ' + (result.code ?? 'unknown'))
  }
  const entries = await fs.promises.readdir(params.outputDir)
  const segments = entries
    .filter((name) => /^segment-[0-9]{3}[.]/.test(name))
    .sort()
    .map((name) => path.join(params.outputDir, name))
  if (segments.length === 0) throw new Error('segmentation produced no segments')
  return segments
}

/** [inc-387] VAD 静音检测噪声容差(dB): 语音消息通道常带背景噪声, -60 太保守漏检(leon 生产先例),
 *  -20 以上有切语风险 —— -35 为语音折中, 如实声明) */
export const PROVIDER_VAD_NOISE_DB = -35
/** [inc-387] VAD 最小静音时长(秒): 避免短停顿误切; leon 0.25 同量级 */
export const PROVIDER_VAD_MIN_SILENCE_SECONDS = 0.3
/** [inc-387] VAD 静音跨度防御帽(leon MAX_SPANS 10_000 等价) */
export const PROVIDER_VAD_MAX_SILENCES = 10_000

/** [inc-387] 静音跨度(秒) */
export interface AudioSilenceSpan {
  start: number
  end: number
}

/**
 * [inc-387] silencedetect stderr 解析纯函数(双纪律融合):
 * - 宽松子串取值(leon 生产先例: indexOf(key + ': ')) —— 兼容行前缀变体;
 * - silence_end 带 silence_duration 可反推 start(lossless-cut 生产先例, 对缺失 silence_start 行健壮);
 * - NaN 守卫 / end <= start 丢弃 / 跨度数帽截断。
 * 行形态(ffmpeg 官方文档 inc387-silencedetect-doc.txt):
 * [silencedetect @ 0x...] silence_start: 1.234
 * [silencedetect @ 0x...] silence_end: 5.678 | silence_duration: 4.444
 */
export function parseSilencedetectOutput(stderr: string): AudioSilenceSpan[] {
  const spans: AudioSilenceSpan[] = []
  if (typeof stderr !== 'string' || stderr.length === 0) return spans
  const lines = stderr.split(String.fromCharCode(10))
  let pendingStart: number | undefined
  for (const raw of lines) {
    const startIdx = raw.indexOf('silence_start: ')
    if (startIdx >= 0) {
      const value = Number.parseFloat(raw.slice(startIdx + 'silence_start: '.length))
      if (!Number.isNaN(value)) pendingStart = value
      continue
    }
    const endIdx = raw.indexOf('silence_end: ')
    if (endIdx >= 0) {
      const end = Number.parseFloat(raw.slice(endIdx + 'silence_end: '.length))
      if (Number.isNaN(end)) continue
      const durIdx = raw.indexOf('silence_duration: ')
      let start = pendingStart
      if (start === undefined && durIdx >= 0) {
        const duration = Number.parseFloat(raw.slice(durIdx + 'silence_duration: '.length))
        if (!Number.isNaN(duration)) start = end - duration
      }
      pendingStart = undefined
      if (start !== undefined && end > start && spans.length < PROVIDER_VAD_MAX_SILENCES) {
        spans.push({ start, end })
      }
    }
  }
  return spans
}

/**
 * [inc-387] VAD 静音检测(全解码路径):
 * -hide_banner -nostdin -loglevel info -i <in> -vn -af silencedetect=noise=<db>dB:d=<sec> -f null -
 * (-nostdin 为 lossless-cut 先例纪律: 防 stdin 继承挂住 ffmpeg)。
 * 非零退出/超时 → throw(调用方诚实降级); 无静音 → 空数组(诚实缺位)。
 */
export async function detectAudioSilences(params: {
  filePath: string
  runner?: MediaCommandRunner
  timeoutMs?: number
  noiseDb?: number
  minSilenceSeconds?: number
}): Promise<AudioSilenceSpan[]> {
  const runner = params.runner ?? defaultMediaCommandRunner
  const timeoutMs = params.timeoutMs ?? MEDIA_SEGMENT_TIMEOUT_MS
  const noiseDb = typeof params.noiseDb === 'number' && Number.isFinite(params.noiseDb) ? params.noiseDb : PROVIDER_VAD_NOISE_DB
  const minSilenceSeconds = typeof params.minSilenceSeconds === 'number' && Number.isFinite(params.minSilenceSeconds) && params.minSilenceSeconds > 0 ? params.minSilenceSeconds : PROVIDER_VAD_MIN_SILENCE_SECONDS
  const args = [
    '-hide_banner',
    '-nostdin',
    '-loglevel',
    'info',
    '-i',
    params.filePath,
    '-vn',
    '-af',
    'silencedetect=noise=' + noiseDb + 'dB:d=' + minSilenceSeconds,
    '-f',
    'null',
    '-',
  ]
  const result = await runner('ffmpeg', args, { timeoutMs })
  if (result.timedOut) {
    throw new Error('ffmpeg silence detection timed out after ' + timeoutMs + 'ms')
  }
  if (result.code !== 0) {
    throw new Error(result.stderr.slice(0, 300) || 'ffmpeg exited ' + (result.code ?? 'unknown'))
  }
  return parseSilencedetectOutput(result.stderr)
}

/**
 * [inc-387] VAD 切点分段(帧精确路径版): bounds = [0, ...cutPoints, totalSeconds],
 * 逐段 -ss <a> -nostdin -i <in> -vn -sn -dn -ar 16000 -ac 1 [-c:a ...] -t <dur> segment-NNN.ext
 * (-ss 输入侧 + -t 输出时长 = 无歧义; 重编码配方与 normalizeAudioForProvider 同源)。
 * 切点校验: 严格递增且在 (0, totalSeconds) 内; 违规 → throw。
 * 逐段失败(超时/非零) → throw(诚实; 调用方不 fallback —— 段文件已写)。
 * 返回按名排序的段文件路径; 空 → throw。
 */
export async function sliceAudioSegments(params: {
  inputPath: string
  outputDir: string
  cutPoints: number[]
  totalSeconds: number
  format: ProviderNormalizeFormat
  runner?: MediaCommandRunner
  timeoutMs?: number
}): Promise<string[]> {
  const runner = params.runner ?? defaultMediaCommandRunner
  const timeoutMs = params.timeoutMs ?? MEDIA_SEGMENT_TIMEOUT_MS
  if (!(params.totalSeconds > 0)) throw new Error('sliceAudioSegments totalSeconds must be positive')
  if (!Array.isArray(params.cutPoints)) throw new Error('sliceAudioSegments cutPoints must be an array')
  const bounds = [0].concat(params.cutPoints, [params.totalSeconds])
  for (let i = 1; i < bounds.length - 1; i += 1) {
    const b = bounds[i]
    if (!(b > bounds[i - 1]) || b >= params.totalSeconds) {
      throw new Error('sliceAudioSegments cut points must be strictly increasing within (0, totalSeconds)')
    }
  }
  const isWav = params.format === 'wav'
  const ext = isWav ? 'wav' : 'mp3'
  for (let i = 0; i + 1 < bounds.length; i += 1) {
    const start = bounds[i]
    const duration = bounds[i + 1] - bounds[i]
    if (!(duration > 0)) throw new Error('sliceAudioSegments segment duration must be positive')
    const outputPath = path.join(params.outputDir, 'segment-' + String(i).padStart(3, '0') + '.' + ext)
    const args = [
      '-hide_banner',
      '-nostdin',
      '-loglevel',
      'error',
      '-y',
      '-ss',
      String(start),
      '-i',
      params.inputPath,
      '-vn',
      '-sn',
      '-dn',
      '-ar',
      String(PROVIDER_NORMALIZE_SAMPLE_RATE_HZ),
      '-ac',
      String(PROVIDER_NORMALIZE_CHANNELS),
      ...(isWav ? ['-c:a', 'pcm_s16le'] : ['-c:a', 'libmp3lame', '-b:a', PROVIDER_NORMALIZE_MP3_BITRATE]),
      '-t',
      String(duration),
      outputPath,
    ]
    const result = await runner('ffmpeg', args, { timeoutMs })
    if (result.timedOut) {
      throw new Error('ffmpeg segment slice timed out after ' + timeoutMs + 'ms')
    }
    if (result.code !== 0) {
      throw new Error(result.stderr.slice(0, 300) || 'ffmpeg exited ' + (result.code ?? 'unknown'))
    }
  }
  const entries = await fs.promises.readdir(params.outputDir)
  const segments = entries
    .filter((name) => /^segment-[0-9]{3}[.]/.test(name))
    .sort()
    .map((name) => path.join(params.outputDir, name))
  if (segments.length === 0) throw new Error('segmentation produced no segments')
  return segments
}

/**
 * [inc-389] 视频抽帧(均匀采样理解面): fps 滤镜官方语法(filters.texi L14855 活体:
 * fps 参数接受表达式, 缺省 25)+ -frames:v 帧数帽(生态 236544 命中, inc389-search-frames-v.txt):
 * 探测时长 → fps = maxFrames / durationSec(探测失败 → 1fps 诚实缺位);
 * -hide_banner -nostdin -loglevel error -y -i <in> -vf fps=<fps> -frames:v <N> <out>/frame-%03d.jpg;
 * 超时缺省 MEDIA_SEGMENT_TIMEOUT_MS(fps 全解码同量级); 非零/超时 → throw(调用方诚实跳过);
 * readdir 前缀过滤 + sort; 空 → throw。fps 4 位小数舍入(确定性)。
 */
export async function extractVideoFrames(params: {
  inputPath: string
  outputDir: string
  maxFrames: number
  /** [inc-389] 显式帧率覆盖(单测); 缺省探测时长计算 maxFrames/durationSec */
  fps?: number
  runner?: MediaCommandRunner
  timeoutMs?: number
  probeImpl?: (filePath: string) => Promise<number | undefined>
}): Promise<string[]> {
  const runner = params.runner ?? defaultMediaCommandRunner
  const timeoutMs = params.timeoutMs ?? MEDIA_SEGMENT_TIMEOUT_MS
  if (!Number.isInteger(params.maxFrames) || params.maxFrames <= 0) {
    throw new Error('extractVideoFrames maxFrames must be a positive integer')
  }
  let fps = 0
  if (typeof params.fps === 'number' && Number.isFinite(params.fps) && params.fps > 0) {
    fps = params.fps
  } else {
    const probe = params.probeImpl ?? ((filePath: string) => probeMediaDurationMs({ filePath, runner }))
    const probedMs = await probe(params.inputPath)
    const durationSec = typeof probedMs === 'number' && Number.isFinite(probedMs) ? probedMs / 1000 : 0
    fps = durationSec > 0 ? params.maxFrames / durationSec : 1
  }
  fps = Math.round(fps * 10000) / 10000
  if (!(fps > 0)) fps = 0.0001
  const args = [
    '-hide_banner',
    '-nostdin',
    '-loglevel',
    'error',
    '-y',
    '-i',
    params.inputPath,
    '-vf',
    'fps=' + String(fps),
    '-frames:v',
    String(params.maxFrames),
    path.join(params.outputDir, 'frame-%03d.jpg'),
  ]
  const result = await runner('ffmpeg', args, { timeoutMs })
  if (result.timedOut) {
    throw new Error('ffmpeg frame extraction timed out after ' + timeoutMs + 'ms')
  }
  if (result.code !== 0) {
    throw new Error(result.stderr.slice(0, 300) || 'ffmpeg exited ' + (result.code ?? 'unknown'))
  }
  const entries = await fs.promises.readdir(params.outputDir)
  const frames = entries
    .filter((name) => /^frame-[0-9]{3}[.]/.test(name))
    .sort()
    .map((name) => path.join(params.outputDir, name))
  if (frames.length === 0) throw new Error('frame extraction produced no frames')
  return frames
}

/**
 * [inc-390] 视频音轨抽取(音轨转写面): -vn 纯音频抽取(官方语义 ffmpeg.texi L570-574 活体:
 * -vn/-sn/-dn 分别跳过视频/字幕/数据流纳入, 无论手动映射还是自动选取), 配方与
 * normalizeAudioForProvider 同源(16kHz 单声道; openai/whisper audio.py 16k 单声道硬定约同源):
 * -hide_banner -nostdin -loglevel error -y -i <in> -vn -sn -dn -ar 16000 -ac 1
 * [-c:a libmp3lame -b:a 64k | -c:a pcm_s16le] <out>
 * 超时缺省 MEDIA_SEGMENT_TIMEOUT_MS(纯音频解码与分段/抽帧同量级); 非零/超时 → throw(调用方诚实跳过);
 * 产物校验(非常规文件或 0 字节 → throw, Nomi extractAudioTrack 产物校验融合 —— 无音轨/静默失败
 * 诚实缺位, 永不编造)。
 */
export async function extractAudioTrack(params: {
  inputPath: string
  outputPath: string
  /** [inc-390] 输出编码(缺省 mp3: provider 面缺省; wav 对齐 CLI wavRequired 面) */
  format?: ProviderNormalizeFormat
  runner?: MediaCommandRunner
  timeoutMs?: number
}): Promise<string> {
  const runner = params.runner ?? defaultMediaCommandRunner
  const timeoutMs = params.timeoutMs ?? MEDIA_SEGMENT_TIMEOUT_MS
  const isWav = params.format === 'wav'
  const args = [
    '-hide_banner',
    '-nostdin',
    '-loglevel',
    'error',
    '-y',
    '-i',
    params.inputPath,
    '-vn',
    '-sn',
    '-dn',
    '-ar',
    String(PROVIDER_NORMALIZE_SAMPLE_RATE_HZ),
    '-ac',
    String(PROVIDER_NORMALIZE_CHANNELS),
    ...(isWav
      ? ['-c:a', 'pcm_s16le']
      : ['-c:a', 'libmp3lame', '-b:a', PROVIDER_NORMALIZE_MP3_BITRATE]),
    params.outputPath,
  ]
  const result = await runner('ffmpeg', args, { timeoutMs })
  if (result.timedOut) {
    throw new Error('ffmpeg audio extraction timed out after ' + timeoutMs + 'ms')
  }
  if (result.code !== 0) {
    throw new Error(result.stderr.slice(0, 300) || 'ffmpeg exited ' + (result.code ?? 'unknown'))
  }
  let hasOutput = false
  try {
    const info = await fs.promises.stat(params.outputPath)
    hasOutput = info.isFile() && info.size > 0
  } catch {
    hasOutput = false
  }
  if (!hasOutput) {
    throw new Error('audio extraction produced no output')
  }
  return params.outputPath
}
