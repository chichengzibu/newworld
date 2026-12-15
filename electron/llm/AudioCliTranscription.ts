/**
 * New World - 本地 CLI 转写执行器(inc-344 入站语音理解面 / inc-345 预归一+时长上限)
 * ═══════════════════════════════════════════════════════════════
 * openclaw 语音 CLI 纪律融合: 用户显式配置的 whisper 族本地 CLI 作为
 * provider 转写的回退执行器。执行纪律:
 *   1. 暂存 —— 入站音频字节以 OutputBase + 原扩展名写入一次性暂存目录
 *      (mkdtemp piclaw-audio-cli-*), 运行拥有的文件, 处理后尽力移除;
 *   2. 占位符 —— 参数模板支持 {{AudioPath}} / {{OutputDir}} / {{OutputBase}}
 *      字面替换(未知 token 原样保留, 不猜测);
 *   3. 结果 —— 优先读 OutputBase.txt 输出文件(utf8 trim), 回退 stdout trim;
 *   4. 诚实 —— 超时无输出/spawn 失败/非零退出/空结果均返回 ok:false + 错误描述,
 *      永不抛异常, 不伪造转写内容;
 *   5. 清理 —— 暂存目录尽力 rm(recursive force), 移除失败经 onWarning 点名不替换结果。
 *
 * [inc-345] 两项兼容面(均显式门控/接线传入, 缺省保持 inc-344 行为):
 *   - wavRequired: whisper.cpp 仅接受 16-bit WAV(官方 README 实证), 开启后暂存音频
 *     先经 ffmpeg 归一为 16kHz/单声道/16-bit PCM WAV(官方配方 -ar 16000 -ac 1
 *     -c:a pcm_s16le), CLI 收到归一产物; ffmpeg 缺位/失败诚实点名不静默回退。
 *   - maxDurationSeconds: 转写时长上限(20min, openclaw MEDIA_FFMPEG_MAX_AUDIO_DURATION_SECS
 *     等价), ffprobe 探测先于归一 —— 超限诚实拒绝不截断(转写面不静默截断用户内容);
 *     探测失败/未知继续(诚实缺位不阻塞)。
 * [inc-346] 检测面增强: 命令 ~ 展开(openclaw 纪律); spawn ENOENT → doctor 级复核
 *   (确实缺位 → 点名精确配置路径 + 检测候选报告; 复核在位 → 保留 spawnError 形态)。
 *
 * 与 AudioTranscription.ts(inc-343 provider 转写内核)同构: 共用文件名消毒与
 * 字节守卫; 结果类型 AudioCliResult 独立于 LlmResponse(provider 联合类型不适配 CLI)。
 * ffmpeg/ffprobe 纪律与 FfmpegMedia.ts(inc-339)参数级交叉等价; spawn 一律复用本模块
 * CliSpawnImpl 缝。[inc-394] 例外如实声明: VAD 纯函数(parseSilencedetectOutput 与
 * PROVIDER_VAD_* 常量)直接 import 自 FfmpegMedia; 该模块本经 AudioTranscription
 * 传递依赖已在模块图内, 复用已测解析免双份维护; 检测/切片 spawn 仍走 CliSpawnImpl。
 */
import { spawn } from 'node:child_process'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import {
  sanitizeTranscriptionFileName,
  isUint8ArrayBytes,
  buildChunkedContextPrompt,
  buildSilenceAlignedCutPoints,
} from './AudioTranscription'
import {
  parseSilencedetectOutput,
  PROVIDER_VAD_NOISE_DB,
  PROVIDER_VAD_MIN_SILENCE_SECONDS,
} from '../core/media/FfmpegMedia'
import type { AudioCliEntry } from './audioCliSettings'
import { expandTildePath, findCliOnPath, detectAudioCliCandidates } from './AudioCliDetection'

/** CLI 转写默认超时(毫秒) */
export const AUDIO_CLI_TIMEOUT_MS = 60_000
/** [inc-345] 转写时长上限(秒)—— openclaw MEDIA_FFMPEG_MAX_AUDIO_DURATION_SECS 等价(20 分钟) */
export const AUDIO_TRANSCRIPTION_MAX_DURATION_SECONDS = 20 * 60

/** 错误输出(stderr)截断上限 */
const ERROR_OUTPUT_MAX_CHARS = 300
/** stdout 累积上限(防巨型输出打爆内存) */
const STDOUT_MAX_CHARS = 1_000_000
/** 暂存目录前缀 */
const SCRATCH_PREFIX = 'piclaw-audio-cli-'
/** 暂存音频与输出文件的基名 */
const OUTPUT_BASE = 'audio-0'
/** [inc-393] CLI 分块段数帽(PROVIDER_SEGMENT_MAX_CHUNKS 对等; 防御性; 本地常量免 FfmpegMedia 导入) */
const CLI_CHUNK_MAX_SEGMENTS = 30
/** [inc-345] ffprobe 时长探测超时(FfmpegMedia MEDIA_FFPROBE_TIMEOUT_MS 等价) */
const AUDIO_PROBE_TIMEOUT_MS = 10_000
/** [inc-345] ffmpeg 归一转码超时(FfmpegMedia MEDIA_FFMPEG_TIMEOUT_MS 等价) */
const AUDIO_NORMALIZE_TIMEOUT_MS = 45_000
/** [inc-345] whisper.cpp 16-bit WAV 归一参数(官方 README 配方) */
const WAV_SAMPLE_RATE_HZ = 16_000
const WAV_CHANNELS = 1
const WAV_CODEC = 'pcm_s16le'
const WAV_FORMAT = 'wav'

