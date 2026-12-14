/**
 * New World - electron/channel/InboundAudioOffload (inc-343 入站语音理解面)
 * ═══════════════════════════════════════════════════════════════
 * openclaw 入站语音转写纪律的融合等价(取证 inc324-openclaw-media-understanding-doc.md):
 *  - provider 优先: openclaw audio provider 优先 → 本地 whisper CLI 回退; 本方首轮为
 *    provider 面(显式 audioSettings 门控), 本地 CLI 面挂账;
 *  - 空/损坏守卫: openclaw 音频 <1024 字节视为空/损坏直接跳过(固定占位转写); 本方
 *    reader 同量级拒绝(success:false), 事实行覆盖信息面, 不伪造占位转写;
 *  - 保守封顶: maxBytes 20MB / timeoutSeconds 60 / 张数封顶 —— openclaw audio 按能力
 *    键同口径; maxChars: openclaw audio 未设, 本方保守取 500(与 inc-342 图片面同口径, 如实声明);
 *  - 诚实降级: 转写失败/超时/空文本 → 跳过(事实行兜底), 永不编造转写内容。
 *
 * 【设计】纯函数 + 注入缝: reader 根守卫 + 白名单 + 字节界; split 单读单遍(零双读);
 * transcribe 逐项超时(Promise.race); format 文本化。语言提示 / wav 转码 / echoTranscript 挂账。
 * 超时助手与 positiveIntOr 为 inc-342 InboundMediaOffload 同构重复(跨模块小助手如实重复)。
 */

import { readFile, stat } from 'node:fs/promises'
import * as path from 'node:path'
import { resolveInboundMediaPath } from './InboundMediaReader'
import { mediaFactLabel } from './InboundMediaUnderstanding'

/** 音频扩展名白名单 → mime(OpenAI 兼容转写面兼容格式; .silk/.amr 等挂账, 如实排除) */
const AUDIO_MIME_BY_EXTENSION: Readonly<Record<string, string>> = {
  '.oga': 'audio/ogg',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/ogg',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.flac': 'audio/flac',
  '.webm': 'audio/webm',
}

/** 空/损坏守卫下限(openclaw audio <1024 字节跳过等价) */
export const INBOUND_AUDIO_MIN_BYTES = 1024
/** 单文件字节上限(openclaw audio maxBytes 20MB 等价) */
export const INBOUND_AUDIO_MAX_BYTES = 20 * 1024 * 1024
/** 卸载转写张数上限(inc-342 图片面同纪律) */
export const INBOUND_AUDIO_OFFLOAD_MAX_COUNT = 3
/** 单文件转写超时(openclaw audio timeoutSeconds 60 等价) */
export const INBOUND_AUDIO_OFFLOAD_TIMEOUT_MS = 60_000
/** 转写文本上限(openclaw audio maxChars 未设; 保守取 500, 如实声明) */
export const INBOUND_AUDIO_OFFLOAD_MAX_CHARS = 500

/** [inc-385] 单条失败原因文本上限(openclaw detail line 200 字符纪律 + wacrm#8 200 字符封顶等价; 超出截断) */
export const INBOUND_AUDIO_FAILURE_ERROR_MAX_CHARS = 200
/** [inc-388] 部分结果披露字符帽: 部分文本与 error 同量级截断(openclaw marker 预算纪律等价) */
export const INBOUND_AUDIO_FAILURE_PARTIAL_MAX_CHARS = 200
/** [inc-385] 失败告知行数上限(openclaw MAX_SKIPPED_FILE_MARKERS 预算纪律等价; 本模块 maxCount 3 即天花板, 溢出折叠中性汇总) */
export const INBOUND_AUDIO_FAILURE_NOTICE_MAX = 3
/** [inc-386] 分块面候选超时(分块逐段转写需超 60s 单候选 race 的余量; gbrain 长音频处理同量级, 如实声明偏离) */
export const INBOUND_AUDIO_OFFLOAD_CHUNKED_TIMEOUT_MS = 300_000

export interface InboundAudioReadOk {
  success: true
  /** [inc-398] 根守卫后源文件绝对路径(sidecar 字幕产物落盘定位面; 生产 reader 必附, 测试替身可缺省) */
  data: { bytes: Uint8Array; fileName: string; mime: string; size: number; sourcePath?: string }
}
export interface InboundAudioReadErr {
  success: false
  error: string
}
export type InboundAudioReadResult = InboundAudioReadOk | InboundAudioReadErr

