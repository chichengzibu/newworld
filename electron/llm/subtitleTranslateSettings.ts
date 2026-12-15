/**
 * New World - 字幕翻译目标语言配置(inc-400 字幕翻译产物面)
 * ═══════════════════════════════════════════════════════════════
 * nova.audio.subtitle.translateTo: 本地 CLI 转写产出结构化字幕并 sidecar 落盘后,
 * 配置非空 → 以配置语言为目标经 LLM 逐行翻译 → 译文 sidecar 落盘(时间码不动)。
 * 缺省行为: 未配置/空串/非字符串/超长 → '' → 翻译面不执行(诚实降级, 零回归)。
 * 目标语言字符串原样进入译文文件名(路径非法字符由翻译内核剥离), 故此处只 trim + 长度帽。
 * 与 audioCliSettings(inc-344)同构同纪律: ConfigStore 明文, 不存任何密钥。
 */
import { ConfigStore } from '../core/ConfigStore'

const KEY_TARGET = 'nova.audio.subtitle.translateTo'

/** [inc-400] 目标语言字符串长度帽(文件名安全 + prompt 预算; 超长视同未配置 —— 诚实降级不截断) */
export const SUBTITLE_TRANSLATE_TARGET_MAX_CHARS = 32

/** [inc-400] 读取翻译目标语言: 非字符串/空/纯空白/超长 → ''(翻译面不执行); 正常 → trim 值。 */
export function getSubtitleTranslateTarget(): string {
  try {
    const raw = ConfigStore.getInstance().get(KEY_TARGET)
    if (typeof raw !== 'string') return ''
    const trimmed = raw.trim()
    if (trimmed === '') return ''
    if (trimmed.length > SUBTITLE_TRANSLATE_TARGET_MAX_CHARS) return ''
    return trimmed
  } catch {
    return ''
  }
}

/** [inc-400] 写入翻译目标语言(trim 后存储; 非字符串归一空串 = 关闭)。 */
export function setSubtitleTranslateTarget(target: string): boolean {
  try {
    const cs = ConfigStore.getInstance()
    const trimmed = typeof target === 'string' ? target.trim() : ''
    cs.set(KEY_TARGET, trimmed)
    return true
  } catch {
    return false
  }
}