/** CLI 转写结果(独立于 LlmResponse —— provider 联合类型不适配本地 CLI 面) */
export interface AudioCliResult {
  ok: boolean
  content: string
  durationMs: number
  error?: string
  /** [inc-393] 部分结果披露(分块中途失败已得文本, inc-388 纪律对等; 仅非空时存在) */
  partialContent?: string
  /** [inc-397] 段间时间戳连续合并字幕(SRT/VTT 单调时间轴; 仅段级 CLI 产出结构化字幕输出时存在; 失败面不携带, 如实声明) */
  subtitles?: string
}

/** 暂存布局: 一次性目录内的音频路径与输出基名 */
export interface AudioCliStaging {
  outputDir: string
  outputBase: string
  audioPath: string
  /** [inc-393] 段间上下文条件化: 前段已得文本尾部({{ContextPrompt}} 占位); 缺省 → 占位符成对丢弃(inc-350 纪律) */
  contextPrompt?: string
}

/** spawn 执行结果(执行器缝的返回契约) */
export interface CliSpawnResult {
  exitCode: number
  stdout: string
  stderr: string
  timedOut: boolean
  spawnError?: string
}

/** spawn 执行器缝(测试可注入替身; 缺省 defaultSpawnCli) */
export type CliSpawnImpl = (
  command: string,
  args: string[],
  opts: { timeoutMs: number },
) => Promise<CliSpawnResult>

/**
 * 构建 CLI 调用参数: 占位符字面替换(split/join 非正则, 单参数多次出现全替换)。
 * 未知 token 原样保留 —— 偏离 openclaw 未设占位符置空 quirks, 如实声明。
 *
 * [inc-350] {{Language}} / {{Prompt}}(openclaw local-audio languageArgs omit 纪律):
 * 已配置(非空) → 字面替换; 未配置(空) → 丢弃含占位符的整参数, 并成对丢弃其前导
 * '-' flag 参数(永不留悬挂 flag, openclaw local-audio 整对 omit 对齐)。
 * 单参数同时含两占位符且其一未配置 → 整参数丢弃(含成对 flag)。单遍字面替换不递归。
 */
export function buildCliInvocation(entry: AudioCliEntry, staging: AudioCliStaging): string[] {
  const language = entry.language ?? ''
  const prompt = entry.prompt ?? ''
  const contextPrompt = staging.contextPrompt ?? ''
  const args = entry.args
  // [inc-350] 成对丢弃: 未配置占位符参数 + 其前导 '-' flag 参数一并丢弃(永不留悬挂 flag,
  // openclaw local-audio languageArgs 整对 omit 纪律对齐)
  const drop = new Set<number>()
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    let dropThis = false
    if (arg.includes('{{Language}}') && language === '') dropThis = true
    if (arg.includes('{{Prompt}}') && prompt === '') dropThis = true
    if (arg.includes('{{ContextPrompt}}') && contextPrompt === '') dropThis = true
    if (!dropThis) continue
    drop.add(i)
    if (i > 0 && args[i - 1].startsWith('-') && !drop.has(i - 1)) drop.add(i - 1)
  }
  const out: string[] = []
  for (let i = 0; i < args.length; i++) {
    if (drop.has(i)) continue
    // [inc-397] 裸 {{OutputBase}} 参数 → 绝对暂存路径: 此前解析为相对基名, CLI 把输出文件写到自身
    // CWD 而读取侧在暂存目录找 → 输出文件面死信(仅 stdout 回退存活)。组合模板
    // {{OutputDir}}/{{OutputBase}} 保持基名替换(合成绝对路径, 既有语义零回归)。
    const bareOutputBase = args[i] === '{{OutputBase}}'
    let arg = args[i]
      .split('{{AudioPath}}').join(staging.audioPath)
      .split('{{OutputDir}}').join(staging.outputDir)
      .split('{{OutputBase}}').join(bareOutputBase ? path.join(staging.outputDir, staging.outputBase) : staging.outputBase)
    if (arg.includes('{{Language}}')) arg = arg.split('{{Language}}').join(language)
    if (arg.includes('{{Prompt}}')) arg = arg.split('{{Prompt}}').join(prompt)
    if (arg.includes('{{ContextPrompt}}')) arg = arg.split('{{ContextPrompt}}').join(contextPrompt)
    out.push(arg)
  }
  return out
}

/**
 * [inc-345] 构建 16-bit WAV 归一参数(whisper.cpp 官方 README 配方 +
 * openclaw transcode 参数形态交叉等价):
 * -hide_banner -loglevel error -y -i <in> -vn -sn -dn -ar 16000 -ac 1 -c:a pcm_s16le -f wav <out>
 */
export function buildNormalizeArgs(inputPath: string, wavPath: string): string[] {
  return [
    '-hide_banner',
    '-loglevel',
    'error',
    '-y',
    '-i',
    inputPath,
    '-vn',
    '-sn',
    '-dn',
    '-ar',
    String(WAV_SAMPLE_RATE_HZ),
    '-ac',
    String(WAV_CHANNELS),
    '-c:a',
    WAV_CODEC,
    '-f',
    WAV_FORMAT,
    wavPath,
  ]
}

/**
 * [inc-393] 构建 ffmpeg segment 分段参数(FfmpegMedia.segmentAudioForProvider 参数级交叉等价;
 * inc-345 buildNormalizeArgs 先例 —— 本模块不直接 import FfmpegMedia, spawn 复用 CliSpawnImpl 缝):
 * -hide_banner -loglevel error -y -i <in> -vn -sn -dn -ar 16000 -ac 1
 * [-c:a pcm_s16le | -c:a libmp3lame -b:a 64k] -f segment -segment_time <N> <dir>/segment-%03d.<ext>
 * v1 一律重编码(16kHz 单声道 ASR 最优); 容器按扩展名推断(pattern 必须带扩展名)。
 */