/**
 * 入站语音读取: 根守卫 → 音频白名单 → 常规文件 → 字节界 [MIN, MAX] → bytes。
 * 全部拒绝形态 success:false + error(不抛) —— <1024B 视为空/损坏(openclaw 等价)。
 */
export async function readInboundAudioFile(params: { root: string; filePath: string }): Promise<InboundAudioReadResult> {
  const target = resolveInboundMediaPath(params.root, params.filePath)
  if (!target) return { success: false, error: 'path is outside the inbound media root' }
  const ext = path.extname(target).toLowerCase()
  const mime = AUDIO_MIME_BY_EXTENSION[ext]
  if (!mime) return { success: false, error: 'unsupported audio type for transcription' }
  try {
    const info = await stat(target)
    if (!info.isFile()) return { success: false, error: 'not a regular file' }
    if (info.size < INBOUND_AUDIO_MIN_BYTES) return { success: false, error: 'audio below minimum size (empty or corrupt)' }
    if (info.size > INBOUND_AUDIO_MAX_BYTES) return { success: false, error: 'audio exceeds transcription size limit' }
    const bytes = await readFile(target)
    if (bytes.length < INBOUND_AUDIO_MIN_BYTES) return { success: false, error: 'audio below minimum size (empty or corrupt)' }
    if (bytes.length > INBOUND_AUDIO_MAX_BYTES) return { success: false, error: 'audio exceeds transcription size limit' }
    return { success: true, data: { bytes, fileName: path.basename(target), mime, size: bytes.length, sourcePath: target } }
  } catch {
    return { success: false, error: 'audio file is not readable' }
  }
}

/** 卸载候选(未转写语音: label 展示面 + bytes 转写面) */
export interface InboundAudioOffloadCandidate {
  label: string
  bytes: Uint8Array
  fileName: string
  mime: string
  /** [inc-398] 源文件绝对路径(音频面 = 入站语音文件; 视频音轨面 = 原视频文件 —— 字幕产物 sidecar 定位; 缺省 = 产物不落盘诚实跳过) */
  sourcePath?: string
}

export interface SplitInboundAudioResult {
  /** 卸载候选集(按读取顺序; 封顶 INBOUND_AUDIO_OFFLOAD_MAX_COUNT, 提前退出) */
  candidates: InboundAudioOffloadCandidate[]
}

function positiveIntOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback
}

/**
 * 单读单遍采集(openclaw 附件选择纪律等价): 语音事实逐张读取(根守卫 + 白名单 + 字节界),
 * 读取成功 → 候选; 读取失败诚实跳过(不占额); 非语音/缺 path 忽略; 张数封顶提前退出。
 */
export async function splitInboundAudio(params: {
  media: unknown
  root?: string
  maxCount?: number
  read?: typeof readInboundAudioFile
}): Promise<SplitInboundAudioResult> {
  const out: InboundAudioOffloadCandidate[] = []
  const root = typeof params.root === 'string' ? params.root.trim() : ''
  if (!root || !Array.isArray(params.media)) return { candidates: out }
  const maxCount = Math.min(
    positiveIntOr(params.maxCount, INBOUND_AUDIO_OFFLOAD_MAX_COUNT),
    INBOUND_AUDIO_OFFLOAD_MAX_COUNT,
  )
  const read = params.read ?? readInboundAudioFile
  for (const item of params.media) {
    if (out.length >= maxCount) break
    if (item === null || typeof item !== 'object') continue
    const fact = item as Record<string, unknown>
    if (fact.kind !== 'audio') continue
    const p = typeof fact.path === 'string' ? fact.path.trim() : ''
    if (!p) continue
    const result = await read({ root, filePath: p })
    if (!result.success) continue
    out.push({
      label: mediaFactLabel(fact),
      bytes: result.data.bytes,
      fileName: result.data.fileName,
      mime: result.data.mime,
      // [inc-398] 源路径携带(条件扩展: 测试替身无 sourcePath 时候选形状零回归)
      ...(result.data.sourcePath ? { sourcePath: result.data.sourcePath } : {}),
    })
  }
  return { candidates: out }
}

/** 转写执行器缝: 候选 → 转写文本(单测 DI; 生产接线 LlmClient.transcribeAudio) */
export type InboundAudioTranscriber = (candidate: InboundAudioOffloadCandidate) => Promise<string>

