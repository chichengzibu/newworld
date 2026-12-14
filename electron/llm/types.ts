export type LlmProvider = 'openai' | 'anthropic' | 'zhipu' | 'openai-compatible'

/**
 * 随消息携带的图片（视觉模型输入）。
 * 用 dataUrl（data:image/png;base64,...）而非文件路径 —— 截屏产物本就是内存中的 dataUrl，
 * 且 provider 适配器可直接转成 OpenAI image_url / Anthropic image source。
 */
export interface LlmImage {
  dataUrl: string
}

export interface LlmMessage {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content: string
  /**
   * 可选：本条消息附带的图片。仅在视觉调用（屏幕理解 / 浏览器截图）时设置。
   * content 仍保持 string —— 纯文本消息零影响，ContextEngine 的 token 估算不用改。
   */
  images?: LlmImage[]
  /** tool 消息:对应 tool_call_id */
  toolCallId?: string
  /** assistant 消息:由模型产生的 tool_calls 记录(用于上下文) */
  toolCalls?: LlmToolCall[]
  /** OpenAI 兼容: reasoning_content (deepseek) */
  reasoningContent?: string
}

/** OpenAI 风格 tool 定义 */
export interface LlmTool {
  type: 'function'
  function: {
    name: string
    description?: string
    parameters?: Record<string, unknown>
  }
}

/** 模型产出的工具调用 */
export interface LlmToolCall {
  id: string
  type: 'function'
  function: {
    name: string
    /** JSON-encoded 字符串 */
    arguments: string
  }
}

/**
 * 本次请求**直接指定**的 provider 配置(绕开 LlmConfigStore)。
 *
 * 【为什么需要这条通道】
 * 用户自建的 provider 存在 **ModelManager**(设置 → 模型管理),而 LlmClient
 * 只认 **LlmConfigStore**(设置里**没有**它的入口,`/settings/llm-config` 是
 * 孤岛路由)。于是 agent 路径(自 M4-B 起是聊天的默认路径)永远报
 * "no LLM provider configured" → 每条消息先失败一次再回落旧管道。
 * 这条通道让调用方**按会话**把用户选中的那个 provider 直接带下来。
 */
export interface InlineLlmConfig {
  provider: LlmProvider
  apiKey?: string
  apiBaseUrl?: string
  /**
   * Ollama exposes two materially different protocols. The OpenAI-compatible
   * endpoint cannot apply `num_ctx` per request, so local models must use the
   * native `/api/chat` protocol for bounded memory and predictable latency.
   */
  apiFlavor?: 'openai' | 'ollama'
  /** Runtime context budget for local providers. */
  contextWindow?: number
  /** 单次 LLM 请求的超时预算(毫秒)。来自用户配置的 provider. */
  timeoutMs?: number
  /**
   * 含首次调用的总尝试上限。由 ModelManager 的 maxRetries 转换而来,
   * 仅用于可安全重放的失败;流式输出开始后禁止自动重放。
   */
  maxAttempts?: number
}

export interface LlmRequest {
  model: string
  messages: LlmMessage[]
  temperature?: number
  maxTokens?: number
  /** 模型生成遇到任一字符串时停止。 */
  stop?: string[]
  /** 强制用哪个 provider */
  provider?: LlmProvider
  /**
   * 直接给本次请求的 provider 配置 —— 优先于 provider + LlmConfigStore。
   * 给定即视为"用户显式配置过",不再要求 LlmConfigStore 里有同名的 enabled 条目。
   */
  config?: InlineLlmConfig
  /** 工具定义(OpenAI 风格) */
  tools?: LlmTool[]
  /** 强制工具选择:auto / none / { type: 'function', function: { name } } */
  toolChoice?: 'auto' | 'none' | { type: 'function'; function: { name: string } }
  /** Ollama 兼容:关闭 thinking 模式(qwen3 / deepseek-r1 等) */
  think?: boolean
}

/**
 * 归一后的 token 计数。
 * reasoningTokens 只有 provider 真实回传时才存在 —— UI 据此决定显示与否。
 */
export interface LlmUsage {
  promptTokens: number
  completionTokens: number
  totalTokens: number
  reasoningTokens?: number
}

export interface LlmResponse {
  ok: boolean
  provider: LlmProvider
  content: string
  model: string
  /** token 数 */
  usage?: LlmUsage
  /** ms */
  durationMs: number
  error?: string
  /** [inc-388] 部分结果披露面: 分块转写中途失败时已成功段的已得文本(仅失败时存在, 部分文本不丢) */
  partialContent?: string
  /** 工具调用(模型决定要调的工具) */
  toolCalls?: LlmToolCall[]
  /** thinking 内容(qwen3 / o1 / deepseek-r1 等,UI 可选显示) */
  reasoning?: string
  /** finish_reason:'stop' / 'length' / 'tool_calls' / 'content_filter' */
  finishReason?: string
}

export interface LlmConfig {
  provider: LlmProvider
  apiKey: string
  /** 默认模型(由 provider 决定) */
  defaultModel?: string
  /** API base URL(可选,默认走官方) */
  apiBaseUrl?: string
  /** Request protocol within the provider family. */
  apiFlavor?: 'openai' | 'ollama'
  /** Runtime context budget sent to local providers. */
  contextWindow?: number
  /** 单次 LLM 请求的超时预算(毫秒);缺省由 LlmClient 兜底. */
  timeoutMs?: number
  enabled: boolean
  updatedAt: number
}

export const DEFAULT_MODELS: Record<LlmProvider, string> = {
  openai: 'gpt-4o-mini',
  anthropic: 'claude-3-5-sonnet-20241022',
  zhipu: 'glm-4-flash',
  'openai-compatible': 'gpt-3.5-turbo',
}

export const DEFAULT_API_BASE: Record<LlmProvider, string> = {
  openai: 'https://api.openai.com/v1',
  anthropic: 'https://api.anthropic.com/v1',
  zhipu: 'https://open.bigmodel.cn/api/paas/v4',
  'openai-compatible': 'http://127.0.0.1:11434/v1', // Ollama 默认
}

/** Conservative runtime context for local Ollama models. */
export const DEFAULT_OLLAMA_CONTEXT_WINDOW = 8192

/** OpenAI 风格流式 chunk (用于 LlmClient.streamChat) */
export interface LlmStreamChunk {
  type: 'content' | 'thinking' | 'tool_call' | 'usage' | 'done' | 'error'
  /** content / thinking 时是当前 chunk 的文本 */
  delta?: string
  /** 累积的内容 (snapshot, 用于客户端拼接) */
  accumulated?: { content: string; reasoning: string }
  /** tool_call 时的整条 call (聚合后) */
  toolCall?: LlmToolCall
  /** usage chunk */
  usage?: LlmUsage
  /** done 时填 finishReason */
  finishReason?: string
  /** error 时填 */
  error?: string
  provider: LlmProvider
  model: string
}
