/**
 * New World - 本地 CLI 检测与诊断(inc-346 入站语音理解面)
 * ═══════════════════════════════════════════════════════════════
 * openclaw doctor / best-effort 检测纪律融合:
 *   - 检测序(whisper 族): whisper-cli → whisper(Python CLI);
 *   - best-effort 跨平台: win32 经 where, 其余经 which, 二进制检测不执行目标 CLI;
 *   - ~ 展开: 命令以 ~ 起始时展开为用户主目录(openclaw ~ 展开纪律);
 *   - doctor: 报告缺失命令与精确配置路径, 不发明命令 —— 检测只报告,
 *     不自动修改配置(whisper-cli 需显式模型路径不可发明; whisper Python
 *     首跑触发模型下载属重副作用, 自动应用不在范围)。
 *
 * spawn 纪律复用 AudioCliTranscription 的 CliSpawnImpl 缝(不重复实现);
 * type-only import + 函数声明调用期解析, 循环 import 安全。
 * 生产暴露面(Settings 诊断按钮 / 启动检查)需 IPC 注册 —— 与三守卫登记面
 * 一并挂账; 本轮为已测试的主进程面 + 转写执行路径的 doctor 级错误增强。
 */
import * as os from 'node:os'
import { defaultSpawnCli } from './AudioCliTranscription'
import type { CliSpawnImpl } from './AudioCliTranscription'
import { getAudioCliEntry, getAudioCliWavRequired } from './audioCliSettings'

/** CLI 在位检测超时(毫秒)—— where/which 为快速命令, 5s 已宽裕 */
export const AUDIO_CLI_DETECT_TIMEOUT_MS = 5_000

/** 检测候选序(openclaw 自动检测序 whisper 族等价: whisper-cli → whisper Python) */
export const AUDIO_CLI_CANDIDATES: readonly string[] = ['whisper-cli', 'whisper']

/** CLI 在位检测候选命中 */
export interface AudioCliCandidateHit {
  name: string
  found: boolean
  path: string | null
}

/** 候选检测报告 */
export interface AudioCliDetectionReport {
  candidates: AudioCliCandidateHit[]
  detected: AudioCliCandidateHit[]
}

/** CLI 诊断结果(doctor 面: 问题点名精确配置路径, 建议只报告不自动应用) */
export interface AudioCliDiagnostic {
  /** 是否已显式配置 CLI 转写 */
  configured: boolean
  /** 配置的命令(~ 展开前原文); 未配置为 null */
  command: string | null
  /** 配置命令是否在 PATH 在位(未配置为 false) */
  commandFound: boolean
  /** 在位完整路径(未配置/不在位为 null) */
  commandPath: string | null
  /** 预归一门控(nova.audio.cli.wavRequired) */
  wavRequired: boolean
  /** ffmpeg 是否在位(wavRequired 关闭时不检查, 为 false) */
  ffmpegFound: boolean
  /** 问题清单(doctor 纪律: 点名精确配置路径, 不发明命令) */
  issues: string[]
  /** 建议清单(检测到的候选与用途说明; 只报告, 不自动修改配置) */
  suggestions: string[]
}

/** ~ 展开: 命令以 ~ 起始(单独 ~ 或 ~/... 或 ~\...)时展开为主目录; 其余原样 */
export function expandTildePath(command: string, homeDir: string = os.homedir()): string {
  if (command === '~') return homeDir
  if (command.startsWith('~/') || command.startsWith('~\\')) {
    return homeDir + command.slice(1)
  }
  return command
}

/** 在位检测调用形态: win32 经 where, 其余经 which(不执行目标 CLI) */
export function cliLookupInvocation(command: string): { bin: string; args: string[] } {
  if (process.platform === 'win32') {
    return { bin: 'where', args: [command] }
  }
  return { bin: 'which', args: [command] }
}

