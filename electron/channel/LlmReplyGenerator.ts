/**
 * New World - Channel / LlmReplyGenerator (IM 真连通 · 生产回复生成器)
 *
 * 把 InboundBridge 的 ReplyGenerator 接口接到真实 LLM：
 *   ChatConfig(上次选的 provider/model) + ModelManager(用户自建 provider)
 *   → toLlmProviderConfig 内联配置 → LlmClient.chat → 回复文本。
 *
 * 与聊天主链路的区别：IM 入站不适合走完整 agent loop（工具调用 / 事件中继 /
 * 会话绑定），这里用单轮 chat 生成回复，仍然调用用户真实配置的模型与端点，
 * 不编造内容、不返回 stub 文案。未配置模型时抛 NoModelConfiguredError，
 * 由 InboundBridge 转成一条明确可操作的提示。
 */

import * as path from 'node:path'
import { LlmClient } from '../llm/LlmClient'
import { LlmConfigStore } from '../llm/LlmConfigStore'
import { DEFAULT_MODELS } from '../llm/types'
import type { InlineLlmConfig, LlmProvider } from '../llm/types'
import { ChatConfig } from '../chat/ChatConfig'
import { ModelManager } from '../models/ModelManager'
import { toLlmProviderConfig, toLlmProviderType } from '../models/ModelProvider'
import type { ReplyContext, ReplyGenerator } from './InboundBridge'
import { describeInboundMediaFacts } from './InboundMediaUnderstanding'
import {
  splitInboundImages,
  offloadInboundImageDescriptions,
  formatInboundMediaUnderstanding,
} from './InboundMediaOffload'
import { getVisionSettings, hasVisionConfig } from '../llm/visionSettings'
import {
  splitInboundAudio,
  transcribeInboundAudio,
  formatInboundAudioUnderstanding,
  formatInboundAudioFailureNotice,
  INBOUND_AUDIO_OFFLOAD_CHUNKED_TIMEOUT_MS,
} from './InboundAudioOffload'
import type {
  InboundAudioFailure,
  InboundAudioOffloadCandidate,
  InboundAudioTranscriber,
} from './InboundAudioOffload'
import {
  splitInboundVideos,
  offloadInboundVideoDescriptions,
  formatInboundVideoUnderstanding,
  videoFramePathsToDataUrls,
  INBOUND_VIDEO_OFFLOAD_FRAMES_PER_VIDEO,
  extractVideoAudioCandidates,
  formatInboundVideoTranscription,
} from './InboundVideoOffload'
import {
  extractVideoFrames as extractVideoFramesKernel,
  extractAudioTrack as extractAudioTrackKernel,
  probeHasAudioStream as probeHasAudioStreamKernel,
} from '../core/media/FfmpegMedia'
import { getAudioSettings, hasAudioConfig, resolveVadParams } from '../llm/audioSettings'
import type { AudioSettings } from '../llm/audioSettings'
import { getAudioCliEntry, hasAudioCliConfig, getAudioCliWavRequired } from '../llm/audioCliSettings'
import { saveSubtitleArtifact, formatInboundSubtitleArtifactNotice } from './InboundSubtitleArtifacts'
import type { InboundSubtitleArtifactNotice } from './InboundSubtitleArtifacts'
import { getSubtitleTranslateTarget } from '../llm/subtitleTranslateSettings'
import { translateSubtitleArtifact } from './SubtitleTranslation'
import { transcribeWithCli, AUDIO_TRANSCRIPTION_MAX_DURATION_SECONDS } from '../llm/AudioCliTranscription'
import { AUDIO_TRANSCRIPTION_PROVIDER_MAX_BYTES } from '../llm/AudioTranscription'

