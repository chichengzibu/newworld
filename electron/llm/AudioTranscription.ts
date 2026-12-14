/**
 * New World - electron/llm/AudioTranscription (inc-343 入站语音理解面)
 * ═══════════════════════════════════════════════════════════════
 * OpenAI 兼容转写面内核 —— buildTranscriptionForm 纯函数(字节级确定性, 单测可断言);
 * transcribeAudioWithConfig 复用 LlmConfig 密钥面(URL 拼接/超时纪律与 adapters 同构)。
 *
 * 【对标取证(openclaw media-understanding 文档, .tmp-build-logs 归档)】
 *  - provider 优先: openclaw audio provider(如 openai gpt-4o-mini-transcribe)优先 →
 *    本地 whisper CLI 回退; 本方首轮为 provider 面(显式 audioSettings 门控), 本地 CLI 面挂账;
 *  - 格式兼容: OpenAI 兼容端点收 ogg/opus, mp3, wav, m4a, flac, webm —— 本方原样字节投递
 *    (白名单见 InboundAudioOffload); wav 转码面挂账(ffmpeg 预归一);
 *  - 响应面: OpenAI 转写响应 { text } —— 本方取 content=text; 非该形态诚实 ok:false。
 *
 * 【安全纪律】Authorization Bearer 复用 LlmConfigStore 已配密钥(不新存密钥);
 * 超时 AbortController + timer 清理; !ok 取 status + 截断 body(不回显全量);
 * 文件名消毒(控制字符/引号/反斜杠/路径分隔符剔除, 空回落 audio.bin)。
 */
import type { LlmConfig, LlmProvider, LlmResponse } from './types'
import { DEFAULT_API_BASE } from './types'
import * as os from 'node:os'
import * as path from 'node:path'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { normalizeAudioForProvider, probeMediaDurationMs, segmentAudioForProvider, detectAudioSilences, sliceAudioSegments, PROVIDER_SEGMENT_MAX_CHUNKS, PROVIDER_SEGMENT_SIZE_SAFETY, type ProviderNormalizeFormat } from '../core/media/FfmpegMedia'
import { LogManager } from '../core/LogManager'

/** 转写请求默认超时(openclaw audio timeoutSeconds 60 等价) */
export const AUDIO_TRANSCRIPTION_TIMEOUT_MS = 60_000

/** [inc-381] provider 面转写字节大小上限 —— OpenAI Whisper API 25 MB 限制(多独立社区文档 + fetch 核验代码先例交叉佐证);
 *  通道下载面 InboundAudioOffload 已有更严 20 MB 封顶; 本面保护直接调用者与未来通道 */
export const AUDIO_TRANSCRIPTION_PROVIDER_MAX_BYTES = 25 * 1024 * 1024

/** 错误 body 截断长度(不回显全量 —— 提示注入面收敛) */
const ERROR_BODY_MAX_CHARS = 300

/**
 * [inc-392] 段间上下文 prompt 尾部截断上限(字符): 与 inc-385 200 字符纪律同源;
 * whisper 224 token 帽安全余量(whisper.h L530 whisper_n_text_ctx()/2, typically
 * 224); 中文 200 字符约 120-200 token, 帽内安全。
 */
export const CHUNKED_CONTEXT_MAX_CHARS = 200

/** [inc-380] 时长上限探测暂存目录前缀(与 CLI 面 scratch 纪律同构) */
const STAGING_PREFIX = 'piclaw-audio-provider-'

/** multipart 边界(单请求单用; 字节级确定性便于纯函数测试) */
const BOUNDARY = '----nw-audio-boundary'

const CRLF = String.fromCharCode(13, 10)
const DQ = String.fromCharCode(34)

// undici BodyInit (tsconfig.node.json has no DOM lib) rejects Uint8Array<ArrayBufferLike>;
// it accepts only non-shared ArrayBuffer views; Uint8Array<ArrayBuffer> passes empirically
// (probe-bodyinit-inc343). new Uint8Array(total) is already an ArrayBuffer-backed view.
function concatBytes(parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  let total = 0
  for (const p of parts) total += p.length
  const out = new Uint8Array(total)
  let offset = 0
  for (const p of parts) {
    out.set(p, offset)
    offset += p.length
  }
  return out
}

/** 文件名消毒: 控制字符/引号/反斜杠/路径分隔符剔除; 空回落 audio.bin; 截断 128 */
export function sanitizeTranscriptionFileName(name: unknown): string {
  const raw = typeof name === 'string' ? name.trim() : ''
  let out = ''
  for (const ch of raw) {
    const code = ch.charCodeAt(0)
    if (code >= 32 && code !== 127 && code !== 34 && code !== 92 && code !== 47) out += ch
  }
  const cleaned = out.trim()
  return cleaned.length > 0 ? cleaned.slice(0, 128) : 'audio.bin'
}

export interface TranscriptionForm {
  contentType: string
  body: Uint8Array<ArrayBuffer>
}

/**
 * 构造 multipart/form-data 请求体(纯函数): model 必填 / file 二进制 / language 可选
 * (openclaw language 提示等价; 缺省自动检测, 不编造语言) / prompt 可选
 * ([inc-392] 段间上下文条件化: 前段已得文本尾部; 缺省不传字节逐位不变)。
 */
