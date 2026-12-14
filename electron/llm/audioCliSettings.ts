/**
 * New World - 本地 CLI 转写回退配置(inc-344 入站语音理解面 / inc-345 预归一门控)
 * ═══════════════════════════════════════════════════════════════
 * openclaw 语音面的 CLI 回退纪律融合: provider 转写未配置或失败时,
 * 用户显式配置的 whisper 族本地 CLI(whisper-cli / whisper / whisper-ctranslate2 等)
 * 作为回退转写执行器。这里只存 CLI 可执行文件 + 参数模板(JSON 字符串数组)
 * + 预归一门控, 不存任何密钥 —— CLI 在本地执行, 攻击面仅限用户自己选择的命令。
 *
 * 缺省行为: command 未配置或 args 非法(JSON 解析失败/非字符串数组/空数组)
 * → getAudioCliEntry() null → hasAudioCliConfig() false → CLI 回退不执行(诚实降级);
 * 解析失败按未配置如实处理, 不猜测不补救。wavRequired 缺省 false(inc-344 原样直传
 * 行为; 开启需 PATH 有 ffmpeg —— whisper.cpp 仅 16-bit WAV 输入的兼容面)。
 * 与 audioSettings(inc-343)同构同纪律。
 * [inc-350] 语言提示 + 初始提示词面: nova.audio.cli.language / nova.audio.cli.prompt
 * (读取时归一: language 循 openclaw local-audio 主语言子标签纪律 zh-CN → zh)。
 * [inc-365] warning 级检查面支撑: getAudioCliArgsDiagnostic 诊断原语(args 已配置但无效检测)
 * + parseAudioCliArgs 有效性判定单一真源(getAudioCliEntry 与诊断面共用, 行为不变)。
 * [inc-367] getAudioCliArgsDiagnostic 扩展 emptyCount(合法数组中空串/纯空白元素计数)
 * —— args-empty-element 检查面原语支撑。
 */
import { ConfigStore } from '../core/ConfigStore'

const KEY_COMMAND = 'nova.audio.cli.command'
const KEY_ARGS = 'nova.audio.cli.args'
const KEY_WAV_REQUIRED = 'nova.audio.cli.wavRequired'
const KEY_LANGUAGE = 'nova.audio.cli.language'
const KEY_PROMPT = 'nova.audio.cli.prompt'
/** [inc-396] CLI 专用 VAD 分段模式('time'/'vad' 透传; 未设 = 跟随共享 providerSegmentMode —— 解耦面, inc-394 挂账闭环) */
const KEY_CLI_VAD_SEGMENT_MODE = 'nova.audio.cli.vadSegmentMode'
/** [inc-396] CLI 专用 VAD 噪声容差(dB); 未设或越界 [-90, -5] = 跟随共享有效值(显式 > 预设 > 默认常量) */
const KEY_CLI_VAD_NOISE_DB = 'nova.audio.cli.vadNoiseDb'
/** [inc-396] CLI 专用 VAD 最小静音时长(秒); 未设或越界 (0, 10] = 跟随共享有效值 */
const KEY_CLI_VAD_MIN_SILENCE_SECONDS = 'nova.audio.cli.vadMinSilenceSeconds'

export interface AudioCliEntry {
  /** CLI 可执行文件(PATH 名或完整路径) */
  command: string
  /** 参数模板; 支持 {{AudioPath}} / {{OutputDir}} / {{OutputBase}} / {{Language}} / {{Prompt}} 占位符字面替换 */
  args: string[]
  /** [inc-350] 语言提示(读取时归一主语言子标签, openclaw local-audio 纪律: zh-CN → zh); 空串 = 未配置 */
  language?: string
  /** [inc-350] 初始提示词(whisper --prompt 面); 空串 = 未配置 */
  prompt?: string
  /** [inc-396] CLI 专用 VAD 分段模式; 未设 = 跟随共享 providerSegmentMode(零回归) */
  vadSegmentMode?: 'vad' | 'time'
  /** [inc-396] CLI 专用 VAD 噪声容差(dB); 未设 = 跟随共享有效值 */
  vadNoiseDb?: number
  /** [inc-396] CLI 专用 VAD 最小静音时长(秒); 未设 = 跟随共享有效值 */
  vadMinSilenceSeconds?: number
}

/** [inc-350] 语言归一(openclaw local-audio 纪律): trim + 主语言子标签(zh-CN → zh; en_US → en); 不改大小写。非字符串/空 → 空串。 */
function normalizeLanguage(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  const trimmed = raw.trim()
  if (trimmed === '') return ''
  return trimmed.split(/[-_]/, 1)[0]
}

/** [inc-396] CLI 专用 VAD 分段模式诚实归一: 'vad'/'time' 透传; 其余 → undefined(跟随共享设置)。 */
function vadSegmentModeOrUndefined(value: unknown): 'vad' | 'time' | undefined {
  return value === 'vad' || value === 'time' ? value : undefined
}