export function buildSegmentArgs(
  inputPath: string,
  outputDir: string,
  segmentSeconds: number,
  format: 'wav' | 'mp3',
): string[] {
  const isWav = format === 'wav'
  return [
    '-hide_banner',
    '-loglevel',
    'error',
    '-y',
    '-i',
    inputPath,
    '-vn',
    '-sn',
    '-dn',
    '-ar',
    String(WAV_SAMPLE_RATE_HZ),
    '-ac',
    String(WAV_CHANNELS),
    ...(isWav ? ['-c:a', 'pcm_s16le'] : ['-c:a', 'libmp3lame', '-b:a', '64k']),
    '-f',
    'segment',
    '-segment_time',
    String(segmentSeconds),
    path.join(outputDir, 'segment-%03d.' + (isWav ? 'wav' : 'mp3')),
  ]
}

/**
 * [inc-394] ffmpeg silencedetect 静音探测参数(FfmpegMedia.detectAudioSilences 参数级
 * 交叉等价; spawn 复用 CliSpawnImpl 缝): 探测输出走 stderr, -f null - 不产文件; 噪声
 * 容差/最小静音时长由调用方传入(inc-395: 用户可配值优先, 未设回退 PROVIDER_VAD_* 常量, 与 provider 面同源)。
 */
export function buildSilenceDetectArgs(
  inputPath: string,
  noiseDb: number,
  minSilenceSeconds: number,
): string[] {
  return [
    '-hide_banner',
    '-loglevel',
    'info',
    '-i',
    inputPath,
    '-vn',
    '-af',
    'silencedetect=noise=' + noiseDb + 'dB:d=' + minSilenceSeconds,
    '-f',
    'null',
    '-',
  ]
}

/**
 * [inc-394] ffmpeg 切点分段单段参数(FfmpegMedia.sliceAudioSegments 逐段配方交叉等价;
 * -ss 输入侧 seek + -t 输出时长 = 无歧义; 重编码配方与 buildSegmentArgs 同源)。
 */
export function buildSliceArgs(
  inputPath: string,
  outputPath: string,
  start: number,
  duration: number,
  format: 'wav' | 'mp3',
): string[] {
  const isWav = format === 'wav'
  return [
    '-hide_banner',
    '-loglevel',
    'error',
    '-y',
    '-ss',
    String(start),
    '-i',
    inputPath,
    '-vn',
    '-sn',
    '-dn',
    '-ar',
    String(WAV_SAMPLE_RATE_HZ),
    '-ac',
    String(WAV_CHANNELS),
    ...(isWav ? ['-c:a', 'pcm_s16le'] : ['-c:a', 'libmp3lame', '-b:a', '64k']),
    '-t',
    String(duration),
    outputPath,
  ]
}

/**
 * [inc-397] 字幕时间码 → 秒(whisper.cpp -osrt 族 HH:MM:SS,mmm 与 WebVTT HH:MM:SS.mmm / MM:SS.mmm 常见形态);
 * 非法 → null(诚实不猜, 调用方原样透传)。
 */
const SUBTITLE_TIMECODE_FULL_RE = /^(?:(\d{1,2}):)?(\d{1,2}):(\d{2})[,.](\d{3})$/
export function parseSubtitleTimecodeToSeconds(tc: string): number | null {
  const m = SUBTITLE_TIMECODE_FULL_RE.exec(tc.trim())
  if (!m) return null
  const hours = m[1] ? Number(m[1]) : 0
  const minutes = Number(m[2])
  const seconds = Number(m[3])
  const millis = Number(m[4])
  if (minutes > 59 || seconds > 59) return null
  return hours * 3600 + minutes * 60 + seconds + millis / 1000
}

/** [inc-397] 秒 → 时间码 HH:MM:SS + 分隔符 + mmm(分隔符随目标格式 srt=',' vtt='.'); 非有限/负 → 0; 毫秒取整。 */
export function secondsToSubtitleTimecode(seconds: number, separator: ',' | '.'): string {
  const total = Number.isFinite(seconds) && seconds > 0 ? seconds : 0
  const millisTotal = Math.round(total * 1000)
  const pad = (n: number, w = 2) => String(n).padStart(w, '0')
  return (
    pad(Math.floor(millisTotal / 3600000)) + ':' +
    pad(Math.floor((millisTotal % 3600000) / 60000)) + ':' +
    pad(Math.floor((millisTotal % 60000) / 1000)) + separator +
    pad(millisTotal % 1000, 3)
  )
}

/** [inc-397] 字幕行内时间码(宽松形态, 用于 --> 行替换); 与全量锚定解析分工: 行内替换后逐一复核合法性。 */
const SUBTITLE_ARROW_RE = /-->/
const SUBTITLE_TIMECODE_IN_LINE_RE = /(?:(\d{1,2}):)?(\d{1,2}):(\d{2})[,.](\d{3})/g

/**
 * [inc-397] 单段字幕偏移内核: 时间码行逐码 +offsetSeconds 并以目标格式分隔符重序列化;
 * SRT  cue 序号(时间码行前紧邻纯整数行)从 renumberFrom 起连续重编; 非法时间码行原样透传(诚实不损坏)。
 */
function shiftSubtitleInternal(
  content: string,
  offsetSeconds: number,
  targetFormat: 'srt' | 'vtt',
  renumberFrom?: number,
): { text: string; cueCount: number } {
  const separator: ',' | '.' = targetFormat === 'srt' ? ',' : '.'
  const lines = content.split(/\r?\n/)
  const out: string[] = []
  let cueCount = 0
  let nextCue = renumberFrom
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    if (!SUBTITLE_ARROW_RE.test(line)) {
      out.push(line)
      continue
    }
    // [inc-397] 全有或全无纪律: 行内任一正则可匹配时间码解析失败 → 整行原样透传(诚实不损坏,
    // 半行偏移产出畸形时间轴比不动更坏)。
    const matches = line.match(SUBTITLE_TIMECODE_IN_LINE_RE)
    if (!matches || matches.length === 0) {
      out.push(line)
      continue
    }
    let allParsed = true
    for (const m of matches) {
      if (parseSubtitleTimecodeToSeconds(m) === null) {
        allParsed = false
        break
      }
    }
    if (!allParsed) {
      out.push(line)
      continue
    }
    const shifted = line.replace(SUBTITLE_TIMECODE_IN_LINE_RE, (match) => {
      const sec = parseSubtitleTimecodeToSeconds(match)
      return sec === null ? match : secondsToSubtitleTimecode(sec + offsetSeconds, separator)
    })
    out.push(shifted)
    cueCount += 1
    if (targetFormat === 'srt' && nextCue !== undefined && out.length >= 2 && /^\s*\d+\s*$/.test(out[out.length - 2])) {
      out[out.length - 2] = String(nextCue)
    }
    if (nextCue !== undefined) nextCue += 1
  }
  return { text: out.join('\n'), cueCount }
}