export function buildTranscriptionForm(params: {
  bytes: Uint8Array
  fileName: string
  mime: string
  model: string
  language?: string
  /** [inc-392] 段间上下文条件化: 前段已得文本尾部(OpenAI prompt 参数语义:
   * continue a previous audio segment); 缺省不传 — 字节逐位不变(inc-343 零回归) */
  prompt?: string
}): TranscriptionForm {
  const enc = new TextEncoder()
  const fileName = sanitizeTranscriptionFileName(params.fileName)
  const mime = typeof params.mime === 'string' && params.mime.trim() ? params.mime.trim() : 'application/octet-stream'
  const model = typeof params.model === 'string' ? params.model.trim() : ''
  const language = typeof params.language === 'string' ? params.language.trim() : ''
  const prompt = typeof params.prompt === 'string' ? params.prompt.trim() : ''
  const head = enc.encode(
    '--' + BOUNDARY + CRLF +
    'Content-Disposition: form-data; name=' + DQ + 'model' + DQ + CRLF + CRLF +
    model + CRLF +
    '--' + BOUNDARY + CRLF +
    'Content-Disposition: form-data; name=' + DQ + 'file' + DQ + '; filename=' + DQ + fileName + DQ + CRLF +
    'Content-Type: ' + mime + CRLF + CRLF,
  )
  // [inc-392] 可选字段部序: language 先 prompt 后 closing(字节级确定性; 皆缺省
  // → closing 字节与既有形态逐位一致)
  const fieldParts: Uint8Array[] = []
  if (language) {
    fieldParts.push(enc.encode(
      CRLF + '--' + BOUNDARY + CRLF +
      'Content-Disposition: form-data; name=' + DQ + 'language' + DQ + CRLF + CRLF +
      language,
    ))
  }
  if (prompt) {
    fieldParts.push(enc.encode(
      CRLF + '--' + BOUNDARY + CRLF +
      'Content-Disposition: form-data; name=' + DQ + 'prompt' + DQ + CRLF + CRLF +
      prompt,
    ))
  }
  fieldParts.push(enc.encode(CRLF + '--' + BOUNDARY + '--' + CRLF))
  return {
    contentType: 'multipart/form-data; boundary=' + BOUNDARY,
    body: concatBytes([head, params.bytes, ...fieldParts]),
  }
}

/** 转写面同构的 provider(openai 兼容 /audio/transcriptions); anthropic/zhipu 面挂账 */
const TRANSCRIPTION_PROVIDERS: ReadonlyArray<LlmProvider> = ['openai', 'openai-compatible']

export interface TranscribeAudioParams {
  bytes: Uint8Array
  fileName: string
  mime: string
  model?: string
  language?: string
}
/**
 * Realm-safe Uint8Array check: in the jsdom test realm the global Uint8Array and the
 * node-realm Buffer are cross-realm, so instanceof empirically fails; the internal-slot
 * tag of Object.prototype.toString is realm-independent (probe-strings-inc343).
 */
export function isUint8ArrayBytes(value: unknown): value is Uint8Array {
  return value instanceof Uint8Array || Object.prototype.toString.call(value) === '[object Uint8Array]'
}


/** [inc-380/inc-386] 暂存时长探测: 临时写入 → 探测 → 毫秒时长 | undefined。
 *  暂存/探测异常 → undefined(诚实缺位不阻塞主流程 —— 探测机制故障不得吞掉转写本身)。
 *  ffprobe 按内容探测, 扩展名无关(固定 audio-0.bin); 清理在 finally 等待(确定性无残留)。
 *  [inc-386] 返回毫秒时长供分块面复用(分段公式需已知时长; 超限判定文本不变)。 */
async function probeAudioDurationMs(
  bytes: Uint8Array,
  opts: { probeImpl?: (filePath: string) => Promise<number | undefined>; stagingRoot?: string },
): Promise<number | undefined> {
  let dir = ''
  try {
    dir = await mkdtemp(path.join(opts.stagingRoot ?? os.tmpdir(), STAGING_PREFIX))
    const audioPath = path.join(dir, 'audio-0.bin')
    await writeFile(audioPath, bytes)
    const probe = opts.probeImpl ?? defaultProviderProbeDurationMs
    return await probe(audioPath)
  } catch {
    // 暂存/探测异常 → 继续(诚实缺位, 与 CLI 面 inc-345 契约同纪律)
    return undefined
  } finally {
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {})
  }
}

/** [inc-380] 缺省时长探测: FfmpegMedia.probeMediaDurationMs(inc-339 规范 ffprobe 探测;
 *  参数与 CLI 面缺省探测逐项等价; NaN/<=0/超时/失败 -> undefined 诚实缺位)。 */
async function defaultProviderProbeDurationMs(filePath: string): Promise<number | undefined> {
  return probeMediaDurationMs({ filePath })
}

/** [inc-383] provider 面预归一产物(归一字节 + 改写的文件名/mime) */
interface NormalizedProviderAudio {
  bytes: Uint8Array<ArrayBuffer>
  fileName: string
  mime: string
}

/** [inc-383] 归一目标 → 输出扩展名 + mime(与 buildTranscriptionForm 消毒纪律衔接) */
const NORMALIZE_OUTPUT_META: Record<ProviderNormalizeFormat, { ext: string; mime: string }> = {
  wav: { ext: '.wav', mime: 'audio/wav' },
  mp3: { ext: '.mp3', mime: 'audio/mpeg' },
}

/** [inc-383] 消毒文件名换扩展名(无扩展名回落追加; 128 截断纪律同 sanitize) */
function withNormalizedExtension(fileName: string, ext: string): string {
  const safe = sanitizeTranscriptionFileName(fileName)
  const dot = safe.lastIndexOf('.')
  const base = dot > 0 ? safe.slice(0, dot) : safe
  return (base + ext).slice(0, 128)
}