/** [inc-385] 转写失败事实(label 展示面 + error 原因面; transcribeInboundAudio onFailure 收集缝) */
export interface InboundAudioFailure {
  label: string
  error: string
  /** [inc-388] 部分结果披露: 分块失败前已得文本(可选, 有界截断) */
  partialContent?: string
  /** [inc-390] 条目名词(缺省语音; 视频音轨转写面置 video, 渲染侧据此选词) */
  itemNoun?: string
  /** [inc-391] 失败阶段面(缺省 transcription → 转写失败文案; 视频音轨抽取面置 extraction → 音轨抽取失败文案; kind 全量枚举契约另挂账) */
  stage?: string
}

function withOffloadTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error('入站语音转写超时 ' + ms + 'ms')), ms)
  })
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer)
  })
}

/**
 * Realm-safe Uint8Array check: in the jsdom test realm the global Uint8Array and the
 * node-realm Buffer are cross-realm, so instanceof empirically fails; the internal-slot
 * tag of Object.prototype.toString is realm-independent (probe-strings-inc343).
 * Cross-module helper honestly duplicated with AudioTranscription (inc-343 discipline).
 */
function isUint8ArrayBytes(value: unknown): value is Uint8Array {
  return value instanceof Uint8Array || Object.prototype.toString.call(value) === '[object Uint8Array]'
}

/**
 * 逐项转写(openclaw 模型失败/超时回退纪律等价): 失败/超时/空转写 → 诚实跳过;
 * maxChars 截断; maxCount 封顶; 不抛(调用方拿到的永远是可用结果)。
 */
export async function transcribeInboundAudio(params: {
  candidates: InboundAudioOffloadCandidate[]
  transcribe: InboundAudioTranscriber
  timeoutMs?: number
  maxChars?: number
  maxCount?: number
  /** [inc-385] 失败披露缝: 失败/超时逐项回调一次(空转写非失败, 保持跳过); 生产接线收集为告知行 */
  onFailure?: (failure: InboundAudioFailure) => void
}): Promise<Array<{ label: string; transcript: string }>> {
  const out: Array<{ label: string; transcript: string }> = []
  if (!Array.isArray(params.candidates)) return out
  const timeoutMs = positiveIntOr(params.timeoutMs, INBOUND_AUDIO_OFFLOAD_TIMEOUT_MS)
  const maxChars = positiveIntOr(params.maxChars, INBOUND_AUDIO_OFFLOAD_MAX_CHARS)
  const maxCount = Math.min(
    positiveIntOr(params.maxCount, INBOUND_AUDIO_OFFLOAD_MAX_COUNT),
    INBOUND_AUDIO_OFFLOAD_MAX_COUNT,
  )
  for (const candidate of params.candidates) {
    if (out.length >= maxCount) break
    if (candidate === null || typeof candidate !== 'object') continue
    const bytes = candidate.bytes
    if (!isUint8ArrayBytes(bytes) || bytes.length === 0) continue
    try {
      const raw = await withOffloadTimeout(params.transcribe(candidate), timeoutMs)
      const text = typeof raw === 'string' ? raw.trim() : ''
      if (!text) continue
      out.push({
        label:
          typeof candidate.label === 'string' && candidate.label.trim() ? candidate.label.trim() : '未知资源',
        transcript: text.slice(0, maxChars),
      })
    } catch (err) {
      // 失败/超时/空转写 → 诚实跳过(事实行兜底), 永不编造
      // [inc-385] 失败披露: 收集失败事实交调用方生成告知行(openclaw marker 纪律:
      // 失败不静默消失, 成为有界模型可见提示); 空转写非失败, 保持跳过。
      if (params.onFailure) {
        const message = err instanceof Error && err.message ? err.message : String(err ?? '')
        // [inc-388] 部分结果披露: transcribe 回调在抛出错误上挂 partialContent → 收集披露
        const errObj = err as { partialContent?: unknown } | null | undefined
        const partial =
          errObj && typeof errObj.partialContent === 'string' ? errObj.partialContent.trim() : ''
        params.onFailure({
          label:
            typeof candidate.label === 'string' && candidate.label.trim() ? candidate.label.trim() : '未知资源',
          error: message || 'transcription failed',
          ...(partial ? { partialContent: partial.slice(0, INBOUND_AUDIO_FAILURE_PARTIAL_MAX_CHARS) } : {}),
        })
      }
    }
  }
  return out
}

/**
 * 转写结果 → 理解行(纯函数): 空结果 → 空串(诚实不编造)。
 * 形态: [入站语音理解] 语音 a.opus: 转写文本 / ...
 */