/** [inc-397] 单段字幕偏移(导出纯函数面; 拼接内核 stitchSubtitleSegments 共用 shiftSubtitleInternal)。 */
export function shiftSubtitleContent(content: string, offsetSeconds: number, format: 'srt' | 'vtt', renumberFrom?: number): string {
  return shiftSubtitleInternal(content, offsetSeconds, format, renumberFrom).text
}

/**
 * [inc-397] 多段字幕拼接(段间时间戳连续面): 首段格式为基准(混合格式如实声明: 时间码按基准格式分隔符
 * 重序列化, 非时间码行原样), 逐段 +offsetSeconds, SRT cue 序号跨段连续重编; 第 2 段起剥离重复 WEBVTT
 * 头行, 目标 vtt 时文档顶部单一 WEBVTT 头; 块间空行分隔。
 */
export function stitchSubtitleSegments(
  segments: Array<{ content: string; offsetSeconds: number; format: 'srt' | 'vtt' }>,
): string {
  if (segments.length === 0) return ''
  const targetFormat = segments[0].format
  const blocks: string[] = []
  let nextCue = 1
  for (let i = 0; i < segments.length; i += 1) {
    // [inc-397] 各段 WEBVTT 头行一律剥离(目标 vtt 时由文档顶部单一头提供; 目标 srt 时头行不入正文)
    const content = segments[i].content
      .split(/\r?\n/)
      .filter((l) => l.trim() !== 'WEBVTT')
      .join('\n')
    const shifted = shiftSubtitleInternal(content, segments[i].offsetSeconds, targetFormat, nextCue)
    blocks.push(shifted.text.trim())
    nextCue += shifted.cueCount
  }
  const head = targetFormat === 'vtt' ? 'WEBVTT\n\n' : ''
  return head + blocks.filter((b) => b !== '').join('\n\n')
}

/**
 * [inc-397] 字幕 → 纯文本(段级 content 提取面): 去时间码行 / SRT cue 序号行 / WEBVTT 头行与空行,
 * 余行 trim 空格连接; NOTE 块等其余行原样保留(如实声明, 不猜测语义)。
 */
export function subtitleContentToPlainText(content: string, format: 'srt' | 'vtt'): string {
  const kept: string[] = []
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (trimmed === '') continue
    if (SUBTITLE_ARROW_RE.test(trimmed)) continue
    if (format === 'vtt' && trimmed.startsWith('WEBVTT')) continue
    if (format === 'srt' && /^\d+$/.test(trimmed)) continue
    kept.push(trimmed)
  }
  return kept.join(' ')
}

/**
 * [inc-399] 实测段长累积偏移内核(纯函数): 段长序列(秒) → 各段起始累积偏移。
 * 全有或全无纪律: 任一段 undefined/NaN/负值 → null(调用方回退名义偏移 —— 混合实测/名义
 * 会产生时间轴跳变, 比统一名义更坏); 空数组 → null(无测量)。零秒段如实接受(muxer 行为);
 * offsets[0] 恒 0, 返回长度恒等于输入长度。
 */
export function computeCumulativeSegmentOffsets(durations: Array<number | undefined>): number[] | null {
  if (durations.length === 0) return null
  const offsets: number[] = [0]
  for (let i = 0; i < durations.length; i += 1) {
    const d = durations[i]
    if (typeof d !== 'number' || !Number.isFinite(d) || d < 0) return null
    offsets.push(offsets[i] + d)
  }
  offsets.pop()
  return offsets
}

/**
 * [inc-399] 单段实测时长探测(ffprobe): -v error -show_entries format=duration -of csv=p=0
 * (inc-345 defaultProbeDurationMs 参数逐项等价; 返回秒非毫秒 —— 时间码重序列化需小数精度)。
 * 超时/spawn 失败/非零退出/NaN/负值 → undefined(诚实缺位, 调用方按全有或全无纪律回退名义)。
 * 零秒接受; 探测经注入缝 spawnImpl, 测试全替身可控。
 */
export async function probeSegmentDurationSeconds(spawnImpl: CliSpawnImpl, filePath: string): Promise<number | undefined> {
  try {
    const res = await spawnImpl(
      'ffprobe',
      ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', filePath],
      { timeoutMs: AUDIO_PROBE_TIMEOUT_MS },
    )
    if (res.timedOut || res.spawnError) return undefined
    if (typeof res.exitCode !== 'number' || res.exitCode !== 0) return undefined
    const seconds = Number.parseFloat(typeof res.stdout === 'string' ? res.stdout.trim() : '')
    if (!Number.isFinite(seconds) || seconds < 0) return undefined
    return seconds
  } catch {
    return undefined
  }
}

/**
 * [inc-393] CLI 分块转写内核(inc-386 provider 分块面同构, 执行器为 CLI):
 * 超限音频 → ffmpeg segment 分段 → 逐段 CLI 调用 → 空格拼接。
 * 段间上下文条件化: i > 0 → 前段已得文本尾部 → {{ContextPrompt}}(inc-392 buildChunkedContextPrompt 复用)。
 * 纪律: 失败诚实(任一段失败 → 整体 ok:false + 部分文本随失败披露);
 * 空文本段贡献 ''(中段静音正常); 全空 → 拒绝; ENOENT doctor 对等(inc-346)。
 */