/** [inc-383] 缺省归一实现: FfmpegMedia.normalizeAudioForProvider(inc-339 内核 runner/超时纪律) */
async function defaultProviderNormalize(
  inputPath: string,
  outputPath: string,
  format: ProviderNormalizeFormat,
): Promise<void> {
  await normalizeAudioForProvider({ inputPath, outputPath, format })
}

/**
 * [inc-383] provider 面预归一: 原始字节暂存 → ffmpeg 归一 → 读回归一产物。
 *  暂存/归一异常 → throw(调用方转诚实 ok:false —— 用户显式声明原格式不受支持,
 *  静默回退原样会掩盖环境故障; riffado#383 permanent 分类纪律等价)。
 *  暂存目录 finally 确定性清理(无残留, 与 inc-380 探测暂存同纪律)。 */
async function normalizeProviderAudioBytes(
  params: { bytes: Uint8Array; fileName: string },
  format: ProviderNormalizeFormat,
  opts: {
    normalizeImpl?: (inputPath: string, outputPath: string, format: ProviderNormalizeFormat) => Promise<void>
    normalizeStagingRoot?: string
  },
): Promise<NormalizedProviderAudio> {
  const meta = NORMALIZE_OUTPUT_META[format]
  let dir = ''
  try {
    dir = await mkdtemp(path.join(opts.normalizeStagingRoot ?? os.tmpdir(), STAGING_PREFIX))
    const inputPath = path.join(dir, 'audio-0.in')
    const outputPath = path.join(dir, 'audio-1' + meta.ext)
    await writeFile(inputPath, params.bytes)
    const impl = opts.normalizeImpl ?? defaultProviderNormalize
    await impl(inputPath, outputPath, format)
    const raw = await readFile(outputPath)
    const bytes = new Uint8Array(raw.byteLength)
    bytes.set(raw)
    if (bytes.length === 0) throw new Error('normalized audio output is empty')
    return {
      bytes,
      fileName: withNormalizedExtension(params.fileName, meta.ext),
      mime: meta.mime,
    }
  } finally {
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {})
  }
}

/**
 * 以 LlmConfig 密钥面发起转写: provider 门控 → URL 拼接 → multipart POST → { text } 解析。
 * 不抛 —— 任何失败形态 ok:false + error(调用方诚实降级)。fetchImpl 注入缝(单测)。
 */