export function formatInboundAudioUnderstanding(
  results: Array<{ label: string; transcript: string }>,
): string {
  if (!Array.isArray(results) || results.length === 0) return ''
  const parts: string[] = []
  for (const item of results) {
    if (item === null || typeof item !== 'object') continue
    const transcript = typeof item.transcript === 'string' ? item.transcript.trim() : ''
    if (!transcript) continue
    const label = typeof item.label === 'string' && item.label.trim() ? item.label.trim() : '未知资源'
    parts.push('语音 ' + label + ': ' + transcript)
  }
  if (parts.length === 0) return ''
  return '[入站语音理解] ' + parts.join(' / ')
}

/**
 * [inc-385] 失败列表 → 告知行(纯函数): 空列表 → 空串(诚实不编造)。
 * 形态: [入站语音失败提示] 语音 a.opus: 转写失败: <原因> / ...
 * [inc-391] stage=extraction 面: 视频 a.mp4: 音轨抽取失败: <原因>(阶段选词, 纪律同构; 去重键含 stage)
 * 纪律(openclaw media-understanding marker 族 + wacrm#8, 取证 inc385-*):
 *  - 单条原因 200 字符截断(openclaw detail line / wacrm 200 字符封顶; 错误文本已在生成侧截断, 此为第二道保险);
 *  - 同 (label, 原因) 去重聚合(×N) —— openclaw 原因归一 / 分类签名纪律(文案微变稳定);
 *  - 溢出折叠中性汇总 —— openclaw MAX_SKIPPED_FILE_MARKERS 预算纪律(junk 不撑爆提示词);
 *  - 告知行模型可见不进存档回合 —— openclaw marker 同纪律(本项目 textParts 仅入 userContent)。
 */
export function formatInboundAudioFailureNotice(failures: InboundAudioFailure[]): string {
  if (!Array.isArray(failures) || failures.length === 0) return ''
  const entries: Array<{ label: string; error: string; count: number; partialContent?: string; itemNoun?: string; stage?: string }> = []
  for (const item of failures) {
    if (item === null || typeof item !== 'object') continue
    const error = typeof item.error === 'string' ? item.error.trim() : ''
    if (!error) continue
    const label =
      typeof item.label === 'string' && item.label.trim() ? item.label.trim() : '未知资源'
    const clipped = error.slice(0, INBOUND_AUDIO_FAILURE_ERROR_MAX_CHARS)
      // [inc-391] stage 归一(仅认 extraction; 其余视同缺省 transcription 面)
      const stage =
        typeof item.stage === 'string' && item.stage.trim() === 'extraction' ? 'extraction' : undefined
      // [inc-391] 去重键含 stage: 跨阶段同因失败不误并(转写失败与音轨抽取失败分立)
      const existing = entries.find((e) => e.label === label && e.error === clipped && e.stage === stage)
      if (existing) {
        existing.count += 1
      } else {
        const partial =
          typeof item.partialContent === 'string' && item.partialContent.trim()
            ? item.partialContent.trim().slice(0, INBOUND_AUDIO_FAILURE_PARTIAL_MAX_CHARS)
            : undefined
        const itemNoun =
          typeof item.itemNoun === 'string' && item.itemNoun.trim() === 'video' ? 'video' : undefined
        entries.push({ label, error: clipped, count: 1, ...(partial ? { partialContent: partial } : {}), ...(itemNoun ? { itemNoun } : {}), ...(stage ? { stage } : {}) })
    }
  }
  if (entries.length === 0) return ''
  const shown = entries.slice(0, INBOUND_AUDIO_FAILURE_NOTICE_MAX)
  const parts = shown.map((entry) => {
    const suffix = entry.count > 1 ? ' (×' + String(entry.count) + ')' : ''
    const partial = entry.partialContent ? ' (部分已得: ' + entry.partialContent + ')' : ''
    // [inc-391] 阶段选词: extraction → 音轨抽取失败(抽取面); 缺省 → 转写失败(转写面, 文案不变零回归)
    const verb = entry.stage === 'extraction' ? '音轨抽取失败: ' : '转写失败: '
    return (entry.itemNoun === 'video' ? '视频 ' : '语音 ') + entry.label + ': ' + verb + entry.error + partial + suffix
  })
  const overflow = entries.length - shown.length
  if (overflow > 0) parts.push('还有 ' + String(overflow) + ' 条语音失败提示未展示')
  return '[入站语音失败提示] ' + parts.join(' / ')
}
