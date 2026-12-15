/**
 * New World - electron/channel/InboundSubtitleArtifacts (inc-398 字幕产物消费接线)
 * ═══════════════════════════════════════════════════════════════
 * inc-397 段间时间戳连续字幕(AudioCliResult.subtitles)的消费端: CLI 产出结构化字幕时,
 * 把拼接后的单调时间轴文档落盘为源文件旁 sidecar 字幕产物(SRT/VTT), 并以有界告知行
 * 披露路径(模型可见, 不进存档回合 —— inc-385 marker 纪律同构)。
 *
 * 纪律:
 *  - 根守卫: 产物仅写入入站媒体根(mediaRoot)内的源文件同目录 —— 根外/无根 → 诚实拒绝
 *    (临时暂存轨等根外产物不落盘, 视频音轨面经 sourcePath=原视频路径接入, 见 InboundVideoOffload);
 *  - 不覆盖: 同名产物已存在 → 诚实跳过(不悄悄替换用户可见文件);
 *  - 永不抛: 一切失败 ok:false + error(调用方静默跳过, 产物缺位是诚实缺省态);
 *  - 告知行有界: 去重(×N) + 封顶 + 溢出折叠中性汇总 + 路径 200 字符截断
 *    (formatInboundAudioFailureNotice 同构纪律, 取证 inc385-*)。
 *
 * sidecar 同名约定: 与源文件同目录同基名 + .srt/.vtt(VLC/播放器族自动加载 sidecar 字幕
 * 生态惯例, 取证 inc398-evidence-subtitle-artifacts.json: srt sidecar 643072 命中)。
 */
import { stat, writeFile } from 'node:fs/promises'
import * as path from 'node:path'

/** [inc-398] 告知行数上限(INBOUND_AUDIO_FAILURE_NOTICE_MAX 同量级, 本模块候选封顶 3 即天花板) */
export const INBOUND_SUBTITLE_ARTIFACT_NOTICE_MAX = 3
/** [inc-398] 产物路径字符帽(告知行有界纪律, wacrm#8 200 字符封顶同量级) */
export const INBOUND_SUBTITLE_ARTIFACT_PATH_MAX_CHARS = 200

/** [inc-398] 字幕产物告知事实(label 展示面 + 产物路径 + 条目名词(缺省语音; 视频音轨面置 video)) */
export interface InboundSubtitleArtifactNotice {
  label: string
  artifactPath: string
  itemNoun?: string
  /** [inc-400] 译文产物告知(缺省 false = 原字幕已存文案; true → '字幕翻译已存' 文案) */
  translated?: boolean
}

/** [inc-398] 格式探测: WEBVTT 头(大小写不敏感, 前导空白容忍) → vtt; 其余 → srt(诚实缺省) */
export function subtitleArtifactExtension(subtitles: string): 'srt' | 'vtt' {
  return typeof subtitles === 'string' && subtitles.trimStart().toUpperCase().startsWith('WEBVTT') ? 'vtt' : 'srt'
}

/**
 * [inc-398] 产物路径解析(纯函数): 源文件同目录同基名 + 格式扩展名(sidecar 约定)。
 * 根守卫: root 空 / sourcePath 不在 root 内 / 基名空 → null(诚实拒绝, 不猜)。
 */
export function resolveSubtitleArtifactPath(sourcePath: string, subtitles: string, root: string): string | null {
  const trimmedRoot = typeof root === 'string' ? root.trim() : ''
  if (!trimmedRoot) return null
  if (typeof sourcePath !== 'string' || !sourcePath.trim()) return null
  const resolvedSource = path.resolve(sourcePath)
  const resolvedRoot = path.resolve(trimmedRoot)
  if (resolvedSource === resolvedRoot || !resolvedSource.startsWith(resolvedRoot + path.sep)) return null
  const dir = path.dirname(resolvedSource)
  const base = path.basename(resolvedSource, path.extname(resolvedSource))
  if (!base) return null
  return path.join(dir, base + '.' + subtitleArtifactExtension(subtitles))
}