export async function transcribeAudioWithConfig(
  config: LlmConfig,
  params: TranscribeAudioParams,
  opts: {
    fetchImpl?: typeof fetch
    timeoutMs?: number
    /** [inc-380] 转写时长上限(秒); 探测失败/未知继续, 超限诚实拒绝; 未设不做上限探测(inc-345 CLI 面契约同构) */
    maxDurationSeconds?: number
    /** [inc-380] 时长探测缝(毫秒 | undefined), 缺省 FfmpegMedia.probeMediaDurationMs */
    probeImpl?: (filePath: string) => Promise<number | undefined>
    /** [inc-380] 探测暂存根目录, 缺省 os.tmpdir() */
    stagingRoot?: string
    /** [inc-381] 字节大小上限(字节); 超限诚实拒绝零浪费上传; 未设或非正 = 无大小守卫 */
    maxBytes?: number
    /** [inc-383] provider 面预归一目标格式('wav' = 16-bit WAV whisper.cpp 官方配方;
     *  'mp3' = libmp3lame 最小通用容器); 未设 = 原样直传(显式门控, 零回归) */
    normalizeFormat?: ProviderNormalizeFormat
    /** [inc-383] 归一注入缝(单测); 缺省 FfmpegMedia.normalizeAudioForProvider */
    normalizeImpl?: (inputPath: string, outputPath: string, format: ProviderNormalizeFormat) => Promise<void>
    /** [inc-383] 归一暂存根目录, 缺省 os.tmpdir() */
    normalizeStagingRoot?: string
    /** [inc-386] 超限音频分块上传开关: 未设/true = 启用(缺省, 超限分段转写严格更优于丢弃);
     *  false = 关闭(旧拒绝行为, 零回归) */
    chunkedUpload?: boolean
    /** [inc-386] 分段注入缝(单测 DI); 缺省 FfmpegMedia.segmentAudioForProvider */
    segmentImpl?: (params: {
      inputPath: string
      outputDir: string
      segmentSeconds: number
      format: ProviderNormalizeFormat
    }) => Promise<string[]>
    /** [inc-386] 分块暂存根目录, 缺省 os.tmpdir() */
    chunkStagingRoot?: string
    /** [inc-387] VAD 静音感知分段开关('vad' = 静音探测 + 切点分段, 失败回退固定切分; 未设 = 固定时长分段零回归) */
    segmentMode?: 'vad' | 'time'
    /** [inc-387] VAD 静音探测注入缝(单测 DI); 缺省 FfmpegMedia.detectAudioSilences */
    silenceDetectImpl?: (inputPath: string) => Promise<Array<{ start: number; end: number }>>
    /** [inc-387] VAD 切点分段注入缝(单测 DI); 缺省 FfmpegMedia.sliceAudioSegments */
    sliceImpl?: (params: {
      inputPath: string
      outputDir: string
      cutPoints: number[]
      totalSeconds: number
      format: ProviderNormalizeFormat
    }) => Promise<string[]>
    /** [inc-395] VAD 噪声容差(dB)透传; 未设 = 跟随默认常量(PROVIDER_VAD_NOISE_DB -35) */
    vadNoiseDb?: number
    /** [inc-395] VAD 最小静音时长(秒)透传; 未设 = 跟随默认常量(PROVIDER_VAD_MIN_SILENCE_SECONDS 0.3) */
    vadMinSilenceSeconds?: number
  } = {},
): Promise<LlmResponse> {
  const started = Date.now()
  const provider = config.provider
  const model = typeof params.model === 'string' && params.model.trim() ? params.model.trim() : (config.defaultModel ?? '')
  if (!TRANSCRIPTION_PROVIDERS.includes(provider)) {
    return { ok: false, provider, content: '', model, durationMs: 0, error: 'transcription provider unsupported (openai/openai-compatible only)' }
  }
  if (!model) {
    return { ok: false, provider, content: '', model, durationMs: 0, error: 'transcription model required (set the audio model first)' }
  }
  if (!isUint8ArrayBytes(params.bytes) || params.bytes.length === 0) {
    return { ok: false, provider, content: '', model, durationMs: 0, error: 'transcription audio bytes missing' }
  }
  // [inc-386] 分块上传开关解析: 未设/true = 启用缺省(超限音频分块转写严格更优于丢弃 ——
  // zeroclaw#11764 超限静默丢弃痛点); false = 关闭(旧拒绝行为, 零回归)。
  const chunkedUpload = opts.chunkedUpload !== false
  // [inc-381] 字节大小上限守卫(先于请求): 大小内存已知零 I/O, 廉价拒绝优先; 超限诚实拒绝零浪费上传。
  // [inc-386] 超限 + 分块启用 → 分块路径(见下); 超限 + 分块关闭 → 旧拒绝(文本逐字节不变)。
  const maxBytes = opts.maxBytes
  const sizeExceeded = typeof maxBytes === 'number' && maxBytes > 0 && params.bytes.length > maxBytes
  const sizeCapError =
    'audio size ' + params.bytes.length + ' bytes exceeds transcription cap ' + maxBytes + ' bytes'
  if (sizeExceeded && !chunkedUpload) {
    return { ok: false, provider, content: '', model, durationMs: Date.now() - started, error: sizeCapError }
  }

  // [inc-380] 时长上限探测(先于请求): 探测失败/未知继续(诚实缺位, inc-345 CLI 面契约同构)。
  // [inc-386] 探测结果复用给分块分段(分段公式需已知时长, 不二次探测); 超限 + 分块启用 → 分块路径。
  const maxSeconds = opts.maxDurationSeconds
  let probedDurationMs: number | undefined
  if (typeof maxSeconds === 'number' && maxSeconds > 0) {
    probedDurationMs = await probeAudioDurationMs(params.bytes, opts)
    if (typeof probedDurationMs === 'number' && probedDurationMs > maxSeconds * 1000) {
      const capError =
        'audio duration ' + Math.round(probedDurationMs / 1000) + 's exceeds transcription cap ' + maxSeconds + 's'
      if (!chunkedUpload) {
        return { ok: false, provider, content: '', model, durationMs: Date.now() - started, error: capError }
      }
    }
  }

  // [inc-386] 超限(大小或时长) + 分块启用 → 分块路径; 探测失败(size-only 触发) →
  // 诚实拒绝(旧 size 拒绝文本 —— 分段公式需已知时长)。
  const durationExceeded =
    typeof probedDurationMs === 'number' && typeof maxSeconds === 'number' && maxSeconds > 0 && probedDurationMs > maxSeconds * 1000
  if ((sizeExceeded || durationExceeded) && chunkedUpload) {
    if (typeof probedDurationMs !== 'number') {
      return { ok: false, provider, content: '', model, durationMs: Date.now() - started, error: sizeCapError }
    }
    return transcribeChunkedViaProvider(config, params, opts, {
      started,
      provider,
      model,
      maxBytes,
      maxSeconds,
      probedDurationMs,
    })
  }

  // [inc-383] provider 面预归一(格式兼容面): 显式门控后 ffmpeg 归一为目标容器
  // (wav = whisper.cpp 官方配方 16-bit WAV; mp3 = 最小通用容器)再上传;
  // 归一失败诚实 ok:false(不静默回退原样 —— 用户显式声明原格式不受支持);
  // 归一后大小复检(归一可能膨胀: ogg 2MB → wav 10MB+; riffado#383 4x 证据)。
  let sendBytes: Uint8Array = params.bytes
  let sendFileName = params.fileName
  let sendMime = params.mime
  const normalizeFormat = opts.normalizeFormat
  if (normalizeFormat === 'wav' || normalizeFormat === 'mp3') {
    let normalized: NormalizedProviderAudio
    try {
      normalized = await normalizeProviderAudioBytes(
        { bytes: params.bytes, fileName: params.fileName },
        normalizeFormat,
        opts,
      )
    } catch (e) {
      return {
        ok: false,
        provider,
        content: '',
        model,
        durationMs: Date.now() - started,
        error: 'provider audio normalization failed: ' + String(e),
      }
    }
    sendBytes = normalized.bytes
    sendFileName = normalized.fileName
    sendMime = normalized.mime
    if (typeof maxBytes === 'number' && maxBytes > 0 && sendBytes.length > maxBytes) {
      return {
        ok: false,
        provider,
        content: '',
        model,
        durationMs: Date.now() - started,
        error: 'normalized audio size ' + sendBytes.length + ' bytes exceeds transcription cap ' + maxBytes + ' bytes',
      }
    }
  }

  return uploadTranscriptionBytes({
    config,
    provider,
    model,
    started,
    bytes: sendBytes,
    fileName: sendFileName,
    mime: sendMime,
    ...(typeof params.language === 'string' && params.language.trim() ? { language: params.language.trim() } : {}),
    normalizeFormat: opts.normalizeFormat,
    timeoutMs: opts.timeoutMs,
    fetchImpl: opts.fetchImpl,
  })
}

