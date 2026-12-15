/**
 * New World - electron/channel/SubtitleTranslation (inc-400 字幕翻译产物面)
 * ═══════════════════════════════════════════════════════════════
 * 字幕生态融合取证(inc400-evidence-subtitle-translation.json): 时间码保持纪律为字幕工具族
 * 公认约束(srt translate timecode preserve 198 命中); LLM 逐行翻译 + 行数校验解析为真实实践
 * (103 命中); 目标语言译文 sidecar 为海量生态(6665 命中)。
 *
 * 【核心纪律 —— 时间码零接触】
 * 不让 LLM 翻译整份 SRT/VTT 文档(时间码易被改写), 而是: 提取内容行 → 逐行编号翻译 →
 * 行数校验(全有或全无) → 译文回注入原文档结构(时间码/cue 序号/WEBVTT 头逐字不动)。
 * 行数不符/解析失败/落盘冲突 → 诚实放弃(译文产物是增强面, 不打扰转写主链路)。
 *
 * 跨模块小助手如实重复: 内容行过滤与 AudioCliTranscription.subtitleContentToPlainText
 * 同口径(去空行/时间码行/SRT cue 序号/WEBVTT 头; NOTE 块等内容行保留翻译) —— inc-342 先例。
 */
import { stat, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import { subtitleArtifactExtension } from './InboundSubtitleArtifacts'
import { SUBTITLE_TRANSLATE_TARGET_MAX_CHARS } from '../llm/subtitleTranslateSettings'

/** 时间码行判定(AudioCliTranscription SUBTITLE_ARROW_RE 同口径, 跨模块小助手如实重复) */
const SUBTITLE_ARROW_RE = /-->/

/** [inc-400] 单次翻译内容行数帽(超出诚实放弃 —— prompt 预算与模型输出稳定性; LLM 字幕翻译实践同量级, 如实声明) */
export const SUBTITLE_TRANSLATE_MAX_LINES = 400
/** [inc-400] 翻译补全 maxTokens(行数帽 × 均值余量封顶; 完整披露面挂账) */
export const SUBTITLE_TRANSLATE_MAX_TOKENS = 4096

/** [inc-400] 翻译补全缝契约(生产 LlmClient.complete 包装; 单测 DI) */
export type SubtitleTranslateComplete = (prompt: string, opts: { maxTokens: number }) => Promise<string>

/**
 * [inc-400] 内容行提取(纯函数): 与 subtitleContentToPlainText 同过滤口径, 保留逐行顺序。
 * 跳过: 空行 / 时间码行(-->) / SRT cue 序号纯整数行 / WEBVTT 头行(vtt 格式)。
 */
export function extractSubtitleTextLines(content: string, format: 'srt' | 'vtt'): string[] {
  const out: string[] = []
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (trimmed === '') continue
    if (SUBTITLE_ARROW_RE.test(trimmed)) continue
    if (format === 'vtt' && trimmed.startsWith('WEBVTT')) continue
    if (format === 'srt' && /^\d+$/.test(trimmed)) continue
    out.push(trimmed)
  }
  return out
}

/**
 * [inc-400] 翻译 prompt 构建(纯函数): 编号列表 + 行数一致硬约束 + 禁编号禁评论禁空行。
 */
export function buildSubtitleTranslationPrompt(lines: string[], target: string): string {
  const numbered = lines.map((l, i) => (i + 1) + '. ' + l).join('\n')
  return [
    '将以下字幕行翻译成' + target + '。这是音频/视频内容经语音转写得到的字幕文本。',
    '要求:',
    '- 逐行翻译, 行数必须与输入一致(' + String(lines.length) + ' 行)。',
    '- 恰好输出 ' + String(lines.length) + ' 行, 每行对应一条, 不要编号, 不要评论, 不要空行。',
    '- 专有名词与数字照实翻译, 不增删内容。',
    '',
    numbered,
  ].join('\n')
}

/**
 * [inc-400] 译文解析(纯函数, 全有或全无): 去空行 → 剥离列表编号前缀('1. '/'1、'/'1) ' 等;
 * 数字紧跟非空白数字的 '3.5' 形态不剥离(?!) 守卫防误伤) → 行数与期望不符 → null(诚实放弃)。
 */
export function parseTranslatedLines(response: string, expectedCount: number): string[] | null {
  if (typeof response !== 'string') return null
  const raw = response.split(/\r?\n/).map((l) => l.trim()).filter((l) => l !== '')
  const stripped = raw.map((l) => l.replace(/^\d+\s*[.、)．](?!\d)\s*/, ''))
  if (stripped.length !== expectedCount) return null
  return stripped
}