const SYSTEM_PROMPT =
  '你是 New World 桌面 AI 助手，正在通过 IM 即时消息通道回复用户。' +
  '回答要简洁、准确、直接；不要编造未经验证的事实，不要输出 Markdown 表格。' +
  '入站消息可能带时间信封 [通道 发送者 星期 日期 时间 偏移]，它是消息到达时刻；相对时间表述(今天/昨天/上周等)以信封时刻为基准换算。' +
  '入站消息可能带群聊历史上下文标记 [Chat messages since your last reply - for context] 与 [Current message - respond to this] —— 前者为 bot 静默期间群内消息(仅作上下文理解, 勿逐条回应), 后者为本次需回应的消息。' +
  '回复可携带投递指令标签 [[reply_to_current]] 或 [[reply_to:<消息id>]]: 它们为投递元数据, 投递前自动剥离, 用户不可见; 需要原生回复当前消息时以 [[reply_to_current]] 开头; 仅当确知消息 id 时使用 [[reply_to:<id>]]; 通道回复治理(replyToMode off)会剥离显式参照。' +
  '入站消息可能携带 [入站媒体] 事实行与图片: 图片是用户发来的入站附件原图(仅已下载图片送达), 应结合图片内容作答; 非图片或待下载媒体无法查看, 如实说明, 不编造图片内容。' +
  '[入站媒体理解] 行是超出内联上限图片的卸载描述(视觉模型生成, 非原图直读): 可如实转述作为辅助理解, 不得冒充对原图的直接观察。' +
  '[入站语音理解] 行是入站语音的转写文本(ASR 模型生成, 非人工听录): 可如实转述作为辅助理解; 转写可能有误差, 不得编造语音内容。' +
  '[入站语音失败提示] 行是入站语音/视频音轨转写失败的告知(ASR 端点或本地 CLI 报告, 含音轨抽取失败阶段): 应如实向用户转述哪条语音未能转写与原因(主体也可为视频文件名 —— 视频音轨转写或音轨抽取失败); 行内给出可行建议时一并转述; 不得编造语音内容, 不得假装已收到并理解语音。' +
  '[入站视频理解] 行是入站视频均匀抽帧的视觉模型描述(帧集生成, 非完整视频直读): 可如实转述作为辅助理解; 抽帧可能遗漏画面, 不得编造视频内容。' +
  '[入站视频转写] 行是入站视频音轨的转写文本(ASR 模型或本地 CLI 生成, 非人工听录): 可如实转述作为辅助理解; 转写可能有误差, 不得编造视频声音内容。' +
  '[入站字幕产物] 行告知已为入站语音/视频在本地保存字幕文件(本地 CLI 转写生成的 SRT/VTT sidecar, 与源文件同目录同基名): 应如实向用户转述字幕文件路径, 供其打开查看或后续处理; 其中"字幕翻译已存"条目为模型逐行翻译的译文 sidecar(时间码与原文档一致, 仅内容行翻译); 不得编造字幕内容。' +
  '用户要求发送本地文件时可附加附件指令标签 [[attach:<绝对路径>]]: 路径必须位于允许根(入站媒体目录或用户配置的附件根)内的已存在文件, 根外或不存在的路径会被自动丢弃; 单条回复至多 3 个附件; 附件指令为投递元数据, 投递前自动剥离, 永不向用户展示标签本身。'

/** IM 单轮回复的硬超时，避免桥接被慢模型永久挂住 */
const REPLY_TIMEOUT_MS = 90_000

export class NoModelConfiguredError extends Error {
  constructor() {
    super('未配置可用的 LLM 模型，请在「设置 → 模型管理」启用一个模型后重试')
    this.name = 'NoModelConfiguredError'
  }
}

interface ResolvedModel {
  model: string
  inline?: InlineLlmConfig
  provider?: LlmProvider
}