/** [inc-384] 端点转写失败分类面: 状态码优先 + 窄短语兜底(electron/agent/ErrorClassifier 纪律:
 *  裸词过匹配教训 —— 裸 'unsupported'/'format' 会误中 Hermes#142624 的 response_format 协议错误,
 *  裸 'rate' 会误中 generate/moderate); format = 端点拒绝音频格式/容器(严格性面, riffado#383
 *  Ollama 'Failed to load image or audio file' 实证); auth = 401/403 密钥; rate = 429 限流;
 *  server = 5xx; other = 其余(诚实兜底, 不猜原因)。 */
export type TranscriptionFailureKind = 'format' | 'auth' | 'rate' | 'server' | 'other'

/** [inc-384] format 类窄短语集(无歧义限定词组; ActiveHarness 文档 + sglang/AGIME media type 口径交叉) */
const FORMAT_REJECTION_HITS: ReadonlyArray<string> = [
  'unsupported media',
  'invalid media',
  'media type',
  'mime',
  'codec',
  'decode',
  'failed to load',
  'cannot load',
  'audio file',
  'unsupported format',
  'invalid format',
  'unsupported audio',
  'unsupported container',
  'invalid file',
  'unsupported file',
]

/** [inc-384] 分类纯函数: 401/403 → auth; 429 → rate; >=500 → server; 400/415/422 + 窄短语 → format; 其余 other */
export function classifyTranscriptionFailure(status: number, bodyText: string): TranscriptionFailureKind {
  if (status === 401 || status === 403) return 'auth'
  if (status === 429) return 'rate'
  if (status >= 500) return 'server'
  if (status === 400 || status === 415 || status === 422) {
    const body = typeof bodyText === 'string' ? bodyText.toLowerCase() : ''
    for (const hit of FORMAT_REJECTION_HITS) {
      if (body.includes(hit)) return 'format'
    }
  }
  return 'other'
}

/** [inc-384] 分类 → 可操作指导(错误契约 + 日志面); server/other → 空串(诚实缺位, 不编造原因)。
 *  normalizeEnabled: 归一已开时 format 指导换形态(查端点文档/服务端转换, inc-383 --convert 取证方向)。 */
export function transcriptionFailureHint(kind: TranscriptionFailureKind, normalizeEnabled: boolean): string {
  if (kind === 'format') {
    return normalizeEnabled
      ? 'hint: pre-normalization is enabled and the endpoint still rejected the audio; check the endpoint docs for accepted containers or server-side conversion (e.g. whisper.cpp server --convert)'
      : 'hint: openai-compatible endpoints are often format-strict; try audio pre-normalization (nova.audio.providerNormalizeFormat = wav or mp3)'
  }
  if (kind === 'auth') return 'hint: check the API key configured for this provider (transcription reuses the provider key)'
  if (kind === 'rate') return 'hint: endpoint rate limited; retry later'
  return ''
}

/** [inc-386] 分块段文件名(原文件名消毒换段号后缀; 128 截断纪律同 sanitize) */
function chunkSegmentFileName(fileName: string, index: number, ext: string): string {
  const safe = sanitizeTranscriptionFileName(fileName)
  const dot = safe.lastIndexOf('.')
  const base = dot > 0 ? safe.slice(0, dot) : safe
  return (base + '-seg-' + String(index).padStart(3, '0') + '.' + ext).slice(0, 128)
}

/**
 * [inc-392] 段间上下文条件化纯函数: 前段已得文本尾部 → prompt 文本。
 * OpenAI /audio/transcriptions prompt 参数官方语义(haystack 文档活体 L182-184:
 * guide the model style or continue a previous audio segment); whisper.cpp
 * C API initial_prompt 先例(whisper.h L527-534: prepend 至解码窗口, 224 token
 * 帽依据 whisper_n_text_ctx()/2)。
 * 拼接尾部 → trim → 尾 CHUNKED_CONTEXT_MAX_CHARS 截断(inc-385 200 字符纪律同源);
 * 空/全空白/非数组 → undefined(诚实缺位, prompt 不传)。
 * 取拼接尾部而非仅末段: 末段空文本(中段静音正常, inc-386 allowEmptyText)时
 * 自动回退更早非空段尾部。
 */
export function buildChunkedContextPrompt(texts: string[]): string | undefined {
  if (!Array.isArray(texts) || texts.length === 0) return undefined
  const joined = texts.join(' ').trim()
  if (!joined) return undefined
  return joined.slice(-CHUNKED_CONTEXT_MAX_CHARS)
}

/** [inc-386] 缺省分段实现: FfmpegMedia.segmentAudioForProvider(gbrain 生产先例融合) */
async function defaultProviderSegment(params: {
  inputPath: string
  outputDir: string
  segmentSeconds: number
  format: ProviderNormalizeFormat
}): Promise<string[]> {
  return segmentAudioForProvider(params)
}

/**
 * [inc-386] 单次转写上传(从 transcribeAudioWithConfig 提取, 单次面与分块面共用):
 * URL 拼接 → multipart POST → 超时/分类/JSON 解析 —— 单次面行为逐字节不变(重构验证)。
 * allowEmptyText: 分块面空文本段贡献 ''(中段静音正常); 单次面缺省 false(旧契约不变)。
 */