/**
 * [inc-398] 产物落盘: 根守卫 → 已存在跳过(不覆盖) → writeFile(utf8, 尾换行补齐)。
 * 永不抛 —— 失败 ok:false + error(调用方静默跳过, 不影响转写结果)。
 */
export async function saveSubtitleArtifact(params: {
  sourcePath: string
  subtitles: string
  root: string
}): Promise<{ ok: true; artifactPath: string } | { ok: false; error: string }> {
  const { sourcePath, subtitles, root } = params
  if (typeof subtitles !== 'string' || !subtitles.trim()) return { ok: false, error: 'subtitle content empty' }
  const target = resolveSubtitleArtifactPath(sourcePath, subtitles, root)
  if (!target) return { ok: false, error: 'subtitle artifact path outside inbound media root' }
  try {
    // [inc-398] 缺位 stat 不抛(ENOENT = 不存在 → 照常落盘); 其余 stat 异常交 writeFile 诚实暴露
    const info = await stat(target).catch(() => null)
    if (info && info.isFile()) return { ok: false, error: 'subtitle artifact already exists (not overwriting)' }
    const body = subtitles.endsWith('\n') ? subtitles : subtitles + '\n'
    await writeFile(target, body, 'utf8')
    return { ok: true, artifactPath: target }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
}

/**
 * [inc-398] 告知行(纯函数, formatInboundAudioFailureNotice 同构纪律):
 * 空列表 → 空串; 逐项 trim + label 兜底 + 路径 200 字符截断; 同 (label, 路径) 去重聚合(×N);
 * 封顶 INBOUND_SUBTITLE_ARTIFACT_NOTICE_MAX + 溢出折叠中性汇总。
 * 形态: [入站字幕产物] 语音 a.opus: 字幕已存: <path> / 视频 b.mp4: 字幕已存: <path>
 */
export function formatInboundSubtitleArtifactNotice(notices: InboundSubtitleArtifactNotice[]): string {
  if (!Array.isArray(notices) || notices.length === 0) return ''
  const entries: Array<{ label: string; artifactPath: string; count: number; itemNoun?: string; translated?: boolean }> = []
  for (const item of notices) {
    if (item === null || typeof item !== 'object') continue
    const artifactPath = typeof item.artifactPath === 'string' ? item.artifactPath.trim() : ''
    if (!artifactPath) continue
    const label = typeof item.label === 'string' && item.label.trim() ? item.label.trim() : '未知资源'
    const clipped = artifactPath.slice(0, INBOUND_SUBTITLE_ARTIFACT_PATH_MAX_CHARS)
    const existing = entries.find((e) => e.label === label && e.artifactPath === clipped)
    if (existing) {
      existing.count += 1
    } else {
      const itemNoun = typeof item.itemNoun === 'string' && item.itemNoun.trim() === 'video' ? 'video' : undefined
      // [inc-400] 译文产物标志(严格 true; 去重键仍 label+path —— 译文路径天然不同)
      const translated = item.translated === true
      entries.push({ label, artifactPath: clipped, count: 1, ...(itemNoun ? { itemNoun } : {}), ...(translated ? { translated: true } : {}) })
    }
  }
  if (entries.length === 0) return ''
  const shown = entries.slice(0, INBOUND_SUBTITLE_ARTIFACT_NOTICE_MAX)
  const parts = shown.map((entry) => {
    const suffix = entry.count > 1 ? ' (×' + String(entry.count) + ')' : ''
    return (entry.itemNoun === 'video' ? '视频 ' : '语音 ') + entry.label + ': ' + (entry.translated ? '字幕翻译已存: ' : '字幕已存: ') + entry.artifactPath + suffix
  })
  const overflow = entries.length - shown.length
  if (overflow > 0) parts.push('还有 ' + String(overflow) + ' 条字幕产物提示未展示')
  return '[入站字幕产物] ' + parts.join(' / ')
}
