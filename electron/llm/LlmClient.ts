/**
 * New World - LLM 统一客户端 (M1 v0.1 合并 ModelManager 后)
 *
 * 统一接口: chat / streamChat / complete (兼容 LlmAgentBrain 老调用).
 * 4 个 provider: openai / anthropic / zhipu / openai-compatible (deepseek/ollama/volc/openrouter/custom/azure-via-openai).
 *
 * 跟旧 ModelManager 的边界:
 *   - LlmClient 负责: 实际 chat / stream (旧 ModelManager 没这能力, 是 stub)
 *   - ModelManager (保留): provider CRUD + test/ping + model list (UI model mgmt 用)
 *   - ChatManager: 流式路径切到 LlmClient.streamChat
 */
import { LogManager } from '../core/LogManager'
import { EventBus } from '../runtime/bridge/EventBus'
import { LlmConfigStore } from './LlmConfigStore'
import { OpenAiAdapter } from './adapters/openai'
import { OpenAiCompatibleAdapter } from './adapters/openai-compatible'
import { isOllamaConfig, OllamaAdapter } from './adapters/ollama'
import { AnthropicAdapter } from './adapters/anthropic'
import { ZhipuAdapter } from './adapters/zhipu'
import type { LlmConfig, LlmRequest, LlmResponse, LlmProvider, LlmStreamChunk, LlmMessage } from './types'
import { hasImages } from './multimodal'
import { createAbortLease } from './abortLease'
import { isProviderReadyForRequest } from './providerCredentials'
import { transcribeAudioWithConfig } from './AudioTranscription'
import type { ProviderNormalizeFormat } from '../core/media/FfmpegMedia'

const DEFAULT_LLM_TIMEOUT_MS = 60_000

export class LlmClient {
  private static instance: LlmClient
  private log = LogManager.getInstance()
  private bus = EventBus.getInstance()
  private configStore = LlmConfigStore.getInstance()
  private openai = new OpenAiAdapter()
  private compat = new OpenAiCompatibleAdapter()
  private ollama = new OllamaAdapter()
  private anthropic = new AnthropicAdapter()
  private zhipu = new ZhipuAdapter()

  private constructor() {}

  public static getInstance(): LlmClient {
    if (!LlmClient.instance) LlmClient.instance = new LlmClient()
    return LlmClient.instance
  }

  /**
   * chat 主入口: 自动选启用的 provider, 若没指定则取 LlmConfigStore.getActive().
   * provider 字段值: openai / anthropic / zhipu / openai-compatible.
   */
  async chat(req: LlmRequest): Promise<LlmResponse> {
    // 【M4-L】显式配置优先:用户自建的 provider 只存在于 ModelManager,
    // LlmConfigStore 里没有 → 以前这里必然返回 "no LLM provider configured"。
    const inline = req.config
    const provider = inline?.provider ?? req.provider ?? this.configStore.getActive()?.provider
    if (!provider) {
      return { ok: false, provider: 'openai', content: '', model: req.model, durationMs: 0, error: 'no LLM provider configured (set via LlmConfig UI)' }
    }
    let config: LlmConfig;
    if (inline) {
      // 显式配置 = 用户已经配好了,不再要求 LlmConfigStore 里有同名 enabled 条目
      config = {
        provider: inline.provider,
        apiKey: inline.apiKey ?? '',
        apiBaseUrl: inline.apiBaseUrl,
        apiFlavor: inline.apiFlavor,
        contextWindow: inline.contextWindow,
        timeoutMs: inline.timeoutMs,
        enabled: true,
        updatedAt: Date.now(),
      };
    } else {
      const stored = this.configStore.get(provider);
      if (!stored || !isProviderReadyForRequest(stored)) {
        return { ok: false, provider, content: '', model: req.model, durationMs: 0, error: `provider ${provider} not enabled or apiKey missing` };
      }
      config = stored;
    }
    void this.bus.publish('llm:request', { provider, model: req.model, msgCount: req.messages.length })
    const lease = createAbortLease(undefined, config.timeoutMs ?? DEFAULT_LLM_TIMEOUT_MS)
    let response: LlmResponse
    try {
      const useOllama = (provider === 'openai' || provider === 'openai-compatible')
        && isOllamaConfig(config)
      response = useOllama ? await this.ollama.chat(config, req, lease.signal)
        : provider === 'openai' ? await this.openai.chat(config, req, lease.signal)
        : provider === 'openai-compatible' ? await this.compat.chat(config, req, lease.signal)
        : provider === 'anthropic' ? await this.anthropic.chat(config, req, lease.signal)
        : await this.zhipu.chat(config, req, lease.signal)
    } finally {
      lease.dispose()
    }
    void this.bus.publish(response.ok ? 'llm:response' : 'llm:error', { provider, model: response.model, durationMs: response.durationMs })
    return response
  }