async function uploadTranscriptionBytes(p: {
  config: LlmConfig
  provider: LlmProvider
  model: string
  started: number
  bytes: Uint8Array
  fileName: string
  mime: string
  language?: string
  prompt?: string
  normalizeFormat?: ProviderNormalizeFormat
  timeoutMs?: number
  fetchImpl?: typeof fetch
  allowEmptyText?: boolean
}): Promise<LlmResponse> {
  const fail = (error: string): LlmResponse => ({
    ok: false,
    provider: p.provider,
    content: '',
    model: p.model,
    durationMs: Date.now() - p.started,
    error,
  })
  // Empirical: String.prototype.trimEnd with an argument is a no-op in this runtime
  // (probe-strings-inc343); strip tail slashes one by one via charAt/slice instead.
  let baseUrl = p.config.apiBaseUrl || DEFAULT_API_BASE[p.provider]
  while (baseUrl.length > 0 && baseUrl.charAt(baseUrl.length - 1) === '/') {
    baseUrl = baseUrl.slice(0, -1)
  }
  const url = baseUrl + '/audio/transcriptions'
  const form = buildTranscriptionForm({
    bytes: p.bytes,
    fileName: p.fileName,
    mime: p.mime,
    model: p.model,
    ...(p.language ? { language: p.language } : {}),
    ...(p.prompt ? { prompt: p.prompt } : {}),
  })
  const timeoutMs = typeof p.timeoutMs === 'number' && Number.isFinite(p.timeoutMs) && p.timeoutMs > 0 ? Math.floor(p.timeoutMs) : AUDIO_TRANSCRIPTION_TIMEOUT_MS
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  const fetchImpl = p.fetchImpl ?? fetch
  let res: Response
  try {
    const headers: Record<string, string> = { 'Content-Type': form.contentType }
    if (p.config.apiKey) headers.Authorization = 'Bearer ' + p.config.apiKey
    res = await fetchImpl(url, { method: 'POST', headers, body: form.body, signal: controller.signal })
  } catch (e) {
    const detail = controller.signal.aborted ? 'transcription timed out after ' + timeoutMs + 'ms' : 'transcription request failed: ' + String(e)
    return fail(detail)
  } finally {
    clearTimeout(timer)
  }
  if (!res.ok) {
    let detail = ''
    try {
      detail = (await res.text()).slice(0, ERROR_BODY_MAX_CHARS)
    } catch {
      // body 不可读 → 仅状态码(诚实缺位)
    }
    // [inc-384] 端点错误分类面: 状态码优先 + 窄短语兜底(ErrorClassifier 纪律);
    // format/auth/rate → 可操作指导进错误契约 + 日志面点名(可调试); server/other → 仅状态码 + 截断 body。
    const kind = classifyTranscriptionFailure(res.status, detail)
    const hint = transcriptionFailureHint(kind, p.normalizeFormat === 'wav' || p.normalizeFormat === 'mp3')
    const error =
      'transcription HTTP ' + res.status + (detail ? ': ' + detail : '') + (hint ? ' (' + hint + ')' : '')
    if (kind === 'format' || kind === 'auth' || kind === 'rate') {
      LogManager.getInstance().warn(
        '[AudioTranscription] endpoint rejected transcription; kind=' + kind + ' status=' + res.status + ': ' + error,
      )
    }
    return fail(error)
  }
  let json: unknown
  try {
    json = await res.json()
  } catch {
    return fail('transcription response is not JSON')
  }
  const text = (json as { text?: unknown } | null)?.text
  if (typeof text !== 'string' || !text.trim()) {
    if (p.allowEmptyText) {
      // [inc-386] 空文本段 → 贡献 ''(中段静音正常, 非失败 —— 与单次面语义差异如实声明)
      return { ok: true, provider: p.provider, content: '', model: p.model, durationMs: Date.now() - p.started }
    }
    return fail('transcription response has no text')
  }
  return { ok: true, provider: p.provider, content: text, model: p.model, durationMs: Date.now() - p.started }
}

/**
 * [inc-386] 分块上传转写(长语音面; gbrain transcribeLargeFile 生产先例融合):
 * 超限(大小或时长)音频 → ffmpeg segment muxer 分段 → 逐段上传转写 → 空格拼接。
 * 对标依据: zeroclaw#11764 超限静默丢弃痛点(openclaw 无分块: CLI 面截断/节点面跳过);
 * ankora audio-split 同痛点(OpenAI 25MB); whisperX VAD 方向兑现(inc-387);
 * [inc-392] 段间上下文条件化兑现(OpenAI prompt 参数: 前段尾部 → 后段条件化)。
 * 纪律: 失败诚实(任一段失败 → 整体 ok:false); [inc-388] 部分结果披露面: 已成功段的已得文本随失败披露(LlmResponse.partialContent);
 * 空文本段贡献 ''(非失败); 全空 → 拒绝; 暂存 finally 确定性清理。
 */
