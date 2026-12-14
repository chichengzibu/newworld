/**
 * New World - electron/channel/InboundVideoOffload (inc-389 视频抽帧理解面)
 * ═══════════════════════════════════════════════════════════════
 * openclaw video 能力方向融合(取证 inc324-openclaw-media-understanding-doc.md 活体):
 * openclaw 有视频理解能力(per-capability video + [Video] block + video_url 原生视频面
 * / provider plugin 面); 本方取抽帧方向 —— 均匀抽帧 + 帧集入视觉模型, 不依赖
 * video_url 端点, 通用视觉模型兼容(方向差异如实声明)。
 * 预算面取齐: timeoutSeconds 120(openclaw video 120 > image/audio 60); maxChars 500
 * (openclaw image/video 同口径); 输入尺寸帽 50MB(openclaw video maxBytes 50MB);
 * 帧数帽 4 为本方预算面(openclaw 原生视频面无帧数概念, 如实声明)。
 * 纪律同构: 单读单遍分拆(根守卫 + 常规文件 + 尺寸帽, 失败诚实跳过); 逐项超时
 * (Promise.race) + maxChars 截断 + 失败/超时/空描述诚实跳过(事实行兜底, 永不编造);
 * 暂存确定性清理(finally)。
 */
import { stat, mkdtemp, readFile, rm } from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { resolveInboundMediaPath } from './InboundMediaReader'
import { mediaFactLabel } from './InboundMediaUnderstanding'
import type { InboundAudioOffloadCandidate } from './InboundAudioOffload'

/** 视频理解条数上限(保守常量; openclaw attachments policy 同纪律) */
export const INBOUND_VIDEO_OFFLOAD_MAX_COUNT = 2
/** 单视频抽帧张数上限(本方抽帧预算面; openclaw 原生视频面无帧数概念) */
export const INBOUND_VIDEO_OFFLOAD_FRAMES_PER_VIDEO = 4
/** 单视频理解超时(openclaw video timeoutSeconds 120 等价 —— 长于 image/audio 60) */
export const INBOUND_VIDEO_OFFLOAD_TIMEOUT_MS = 120_000
/** 描述文本上限(openclaw image/video maxChars 500 同口径) */
export const INBOUND_VIDEO_OFFLOAD_MAX_CHARS = 500
/** 视频输入尺寸上限(openclaw video maxBytes 50MB 等价) */
export const INBOUND_VIDEO_OFFLOAD_MAX_BYTES = 50 * 1024 * 1024

/** 视频候选(根守卫后绝对路径: label 展示面 + videoPath 抽帧面) */
export interface InboundVideoCandidate {
  label: string
  videoPath: string
}

export interface SplitInboundVideosResult {
  candidates: InboundVideoCandidate[]
}

function positiveIntOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : fallback
}

/**
 * 单读单遍分拆(openclaw 附件选择/处置纪律等价): 视频事实逐个校验
 * (kind 过滤 + 根守卫 resolveInboundMediaPath + 常规文件 + 尺寸帽 50MB),
 * 校验失败诚实跳过(不占额); 非视频/缺 path 忽略; 封顶 offloadLimit。
 */
export async function splitInboundVideos(params: {
  media: unknown
  root?: string
  offloadLimit?: number
}): Promise<SplitInboundVideosResult> {
  const candidates: InboundVideoCandidate[] = []
  const root = typeof params.root === 'string' ? params.root.trim() : ''
  if (!root || !Array.isArray(params.media)) return { candidates }
  const limit = Math.min(
    positiveIntOr(params.offloadLimit, INBOUND_VIDEO_OFFLOAD_MAX_COUNT),
    INBOUND_VIDEO_OFFLOAD_MAX_COUNT,
  )
  for (const item of params.media) {
    if (candidates.length >= limit) break
    if (item === null || typeof item !== 'object') continue
    const fact = item as Record<string, unknown>
    if (fact.kind !== 'video') continue
    const p = typeof fact.path === 'string' ? fact.path.trim() : ''
    if (!p) continue
    const target = resolveInboundMediaPath(root, p)
    if (!target) continue
    try {
      const info = await stat(target)
      if (!info.isFile()) continue
      if (info.size > INBOUND_VIDEO_OFFLOAD_MAX_BYTES) continue
    } catch {
      continue
    }
    candidates.push({ label: mediaFactLabel(fact), videoPath: target })
  }
  return { candidates }
}

/** 视频理解结果(描述行) */
export interface InboundVideoUnderstandingResult {
  label: string
  description: string
}

/** 抽帧执行器缝(单测 DI; 生产接线 FfmpegMedia.extractVideoFrames): 视频路径 + 暂存目录 → 帧文件路径 */
export type InboundVideoFrameExtractor = (inputPath: string, outputDir: string) => Promise<string[]>
/** 理解执行器缝(单测 DI; 生产接线 visionComplete 帧集调用): 帧文件路径 → 描述文本 */
export type InboundVideoDescriber = (framePaths: string[]) => Promise<string>

function withOffloadTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`入站视频理解超时 ${ms}ms`)), ms)
  })
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer)
  })
}

/**
 * 逐项卸载理解(openclaw 模型失败/超时回退纪律等价): 每视频一次抽帧 + 一次描述;
 * 失败/超时/空描述 → 诚实跳过(事实行兜底); maxChars 截断; maxCount 封顶;
 * 暂存目录逐项 mkdtemp + finally 确定性清理; 不抛(调用方拿到的永远是可用结果)。
 */
export async function offloadInboundVideoDescriptions(params: {
  candidates: InboundVideoCandidate[]
  extractFrames: InboundVideoFrameExtractor
  describeFrames: InboundVideoDescriber
  stagingRoot?: string
  timeoutMs?: number
  maxChars?: number
  maxCount?: number
}): Promise<InboundVideoUnderstandingResult[]> {
  const out: InboundVideoUnderstandingResult[] = []
  if (!Array.isArray(params.candidates)) return out
  const timeoutMs = positiveIntOr(params.timeoutMs, INBOUND_VIDEO_OFFLOAD_TIMEOUT_MS)
  const maxChars = positiveIntOr(params.maxChars, INBOUND_VIDEO_OFFLOAD_MAX_CHARS)
  const maxCount = Math.min(
    positiveIntOr(params.maxCount, INBOUND_VIDEO_OFFLOAD_MAX_COUNT),
    INBOUND_VIDEO_OFFLOAD_MAX_COUNT,
  )
  for (const candidate of params.candidates) {
    if (out.length >= maxCount) break
    if (candidate === null || typeof candidate !== 'object') continue
    const videoPath = typeof candidate.videoPath === 'string' ? candidate.videoPath.trim() : ''
    if (!videoPath) continue
    let dir = ''
    try {
      dir = await mkdtemp(path.join(params.stagingRoot ?? os.tmpdir(), 'piclaw-video-'))
      const staging = dir
      const raw = await withOffloadTimeout((async () => {
        const framePaths = await params.extractFrames(videoPath, staging)
        return params.describeFrames(framePaths)
      })(), timeoutMs)
      const text = typeof raw === 'string' ? raw.trim() : ''
      if (!text) continue
      out.push({
        label:
          typeof candidate.label === 'string' && candidate.label.trim()
            ? candidate.label.trim()
            : '未知资源',
        description: text.slice(0, maxChars),
      })
    } catch {
      // 失败/超时/空描述 → 诚实跳过(事实行兜底), 永不编造
    } finally {
      if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {})
    }
  }
  return out
}

/**
 * 理解结果 → 理解行(纯函数): 空结果 → 空串(诚实不编造)。
 * 形态: [入站视频理解] 视频 a.mp4: 描述 / 视频 b.mp4: 描述
 */
export function formatInboundVideoUnderstanding(
  results: InboundVideoUnderstandingResult[],
): string {
  if (!Array.isArray(results) || results.length === 0) return ''
  const parts: string[] = []
  for (const item of results) {
    if (item === null || typeof item !== 'object') continue
    const description = typeof item.description === 'string' ? item.description.trim() : ''
    if (!description) continue
    const label =
      typeof item.label === 'string' && item.label.trim() ? item.label.trim() : '未知资源'
    parts.push('视频 ' + label + ': ' + description)
  }
  if (parts.length === 0) return ''
  return '[入站视频理解] ' + parts.join(' / ')
}

/** 帧文件 → dataUrl(jpeg 固定; 接线侧 visionComplete 帧集消费) */
export async function videoFramePathsToDataUrls(framePaths: string[]): Promise<string[]> {
  const out: string[] = []
  if (!Array.isArray(framePaths)) return out
  for (const p of framePaths) {
    if (typeof p !== 'string' || !p.trim()) continue
    const bytes = await readFile(p)
    out.push('data:image/jpeg;base64,' + bytes.toString('base64'))
  }
  return out
}

/** [inc-390] 视频音轨抽取缝(单测 DI; 生产接线 FfmpegMedia.extractAudioTrack mp3 64k): 视频路径 + 暂存目录 → 音轨文件路径 */
export type InboundVideoAudioTrackExtractor = (inputPath: string, outputDir: string) => Promise<string>

/** [inc-391] hasAudio 前置探测守卫缝(单测 DI; 生产接线 FfmpegMedia.probeHasAudioStream): 视频路径 → 有无音轨(探测失败 undefined) */
export type InboundVideoAudioProbe = (filePath: string) => Promise<boolean | undefined>

/** [inc-391] 音轨抽取失败事实(label 展示面 + error 原因面; extractVideoAudioCandidates onFailure 收集缝) */
export interface InboundVideoExtractionFailure {
  label: string
  error: string
}