async function runChunkedCli(p: {
  entry: AudioCliEntry
  command: string
  outputDir: string
  audioPath: string
  durationMs: number
  maxSeconds: number
  startedAt: number
  wavRequired: boolean
  timeoutMs: number
  /** [inc-394] VAD 分段模式('vad' = 静音探测 + 切点分段; 缺省/其他 = 固定时长分段) */
  segmentMode?: 'vad' | 'time'
  /** [inc-395] VAD 灵敏度参数(用户可配; 未设 = 跟随 PROVIDER_VAD_* 默认常量, 与 provider 面同源) */
  vadNoiseDb?: number
  vadMinSilenceSeconds?: number
  spawnImpl: CliSpawnImpl
  fail: (error: string, partial?: string) => AudioCliResult
}): Promise<AudioCliResult> {
  const durationSec = p.durationMs / 1000
  const segmentSeconds = p.maxSeconds
  const expectedChunks = Math.ceil(durationSec / segmentSeconds)
  if (!(segmentSeconds > 0) || expectedChunks > CLI_CHUNK_MAX_SEGMENTS) {
    return p.fail('audio requires ~' + expectedChunks + ' chunks, exceeds chunk cap ' + CLI_CHUNK_MAX_SEGMENTS)
  }
  const format = p.wavRequired ? 'wav' : 'mp3'
  // [inc-394] VAD 静音感知分段(provider inc-387 同构): 探测静音 / 构建切点 / 切点切片。
  // 探测失败或无静音 -> 切点退化为精确目标或空 -> 回退固定时长分段(诚实); 切片失败 -> 诚实拒绝(段文件已写, 不 fallback)。
  // [inc-397] 段起始偏移秒(VAD = 实际切片切点; 固定分段缺位时接线侧以名义 i*segmentSeconds 补齐)
  const segStarts: number[] = []
  let vadSliced = false
  if (p.segmentMode === 'vad') {
    let silences: Array<{ start: number; end: number }> = []
    try {
      const detRes = await p.spawnImpl(
        'ffmpeg',
        buildSilenceDetectArgs(p.audioPath, p.vadNoiseDb ?? PROVIDER_VAD_NOISE_DB, p.vadMinSilenceSeconds ?? PROVIDER_VAD_MIN_SILENCE_SECONDS),
        { timeoutMs: AUDIO_NORMALIZE_TIMEOUT_MS },
      )
      if (!detRes.timedOut && !detRes.spawnError && typeof detRes.exitCode === 'number' && detRes.exitCode === 0) {
        silences = parseSilencedetectOutput(detRes.stderr)
      }
    } catch {
      silences = []
    }
    const cutPoints = buildSilenceAlignedCutPoints(silences, durationSec, segmentSeconds)
    if (cutPoints.length > 0) {
      const bounds = [0].concat(cutPoints, [durationSec])
      for (let i = 0; i + 1 < bounds.length; i += 1) {
        const start = bounds[i]
        const duration = bounds[i + 1] - bounds[i]
        segStarts.push(start)
        const segPath = path.join(p.outputDir, 'segment-' + String(i).padStart(3, '0') + '.' + (format === 'wav' ? 'wav' : 'mp3'))
        const sliceRes = await p.spawnImpl(
          'ffmpeg',
          buildSliceArgs(p.audioPath, segPath, start, duration, format),
          { timeoutMs: AUDIO_NORMALIZE_TIMEOUT_MS },
        )
        if (sliceRes.timedOut) return p.fail('audio VAD slice timed out after ' + AUDIO_NORMALIZE_TIMEOUT_MS + 'ms')
        if (sliceRes.spawnError) return p.fail('audio VAD slice spawn failed: ' + sliceRes.spawnError)
        if (typeof sliceRes.exitCode !== 'number' || sliceRes.exitCode !== 0) {
          const detail = truncate(typeof sliceRes.stderr === 'string' ? sliceRes.stderr.trim() : '', ERROR_OUTPUT_MAX_CHARS)
          return p.fail(
            detail
              ? 'audio VAD slice exited with code ' + sliceRes.exitCode + ': ' + detail
              : 'audio VAD slice exited with code ' + sliceRes.exitCode,
          )
        }
      }
      vadSliced = true
    }
  }
  if (!vadSliced) {
    const segRes = await p.spawnImpl(
      'ffmpeg',
      buildSegmentArgs(p.audioPath, p.outputDir, segmentSeconds, format),
      { timeoutMs: AUDIO_NORMALIZE_TIMEOUT_MS },
    )
    if (segRes.timedOut) return p.fail('audio segment timed out after ' + AUDIO_NORMALIZE_TIMEOUT_MS + 'ms')
    if (segRes.spawnError) return p.fail('audio segment spawn failed: ' + segRes.spawnError)
    if (typeof segRes.exitCode !== 'number' || segRes.exitCode !== 0) {
      const detail = truncate(typeof segRes.stderr === 'string' ? segRes.stderr.trim() : '', ERROR_OUTPUT_MAX_CHARS)
      return p.fail(
        detail
          ? 'audio segment exited with code ' + segRes.exitCode + ': ' + detail
          : 'audio segment exited with code ' + segRes.exitCode,
      )
    }
  }
  const entries = await readdir(p.outputDir)
  const segments = entries
    .filter((f) => f.startsWith('segment-') && (f.endsWith('.wav') || f.endsWith('.mp3')))
    .sort()
  if (segments.length === 0) return p.fail('audio segmentation produced no segments')
  // [inc-399] 固定分段实测段长偏移面: 名义 i*segmentSeconds 有 muxer/编码器帧粒度偏差且误差逐段累积;
  // ffprobe 逐段实测 → 累积偏移。任一段探测失败 → 全有或全无 → 保持名义(如实声明)。
  // VAD 面已有实际切点(segStarts 非空)不参与; 顺序探测上限 CLI_CHUNK_MAX_SEGMENTS 与既有循环同纪律。
  if (segStarts.length === 0) {
    const durations: Array<number | undefined> = []
    for (const seg of segments) {
      durations.push(await probeSegmentDurationSeconds(p.spawnImpl, path.join(p.outputDir, seg)))
    }
    const measured = computeCumulativeSegmentOffsets(durations)
    if (measured) for (const start of measured) segStarts.push(start)
  }
  const texts: string[] = []
  // [inc-397] 段级结构化字幕收集(.srt/.vtt 输出时; 原文 + 偏移 + 格式)
  const subtitleParts: Array<{ content: string; offsetSeconds: number; format: 'srt' | 'vtt' }> = []
  for (let i = 0; i < segments.length; i += 1) {
    const segOutputBase = OUTPUT_BASE + '-seg-' + String(i).padStart(3, '0')
    const contextPrompt = i > 0 ? buildChunkedContextPrompt(texts) : undefined
    const args = buildCliInvocation(p.entry, {
      outputDir: p.outputDir,
      outputBase: segOutputBase,
      audioPath: path.join(p.outputDir, segments[i]),
      contextPrompt,
    })
    const res = await p.spawnImpl(p.command, args, { timeoutMs: p.timeoutMs })
    const chunkTag = ' (chunk ' + (i + 1) + '/' + segments.length + ')'
    if (res.timedOut) {
      return p.fail('cli transcription timed out after ' + p.timeoutMs + 'ms' + chunkTag, texts.join(' '))
    }
    if (res.spawnError) {
      if (res.spawnError.toLowerCase().includes('enoent')) {
        const recheck = await findCliOnPath(p.command, { spawnImpl: p.spawnImpl })
        if (!recheck) {
          let message =
            'cli command not found: ' + p.command +
            ' (check nova.audio.cli.command: place it in PATH or configure a full path)'
          const report = await detectAudioCliCandidates({ spawnImpl: p.spawnImpl })
          if (report.detected.length > 0) {
            message += '; detected: ' + report.detected.map((c) => c.name + '@' + (c.path ?? '')).join(', ')
          }
          return p.fail(message + chunkTag, texts.join(' '))
        }
      }
      return p.fail('cli spawn failed: ' + res.spawnError + chunkTag, texts.join(' '))
    }
    if (typeof res.exitCode !== 'number' || res.exitCode !== 0) {
      const detail = truncate(typeof res.stderr === 'string' ? res.stderr.trim() : '', ERROR_OUTPUT_MAX_CHARS)
      return p.fail(
        detail
          ? 'cli transcription exited with code ' + res.exitCode + ': ' + detail + chunkTag
          : 'cli transcription exited with code ' + res.exitCode + chunkTag,
        texts.join(' '),
      )
    }
    let content = ''
    // [inc-397] 结构化字幕面: .txt 优先不变(零回归); 缺失时尝试 .srt / .vtt(whisper.cpp -osrt 族),
    // 纯文本 = 时间码/cue 序号/头行剥离, 原文入 subtitleParts 待偏移拼接(段间时间戳连续)。
    let subtitleRaw: { content: string; format: 'srt' | 'vtt' } | null = null
    try {
      const txt = await readFile(path.join(p.outputDir, segOutputBase + '.txt'), 'utf8')
      content = txt.trim()
    } catch {
      for (const ext of ['.srt', '.vtt'] as const) {
        try {
          const sub = await readFile(path.join(p.outputDir, segOutputBase + ext), 'utf8')
          if (sub.trim()) {
            subtitleRaw = { content: sub, format: ext === '.srt' ? 'srt' : 'vtt' }
            break
          }
        } catch {
          // 该格式文件不存在 —— 继续尝试下一格式(诚实缺位不报错)
        }
      }
      if (subtitleRaw) content = subtitleContentToPlainText(subtitleRaw.content, subtitleRaw.format)
    }
    if (!content) content = typeof res.stdout === 'string' ? res.stdout.trim() : ''
    texts.push(content)
    if (subtitleRaw) {
      subtitleParts.push({
        content: subtitleRaw.content,
        // [inc-397] VAD 段 = 实际切点偏移; [inc-399] 固定分段 = ffprobe 实测累积偏移; 双缺位(探测失败回退) = 名义 i*segmentSeconds(如实声明)
        offsetSeconds: i < segStarts.length ? segStarts[i] : i * segmentSeconds,
        format: subtitleRaw.format,
      })
    }
  }
  const joined = texts.join(' ')
  if (!joined.trim()) return p.fail('cli transcription produced no text')
  // [inc-397] 段间时间戳连续合并字幕(仅存在结构化字幕输出时; 失败面不携带, 如实声明)
  const subtitles = subtitleParts.length > 0 ? stitchSubtitleSegments(subtitleParts) : undefined
  return { ok: true, content: joined, durationMs: Date.now() - p.startedAt, subtitles }
}

