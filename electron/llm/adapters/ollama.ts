/**
 * New World - Ollama native adapter.
 *
 * The OpenAI-compatible endpoint is useful for interoperability, but it does
 * not apply `num_ctx` per request. A local thinking model can therefore load
 * its advertised 262k context, spend minutes before the first token, and make
 * an otherwise healthy chat appear disconnected. The native endpoint supports
 * bounded context and an explicit thinking switch, so agent traffic uses it.
 */
import { LogManager } from '../../core/LogManager'
import type {
  LlmConfig,
  LlmMessage,
  LlmRequest,
  LlmResponse,
  LlmStreamChunk,
  LlmToolCall,
  LlmUsage,
} from '../types'
import { DEFAULT_API_BASE, DEFAULT_MODELS, DEFAULT_OLLAMA_CONTEXT_WINDOW } from '../types'
const MIN_OLLAMA_CONTEXT_WINDOW = 2048
const MAX_OLLAMA_CONTEXT_WINDOW = 32768

export function isOllamaBaseUrl(baseUrl: string): boolean {
  try {
    const url = new URL(baseUrl)
    return url.port === '11434' || url.pathname.includes('/11434')
  } catch {
    return false
  }
}

export function isOllamaConfig(config: LlmConfig): boolean {
  const baseUrl = config.apiBaseUrl
    || (config.provider === 'openai-compatible' ? DEFAULT_API_BASE['openai-compatible'] : '')
  return config.apiFlavor === 'ollama'
    || isOllamaBaseUrl(baseUrl)
}

export function resolveOllamaNativeBaseUrl(baseUrl: string): string {
  const raw = (baseUrl || DEFAULT_API_BASE['openai-compatible']).trim()
  try {
    const url = new URL(raw)
    url.pathname = url.pathname
      .replace(/\/api\/?$/i, '')
      .replace(/\/v1\/?$/i, '')
      .replace(/\/+$/, '')
    url.search = ''
    url.hash = ''
    return url.toString().replace(/\/$/, '')
  } catch {
    return raw
      .replace(/\/api\/?$/i, '')
      .replace(/\/v1\/?$/i, '')
      .replace(/\/+$/, '')
  }
}

function boundedContextWindow(value: number | undefined): number {
  if (!Number.isFinite(value)) return DEFAULT_OLLAMA_CONTEXT_WINDOW
  return Math.min(
    MAX_OLLAMA_CONTEXT_WINDOW,
    Math.max(MIN_OLLAMA_CONTEXT_WINDOW, Math.trunc(value as number)),
  )
}

function parseToolArguments(value: unknown): Record<string, unknown> {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>
  }
  if (typeof value === 'string' && value.trim()) {
    try {
      const parsed = JSON.parse(value)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>
      }
    } catch {
      // Preserve malformed model output as a string-shaped argument.
    }
  }
  return {}
}

function toNativeMessages(messages: LlmMessage[]): Array<Record<string, unknown>> {
  const toolNames = new Map<string, string>()
  for (const message of messages) {
    for (const call of message.toolCalls ?? []) {
      if (call?.id && call?.function?.name) toolNames.set(call.id, call.function.name)
    }
  }

  return messages.map((message) => {
    const out: Record<string, unknown> = {
      role: message.role,
      content: message.content ?? '',
    }
    if (message.images?.length) {
      out.images = message.images
        .map((image) => image.dataUrl.replace(/^data:[^,]+,/, ''))
        .filter(Boolean)
    }
    if (message.toolCalls?.length) {
      out.tool_calls = message.toolCalls.map((call) => ({
        id: call.id,
        type: 'function',
        function: {
          name: call.function.name,
          arguments: parseToolArguments(call.function.arguments),
        },
      }))
    }
    if (message.role === 'tool' && message.toolCallId) {
      out.tool_call_id = message.toolCallId
      const toolName = toolNames.get(message.toolCallId)
      if (toolName) out.tool_name = toolName
    }
    return out
  })
}

function normalizeToolCalls(value: unknown): LlmToolCall[] {
  if (!Array.isArray(value)) return []
  const calls: LlmToolCall[] = []
  value.forEach((call: any, index: number) => {
    const name = typeof call?.function?.name === 'string' ? call.function.name : ''
    if (!name) return
    calls.push({
      id: typeof call?.id === 'string' && call.id
        ? call.id
        : `ollama-tool-${Date.now()}-${index}`,
      type: 'function',
      function: {
        name,
        arguments: typeof call.function.arguments === 'string'
          ? call.function.arguments
          : JSON.stringify(call.function.arguments ?? {}),
      },
    })
  })
  return calls
}

function usageFrom(data: Record<string, any>): LlmUsage | undefined {
  const promptTokens = Number(data.prompt_eval_count)
  const completionTokens = Number(data.eval_count)
  const hasPrompt = Number.isFinite(promptTokens)
  const hasCompletion = Number.isFinite(completionTokens)
  if (!hasPrompt && !hasCompletion) return undefined
  const prompt = hasPrompt ? promptTokens : 0
  const completion = hasCompletion ? completionTokens : 0
  return {
    promptTokens: prompt,
    completionTokens: completion,
    totalTokens: prompt + completion,
  }
}