/**
 * [inc-390] 视频音轨候选采集(音轨转写面首段): 每视频暂存 mkdtemp → 音轨抽取 → 读字节 →
 * 音频转写候选(mime 按扩展名派生: .wav → audio/wav, 否则 audio/mpeg —— 缝须产出 mp3/wav)。
 * 抽取失败/超时/空字节 → 诚实跳过(事实行兜底); maxCount 封顶; 暂存逐项 finally 确定性清理; 不抛。
 * [inc-391] hasAudio 前置探测守卫(Nomi 纪律): probeHasAudio 缝返回 false → 跳过且非错误
 * (无音轨不披露); true/undefined/缝缺省 → 照抽(零回归)。
 * [inc-391] 抽取失败披露(inc-385 纪律对齐): onFailure 缝逐项回调一次(失败不静默消失,
 * 调用方收集为告知行; 无音轨已被守卫跳过, 空字节跳过非失败不回调)。
 */
export async function extractVideoAudioCandidates(params: {
  candidates: InboundVideoCandidate[]
  extractAudioTrack: InboundVideoAudioTrackExtractor
  /** [inc-391] hasAudio 前置探测守卫缝(缺省不探测 —— 行为与 inc-390 逐项一致) */
  probeHasAudio?: InboundVideoAudioProbe
  /** [inc-391] 抽取失败披露缝(缺省静默跳过 —— 零回归; 无音轨已被守卫跳过) */
  onFailure?: (failure: InboundVideoExtractionFailure) => void
  stagingRoot?: string
  timeoutMs?: number
  maxCount?: number
}): Promise<InboundAudioOffloadCandidate[]> {
  const out: InboundAudioOffloadCandidate[] = []
  if (!Array.isArray(params.candidates)) return out
  const timeoutMs = positiveIntOr(params.timeoutMs, INBOUND_VIDEO_OFFLOAD_TIMEOUT_MS)
  const maxCount = Math.min(
    positiveIntOr(params.maxCount, INBOUND_VIDEO_OFFLOAD_MAX_COUNT),
    INBOUND_VIDEO_OFFLOAD_MAX_COUNT,
  )
  for (const candidate of params.candidates) {
    if (out.length >= maxCount) break
    if (candidate === null || typeof candidate !== 'object') continue
    const videoPath = typeof candidate.videoPath === 'string' ? candidate.videoPath.trim() : ''
    if (!videoPath) continue
    const label =
      typeof candidate.label === 'string' && candidate.label.trim()
        ? candidate.label.trim()
        : '未知资源'
    // [inc-391] hasAudio 前置探测守卫(Nomi 纪律融合): false → 无音轨诚实跳过
    // (非错误, 不披露); true/探测失败/超时 → 照抽(守卫自身不阻断主流程)
    if (params.probeHasAudio) {
      let hasAudio: boolean | undefined
      try {
        hasAudio = await withOffloadTimeout(params.probeHasAudio(videoPath), timeoutMs)
      } catch {
        hasAudio = undefined
      }
      if (hasAudio === false) continue
    }
    let dir = ''
    try {
      dir = await mkdtemp(path.join(params.stagingRoot ?? os.tmpdir(), 'piclaw-video-audio-'))
      const staging = dir
      const trackPath = await withOffloadTimeout(
        params.extractAudioTrack(videoPath, staging),
        timeoutMs,
      )
      const bytes = await readFile(trackPath)
      if (bytes.length === 0) continue
      const ext = path.extname(trackPath).toLowerCase()
      out.push({
        label,
        bytes,
        fileName: path.basename(trackPath),
        mime: ext === '.wav' ? 'audio/wav' : 'audio/mpeg',
        // [inc-398] sourcePath = 原视频文件(非临时音轨): 视频音轨 CLI 字幕产物 sidecar 落原视频旁
        sourcePath: videoPath,
      })
    } catch (err) {
      // 抽取失败/超时 → 诚实跳过(事实行兜底), 永不编造;
      // [inc-391] 失败披露(inc-385 纪律对齐): 失败不静默消失 → 收集缝交调用方生成告知行
      // (无音轨已被前置探测守卫跳过, 不达此处; 空字节跳过非失败不回调)
      if (params.onFailure) {
        const message = err instanceof Error && err.message ? err.message : String(err ?? '')
        params.onFailure({ label, error: message || 'audio extraction failed' })
      }
    } finally {
      if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {})
    }
  }
  return out
}

/**
 * [inc-390] 视频转写结果 → 理解行(纯函数): 空结果 → 空串(诚实不编造)。
 * 形态: [入站视频转写] 视频 a.mp4: 转写文本 / ...(音频理解行同纪律,
 * Nomi 视频 → 口播文字方向融合; marker 族系统提示登记)。
 */
export function formatInboundVideoTranscription(
  results: Array<{ label: string; transcript: string }>,
): string {
  if (!Array.isArray(results) || results.length === 0) return ''
  const parts: string[] = []
  for (const item of results) {
    if (item === null || typeof item !== 'object') continue
    const transcript = typeof item.transcript === 'string' ? item.transcript.trim() : ''
    if (!transcript) continue
    const label =
      typeof item.label === 'string' && item.label.trim() ? item.label.trim() : '未知资源'
    parts.push('视频 ' + label + ': ' + transcript)
  }
  if (parts.length === 0) return ''
  return '[入站视频转写] ' + parts.join(' / ')
}