/** 暂存音频扩展名: 文件名消毒后取 extname 小写; 无扩展名回落 .bin */
export function stagingExtension(fileName: string): string {
  const safe = sanitizeTranscriptionFileName(fileName)
  const ext = path.extname(safe).toLowerCase()
  return ext || '.bin'
}

function truncate(text: string, maxChars: number): string {
  if (!text) return ''
  return text.length <= maxChars ? text : text.slice(0, maxChars)
}

/** 缺省 spawn 执行器: 无 shell, windowsHide, stdio ignore/pipe/pipe, 超时 kill, 输出封顶 */
export function defaultSpawnCli(
  command: string,
  args: string[],
  opts: { timeoutMs: number },
): Promise<CliSpawnResult> {
  return new Promise((resolve) => {
    let settled = false
    let child: ReturnType<typeof spawn>
    try {
      child = spawn(command, args, {
        shell: false,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
    } catch (e) {
      resolve({
        exitCode: -1,
        stdout: '',
        stderr: '',
        timedOut: false,
        spawnError: e instanceof Error ? e.message : String(e),
      })
      return
    }
    const stdoutChunks: Buffer[] = []
    const stderrChunks: Buffer[] = []
    let stdoutBytes = 0
    let stderrBytes = 0
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      try {
        child.kill()
      } catch {
        // kill 失败交由 close/error 事件收尾
      }
    }, opts.timeoutMs)
    if (child.stdout) {
      child.stdout.on('data', (chunk: Buffer) => {
        if (stdoutBytes < STDOUT_MAX_CHARS) {
          stdoutChunks.push(chunk)
          stdoutBytes += chunk.length
        }
      })
    }
    if (child.stderr) {
      child.stderr.on('data', (chunk: Buffer) => {
        if (stderrBytes < STDOUT_MAX_CHARS) {
          stderrChunks.push(chunk)
          stderrBytes += chunk.length
        }
      })
    }
    child.on('error', (err) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve({
        exitCode: -1,
        stdout: '',
        stderr: '',
        timedOut,
        spawnError: err.message,
      })
    })
    child.on('close', (code) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve({
        exitCode: typeof code === 'number' ? code : -1,
        stdout: Buffer.concat(stdoutChunks).toString('utf8'),
        stderr: Buffer.concat(stderrChunks).toString('utf8'),
        timedOut,
      })
    })
  })
}

