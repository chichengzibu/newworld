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
import { normalizeAudioForProvider, probeMediaDurationMs, type ProviderNormalizeFormat } from '../core/media/FfmpegMedia'
import { LogManager } from '../core/LogManager'

/** 转写请求默认超时(openclaw audio timeoutSeconds 60 等价) */
export const AUDIO_TRANSCRIPTION_TIMEOUT_MS = 60_000

/** [inc-381] provider 面转写字节大小上限 —— OpenAI Whisper API 25 MB 限制(多独立社区文档 + fetch 核验代码先例交叉佐证);
 *  通道下载面 InboundAudioOffload 已有更严 20 MB 封顶; 本面保护直接调用者与未来通道 */
export const AUDIO_TRANSCRIPTION_PROVIDER_MAX_BYTES = 25 * 1024 * 1024

/** 错误 body 截断长度(不回显全量 —— 提示注入面收敛) */
const ERROR_BODY_MAX_CHARS = 300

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
 * (openclaw language 提示等价; 缺省自动检测, 不编造语言)。
 */
export function buildTranscriptionForm(params: {
  bytes: Uint8Array
  fileName: string
  mime: string
  model: string
  language?: string
}): TranscriptionForm {
  const enc = new TextEncoder()
  const fileName = sanitizeTranscriptionFileName(params.fileName)
  const mime = typeof params.mime === 'string' && params.mime.trim() ? params.mime.trim() : 'application/octet-stream'
  const model = typeof params.model === 'string' ? params.model.trim() : ''
  const language = typeof params.language === 'string' ? params.language.trim() : ''
  const head = enc.encode(
    '--' + BOUNDARY + CRLF +
    'Content-Disposition: form-data; name=' + DQ + 'model' + DQ + CRLF + CRLF +
    model + CRLF +
    '--' + BOUNDARY + CRLF +
    'Content-Disposition: form-data; name=' + DQ + 'file' + DQ + '; filename=' + DQ + fileName + DQ + CRLF +
    'Content-Type: ' + mime + CRLF + CRLF,
  )
  const tail = language
    ? enc.encode(
        CRLF + '--' + BOUNDARY + CRLF +
        'Content-Disposition: form-data; name=' + DQ + 'language' + DQ + CRLF + CRLF +
        language + CRLF + '--' + BOUNDARY + '--' + CRLF,
      )
    : enc.encode(CRLF + '--' + BOUNDARY + '--' + CRLF)
  return {
    contentType: 'multipart/form-data; boundary=' + BOUNDARY,
    body: concatBytes([head, params.bytes, tail]),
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


/** [inc-380] 暂存时长探测: 临时写入 -> 探测 -> 超限返回错误消息, 否则 undefined(继续)。
 *  暂存/探测异常 -> undefined(诚实缺位不阻塞主流程 —— 探测机制故障不得吞掉转写本身)。
 *  ffprobe 按内容探测, 扩展名无关(固定 audio-0.bin); 清理在 finally 等待(确定性无残留)。 */
async function probeDurationCapError(
  bytes: Uint8Array,
  maxSeconds: number,
  opts: { probeImpl?: (filePath: string) => Promise<number | undefined>; stagingRoot?: string },
): Promise<string | undefined> {
  let dir = ''
  try {
    dir = await mkdtemp(path.join(opts.stagingRoot ?? os.tmpdir(), STAGING_PREFIX))
    const audioPath = path.join(dir, 'audio-0.bin')
    await writeFile(audioPath, bytes)
    const probe = opts.probeImpl ?? defaultProviderProbeDurationMs
    const durationMs = await probe(audioPath)
    if (typeof durationMs === 'number' && durationMs > maxSeconds * 1000) {
      return 'audio duration ' + Math.round(durationMs / 1000) + 's exceeds transcription cap ' + maxSeconds + 's'
    }
  } catch {
    // 暂存/探测异常 -> 继续(诚实缺位, 与 CLI 面 inc-345 契约同纪律)
  } finally {
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {})
  }
  return undefined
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
  // [inc-381] 字节大小上限守卫(先于请求): 大小内存已知零 I/O, 廉价拒绝优先; 超限诚实拒绝零浪费上传。
  const maxBytes = opts.maxBytes
  if (typeof maxBytes === 'number' && maxBytes > 0 && params.bytes.length > maxBytes) {
    return {
      ok: false,
      provider,
      content: '',
      model,
      durationMs: Date.now() - started,
      error: 'audio size ' + params.bytes.length + ' bytes exceeds transcription cap ' + maxBytes + ' bytes',
    }
  }

  // [inc-380] 时长上限探测(先于请求): 超限诚实拒绝不上传; 探测失败/未知继续(诚实缺位, inc-345 CLI 面契约同构)。
  const maxSeconds = opts.maxDurationSeconds
  if (typeof maxSeconds === 'number' && maxSeconds > 0) {
    const capError = await probeDurationCapError(params.bytes, maxSeconds, opts)
    if (capError !== undefined) {
      return { ok: false, provider, content: '', model, durationMs: Date.now() - started, error: capError }
    }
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

  // Empirical: String.prototype.trimEnd with an argument is a no-op in this runtime
  // (probe-strings-inc343); strip tail slashes one by one via charAt/slice instead.
  let baseUrl = config.apiBaseUrl || DEFAULT_API_BASE[provider]
  while (baseUrl.length > 0 && baseUrl.charAt(baseUrl.length - 1) === '/') {
    baseUrl = baseUrl.slice(0, -1)
  }
  const url = baseUrl + '/audio/transcriptions'
  const form = buildTranscriptionForm({
    bytes: sendBytes,
    fileName: sendFileName,
    mime: sendMime,
    model,
    ...(typeof params.language === 'string' && params.language.trim() ? { language: params.language.trim() } : {}),
  })
  const timeoutMs = typeof opts.timeoutMs === 'number' && Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0 ? Math.floor(opts.timeoutMs) : AUDIO_TRANSCRIPTION_TIMEOUT_MS
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  const fetchImpl = opts.fetchImpl ?? fetch
  let res: Response
  try {
    const headers: Record<string, string> = { 'Content-Type': form.contentType }
    if (config.apiKey) headers.Authorization = 'Bearer ' + config.apiKey
    res = await fetchImpl(url, { method: 'POST', headers, body: form.body, signal: controller.signal })
  } catch (e) {
    const detail = controller.signal.aborted ? 'transcription timed out after ' + timeoutMs + 'ms' : 'transcription request failed: ' + String(e)
    return { ok: false, provider, content: '', model, durationMs: Date.now() - started, error: detail }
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
    const hint = transcriptionFailureHint(kind, normalizeFormat === 'wav' || normalizeFormat === 'mp3')
    const error =
      'transcription HTTP ' + res.status + (detail ? ': ' + detail : '') + (hint ? ' (' + hint + ')' : '')
    if (kind === 'format' || kind === 'auth' || kind === 'rate') {
      LogManager.getInstance().warn(
        '[AudioTranscription] endpoint rejected transcription; kind=' + kind + ' status=' + res.status + ': ' + error,
      )
    }
    return { ok: false, provider, content: '', model, durationMs: Date.now() - started, error }
  }
  let json: unknown
  try {
    json = await res.json()
  } catch {
    return { ok: false, provider, content: '', model, durationMs: Date.now() - started, error: 'transcription response is not JSON' }
  }
  const text = (json as { text?: unknown } | null)?.text
  if (typeof text !== 'string' || !text.trim()) {
    return { ok: false, provider, content: '', model, durationMs: Date.now() - started, error: 'transcription response has no text' }
  }
  return { ok: true, provider, content: text, model, durationMs: Date.now() - started }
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