/** [inc-396] CLI 专用 VAD 噪声容差诚实归一(与 audioSettings 同区间 [-90, -5]; 越界 = 跟随共享)。 */
function cliVadNoiseDbOrUndefined(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= -90 && value <= -5 ? value : undefined
}

/** [inc-396] CLI 专用 VAD 最小静音时长诚实归一(与 audioSettings 同区间 (0, 10]; 越界 = 跟随共享)。 */
function cliVadMinSilenceOrUndefined(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= 10 ? value : undefined
}

/** [inc-365] args JSON 字符串数组解析(有效性单一真源: getAudioCliEntry 与诊断面共用)。 */
function parseAudioCliArgs(raw: unknown): { ok: true; args: string[] } | { ok: false } {
  if (typeof raw !== 'string') return { ok: false }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return { ok: false }
  }
  if (!Array.isArray(parsed) || parsed.length === 0) return { ok: false }
  if (!parsed.every((a) => typeof a === 'string')) return { ok: false }
  return { ok: true, args: parsed as string[] }
}

export function getAudioCliEntry(): AudioCliEntry | null {
  try {
    const cs = ConfigStore.getInstance()
    const command = cs.get(KEY_COMMAND)
    const argsRaw = cs.get(KEY_ARGS)
    if (typeof command !== 'string' || command.trim() === '') return null
    const parsedArgs = parseAudioCliArgs(argsRaw)
    if (!parsedArgs.ok) return null
    const language = normalizeLanguage(cs.get(KEY_LANGUAGE))
    const promptRaw = cs.get(KEY_PROMPT)
    const prompt = typeof promptRaw === 'string' ? promptRaw.trim() : ''
    return {
      command: command.trim(),
      args: parsedArgs.args,
      language,
      prompt,
      // [inc-396] CLI 专用 VAD 旋钮(未设/非法 = undefined, 接线侧跟随共享有效值)
      vadSegmentMode: vadSegmentModeOrUndefined(cs.get(KEY_CLI_VAD_SEGMENT_MODE)),
      vadNoiseDb: cliVadNoiseDbOrUndefined(cs.get(KEY_CLI_VAD_NOISE_DB)),
      vadMinSilenceSeconds: cliVadMinSilenceOrUndefined(cs.get(KEY_CLI_VAD_MIN_SILENCE_SECONDS)),
    }
  } catch {
    return null
  }
}

/** [inc-365] args 原始诊断(doctor 检查面): present = 键为非空字符串(已配置); valid = 可解析为合法 JSON 字符串数组。
 * 静默失效检测依赖本原语 —— 检测只报告不改配置纪律下, 配置了但无效的 args 由 doctor 点名。
 * [inc-367] emptyCount 扩展: 合法数组中空串/纯空白元素计数(trim 口径与 present 一致; 仅 valid=true
 * 有意义, 无效格式优先计 0)—— 空 argv 元素原样传入 CLI 由 doctor 点名(检测只报告不改配置)。 */
export function getAudioCliArgsDiagnostic(): { present: boolean; valid: boolean; emptyCount: number } {
  try {
    const raw = ConfigStore.getInstance().get(KEY_ARGS)
    const present = typeof raw === 'string' && raw.trim() !== ''
    if (!present) return { present: false, valid: false, emptyCount: 0 }
    const parsed = parseAudioCliArgs(raw)
    if (!parsed.ok) return { present: true, valid: false, emptyCount: 0 }
    let emptyCount = 0
    for (const a of parsed.args) {
      if (a.trim() === '') emptyCount++
    }
    return { present: true, valid: true, emptyCount }
  } catch {
    return { present: false, valid: false, emptyCount: 0 }
  }
}

export function setAudioCliEntry(command: string, args: string[]): boolean {
  try {
    const cs = ConfigStore.getInstance()
    const safeArgs = Array.isArray(args) ? args : []
    cs.set(KEY_COMMAND, typeof command === 'string' ? command.trim() : '')
    cs.set(KEY_ARGS, JSON.stringify(safeArgs))
    return true
  } catch {
    return false
  }
}

/** 是否已显式配置了本地 CLI 转写回退 */
export function hasAudioCliConfig(): boolean {
  return getAudioCliEntry() !== null
}

/** [inc-345] 是否开启 16-bit WAV 预归一(whisper.cpp 兼容面; 缺省 false 如实) */
export function getAudioCliWavRequired(): boolean {
  try {
    const cs = ConfigStore.getInstance()
    return cs.get(KEY_WAV_REQUIRED) === true
  } catch {
    return false
  }
}

/** [inc-345] 写入预归一门控(非 true 一律存 false —— 严格布尔, 不猜测) */
export function setAudioCliWavRequired(value: boolean): boolean {
  try {
    const cs = ConfigStore.getInstance()
    cs.set(KEY_WAV_REQUIRED, value === true)
    return true
  } catch {
    return false
  }
}