/**
 * [inc-345] 缺省时长探测: ffprobe -v error -show_entries format=duration -of csv=p=0
 * (FfmpegMedia.probeMediaDurationMs 参数逐项等价)。超时/缺位/非零/NaN/≤0 → undefined
 * (诚实缺位, 调用方继续不阻塞)。返回毫秒。
 */
export async function defaultProbeDurationMs(filePath: string): Promise<number | undefined> {
  try {
    const res = await defaultSpawnCli(
      'ffprobe',
      ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', filePath],
      { timeoutMs: AUDIO_PROBE_TIMEOUT_MS },
    )
    if (res.timedOut || res.spawnError) return undefined
    if (typeof res.exitCode !== 'number' || res.exitCode !== 0) return undefined
    const seconds = Number.parseFloat(typeof res.stdout === 'string' ? res.stdout.trim() : '')
    if (!Number.isFinite(seconds) || seconds <= 0) return undefined
    return Math.max(1, Math.round(seconds * 1000))
  } catch {
    return undefined
  }
}

export interface TranscribeWithCliOptions {
  /** 超时(毫秒), 缺省 AUDIO_CLI_TIMEOUT_MS */
  timeoutMs?: number
  /** spawn 执行器缝, 缺省 defaultSpawnCli */
  spawnImpl?: CliSpawnImpl
  /** 暂存根目录, 缺省 os.tmpdir() */
  stagingRoot?: string
  /** 暂存清理失败警告缝(生产接线面挂账) */
  onWarning?: (message: string) => void
  /** [inc-345] 转写前预归一为 16-bit WAV(whisper.cpp 兼容面; 需 PATH 有 ffmpeg) */
  wavRequired?: boolean
  /** [inc-345] 转写时长上限(秒); 探测失败/未知继续, 超限诚实拒绝; 未设不做上限探测 */
  maxDurationSeconds?: number
  /** [inc-345] 时长探测缝(毫秒 | undefined), 缺省 defaultProbeDurationMs */
  probeImpl?: (filePath: string) => Promise<number | undefined>
  /** [inc-393] 分块转写开关: 超限音频分段转写(缺省关 = 诚实拒绝, inc-345 行为保留) */
  chunkedUpload?: boolean
  /** [inc-394] VAD 分段模式透传('vad' = 静音探测 + 切点分段, 探测失败回退固定切分; 缺省 = 固定时长分段, inc-393 行为保留) */
  segmentMode?: 'vad' | 'time'
  /** [inc-395] VAD 噪声容差(dB)透传; 未设 = 跟随默认常量(PROVIDER_VAD_NOISE_DB -35, 与 provider 面同源) */
  vadNoiseDb?: number
  /** [inc-395] VAD 最小静音时长(秒)透传; 未设 = 跟随默认常量(PROVIDER_VAD_MIN_SILENCE_SECONDS 0.3) */
  vadMinSilenceSeconds?: number
}

/**
 * 本地 CLI 转写主流程。守卫(entry/bytes)→ 暂存 → 时长上限探测(接线传入时)→
 * 16-bit WAV 预归一(wavRequired 时)→ 占位符替换 → spawn → 结果分支
 * (超时/spawn 失败/非零退出/输出文件优先/stdout 回退/空结果)→ 尽力清理。
 * 永不抛异常 —— 一切失败以 ok:false + 错误描述如实返回。
 */