/**
 * [inc-400] 译文回注入(纯函数, 全有或全无): 原文档逐行遍历, 内容行按序替换为译文,
 * 时间码/cue 序号/WEBVTT 头/空行逐字不动; 译文行数与内容行数不符 → null。
 * 行尾统一 '\n'(与 stitchSubtitleSegments 产出同构, 如实声明)。
 */
export function reinjectTranslatedSubtitle(original: string, translatedLines: string[], format: 'srt' | 'vtt'): string | null {
  const contentCount = extractSubtitleTextLines(original, format).length
  if (translatedLines.length !== contentCount) return null
  let idx = 0
  const outLines: string[] = []
  for (const line of original.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (trimmed === '') { outLines.push(line); continue }
    if (SUBTITLE_ARROW_RE.test(trimmed)) { outLines.push(line); continue }
    if (format === 'vtt' && trimmed.startsWith('WEBVTT')) { outLines.push(line); continue }
    if (format === 'srt' && /^\d+$/.test(trimmed)) { outLines.push(line); continue }
    outLines.push(translatedLines[idx])
    idx += 1
  }
  return outLines.join('\n')
}

/** [inc-400] 目标语言文件名安全化(纯函数): 剥离路径非法字符(Windows/POSIX 并集 \\ / : * ? " < > | + 控制字符 <32/127); 空 → ''。
 * 逐字符过滤实现(不用控制字符正则 —— no-control-regex 纪律等价且语义直白)。 */
export function sanitizeSubtitleTranslateTarget(target: string): string {
  if (typeof target !== 'string') return ''
  let out = ''
  for (const ch of target) {
    const code = ch.codePointAt(0) ?? 0
    if (code < 32 || code === 127) continue
    if ('\\/:*?"<>|'.includes(ch)) continue
    out += ch
  }
  return out.trim().slice(0, SUBTITLE_TRANSLATE_TARGET_MAX_CHARS)
}

export type SubtitleTranslationResult =
  | { ok: true; translatedPath: string }
  | { ok: false; error: string }

/**
 * [inc-400] 字幕翻译编排(永不抛): 提取内容行 → 行数帽守卫 → prompt → complete 缝 →
 * 行数校验 → 结构保持回注入 → 译文 sidecar 落盘(<基名>.<目标>.<ext>, 已存在不覆盖)。
 * 任一环节失败 → ok:false + error(调用方静默跳过, 增强面纪律)。
 */
export async function translateSubtitleArtifact(params: {
  subtitles: string
  artifactPath: string
  target: string
  complete: SubtitleTranslateComplete
}): Promise<SubtitleTranslationResult> {
  try {
    if (typeof params.subtitles !== 'string' || params.subtitles.trim() === '') {
      return { ok: false, error: 'no subtitle document to translate' }
    }
    const format = subtitleArtifactExtension(params.subtitles)
    const lines = extractSubtitleTextLines(params.subtitles, format)
    if (lines.length === 0) return { ok: false, error: 'no subtitle text lines to translate' }
    if (lines.length > SUBTITLE_TRANSLATE_MAX_LINES) {
      return { ok: false, error: 'subtitle lines exceed translation cap ' + String(SUBTITLE_TRANSLATE_MAX_LINES) }
    }
    const safeTarget = sanitizeSubtitleTranslateTarget(params.target)
    if (!safeTarget) return { ok: false, error: 'invalid translation target for artifact filename' }
    const ext = path.extname(params.artifactPath)
    const base = params.artifactPath.slice(0, params.artifactPath.length - ext.length)
    if (!base) return { ok: false, error: 'artifact path has no basename' }
    const translatedPath = base + '.' + safeTarget + (ext !== '' ? ext : format === 'vtt' ? '.vtt' : '.srt')
    const prompt = buildSubtitleTranslationPrompt(lines, safeTarget)
    const response = await params.complete(prompt, { maxTokens: SUBTITLE_TRANSLATE_MAX_TOKENS })
    const translated = parseTranslatedLines(response, lines.length)
    if (!translated) return { ok: false, error: 'translation line count mismatch' }
    const doc = reinjectTranslatedSubtitle(params.subtitles, translated, format)
    if (doc === null) return { ok: false, error: 'translated document reinject failed' }
    if (!doc.trim()) return { ok: false, error: 'translated document empty' }
    // 已存在不覆盖(inc-398 saveSubtitleArtifact 同纪律; stat 未命中放行至 writeFile —— ENOENT 非失败)
    const exists = await stat(translatedPath).then(() => true).catch(() => false)
    if (exists) return { ok: false, error: 'translated artifact already exists' }
    await writeFile(translatedPath, doc, 'utf8')
    return { ok: true, translatedPath }
  } catch (e) {
    return { ok: false, error: 'subtitle translation failed: ' + (e instanceof Error ? e.message : String(e)) }
  }
}