function resolveModel(): ResolvedModel {
  const chatConfig = ChatConfig.getInstance()
  const providerId = chatConfig.getLastProvider()
  const modelId = chatConfig.getLastModel()
  const manager = ModelManager.getInstance()

  // 优先用聊天里上次选中的 provider；没选过就自动挑第一个已启用 provider ——
  // 用户在「设置 → 模型管理」配好 Ollama 却没在聊天里手动选时，IM 也能真回复。
  const mp = providerId ? manager.getProvider(providerId) : manager.getEnabledProviders()[0]
  if (mp?.enabled) {
    const firstUsableModel = mp.models?.find((m) => !m.disabled)?.id
    const model = modelId || mp.defaultModel || firstUsableModel || DEFAULT_MODELS[toLlmProviderType(mp.type)]
    const inline = toLlmProviderConfig(mp, model)
    return {
      model,
      inline,
      provider: inline.provider,
    }
  }

  const active = LlmConfigStore.getInstance().getActive()
  if (active) {
    return {
      model: modelId || active.defaultModel || DEFAULT_MODELS[active.provider],
      provider: active.provider,
    }
  }

  throw new NoModelConfiguredError()
}

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`LLM 生成超时 ${ms}ms`)), ms)
  })
  try {
    return await Promise.race([promise, timeout])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

export interface LlmReplyGeneratorOptions {
  /** 【inc-324】入站媒体根(视觉图片读取根; 惰性读取 —— main.ts 注入持久化目录后生效) */
  mediaRoot?: () => string
  /** [inc-389] 视频抽帧注入缝(单测 DI); 缺省 FfmpegMedia.extractVideoFrames(fps 均匀采样) */
  extractVideoFrames?: (inputPath: string, outputDir: string, maxFrames: number) => Promise<string[]>
  /** [inc-390] 视频音轨抽取注入缝(单测 DI); 缺省 FfmpegMedia.extractAudioTrack(mp3 64k) */
  extractAudioTrack?: (inputPath: string, outputDir: string) => Promise<string>
  /** [inc-391] hasAudio 前置探测守卫注入缝(单测 DI); 缺省 FfmpegMedia.probeHasAudioStream(无音轨 → 跳过非错误) */
  probeHasAudio?: (filePath: string) => Promise<boolean | undefined>
  /** [inc-400] 字幕翻译补全注入缝(单测 DI); 缺省 LlmClient.getInstance().complete(vision 卸载同源) */
  translateSubtitleComplete?: (prompt: string, opts: { maxTokens: number }) => Promise<string>
}

export function createLlmReplyGenerator(opts?: LlmReplyGeneratorOptions): ReplyGenerator {
  // [inc-400] 字幕翻译补全缝缺省实现: LlmClient.complete(provider 选择 + 配置解析复用 chat 面);
  // 失败/超时 → 空串(翻译内核按行数不符诚实放弃, 增强面不打扰主链路)。
  const translateComplete = opts?.translateSubtitleComplete ?? (async (prompt: string, o: { maxTokens: number }) => {
    const res = await LlmClient.getInstance().complete(prompt, { maxTokens: o.maxTokens })
    return res.ok ? (res.content ?? '') : ''
  })
  return async (ctx: ReplyContext): Promise<string> => {
    const resolved = resolveModel()
    // 【inc-324/inc-342】媒体理解面: 事实行文本化 + 单读单遍分拆(内联/卸载)。
    // 内联上限内图片原图直达主模型(原生视觉优先); 超出部分经独立视觉模型卸载
    // 描述为理解文本(openclaw native vision skip / 显式 image model 纪律等价)。
    const mediaFacts = Array.isArray(ctx.media) ? ctx.media : []
    const factsText = describeInboundMediaFacts(mediaFacts)
    const split = await splitInboundImages({
      media: mediaFacts,
      root: opts?.mediaRoot ? opts.mediaRoot() : '',
    })
    let understandingText = ''
    if (split.offload.length > 0 && hasVisionConfig()) {
      const vision = getVisionSettings()
      const results = await offloadInboundImageDescriptions({
        candidates: split.offload,
        describeImage: async (dataUrl) => {
          const res = await LlmClient.getInstance().visionComplete(
            '这是用户通过即时通讯通道发来的图片。请客观描述图片内容(主体/文字/场景), 供助手理解后回复用户; 不要编造无法确认的细节。',
            [{ dataUrl }],
            {
              ...(vision.provider ? { provider: vision.provider } : {}),
              ...(vision.model ? { model: vision.model } : {}),
              maxTokens: 512,
            },
          )
          if (!res.ok) throw new Error(res.error || 'vision offload failed')
          return res.content ?? ''
        },
      })
      understandingText = formatInboundMediaUnderstanding(results)
    }
    // [inc-343] inbound voice transcription face: explicit audioSettings gate (isomorphic to
    // visionSettings, no fallback to the text provider); failure/timeout/empty skipped honestly,
    // fact lines remain the information backstop.
    // [inc-344] local CLI transcription fallback (openclaw whisper CLI discipline): when the
    // provider face is unconfigured or fails, a user-configured whisper-family CLI runs on the
    // staged audio; result prefers the CLI output file, falls back to stdout.
    const audioCli = hasAudioCliConfig() ? getAudioCliEntry() : null
    const audioCliWavRequired = getAudioCliWavRequired()
    // [inc-398] 字幕产物根守卫源(与 splitInboundAudio 同源 mediaRoot; 根外源文件产物不落盘)
    const mediaRootPath = opts?.mediaRoot ? opts.mediaRoot() : ''
    // [inc-390] 共享转写回调(provider 面 + CLI 回退 + 部分披露): 音频面与视频音轨面
    // 复用(音频面行为逐项不变); 参数显式传入避免闭包耦合,
    // audioCli/audioCliWavRequired 沿用上方闭包常量。
    const createTranscribeFn = (args: {
      audio: AudioSettings
      chunkEnabled: boolean
      maxDurationSeconds: number
      maxBytes: number
      /** [inc-398] 字幕产物条目名词(视频音轨面置 video; 缺省语音) */
      subtitleItemNoun?: 'video'
    }): InboundAudioTranscriber =>
      async (candidate: InboundAudioOffloadCandidate): Promise<string> => {
        // [inc-396] 有效 VAD 参数单点解析(显式旋钮 > vadPreset 预设档 > undefined 跟随默认常量);
        // provider 面与 CLI 面同源, CLI 专用旋钮(entry 字段)未设时跟随此有效值。
        const vad = resolveVadParams(args.audio)
        if (args.audio.provider && args.audio.model) {
          const res = await LlmClient.getInstance().transcribeAudio({
            bytes: candidate.bytes,
            fileName: candidate.fileName,
            mime: candidate.mime,
            provider: args.audio.provider,
            model: args.audio.model,
            // [inc-382] 单点解析上限(用户可配置覆盖默认常量; CLI 接线同源)
            maxDurationSeconds: args.maxDurationSeconds,
            maxBytes: args.maxBytes,
            // [inc-383] provider 面预归一格式(用户可配置; 未设 = 原样直传)
            normalizeFormat: args.audio.providerNormalizeFormat,
            // [inc-386] 分块上传透传(缺省启用; 内核侧超限分块面)
            chunkedUpload: args.chunkEnabled,
            // [inc-387] VAD 分段模式透传(旋钮; 缺省 vad, 失败回退固定切分)
            segmentMode: args.audio.providerSegmentMode,
            // [inc-395/396] VAD 灵敏度参数透传(显式旋钮 > 预设档; 未设 = 跟随默认常量, 与 CLI 面同源)
            vadNoiseDb: vad.noiseDb,
            vadMinSilenceSeconds: vad.minSilenceSeconds,
          })
          if (res.ok) return res.content ?? ''
          // [inc-388] 部分结果披露面: 分块中途失败已得文本 → 挂错误披露(告知行融合, 有界截断)
          if (!audioCli) {
            const failure = new Error(res.error || 'audio transcription failed')
            const partial = typeof res.partialContent === 'string' ? res.partialContent.trim() : ''
            if (partial) (failure as { partialContent?: string }).partialContent = partial
            throw failure
          }
        }
        if (audioCli) {
          const cliRes = await transcribeWithCli(
            audioCli,
            {
              bytes: candidate.bytes,
              fileName: candidate.fileName,
            },
            {
              wavRequired: audioCliWavRequired,
              maxDurationSeconds: args.maxDurationSeconds,
              // [inc-393] CLI 分块转写透传(inc-386 分块旋钮对等, 缺省启用)
              chunkedUpload: args.chunkEnabled,
              // [inc-396] CLI 专用分段模式解耦: entry.vadSegmentMode 未设 → 跟随共享 providerSegmentMode(inc-394 零回归)
              segmentMode: audioCli.vadSegmentMode ?? args.audio.providerSegmentMode,
              // [inc-396] CLI 专用灵敏度旋钮: entry 未设 → 跟随共享有效值(显式 > 预设 > 默认常量)
              vadNoiseDb: audioCli.vadNoiseDb ?? vad.noiseDb,
              vadMinSilenceSeconds: audioCli.vadMinSilenceSeconds ?? vad.minSilenceSeconds,
            },
          )
          if (cliRes.ok) {
            // [inc-398] 字幕产物面: CLI 产出结构化字幕 → 源文件旁 sidecar 落盘(根守卫 mediaRoot 内) → 告知行;
            // 落盘失败 → 静默跳过(产物缺位是诚实缺省态, 不影响转写结果; 如实声明)。
            if (cliRes.subtitles && candidate.sourcePath) {
              const saved = await saveSubtitleArtifact({
                sourcePath: candidate.sourcePath,
                subtitles: cliRes.subtitles,
                root: mediaRootPath,
              })
              if (saved.ok) {
                subtitleArtifactNotices.push({
                  label: candidate.label,
                  artifactPath: saved.artifactPath,
                  ...(args.subtitleItemNoun === 'video' ? { itemNoun: 'video' } : {}),
                })
                // [inc-400] 字幕翻译产物面(配置门控: nova.audio.subtitle.translateTo 未设 = 零回归);
                // 行数不符/模型失败/译文已存在 → 静默跳过(增强面纪律, 与 inc-398 落盘失败同构)。
                const translateTarget = getSubtitleTranslateTarget()
                if (translateTarget) {
                  const tr = await translateSubtitleArtifact({
                    subtitles: cliRes.subtitles,
                    artifactPath: saved.artifactPath,
                    target: translateTarget,
                    complete: translateComplete,
                  })
                  if (tr.ok && tr.translatedPath) {
                    subtitleArtifactNotices.push({
                      label: candidate.label,
                      artifactPath: tr.translatedPath,
                      translated: true,
                      ...(args.subtitleItemNoun === 'video' ? { itemNoun: 'video' } : {}),
                    })
                  }
                }
              }
            }
            return cliRes.content
          }
          // [inc-393] 部分结果披露对等(inc-388 纪律): 分块中途失败已得文本 → 挂错误披露
          const cliFailure = new Error(cliRes.error || 'cli transcription failed')
          const cliPartial = typeof cliRes.partialContent === 'string' ? cliRes.partialContent.trim() : ''
          if (cliPartial) (cliFailure as { partialContent?: string }).partialContent = cliPartial
          throw cliFailure
        }
        throw new Error('audio transcription failed')
      }
    let audioUnderstandingText = ''
    // [inc-385] 失败披露收集: 失败事实 → 告知行(有界、模型可见、不进存档回合)
    const audioFailures: InboundAudioFailure[] = []
    let audioFailureText = ''
    // [inc-398] 字幕产物告知收集: 音频面 + 视频音轨面共享(两侧完成后统一格式化)
    const subtitleArtifactNotices: InboundSubtitleArtifactNotice[] = []
    const audioSplit = await splitInboundAudio({
      media: mediaFacts,
      root: opts?.mediaRoot ? opts.mediaRoot() : '',
    })
    if (audioSplit.candidates.length > 0 && (hasAudioConfig() || audioCli)) {
      const audio = getAudioSettings()
      // [inc-386] 分块上传旋钮解析(缺省启用; 'off' → false → 旧拒绝行为零回归)
      const chunkEnabled = audio.providerChunkedUpload !== false
      // [inc-382] 用户可配置限制面单点解析: 正值覆盖默认常量(get 侧已归一 undefined); CLI 面与 provider 面时长同源。
      const maxDurationSeconds = audio.maxDurationSeconds ?? AUDIO_TRANSCRIPTION_MAX_DURATION_SECONDS
      const maxBytes = audio.maxBytesMb ? audio.maxBytesMb * 1024 * 1024 : AUDIO_TRANSCRIPTION_PROVIDER_MAX_BYTES
      const audioResults = await transcribeInboundAudio({
        candidates: audioSplit.candidates,
        // [inc-382] 用户可配置转写字数上限; 未设(undefined) → 内部默认 INBOUND_AUDIO_OFFLOAD_MAX_CHARS
        maxChars: audio.maxChars,
        // [inc-386] 分块面候选超时余量(分块逐段转写耗时超 60s 缺省; 关闭 → undefined → 60s 缺省零回归)
        timeoutMs: chunkEnabled ? INBOUND_AUDIO_OFFLOAD_CHUNKED_TIMEOUT_MS : undefined,
        // [inc-385] 失败披露缝: 收集失败事实 → 告知行(openclaw marker 纪律等价)
        onFailure: (failure) => {
          audioFailures.push(failure)
        },
        transcribe: createTranscribeFn({
          audio,
          chunkEnabled,
          maxDurationSeconds,
          maxBytes,
        }),
      })
      audioUnderstandingText = formatInboundAudioUnderstanding(audioResults)
      audioFailureText = formatInboundAudioFailureNotice(audioFailures)
    }
    // [inc-389] 视频抽帧理解面: 视频 → 均匀抽帧 → 帧集入视觉模型 → 理解行
    // (openclaw video 能力方向融合; 抽帧路径不依赖 video_url 端点, 通用视觉模型兼容)。
    // 失败/超时/空描述诚实跳过(事实行兜底)。
    let videoUnderstandingText = ''
    const videoSplit = await splitInboundVideos({
      media: mediaFacts,
      root: opts?.mediaRoot ? opts.mediaRoot() : '',
    })
    if (videoSplit.candidates.length > 0 && hasVisionConfig()) {
      const vision = getVisionSettings()
      const videoResults = await offloadInboundVideoDescriptions({
        candidates: videoSplit.candidates,
        extractFrames: async (inputPath, outputDir) => {
          const custom = opts?.extractVideoFrames
          if (custom) return custom(inputPath, outputDir, INBOUND_VIDEO_OFFLOAD_FRAMES_PER_VIDEO)
          return extractVideoFramesKernel({ inputPath, outputDir, maxFrames: INBOUND_VIDEO_OFFLOAD_FRAMES_PER_VIDEO })
        },
        describeFrames: async (framePaths) => {
          const dataUrls = await videoFramePathsToDataUrls(framePaths)
          const res = await LlmClient.getInstance().visionComplete(
            '以下是用户通过即时通讯通道发来的视频均匀抽取的帧。请客观描述视频内容(主体/动作/文字/场景), 供助手理解后回复用户; 不要编造无法确认的细节。',
            dataUrls.map((dataUrl) => ({ dataUrl })),
            {
              ...(vision.provider ? { provider: vision.provider } : {}),
              ...(vision.model ? { model: vision.model } : {}),
              maxTokens: 512,
            },
          )
          if (!res.ok) throw new Error(res.error || 'vision offload failed')
          return res.content ?? ''
        },
      })
      videoUnderstandingText = formatInboundVideoUnderstanding(videoResults)
    }
    // [inc-390] 视频音轨转写面: 视频 → ffmpeg 音轨抽取(-vn) → 复用转写栈全套
    // (provider/CLI 回退 + 分块 + VAD + 部分披露同源; openclaw audio+video 双能力
    // 方向融合, Nomi 视频 → 口播文字先例交叉参照)。[inc-391] 无音轨 → 前置探测守卫跳过(非错误);
    // 抽取失败/超时 → 失败披露面融合(itemNoun=video + stage=extraction 选词);
    // 转写失败 → 失败披露面融合(itemNoun=video 选词)。
    let videoTranscriptionText = ''
    if (videoSplit.candidates.length > 0 && (hasAudioConfig() || audioCli)) {
      const audio = getAudioSettings()
      // [inc-386] 分块上传旋钮解析(与音频面同源)
      const chunkEnabled = audio.providerChunkedUpload !== false
      // [inc-382] 用户可配置限制面单点解析(与音频面同源)
      const maxDurationSeconds = audio.maxDurationSeconds ?? AUDIO_TRANSCRIPTION_MAX_DURATION_SECONDS
      const maxBytes = audio.maxBytesMb ? audio.maxBytesMb * 1024 * 1024 : AUDIO_TRANSCRIPTION_PROVIDER_MAX_BYTES
      const videoAudioCandidates = await extractVideoAudioCandidates({
        candidates: videoSplit.candidates,
        // [inc-391] hasAudio 前置探测守卫(Nomi 纪律融合): 无音轨 → 跳过且非错误不披露;
        // 探测失败 → undefined 照抽(守卫不阻断主流程)
        probeHasAudio:
          opts?.probeHasAudio ??
          ((filePath: string) => probeHasAudioStreamKernel({ filePath })),
        // [inc-391] 抽取失败披露融合(inc-385 纪律对齐): 音轨抽取失败 → 同一告知面
        // (itemNoun=video 选词 + stage=extraction 阶段选词)
        onFailure: (failure) => {
          audioFailures.push({ ...failure, itemNoun: 'video', stage: 'extraction' })
        },
        extractAudioTrack: async (inputPath, outputDir) => {
          const custom = opts?.extractAudioTrack
          if (custom) return custom(inputPath, outputDir)
          return extractAudioTrackKernel({
            inputPath,
            outputPath: path.join(outputDir, 'track.mp3'),
          })
        },
      })
      if (videoAudioCandidates.length > 0) {
        const videoTranscripts = await transcribeInboundAudio({
          candidates: videoAudioCandidates,
          maxChars: audio.maxChars,
          timeoutMs: chunkEnabled ? INBOUND_AUDIO_OFFLOAD_CHUNKED_TIMEOUT_MS : undefined,
          // [inc-390] 失败披露融合: 视频音轨转写失败 → 同一告知面(itemNoun=video 选词)
          onFailure: (failure) => {
            audioFailures.push({ ...failure, itemNoun: 'video' })
          },
          transcribe: createTranscribeFn({
            audio,
            chunkEnabled,
            maxDurationSeconds,
            maxBytes,
            // [inc-398] 视频音轨面条目名词(告知行选词 视频)
            subtitleItemNoun: 'video',
          }),
        })
        videoTranscriptionText = formatInboundVideoTranscription(videoTranscripts)
      }
    }
    // [inc-390] 失败告知行重算: 视频音轨面可能追加失败项(音频面单独 → 输入不变零回归)
    if (audioFailures.length > 0) {
      audioFailureText = formatInboundAudioFailureNotice(audioFailures)
    }
    // [inc-398] 字幕产物告知行(音频面 + 视频音轨面共享收集器, 两侧完成后统一格式化; 空 → 空串零回归)
    const subtitleArtifactText = formatInboundSubtitleArtifactNotice(subtitleArtifactNotices)
    const textParts = [ctx.cleanContent, factsText, audioUnderstandingText, audioFailureText, understandingText, videoUnderstandingText, videoTranscriptionText, subtitleArtifactText].filter((p) => p && p.trim())
    const userContent =
      ctx.historyContext ??
      [ctx.envelope, ...textParts].filter((p) => p && p.trim()).join(' ')
    const res = await withTimeout(
      LlmClient.getInstance().chat({
        model: resolved.model,
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          // 【inc-230】时间信封拼进用户消息(openclaw 信封形态: [envelope] message text)
          // 【inc-324/inc-342】媒体事实行与卸载理解行并入用户内容; 内联图片走 LlmMessage.images(视觉路径)
          { role: 'user', content: userContent, ...(split.inline.length > 0 ? { images: split.inline } : {}) },
        ],
        ...(resolved.inline
          ? { config: resolved.inline, provider: resolved.inline.provider }
          : {}),
        ...(resolved.provider && !resolved.inline ? { provider: resolved.provider } : {}),
        maxTokens: 1024,
      }),
      REPLY_TIMEOUT_MS,
    )
    if (!res.ok) throw new Error(res.error || `LLM ${res.provider}/${res.model} 调用失败`)
    const text = (res.content ?? '').trim()
    if (!text) throw new Error('LLM 未返回任何内容')
    return text
  }
}
