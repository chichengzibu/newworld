/**
 * New World - 本地 CLI 转写执行器(inc-344 入站语音理解面)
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
 * 与 AudioTranscription.ts(inc-343 provider 转写内核)同构: 共用文件名消毒与
 * 字节守卫; 结果类型 AudioCliResult 独立于 LlmResponse(provider 联合类型不适配 CLI)。
 * whisper.cpp 面注意: whisper-cli 仅支持 16-bit WAV 输入, 预归一(ffmpeg)面挂账。
 */
import { spawn } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { sanitizeTranscriptionFileName, isUint8ArrayBytes } from './AudioTranscription'
import type { AudioCliEntry } from './audioCliSettings'

/** CLI 转写默认超时(毫秒) */
export const AUDIO_CLI_TIMEOUT_MS = 60_000

/** 错误输出(stderr)截断上限 */
const ERROR_OUTPUT_MAX_CHARS = 300
/** stdout 累积上限(防巨型输出打爆内存) */
const STDOUT_MAX_CHARS = 1_000_000
/** 暂存目录前缀 */
const SCRATCH_PREFIX = 'piclaw-audio-cli-'
/** 暂存音频与输出文件的基名 */
const OUTPUT_BASE = 'audio-0'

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
 */
export function buildCliInvocation(entry: AudioCliEntry, staging: AudioCliStaging): string[] {
  return entry.args.map((arg) =>
    arg
      .split('{{AudioPath}}').join(staging.audioPath)
      .split('{{OutputDir}}').join(staging.outputDir)
      .split('{{OutputBase}}').join(staging.outputBase),
  )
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

export interface TranscribeWithCliOptions {
  /** 超时(毫秒), 缺省 AUDIO_CLI_TIMEOUT_MS */
  timeoutMs?: number
  /** spawn 执行器缝, 缺省 defaultSpawnCli */
  spawnImpl?: CliSpawnImpl
  /** 暂存根目录, 缺省 os.tmpdir() */
  stagingRoot?: string
  /** 暂存清理失败警告缝(生产接线面挂账) */
  onWarning?: (message: string) => void
}

/**
 * 本地 CLI 转写主流程。守卫(entry/bytes)→ 暂存 → 占位符替换 → spawn →
 * 结果分支(超时/spawn 失败/非零退出/输出文件优先/stdout 回退/空结果)→ 尽力清理。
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
    const args = buildCliInvocation(entry, staging)
    const res = await spawnImpl(entry.command.trim(), args, { timeoutMs })

    if (res.timedOut) {
      return fail('cli transcription timed out after ' + timeoutMs + 'ms')
    }
    if (res.spawnError) {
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