/**
 * 单命令在位检测: exit 0 且 stdout 有非空行 → 首行(.trim)完整路径;
 * 超时/spawn 失败/非零退出/空输出 → null(诚实缺位, 不猜测)。永不抛。
 */
export async function findCliOnPath(
  command: string,
  opts: { spawnImpl?: CliSpawnImpl; timeoutMs?: number } = {},
): Promise<string | null> {
  const spawnImpl = opts.spawnImpl ?? defaultSpawnCli
  const timeoutMs = opts.timeoutMs ?? AUDIO_CLI_DETECT_TIMEOUT_MS
  const invocation = cliLookupInvocation(command)
  try {
    const res = await spawnImpl(invocation.bin, invocation.args, { timeoutMs })
    if (res.timedOut || res.spawnError) return null
    if (typeof res.exitCode !== 'number' || res.exitCode !== 0) return null
    const lines = typeof res.stdout === 'string' ? res.stdout.split(/\r?\n/) : []
    for (const line of lines) {
      const trimmed = line.trim()
      if (trimmed.length > 0) return trimmed
    }
    return null
  } catch {
    return null
  }
}

/** 候选序 best-effort 检测: 逐候选 findCliOnPath, 单候选失败不影响其余(永不抛) */
export async function detectAudioCliCandidates(
  opts: { spawnImpl?: CliSpawnImpl; timeoutMs?: number } = {},
): Promise<AudioCliDetectionReport> {
  const candidates: AudioCliCandidateHit[] = []
  for (const name of AUDIO_CLI_CANDIDATES) {
    const path = await findCliOnPath(name, opts)
    candidates.push({ name, found: path !== null, path })
  }
  return { candidates, detected: candidates.filter((c) => c.found) }
}

/**
 * CLI 诊断(doctor 等价): 读当前配置 → 命令在位检测 → wavRequired 时 ffmpeg 在位检测
 * → issues 点名精确配置路径(nova.audio.cli.command / nova.audio.cli.args /
 * nova.audio.cli.wavRequired)+ suggestions 报告检测候选。只报告, 不修改配置。永不抛。
 */
export async function diagnoseAudioCli(
  opts: { spawnImpl?: CliSpawnImpl; homeDir?: string } = {},
): Promise<AudioCliDiagnostic> {
  const spawnOpts = { spawnImpl: opts.spawnImpl }
  const entry = getAudioCliEntry()
  const wavRequired = getAudioCliWavRequired()
  const issues: string[] = []
  const suggestions: string[] = []

  let command: string | null = null
  let commandFound = false
  let commandPath: string | null = null
  if (entry) {
    command = entry.command
    const expanded = expandTildePath(entry.command, opts.homeDir)
    commandPath = await findCliOnPath(expanded, spawnOpts)
    commandFound = commandPath !== null
    if (!commandFound) {
      issues.push(
        'cli command not found: ' + entry.command + ' (nova.audio.cli.command; place it in PATH or configure a full path)',
      )
    }
  }

  let ffmpegFound = false
  if (wavRequired) {
    const ffmpegPath = await findCliOnPath('ffmpeg', spawnOpts)
    ffmpegFound = ffmpegPath !== null
    if (!ffmpegFound) {
      issues.push(
        'wavRequired is enabled but ffmpeg was not found on PATH (nova.audio.cli.wavRequired needs ffmpeg for 16-bit WAV normalization)',
      )
    }
  }

  const report = await detectAudioCliCandidates(spawnOpts)
  if (report.detected.length > 0) {
    suggestions.push(
      'detected local CLIs: ' +
        report.detected.map((c) => c.name + ' @ ' + (c.path ?? '')).join(', ') +
        ' (configure nova.audio.cli.command and nova.audio.cli.args to use them; detection never changes configuration automatically)',
    )
  }

  return {
    configured: entry !== null,
    command,
    commandFound,
    commandPath,
    wavRequired,
    ffmpegFound,
    issues,
    suggestions,
  }
}