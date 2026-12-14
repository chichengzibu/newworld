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
 */
import { ConfigStore } from '../core/ConfigStore'

const KEY_COMMAND = 'nova.audio.cli.command'
const KEY_ARGS = 'nova.audio.cli.args'
const KEY_WAV_REQUIRED = 'nova.audio.cli.wavRequired'
const KEY_LANGUAGE = 'nova.audio.cli.language'
const KEY_PROMPT = 'nova.audio.cli.prompt'

export interface AudioCliEntry {
  /** CLI 可执行文件(PATH 名或完整路径) */
  command: string
  /** 参数模板; 支持 {{AudioPath}} / {{OutputDir}} / {{OutputBase}} / {{Language}} / {{Prompt}} 占位符字面替换 */
  args: string[]
  /** [inc-350] 语言提示(读取时归一主语言子标签, openclaw local-audio 纪律: zh-CN → zh); 空串 = 未配置 */
  language?: string
  /** [inc-350] 初始提示词(whisper --prompt 面); 空串 = 未配置 */
  prompt?: string
}

/** [inc-350] 语言归一(openclaw local-audio 纪律): trim + 主语言子标签(zh-CN → zh; en_US → en); 不改大小写。非字符串/空 → 空串。 */
function normalizeLanguage(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  const trimmed = raw.trim()
  if (trimmed === '') return ''
  return trimmed.split(/[-_]/, 1)[0]
}

export function getAudioCliEntry(): AudioCliEntry | null {
  try {
    const cs = ConfigStore.getInstance()
    const command = cs.get(KEY_COMMAND)
    const argsRaw = cs.get(KEY_ARGS)
    if (typeof command !== 'string' || command.trim() === '') return null
    if (typeof argsRaw !== 'string') return null
    let parsed: unknown
    try {
      parsed = JSON.parse(argsRaw)
    } catch {
      return null
    }
    if (!Array.isArray(parsed) || parsed.length === 0) return null
    if (!parsed.every((a) => typeof a === 'string')) return null
    const language = normalizeLanguage(cs.get(KEY_LANGUAGE))
    const promptRaw = cs.get(KEY_PROMPT)
    const prompt = typeof promptRaw === 'string' ? promptRaw.trim() : ''
    return { command: command.trim(), args: parsed as string[], language, prompt }
  } catch {
    return null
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