async function transcribeChunkedViaProvider(
  config: LlmConfig,
  params: TranscribeAudioParams,
  opts: {
    fetchImpl?: typeof fetch
    timeoutMs?: number
    normalizeFormat?: ProviderNormalizeFormat
    segmentImpl?: (params: {
      inputPath: string
      outputDir: string
      segmentSeconds: number
      format: ProviderNormalizeFormat
    }) => Promise<string[]>
    chunkStagingRoot?: string
    /** [inc-387] VAD 静音感知分段开关('vad' = 静音探测 + 切点分段, 失败回退固定切分; 缺省 = 固定时长分段) */
    segmentMode?: 'vad' | 'time'
    /** [inc-387] VAD 静音探测注入缝(单测 DI); 缺省 FfmpegMedia.detectAudioSilences */
    silenceDetectImpl?: (inputPath: string) => Promise<Array<{ start: number; end: number }>>
    /** [inc-387] VAD 切点分段注入缝(单测 DI); 缺省 FfmpegMedia.sliceAudioSegments */
    sliceImpl?: (params: {
      inputPath: string
      outputDir: string
      cutPoints: number[]
      totalSeconds: number
      format: ProviderNormalizeFormat
    }) => Promise<string[]>
    /** [inc-395] VAD 噪声容差(dB)透传(来自 transcribeAudioWithConfig opts; 未设 = 跟随默认常量) */
    vadNoiseDb?: number
    /** [inc-395] VAD 最小静音时长(秒)透传(未设 = 跟随默认常量) */
    vadMinSilenceSeconds?: number
  },
  ctx: {
    started: number
    provider: LlmProvider
    model: string
    maxBytes?: number
    maxSeconds?: number
    probedDurationMs: number
  },
): Promise<LlmResponse> {
  const reject = (error: string, partial?: string): LlmResponse => ({
    ok: false,
    provider: ctx.provider,
    content: '',
    model: ctx.model,
    durationMs: Date.now() - ctx.started,
    error,
    // [inc-388] 部分结果披露面: 已成功段的已得文本随失败披露(仅非空时存在, 诚实)
    ...(partial && partial.trim() ? { partialContent: partial.trim() } : {}),
  })
  const durationSec = ctx.probedDurationMs / 1000
  if (!(durationSec > 0)) {
    return reject('audio duration could not be determined for chunked upload')
  }
  // segmentSeconds 帽收敛(gbrain bytesPerSecond 公式 + 0.8 安全系数):
  // 时长帽与大小帽各推一帽, 取 min; 算得 <=0 → 音频过密无法分段, 诚实拒绝。
  const caps: number[] = []
  if (typeof ctx.maxSeconds === 'number' && ctx.maxSeconds > 0) caps.push(ctx.maxSeconds)
  if (typeof ctx.maxBytes === 'number' && ctx.maxBytes > 0) {
    const bytesPerSecond = params.bytes.length / durationSec
    caps.push(Math.floor((ctx.maxBytes * PROVIDER_SEGMENT_SIZE_SAFETY) / bytesPerSecond))
  }
  if (caps.length === 0) {
    return reject('audio limits unknown; cannot compute chunk segmentation')
  }
  const computed = Math.min(...caps)
  if (computed <= 0) {
    return reject('audio too dense for chunked upload under size cap')
  }
  const segmentSeconds = Math.max(1, computed)
  const expectedChunks = Math.ceil(durationSec / segmentSeconds)
  if (expectedChunks > PROVIDER_SEGMENT_MAX_CHUNKS) {
    return reject('audio requires ~' + expectedChunks + ' chunks, exceeds chunk cap ' + PROVIDER_SEGMENT_MAX_CHUNKS)
  }
  // v1 一律重编码: chunk 格式 = 归一旋钮(若设)否则 mp3(尺寸安全缺省, 如实声明)
  const chunkFormat: ProviderNormalizeFormat =
    opts.normalizeFormat === 'wav' || opts.normalizeFormat === 'mp3' ? opts.normalizeFormat : 'mp3'
  const meta = NORMALIZE_OUTPUT_META[chunkFormat]
  const language = typeof params.language === 'string' && params.language.trim() ? params.language.trim() : undefined
  let dir = ''
  try {
    dir = await mkdtemp(path.join(opts.chunkStagingRoot ?? os.tmpdir(), STAGING_PREFIX))
    const inputPath = path.join(dir, 'audio-0.in')
    await writeFile(inputPath, params.bytes)
    let segments: string[]
    // [inc-387] VAD 静音感知分段(segmentMode = 'vad'): 静音探测 → 切点构建 → 切点分段;
    // 探测失败/无静音 → 回退固定时长 segment muxer(inc-386 路径, 诚实缺位回退);
    // 切点分段失败 → 诚实拒绝(段文件已写, 回退会命名冲突 —— 不 fallback 如实声明)。
    if (opts.segmentMode === 'vad') {
      // [inc-395] 缺省探测实现闭包: 用户可配灵敏度参数透传 detectAudioSilences
      // (未设 = 跟随 PROVIDER_VAD_* 默认常量, 诚实; DI 缝 silenceDetectImpl 优先)。
      const detectImpl =
        opts.silenceDetectImpl ??
        ((inputPath: string) =>
          defaultProviderSilenceDetect(inputPath, opts.vadNoiseDb, opts.vadMinSilenceSeconds))
      let silences: Array<{ start: number; end: number }> = []
      try {
        silences = await detectImpl(inputPath)
      } catch {
        silences = []
      }
      const cutPoints = buildSilenceAlignedCutPoints(silences, durationSec, segmentSeconds)
      if (cutPoints.length > 0) {
        const sliceImpl = opts.sliceImpl ?? defaultProviderSlice
        try {
          segments = await sliceImpl({
            inputPath,
            outputDir: dir,
            cutPoints,
            totalSeconds: durationSec,
            format: chunkFormat,
          })
        } catch (e) {
          return reject('provider audio segmentation failed: ' + String(e))
        }
      } else {
        const segmentImpl = opts.segmentImpl ?? defaultProviderSegment
        try {
          segments = await segmentImpl({ inputPath, outputDir: dir, segmentSeconds, format: chunkFormat })
        } catch (e) {
          return reject('provider audio segmentation failed: ' + String(e))
        }
      }
    } else {
      const segmentImpl = opts.segmentImpl ?? defaultProviderSegment
      try {
        segments = await segmentImpl({ inputPath, outputDir: dir, segmentSeconds, format: chunkFormat })
      } catch (e) {
        return reject('provider audio segmentation failed: ' + String(e))
      }
    }
    if (!Array.isArray(segments) || segments.length === 0) {
      return reject('segmentation produced no segments')
    }
    if (segments.length > PROVIDER_SEGMENT_MAX_CHUNKS) {
      return reject('segmented audio exceeds chunk cap ' + PROVIDER_SEGMENT_MAX_CHUNKS)
    }
    const texts: string[] = []
    for (let i = 0; i < segments.length; i += 1) {
      const index = i + 1
      const raw = await readFile(segments[i])
      const segBytes = new Uint8Array(raw.byteLength)
      segBytes.set(raw)
      // 逐段大小复检(段可能因关键帧对齐膨胀越帽; gbrain 无此复检, 本方加帽如实声明)
      if (typeof ctx.maxBytes === 'number' && ctx.maxBytes > 0 && segBytes.length > ctx.maxBytes) {
        return reject(
          'chunk ' + index + '/' + segments.length + ' size ' + segBytes.length + ' bytes exceeds transcription cap ' + ctx.maxBytes + ' bytes',
          texts.join(' '),
        )
      }
      // [inc-392] 段间上下文条件化: 前段已得文本尾部 → prompt(OpenAI prompt 参数
      // 语义: continue a previous audio segment); i = 0 恒无前文, 不传(诚实缺位)
      const contextPrompt = i > 0 ? buildChunkedContextPrompt(texts) : undefined
      const up = await uploadTranscriptionBytes({
        config,
        provider: ctx.provider,
        model: ctx.model,
        started: ctx.started,
        bytes: segBytes,
        fileName: chunkSegmentFileName(params.fileName, index, meta.ext),
        mime: meta.mime,
        ...(language ? { language } : {}),
        ...(contextPrompt ? { prompt: contextPrompt } : {}),
        normalizeFormat: opts.normalizeFormat,
        timeoutMs: opts.timeoutMs,
        fetchImpl: opts.fetchImpl,
        allowEmptyText: true,
      })
      if (!up.ok) {
        // [inc-388] 部分结果披露: 已成功段的已得文本随失败披露(部分文本不丢)
        return reject(
          'chunked transcription failed at segment ' + index + '/' + segments.length + ': ' + up.error,
          texts.join(' '),
        )
      }
      texts.push(up.content ?? '')
    }
    const joined = texts.join(' ')
    if (!joined.trim()) {
      return reject('chunked transcription produced no text')
    }
    return { ok: true, provider: ctx.provider, content: joined, model: ctx.model, durationMs: Date.now() - ctx.started }
  } catch (e) {
    return reject('chunked transcription failed: ' + String(e))
  } finally {
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {})
  }
}