  /**
   * 流式 chat: 逐 chunk yield LlmStreamChunk. 由 streamChat() 接 signal 取消.
   * 当前只 openai / openai-compatible 支持 SSE 流式; anthropic / zhipu 暂走非流式 fallback.
   */
  async *streamChat(req: LlmRequest, signal?: AbortSignal): AsyncGenerator<LlmStreamChunk> {
    // 【M4-L】同 chat():显式配置优先(用户自建 provider 的通道)
    const inline = req.config
    const provider = inline?.provider ?? req.provider ?? this.configStore.getActive()?.provider
    if (!provider) {
      yield { type: 'error', error: 'no LLM provider configured', provider: 'openai', model: req.model }
      return
    }
    let config: LlmConfig;
    if (inline) {
      config = {
        provider: inline.provider,
        apiKey: inline.apiKey ?? '',
        apiBaseUrl: inline.apiBaseUrl,
        apiFlavor: inline.apiFlavor,
        contextWindow: inline.contextWindow,
        timeoutMs: inline.timeoutMs,
        enabled: true,
        updatedAt: Date.now(),
      };
    } else {
      const stored = this.configStore.get(provider);
      if (!stored || !isProviderReadyForRequest(stored)) {
        yield { type: 'error', error: `provider ${provider} not enabled or apiKey missing`, provider, model: req.model };
        return;
      }
      config = stored;
    }
    void this.bus.publish('llm:request', { provider, model: req.model, msgCount: req.messages.length, stream: true })

    const lease = createAbortLease(signal, config.timeoutMs ?? DEFAULT_LLM_TIMEOUT_MS)
    try {
      const useOllama = (provider === 'openai' || provider === 'openai-compatible')
        && isOllamaConfig(config)
      if (useOllama) {
        yield* this.ollama.streamChat(config, req, lease.signal)
        return
      }
      if (provider === 'openai') {
        yield* this.openai.streamChat(config, req, lease.signal)
        return
      }
      if (provider === 'openai-compatible') {
        yield* this.compat.streamChat(config, req, lease.signal)
        return
      }
      // anthropic / zhipu: 暂走非流式 chat 然后 yield 一次性 chunk (后续 M2 接 SSE)
      const res = provider === 'anthropic'
        ? await this.anthropic.chat(config, req, lease.signal)
        : await this.zhipu.chat(config, req, lease.signal)
      if (!res.ok) {
        yield { type: 'error', error: res.error, provider, model: res.model }
        return
      }
      if (res.content) {
        yield { type: 'content', delta: res.content, accumulated: { content: res.content, reasoning: res.reasoning ?? '' }, provider, model: res.model }
      }
      if (res.toolCalls && res.toolCalls.length > 0) {
        for (const tc of res.toolCalls) {
          yield { type: 'tool_call', toolCall: tc, accumulated: { content: res.content, reasoning: res.reasoning ?? '' }, provider, model: res.model }
        }
      }
      if (res.usage) {
        yield { type: 'usage', usage: res.usage, accumulated: { content: res.content, reasoning: res.reasoning ?? '' }, provider, model: res.model }
      }
      yield { type: 'done', finishReason: res.finishReason, accumulated: { content: res.content, reasoning: res.reasoning ?? '' }, provider, model: res.model }
    } finally {
      lease.dispose()
    }
  }

  /**
   * 简单文本补全(无 messages 历史,只有 user prompt)
   *
   * 【v4.9】支持 model / config 覆盖 —— 之前只接受 provider，
   * 导致「用会话选中模型做判定」这类调用没法实现（只能走全局默认）。
   * GoalRunner 的目标达成判定就卡在这里：明明配了会话 provider，
   * 判定请求却打到空配置上，永远返回"未达成"。
   */
  async complete(prompt: string, opts: {
    provider?: LlmProvider
    system?: string
    maxTokens?: number
    temperature?: number
    /** 指定模型（不传则用 provider 默认） */
    model?: string
    /** 内联 provider 配置（会话级用户自建 provider 走这条） */
    config?: LlmRequest['config']
  } = {}): Promise<LlmResponse> {
    const messages: LlmMessage[] = []
    if (opts.system) messages.push({ role: 'system', content: opts.system })
    messages.push({ role: 'user', content: prompt })
    return this.chat({
      model: opts.model ?? '',
      messages,
      provider: opts.provider,
      maxTokens: opts.maxTokens,
      temperature: opts.temperature,
      ...(opts.config ? { config: opts.config } : {}),
    })
  }