export async function transcribeWithCli(
  entry: AudioCliEntry | null,
  params: { bytes: Uint8Array; fileName: string },
  opts: TranscribeWithCliOptions = {},
): Promise<AudioCliResult> {
  const startedAt = Date.now()
  const timeoutMs = opts.timeoutMs ?? AUDIO_CLI_TIMEOUT_MS
  const spawnImpl = opts.spawnImpl ?? defaultSpawnCli
  const fail = (error: string, partial?: string): AudioCliResult => ({
    ok: false,
    content: '',
    durationMs: Date.now() - startedAt,
    error,
    // [inc-393] 部分结果披露: 分块中途失败已得文本随错误披露(inc-388 对等, 仅非空时存在)
    ...(partial && partial.trim() ? { partialContent: partial.trim() } : {}),
  })

  if (!entry || typeof entry.command !== 'string' || entry.command.trim() === '') {
    return fail('cli entry invalid (command missing)')
  }
  if (!Array.isArray(entry.args) || entry.args.length === 0) {
    return fail('cli entry invalid (args missing)')
  }
  if (!isUint8ArrayBytes(params.bytes) || params.bytes.length === 0) {
    return fail('audio bytes missing')
  }

  // [inc-346] ~ 展开(openclaw 纪律): spawn 前展开, 错误消息用展开后命令
  const command = expandTildePath(entry.command.trim())

  const root = opts.stagingRoot ?? os.tmpdir()
  let outputDir = ''
  try {
    outputDir = await mkdtemp(path.join(root, SCRATCH_PREFIX))
    const staging: AudioCliStaging = {
      outputDir,
      outputBase: OUTPUT_BASE,
      audioPath: path.join(outputDir, OUTPUT_BASE + stagingExtension(params.fileName)),
    }
    await writeFile(staging.audioPath, params.bytes)

    // [inc-345] 时长上限探测(先于归一): 超限诚实拒绝不截断; 探测失败/未知继续
    const maxSeconds = opts.maxDurationSeconds
    if (typeof maxSeconds === 'number' && maxSeconds > 0) {
      const probe = opts.probeImpl ?? defaultProbeDurationMs
      const durationMs = await probe(staging.audioPath)
      if (typeof durationMs === 'number' && durationMs > maxSeconds * 1000) {
        // [inc-393] 分块面: chunkedUpload 开启时限超限音频分段转写(缺省诚实拒绝, inc-345 行为零回归)
        if (opts.chunkedUpload) {
          return await runChunkedCli({
            entry,
            command,
            outputDir,
            audioPath: staging.audioPath,
            durationMs,
            maxSeconds,
            startedAt,
            wavRequired: opts.wavRequired === true,
            timeoutMs,
            segmentMode: opts.segmentMode,
            vadNoiseDb: opts.vadNoiseDb,
            vadMinSilenceSeconds: opts.vadMinSilenceSeconds,
            spawnImpl,
            fail,
          })
        }
        return fail(
          'audio duration ' + Math.round(durationMs / 1000) + 's exceeds transcription cap ' + maxSeconds + 's',
        )
      }
    }

    // [inc-345] 16-bit WAV 预归一(whisper.cpp 兼容面): CLI 收到归一产物
    let audioPathForCli = staging.audioPath
    if (opts.wavRequired) {
      const wavPath = path.join(outputDir, OUTPUT_BASE + '.' + WAV_FORMAT)
      const normRes = await spawnImpl(
        'ffmpeg',
        buildNormalizeArgs(staging.audioPath, wavPath),
        { timeoutMs: AUDIO_NORMALIZE_TIMEOUT_MS },
      )
      if (normRes.timedOut) {
        return fail('audio normalize timed out after ' + AUDIO_NORMALIZE_TIMEOUT_MS + 'ms')
      }
      if (normRes.spawnError) {
        return fail('audio normalize spawn failed: ' + normRes.spawnError)
      }
      if (typeof normRes.exitCode !== 'number' || normRes.exitCode !== 0) {
        const detail = truncate(typeof normRes.stderr === 'string' ? normRes.stderr.trim() : '', ERROR_OUTPUT_MAX_CHARS)
        return fail(
          detail
            ? 'audio normalize exited with code ' + normRes.exitCode + ': ' + detail
            : 'audio normalize exited with code ' + normRes.exitCode,
        )
      }
      audioPathForCli = wavPath
    }

    const args = buildCliInvocation(entry, {
      outputDir,
      outputBase: OUTPUT_BASE,
      audioPath: audioPathForCli,
    })
    const res = await spawnImpl(command, args, { timeoutMs })

    if (res.timedOut) {
      return fail('cli transcription timed out after ' + timeoutMs + 'ms')
    }
    if (res.spawnError) {
      // [inc-346] doctor 级增强: ENOENT 复核在位 → 确实缺位点名精确配置路径 + 候选报告(不发明命令)
      if (res.spawnError.toLowerCase().includes('enoent')) {
        const recheck = await findCliOnPath(command, { spawnImpl })
        if (!recheck) {
          let message =
            'cli command not found: ' + command +
            ' (check nova.audio.cli.command: place it in PATH or configure a full path)'
          const report = await detectAudioCliCandidates({ spawnImpl })
          if (report.detected.length > 0) {
            message += '; detected: ' + report.detected.map((c) => c.name + '@' + (c.path ?? '')).join(', ')
          }
          return fail(message)
        }
      }
      return fail('cli spawn failed: ' + res.spawnError)
    }
    if (typeof res.exitCode !== 'number' || res.exitCode !== 0) {
      const detail = truncate(typeof res.stderr === 'string' ? res.stderr.trim() : '', ERROR_OUTPUT_MAX_CHARS)
      return fail(
        detail
          ? 'cli transcription exited with code ' + res.exitCode + ': ' + detail
          : 'cli transcription exited with code ' + res.exitCode,
      )
    }

    // 结果优先读输出文件(OutputBase.txt), 回退 stdout
    let content = ''
    try {
      const txt = await readFile(path.join(outputDir, OUTPUT_BASE + '.txt'), 'utf8')
      content = txt.trim()
    } catch {
      // 无输出文件 —— 回退 stdout(部分 CLI 只写标准输出)
    }
    if (!content) {
      content = typeof res.stdout === 'string' ? res.stdout.trim() : ''
    }
    if (!content) {
      return fail('cli transcription produced no text')
    }
    return { ok: true, content, durationMs: Date.now() - startedAt }
  } catch (e) {
    return fail('cli transcription failed: ' + (e instanceof Error ? e.message : String(e)))
  } finally {
    if (outputDir) {
      try {
        await rm(outputDir, { recursive: true, force: true })
      } catch (e) {
        const detail = e instanceof Error ? e.message : String(e)
        if (opts.onWarning) {
          opts.onWarning('audio cli scratch dir removal failed: ' + outputDir + ' (' + detail + ')')
        }
      }
    }
  }
}