/**
 * [inc-387] VAD 切点构建纯函数: 目标 = k * segmentSeconds, 容差窗(0.25 * segmentSeconds)内
 * 取最近静音中点, 无静音 → 精确目标; 单调性防御(候选 <= prevCut + minGap → 退精确目标,
 * 仍违 → 跳过该切点 —— 段略长, 逐段大小复检兜底诚实); 切点帽 = PROVIDER_SEGMENT_MAX_CHUNKS - 1。
 * 返回空数组 = 无需切点(调用方回退固定时长分段)。whisperX: VAD 分段降词切割与幻觉方向。
 */
export function buildSilenceAlignedCutPoints(
  silences: Array<{ start: number; end: number }>,
  durationSec: number,
  segmentSeconds: number,
): number[] {
  if (!(durationSec > 0) || !(segmentSeconds > 0)) return []
  if (durationSec <= segmentSeconds) return []
  const tolerance = 0.25 * segmentSeconds
  const minGap = Math.max(1, Math.floor(segmentSeconds / 2))
  const maxCuts = PROVIDER_SEGMENT_MAX_CHUNKS - 1
  const cuts: number[] = []
  for (let k = 1; k * segmentSeconds < durationSec && cuts.length < maxCuts; k += 1) {
    const target = k * segmentSeconds
    let candidate = target
    let bestDistance = Infinity
    for (const span of Array.isArray(silences) ? silences : []) {
      if (span === null || typeof span !== 'object') continue
      if (!(span.end > span.start)) continue
      const mid = (span.start + span.end) / 2
      const distance = Math.abs(mid - target)
      if (distance <= tolerance && distance < bestDistance) {
        bestDistance = distance
        candidate = mid
      }
    }
    const prev = cuts.length > 0 ? cuts[cuts.length - 1] : 0
    if (candidate <= prev + minGap) {
      // 容差候选违单调性 → 退精确目标; 仍违 → 跳过该切点(段略长, 逐段大小复检兜底诚实)
      if (target <= prev + minGap) continue
      candidate = target
    }
    if (candidate <= prev + minGap || candidate >= durationSec) continue
    cuts.push(candidate)
  }
  return cuts
}

/** [inc-387] 缺省 VAD 静音检测: FfmpegMedia.detectAudioSilences
 *  [inc-395] noiseDb/minSilenceSeconds 可选透传(未设 = detectAudioSilences 内部跟随 PROVIDER_VAD_* 默认常量, 诚实) */
async function defaultProviderSilenceDetect(
  inputPath: string,
  noiseDb?: number,
  minSilenceSeconds?: number,
): Promise<Array<{ start: number; end: number }>> {
  return detectAudioSilences({ filePath: inputPath, noiseDb, minSilenceSeconds })
}

/** [inc-387] 缺省 VAD 切点分段: FfmpegMedia.sliceAudioSegments */
async function defaultProviderSlice(params: {
  inputPath: string
  outputDir: string
  cutPoints: number[]
  totalSeconds: number
  format: ProviderNormalizeFormat
}): Promise<string[]> {
  return sliceAudioSegments(params)
}
