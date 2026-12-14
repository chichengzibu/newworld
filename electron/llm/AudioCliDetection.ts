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
 * inc-349: issues/suggestions 升级为结构化 findings(openclaw health-contract 等价:
 *   checkId/severity/message/path/fixHint/category; 替换而非并存, 单一真源)。
 * inc-350: placeholder-unset doctor 检查(args 引用 {{Language}}/{{Prompt}} 但未配置 → info finding)。
 * type-only import + 函数声明调用期解析, 循环 import 安全。
 * 生产暴露面(Settings 诊断按钮 / 启动检查)需 IPC 注册 —— 与三守卫登记面
 * 一并挂账; 本轮为已测试的主进程面 + 转写执行路径的 doctor 级错误增强。
 * inc-365: warning 级检查面 —— args-invalid-format(已配置但无效格式静默禁用) + config-value-unused
 * (language/prompt 已配置但模板未引用静默不生效); warning 档从预留到产出, category 独立维度解耦兑现。
 * inc-367: args 空元素检查面 —— args-empty-element(合法数组中空串/纯空白元素原样传入 CLI 点名;
 * emptyCount 原语扩展循 inc-365 诊断面; warning + recommended 定级循 openclaw 配置了但可疑 = warning)。
 * inc-368: docsUrl 字段面 —— AudioCliFinding 可选 docsUrl(openclaw HealthFinding.docsUrl 契约等价;
 * checkId → 仓库内版本化调研报告 GitHub URL 映射; 渲染端 target=_blank 交系统浏览器既有约定)。
 */
import * as os from 'node:os'
import { defaultSpawnCli } from './AudioCliTranscription'
import type { CliSpawnImpl } from './AudioCliTranscription'
import { getAudioCliArgsDiagnostic, getAudioCliEntry, getAudioCliWavRequired } from './audioCliSettings'

/** CLI 在位检测超时(毫秒)—— where/which 为快速命令, 5s 已宽裕 */
export const AUDIO_CLI_DETECT_TIMEOUT_MS = 5_000

/** 检测候选序(openclaw 自动检测序 whisper 族等价: whisper-cli → whisper Python) */
export const AUDIO_CLI_CANDIDATES: readonly string[] = ['whisper-cli', 'whisper']

/** [inc-368] 调研报告基 URL(docs-as-code: 调研报告随仓库版本化, GitHub blob URL) */
const AUDIO_CLI_DOCS_BASE_URL = 'https://github.com/chichengzibu/newworld/blob/master/docs/release/'

/** [inc-368] checkId → 调研报告映射(openclaw doctor-browser finding docsUrl 实例等价;
 * 未映射 checkId 为 undefined → 渲染端不渲染链接, 前向兼容) */
const AUDIO_CLI_CHECK_DOCS_URLS: Record<string, string> = {
  'audio-cli/command-not-found': AUDIO_CLI_DOCS_BASE_URL + 'research-audio-cli-detection-doctor-2026-12-14.md',
  'audio-cli/ffmpeg-not-found': AUDIO_CLI_DOCS_BASE_URL + 'research-ffmpeg-voice-opus-2026-12-14.md',
  'audio-cli/placeholder-unset': AUDIO_CLI_DOCS_BASE_URL + 'research-audio-cli-language-prompt-placeholders-2026-12-14.md',
  'audio-cli/args-invalid-format': AUDIO_CLI_DOCS_BASE_URL + 'research-warning-level-checks-2026-12-14.md',
  'audio-cli/config-value-unused': AUDIO_CLI_DOCS_BASE_URL + 'research-warning-level-checks-2026-12-14.md',
  'audio-cli/args-empty-element': AUDIO_CLI_DOCS_BASE_URL + 'research-args-empty-element-check-2026-12-14.md',
  'audio-cli/candidates-detected': AUDIO_CLI_DOCS_BASE_URL + 'research-audio-cli-detection-doctor-2026-12-14.md',
}

/** [inc-368] docsUrl 查询(未映射 checkId 返回 undefined; 渲染端 v-if 前向兼容) */
function audioCliDocsUrl(checkId: string): string | undefined {
  return AUDIO_CLI_CHECK_DOCS_URLS[checkId]
}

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

/** finding 严重度(openclaw health-contract 等价: info = 建议, warning = 预留, error = 需处理)。 */
export type AudioCliFindingSeverity = 'info' | 'warning' | 'error'

/** 操作者优先级(openclaw category 等价: 独立于 severity, 供过滤; historical = 预留)。 */
export type AudioCliFindingCategory = 'fix-now' | 'recommended' | 'historical'