function requestBody(
  config: LlmConfig,
  req: LlmRequest,
  stream: boolean,
): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model: req.model || config.defaultModel || DEFAULT_MODELS['openai-compatible'],
    messages: toNativeMessages(req.messages),
    stream,
    think: req.think ?? false,
    options: {
      num_ctx: boundedContextWindow(config.contextWindow),
      num_predict: req.maxTokens ?? 4096,
      temperature: req.temperature ?? 0.7,
    },
  }
  if (req.tools && req.tools.length > 0) {
    body.tools = req.tools
  }
  if (req.stop && req.stop.length > 0) {
    ;(body.options as Record<string, unknown>).stop = req.stop
  }
  return body
}

export class OllamaAdapter {
  private log = LogManager.getInstance()

  async chat(config: LlmConfig, req: LlmRequest, signal?: AbortSignal): Promise<LlmResponse> {
    const startedAt = Date.now()
    const model = req.model || config.defaultModel || DEFAULT_MODELS['openai-compatible']
    const baseUrl = resolveOllamaNativeBaseUrl(config.apiBaseUrl || '')
    try {
      const response = await fetch(`${baseUrl}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(requestBody(config, req, false)),
        signal,
      })
      if (!response.ok) {
        const detail = await response.text()
        return {
          ok: false,
          provider: 'openai-compatible',
          content: '',
          model,
          durationMs: Date.now() - startedAt,
          error: `HTTP ${response.status}: ${detail.slice(0, 200)}`,
        }
      }
      const data = await response.json() as Record<string, any>
      if (typeof data.error === 'string' && data.error) {
        throw new Error(data.error)
      }
      const message = data.message ?? {}
      const reasoning = typeof message.thinking === 'string' ? message.thinking : ''
      let content = typeof message.content === 'string' ? message.content : ''
      const toolCalls = normalizeToolCalls(message.tool_calls)
      if (!content && reasoning && toolCalls.length === 0) {
        content = reasoning
        this.log.debug(`ollama: content 为空，回退到 thinking (model=${model})`)
      }
      return {
        ok: true,
        provider: 'openai-compatible',
        content,
        model,
        durationMs: Date.now() - startedAt,
        ...(usageFrom(data) ? { usage: usageFrom(data) } : {}),
        ...(toolCalls.length > 0 ? { toolCalls } : {}),
        ...(reasoning ? { reasoning } : {}),
        ...(typeof data.done_reason === 'string' ? { finishReason: data.done_reason } : {}),
      }
    } catch (error) {
      return {
        ok: false,
        provider: 'openai-compatible',
        content: '',
        model,
        durationMs: Date.now() - startedAt,
        error: String(error),
      }
    }
  }

  async *streamChat(
    config: LlmConfig,
    req: LlmRequest,
    signal?: AbortSignal,
  ): AsyncGenerator<LlmStreamChunk> {
    const model = req.model || config.defaultModel || DEFAULT_MODELS['openai-compatible']
    const baseUrl = resolveOllamaNativeBaseUrl(config.apiBaseUrl || '')
    let response: Response
    try {
      response = await fetch(`${baseUrl}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(requestBody(config, req, true)),
        signal,
      })
    } catch (error) {
      yield { type: 'error', error: String(error), provider: 'openai-compatible', model }
      return
    }
    if (!response.ok || !response.body) {
      const detail = response.body ? await response.text() : response.statusText
      yield {
        type: 'error',
        error: `HTTP ${response.status}: ${detail.slice(0, 200)}`,
        provider: 'openai-compatible',
        model,
      }
      return
    }

    const reader = (response.body as ReadableStream<Uint8Array>).getReader()
    const decoder = new TextDecoder('utf-8')
    let buffer = ''
    let content = ''
    let reasoning = ''
    let finishReason: string | undefined
    let usage: LlmUsage | undefined

    const processLine = function* (line: string): Generator<LlmStreamChunk> {
      const trimmed = line.trim()
      if (!trimmed) return
      let data: Record<string, any>
      try {
        data = JSON.parse(trimmed)
      } catch {
        return
      }
      if (typeof data.error === 'string' && data.error) {
        throw new Error(data.error)
      }
      const message = data.message ?? {}
      if (typeof message.content === 'string' && message.content) {
        content += message.content
        yield {
          type: 'content',
          delta: message.content,
          accumulated: { content, reasoning },
          provider: 'openai-compatible',
          model,
        }
      }
      if (typeof message.thinking === 'string' && message.thinking) {
        reasoning += message.thinking
        yield {
          type: 'thinking',
          delta: message.thinking,
          accumulated: { content, reasoning },
          provider: 'openai-compatible',
          model,
        }
      }
      for (const toolCall of normalizeToolCalls(message.tool_calls)) {
        yield {
          type: 'tool_call',
          toolCall,
          accumulated: { content, reasoning },
          provider: 'openai-compatible',
          model,
        }
      }
      if (typeof data.done_reason === 'string') finishReason = data.done_reason
      if (data.done === true) usage = usageFrom(data)
    }

    try {
      while (true) {
        const { value, done } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        const lines = buffer.split('\n')
        buffer = lines.pop() ?? ''
        for (const line of lines) {
          yield* processLine(line)
        }
      }
      if (buffer.trim()) {
        yield* processLine(buffer)
      }
    } catch (error) {
      yield {
        type: 'error',
        error: (error as Error).name === 'AbortError' ? 'aborted' : String(error),
        provider: 'openai-compatible',
        model,
      }
      return
    }

    if (usage) {
      yield {
        type: 'usage',
        usage,
        accumulated: { content, reasoning },
        provider: 'openai-compatible',
        model,
      }
    }
    yield {
      type: 'done',
      finishReason,
      accumulated: { content, reasoning },
      provider: 'openai-compatible',
      model,
    }
  }
}