  /**
   * 【v4.14 多模态】视觉补全:把 prompt + 一张/多张图片交给视觉模型。
   *
   * 【为什么要单独入口】
   * 视觉模型通常与文本模型不同（Ollama llava / GPT-4o / Claude Vision），
   * 且调用方（屏幕理解 / 浏览器截图）不关心 tool-call / 历史装载。
   * 这里构造最小 messages（可选 system + 一条带 images 的 user），
   * 复用 chat() 的 provider 选择 + 配置解析 + 事件上报，零重复逻辑。
   *
   * 【model/provider 显式覆盖】
   * 传了就用指定的（配合 visionSettings 让用户挑视觉模型）；
   * 不传则走 LlmConfigStore 当前激活的文本 provider —— 前提是它支持图片。
   * 失败由调用方（understandFrame）降级为 available:false，不谎报。
   */
  async visionComplete(
    prompt: string,
    images: Array<{ dataUrl: string }>,
    opts: {
      provider?: LlmProvider
      model?: string
      system?: string
      maxTokens?: number
      temperature?: number
      config?: LlmRequest['config']
    } = {},
  ): Promise<LlmResponse> {
    const messages: LlmMessage[] = []
    if (opts.system) messages.push({ role: 'system', content: opts.system })
    messages.push({ role: 'user', content: prompt, images })
    if (!hasImages(messages)) {
      return { ok: false, provider: opts.provider ?? 'openai', content: '', model: opts.model ?? '', durationMs: 0, error: 'visionComplete: 无有效图片' }
    }
    return this.chat({
      model: opts.model ?? '',
      messages,
      provider: opts.provider,
      config: opts.config,
      maxTokens: opts.maxTokens ?? 1024,
      temperature: opts.temperature ?? 0.2,
    })
  }

  /**
   * [inc-343] inbound voice transcription entry: offload auxiliary face isomorphic to visionComplete.
   * provider resolution isomorphic to chat() (inline config or LlmConfigStore active item);
   * API Key reuses the key already configured for that provider - no duplicate key storage.
   * Transcription face is openai / openai-compatible only (kernel gate); anthropic/zhipu faces on the books.
   * No bus event face (offload auxiliary chain, honestly declared in the report).
   */
  async transcribeAudio(params: {
    bytes: Uint8Array
    fileName: string
    mime: string
    provider?: LlmProvider
    model?: string
    config?: LlmRequest['config']
    /** [inc-380] 时长上限(秒)透传(provider 面守卫); 缺省不设探测 */
    maxDurationSeconds?: number
    /** [inc-381] 字节大小上限(字节)透传(provider API 大小预检); 缺省不设大小守卫 */
    maxBytes?: number
    /** [inc-383] provider 面预归一格式透传; 缺省 = 原样直传 */
    normalizeFormat?: ProviderNormalizeFormat
    /** [inc-386] 超限音频分块上传透传; 未设 = 启用缺省 */
    chunkedUpload?: boolean
    /** [inc-387] VAD 分段模式透传; 未设 = 固定时长分段 */
    segmentMode?: 'vad' | 'time'
    /** [inc-395] VAD 噪声容差(dB)透传; 未设 = 跟随默认常量(-35) */
    vadNoiseDb?: number
    /** [inc-395] VAD 最小静音时长(秒)透传; 未设 = 跟随默认常量(0.3) */
    vadMinSilenceSeconds?: number
  }): Promise<LlmResponse> {
    const inline = params.config
    const provider =
      inline?.provider ?? params.provider ?? this.configStore.getActive()?.provider
    if (!provider) {
      return {
        ok: false,
        provider: 'openai',
        content: '',
        model: params.model ?? '',
        durationMs: 0,
        error: 'no LLM provider configured (set via LlmConfig UI)',
      }
    }
    let config: LlmConfig
    if (inline) {
      config = {
        provider: inline.provider,
        apiKey: inline.apiKey ?? '',
        apiBaseUrl: inline.apiBaseUrl,
        apiFlavor: inline.apiFlavor,
        contextWindow: inline.contextWindow,
        timeoutMs: inline.timeoutMs,
        enabled: true,
        updatedAt: Date.now(),
      }
    } else {
      const stored = this.configStore.get(provider)
      if (!stored || !isProviderReadyForRequest(stored)) {
        return {
          ok: false,
          provider,
          content: '',
          model: params.model ?? '',
          durationMs: 0,
          error: 'provider ' + provider + ' not enabled or apiKey missing',
        }
      }
      config = stored
    }
    return transcribeAudioWithConfig(config, {
      bytes: params.bytes,
      fileName: params.fileName,
      mime: params.mime,
      ...(params.model ? { model: params.model } : {}),
    }, {
      maxDurationSeconds: params.maxDurationSeconds,
      maxBytes: params.maxBytes,
      normalizeFormat: params.normalizeFormat,
      chunkedUpload: params.chunkedUpload,
      segmentMode: params.segmentMode,
      vadNoiseDb: params.vadNoiseDb,
      vadMinSilenceSeconds: params.vadMinSilenceSeconds,
    })
  }
}