/** 结构化 finding(openclaw health-contract 等价: 稳定 checkId + severity + message + 精确配置路径 + fixHint; 检测只报告, 不改配置)。 */
export interface AudioCliFinding {
  /** 稳定 id(audio-cli/command-not-found 等) —— 过滤与白名单面(openclaw checkId 纪律) */
  checkId: string
  severity: AudioCliFindingSeverity
  /** 问题陈述(doctor 纪律: 点名问题, 不发明命令) */
  message: string
  /** 精确配置路径(可用时); 无配置路径为 null */
  path: string | null
  /** 具体下一步(openclaw fixHint 纪律: detection never changes configuration automatically) */
  fixHint: string
  /** 操作者优先级(openclaw category 等价) */
  category: AudioCliFindingCategory
  /** [inc-368] docs 链接(openclaw HealthFinding.docsUrl 契约等价; 可选, 指向仓库内版本化调研报告) */
  docsUrl?: string
}

/** CLI 诊断结果(doctor 面: 结构化 findings 清单, 只报告不自动应用) */
export interface AudioCliDiagnostic {
  /** 是否已显式配置 CLI 转写 */
  configured: boolean
  /** 配置的命令(~ 展开前原文); 未配置为 null */
  command: string | null
  /** 配置的命令是否在 PATH 在位(未配置为 false) */
  commandFound: boolean
  /** 在位完整路径(未配置/不在位为 null) */
  commandPath: string | null
  /** 预归一门控(nova.audio.cli.wavRequired) */
  wavRequired: boolean
  /** ffmpeg 是否在位(wavRequired 关闭时不检查, 为 false) */
  ffmpegFound: boolean
  /** 结构化 findings 清单(openclaw health-contract 等价; 健康为空) */
  findings: AudioCliFinding[]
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
 * → 结构化 findings(checkId + severity + message + path + fixHint + category)。只报告,
 * 不修改配置。永不抛。
 *
 * inc-349 openclaw health-contract 等价: issues/suggestions 升级为结构化 findings;
 * candidates-detected info finding 仅在 !commandFound 时产出(openclaw fixHint 纪律:
 * 无需动作不发 finding —— 命令已在位时候选建议是噪音, 健康 = findings 为空)。
 */
export async function diagnoseAudioCli(
  opts: { spawnImpl?: CliSpawnImpl; homeDir?: string } = {},
): Promise<AudioCliDiagnostic> {
  const spawnOpts = { spawnImpl: opts.spawnImpl }
  const entry = getAudioCliEntry()
  const wavRequired = getAudioCliWavRequired()
  const findings: AudioCliFinding[] = []

  let command: string | null = null
  let commandFound = false
  let commandPath: string | null = null
  if (entry) {
    command = entry.command
    const expanded = expandTildePath(entry.command, opts.homeDir)
    commandPath = await findCliOnPath(expanded, spawnOpts)
    commandFound = commandPath !== null
    if (!commandFound) {
      findings.push({
        checkId: 'audio-cli/command-not-found',
        severity: 'error',
        message: 'cli command not found: ' + entry.command + ' (place it in PATH or configure a full path)',
        path: 'nova.audio.cli.command',
        fixHint: 'place ' + entry.command + ' in PATH or configure nova.audio.cli.command with a full path (detection never changes configuration automatically)',
        docsUrl: audioCliDocsUrl('audio-cli/command-not-found'),
        category: 'fix-now',
      })
    }
  }

  let ffmpegFound = false
  if (wavRequired) {
    const ffmpegPath = await findCliOnPath('ffmpeg', spawnOpts)
    ffmpegFound = ffmpegPath !== null
    if (!ffmpegFound) {
      findings.push({
        checkId: 'audio-cli/ffmpeg-not-found',
        severity: 'error',
        message: 'wavRequired is enabled but ffmpeg was not found on PATH (16-bit WAV normalization needs ffmpeg)',
        path: 'nova.audio.cli.wavRequired',
        fixHint: 'install ffmpeg on PATH or disable nova.audio.cli.wavRequired (detection never changes configuration automatically)',
        docsUrl: audioCliDocsUrl('audio-cli/ffmpeg-not-found'),
        category: 'fix-now',
      })
    }
  }

  // [inc-365] args 无效格式检查: args 已配置(非空串)但非合法 JSON 字符串数组 → 当前按未配置处理,
  // CLI 回退静默不执行(诚实降级但用户不可知; doctor 点名精确配置键)。warning 级定级循 openclaw
  // doctor-model-reference-check 语义: 配置了但可疑 = warning(系统降级存活不硬失败, 严格于 error)。
  const argsDiag = getAudioCliArgsDiagnostic()
  if (argsDiag.present && !argsDiag.valid) {
    findings.push({
      checkId: 'audio-cli/args-invalid-format',
      severity: 'warning',
      message: 'nova.audio.cli.args is set but not a valid JSON string array (treated as unconfigured; CLI fallback will not run)',
      path: 'nova.audio.cli.args',
      fixHint: 'set nova.audio.cli.args as a JSON string array (e.g. ["-m", "model.bin"]) or clear the key (detection never changes configuration automatically)',
      docsUrl: audioCliDocsUrl('audio-cli/args-invalid-format'),
      category: 'fix-now',
    })
  }

  // [inc-367] args 空元素检查: args 合法但含空串/纯空白元素 → 原样传入 CLI。
  // openclaw doctor 纪律「配置了但可疑 = warning」(转写功能存活; 空 argv 元素 OS 层面合法,
  // 但对解释位置参数/文件名的 CLI 行为不可预测); recommended: 建议清理而非意图失效
  // (不同于 args-invalid-format 的 fix-now —— 彼为配置被静默禁用)。
  if (argsDiag.present && argsDiag.valid && argsDiag.emptyCount > 0) {
    findings.push({
      checkId: 'audio-cli/args-empty-element',
      severity: 'warning',
      message: 'nova.audio.cli.args contains ' + argsDiag.emptyCount + ' empty or whitespace-only element(s) (the values are passed to the CLI verbatim)',
      path: 'nova.audio.cli.args',
      fixHint: 'remove the empty elements from the args template (detection never changes configuration automatically)',
      docsUrl: audioCliDocsUrl('audio-cli/args-empty-element'),
      category: 'recommended',
    })
  }

  // [inc-350] 占位符未配置检查: args 引用 {{Language}}/{{Prompt}} 但配置为空 → info finding
  // (转写时含占位符的整参数将被丢弃, openclaw languageArgs omit 纪律; doctor 点名精确配置键)
  if (entry) {
    const argsText = entry.args.join(' ')
    if (argsText.includes('{{Language}}') && (entry.language ?? '') === '') {
      findings.push({
        checkId: 'audio-cli/placeholder-unset',
        severity: 'info',
        message: 'args template references {{Language}} but nova.audio.cli.language is not set (the argument will be dropped at transcription time)',
        path: 'nova.audio.cli.language',
        fixHint: 'set nova.audio.cli.language (e.g. zh / en / auto) or remove {{Language}} from the args template (detection never changes configuration automatically)',
        docsUrl: audioCliDocsUrl('audio-cli/placeholder-unset'),
        category: 'recommended',
      })
    }
    if (argsText.includes('{{Prompt}}') && (entry.prompt ?? '') === '') {
      findings.push({
        checkId: 'audio-cli/placeholder-unset',
        severity: 'info',
        message: 'args template references {{Prompt}} but nova.audio.cli.prompt is not set (the argument will be dropped at transcription time)',
        path: 'nova.audio.cli.prompt',
        fixHint: 'set nova.audio.cli.prompt or remove {{Prompt}} from the args template (detection never changes configuration automatically)',
        docsUrl: audioCliDocsUrl('audio-cli/placeholder-unset'),
        category: 'recommended',
      })
    }
    // [inc-365] 配置值未使用检查: language/prompt 已配置但 args 未引用对应占位符 → 配置值静默不生效。
    // placeholder-unset 的镜像(彼为引用但未配置, 此为配置但未引用); warning 级定级循 openclaw 目录警告参照
    // (配置值不生效家族); 双变体循 placeholder-unset 先例; recommended: 转写功能存活仅提示词面未生效。
    if ((entry.language ?? '') !== '' && !argsText.includes('{{Language}}')) {
      findings.push({
        checkId: 'audio-cli/config-value-unused',
        severity: 'warning',
        message: 'nova.audio.cli.language is set but the args template does not reference {{Language}} (the language will not be passed to the CLI)',
        path: 'nova.audio.cli.language',
        fixHint: 'add {{Language}} to the args template or clear nova.audio.cli.language (detection never changes configuration automatically)',
        docsUrl: audioCliDocsUrl('audio-cli/config-value-unused'),
        category: 'recommended',
      })
    }
    if ((entry.prompt ?? '') !== '' && !argsText.includes('{{Prompt}}')) {
      findings.push({
        checkId: 'audio-cli/config-value-unused',
        severity: 'warning',
        message: 'nova.audio.cli.prompt is set but the args template does not reference {{Prompt}} (the prompt will not be passed to the CLI)',
        path: 'nova.audio.cli.prompt',
        fixHint: 'add {{Prompt}} to the args template or clear nova.audio.cli.prompt (detection never changes configuration automatically)',
        docsUrl: audioCliDocsUrl('audio-cli/config-value-unused'),
        category: 'recommended',
      })
    }
  }

  const report = await detectAudioCliCandidates(spawnOpts)
  if (!commandFound && report.detected.length > 0) {
    findings.push({
      checkId: 'audio-cli/candidates-detected',
      severity: 'info',
      message:
        'detected local CLIs: ' +
        report.detected.map((c) => c.name + ' @ ' + (c.path ?? '')).join(', '),
      path: 'nova.audio.cli.command',
      fixHint:
        'configure nova.audio.cli.command and nova.audio.cli.args to use them (detection never changes configuration automatically)',
      docsUrl: audioCliDocsUrl('audio-cli/candidates-detected'),
      category: 'recommended',
    })
  }

  return {
    configured: entry !== null,
    command,
    commandFound,
    commandPath,
    wavRequired,
    ffmpegFound,
    findings,
  }
}