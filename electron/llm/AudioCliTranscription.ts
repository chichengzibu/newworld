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
 * ffmpeg/ffprobe 纪律与 FfmpegMedia.ts(inc-339)参数级交叉等价, 但不直接 import
 * (纯模块不挂 LogManager 纪律; spawn 复用本模块 CliSpawnImpl 缝)。
 */
import { spawn } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { sanitizeTranscriptionFileName, isUint8ArrayBytes } from './AudioTranscription'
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
}

/** 暂存布局: 一次性目录内的音频路径与输出基名 */
export interface AudioCliStaging {
  outputDir: string
  outputBase: string
  audioPath: string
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
  const args = entry.args
  // [inc-350] 成对丢弃: 未配置占位符参数 + 其前导 '-' flag 参数一并丢弃(永不留悬挂 flag,
  // openclaw local-audio languageArgs 整对 omit 纪律对齐)
  const drop = new Set<number>()
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    let dropThis = false
    if (arg.includes('{{Language}}') && language === '') dropThis = true
    if (arg.includes('{{Prompt}}') && prompt === '') dropThis = true
    if (!dropThis) continue
    drop.add(i)
    if (i > 0 && args[i - 1].startsWith('-') && !drop.has(i - 1)) drop.add(i - 1)
  }
  const out: string[] = []
  for (let i = 0; i < args.length; i++) {
    if (drop.has(i)) continue
    let arg = args[i]
      .split('{{AudioPath}}').join(staging.audioPath)
      .split('{{OutputDir}}').join(staging.outputDir)
      .split('{{OutputBase}}').join(staging.outputBase)
    if (arg.includes('{{Language}}')) arg = arg.split('{{Language}}').join(language)
    if (arg.includes('{{Prompt}}')) arg = arg.split('{{Prompt}}').join(prompt)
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
  const fail = (error: string): AudioCliResult => ({
    ok: false,
    content: '',
    durationMs: Date.now() - startedAt,
    error,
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