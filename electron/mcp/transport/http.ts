import { LogManager } from '../../core/LogManager'
import type {
  JsonRpcNotification,
  JsonRpcMessage,
  JsonRpcRequest,
  JsonRpcResponse,
  McpServerInitializeResult,
  PendingRequest,
} from '../types'
import type {
  McpServerNotificationHandler,
  McpServerRequestHandler,
  McpTransport,
  McpTransportState,
} from './McpTransport'

const log = LogManager.getInstance()

export interface HttpTransportOptions {
  url: string
  /** Streamable HTTP posts each request; legacy SSE uses GET + endpoint + POST. */
  mode?: 'http' | 'sse'
  headers?: Record<string, string>
  startupTimeoutMs?: number
  callTimeoutMs?: number
  /** 单个 HTTP/SSE 消息体上限, 默认 16 MiB */
  maxMessageBytes?: number
  serverName: string
  /** initialize 时声明的客户端能力。 */
  clientCapabilities?: Record<string, unknown>
  /** 统一处理 server -> client 请求；transport 只负责帧和响应回写。 */
  onServerRequest?: McpServerRequestHandler
  /** 统一处理 server -> client 通知；transport 只负责归属和解析。 */
  onServerNotification?: McpServerNotificationHandler
}

interface SseEvent {
  event: string
  data: string
}

function parseSseBlock(block: string): SseEvent | null {
  let event = 'message'
  const data: string[] = []
  for (const raw of block.split(/\r?\n/)) {
    if (!raw || raw.startsWith(':')) continue
    const idx = raw.indexOf(':')
    const field = idx === -1 ? raw : raw.slice(0, idx)
    let value = idx === -1 ? '' : raw.slice(idx + 1)
    if (value.startsWith(' ')) value = value.slice(1)
    if (field === 'event') event = value
    else if (field === 'data') data.push(value)
  }
  if (data.length === 0) return null
  return { event, data: data.join('\n') }
}

function parseSseText(text: string): SseEvent[] {
  return text
    .replace(/\r\n/g, '\n')
    .split(/\n\n+/)
    .map(parseSseBlock)
    .filter((event): event is SseEvent => event !== null)
}

function isJsonRpcResponse(
  message: JsonRpcMessage,
): message is JsonRpcResponse & { id: string | number } {
  return !('method' in message)
    && 'id' in message
    && (typeof message.id === 'string' || typeof message.id === 'number')
}

const DEFAULT_MAX_MESSAGE_BYTES = 16 * 1024 * 1024
const MIN_MAX_MESSAGE_BYTES = 64 * 1024
const MAX_MAX_MESSAGE_BYTES = 64 * 1024 * 1024

function normalizeMaxMessageBytes(value: number | undefined): number {
  if (!Number.isFinite(value)) return DEFAULT_MAX_MESSAGE_BYTES
  return Math.min(
    MAX_MAX_MESSAGE_BYTES,
    Math.max(MIN_MAX_MESSAGE_BYTES, Math.floor(value!)),
  )
}

async function readBoundedText(
  response: Response,
  maxBytes: number,
  serverName: string,
): Promise<string> {
  const declaredLength = Number(response.headers.get('content-length'))
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    throw new Error(
      `[mcp-http:${serverName}] response content-length ${declaredLength} exceeds ${maxBytes} bytes`,
    )
  }
  if (!response.body) return ''
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let text = ''
  let bytes = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      bytes += value.byteLength
      if (bytes > maxBytes) {
        throw new Error(
          `[mcp-http:${serverName}] response body exceeds ${maxBytes} bytes`,
        )
      }
      text += decoder.decode(value, { stream: true })
    }
    text += decoder.decode()
    return text
  } catch (error) {
    try {
      await reader.cancel(error)
    } catch {
      // Ignore cancellation errors; the budget violation is the useful failure.
    }
    throw error
  }
}

export class McpHttpTransport implements McpTransport {
  private state: McpTransportState = 'spawning'
  private pending = new Map<string | number, PendingRequest>()
  private nextId = 1
  private sessionId: string | null = null
  private legacyEndpoint: string | null = null
  private abortController: AbortController | null = null
  private initializeResult: McpServerInitializeResult | null = null
  private protocolVersion: string | null = null
  private endpointWaiters = new Set<{
    resolve: (endpoint: string) => void
    reject: (error: Error) => void
  }>()
  private endpointError: Error | null = null
  private clientCapabilities: Record<string, unknown>
  private onServerRequest?: McpServerRequestHandler
  private onServerNotification?: McpServerNotificationHandler
  private notificationStreamRequested = false
  private notificationStreamStarted = false
  private opts: Required<Omit<HttpTransportOptions, 'headers' | 'onServerRequest' | 'onServerNotification'>> & {
    headers: Record<string, string>
    mode: 'http' | 'sse'
    onServerRequest?: McpServerRequestHandler
    onServerNotification?: McpServerNotificationHandler
  }

  constructor(opts: HttpTransportOptions) {
    this.opts = {
      url: opts.url,
      mode: opts.mode ?? 'http',
      headers: opts.headers ?? {},
      startupTimeoutMs: opts.startupTimeoutMs ?? 10000,
      callTimeoutMs: opts.callTimeoutMs ?? 30000,
      maxMessageBytes: normalizeMaxMessageBytes(opts.maxMessageBytes),
      serverName: opts.serverName,
      clientCapabilities: opts.clientCapabilities ?? {},
      onServerRequest: opts.onServerRequest,
      onServerNotification: opts.onServerNotification,
    }
    this.clientCapabilities = this.opts.clientCapabilities
    this.onServerRequest = this.opts.onServerRequest
    this.onServerNotification = this.opts.onServerNotification
    this.validateUrl()
  }

  async start(): Promise<void> {
    if (this.state === 'ready') throw new Error(`[mcp-http:${this.opts.serverName}] already started`)
    this.state = 'spawning'
    this.abortController = new AbortController()

    if (this.opts.mode === 'sse') {
      await this.startLegacySse()
    }

    try {
      await this.initialize()
      this.startServerRequestStream()
    } catch (error) {
      this.markCrashedUnlessStopping()
      throw error
    }
  }

  private markCrashedUnlessStopping(): void {
    const state = this.getState()
    if (state !== 'stopped' && state !== 'stopping') {
      this.state = 'crashed'
    }
  }

  private validateUrl(): void {
    let url: URL
    try {
      url = new URL(this.opts.url)
    } catch {
      throw new Error(`[mcp-http:${this.opts.serverName}] invalid URL: ${this.opts.url}`)
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      throw new Error(`[mcp-http:${this.opts.serverName}] only http/https URLs are supported`)
    }
  }

  private baseHeaders(): Record<string, string> {
    return {
      Accept: 'application/json, text/event-stream',
      'Content-Type': 'application/json',
      ...this.opts.headers,
      ...(this.sessionId ? { 'Mcp-Session-Id': this.sessionId } : {}),
      ...(this.protocolVersion
        ? { 'MCP-Protocol-Version': this.protocolVersion }
        : {}),
    }
  }

  private async initialize(): Promise<void> {
    const resp = await this._request('initialize', {
      protocolVersion: '2025-06-18',
      clientInfo: { name: 'newworld', version: '4.5.0' },
      capabilities: this.clientCapabilities,
    })
    if ('error' in resp) {
      const message = (resp.error as { message?: string })?.message ?? 'unknown error'
      this.state = 'crashed'
      throw new Error(`[mcp-http:${this.opts.serverName}] initialize error: ${message}`)
    }
    if (!resp.result || typeof resp.result !== 'object') {
      this.state = 'crashed'
      throw new Error(`[mcp-http:${this.opts.serverName}] initialize returned no result`)
    }
    this.initializeResult = resp.result as McpServerInitializeResult
    this.protocolVersion = this.initializeResult.protocolVersion ?? '2025-06-18'
    await this.notify('notifications/initialized')
    this.state = 'ready'
  }

  async request(method: string, params?: unknown): Promise<JsonRpcResponse> {
    if (this.state !== 'ready') {
      throw new Error(
        `[mcp-http:${this.opts.serverName}] request called when state=${this.state} (method=${method})`,
      )
    }
    return this._request(method, params)
  }

  async notify(method: string, params?: unknown): Promise<void> {
    if (this.state !== 'ready' && this.state !== 'spawning') {
      throw new Error(
        `[mcp-http:${this.opts.serverName}] notification called when state=${this.state} (method=${method})`,
      )
    }
    if (this.opts.mode === 'sse' && !this.legacyEndpoint) {
      await this.waitForEndpoint()
    }
    const endpoint = this.opts.mode === 'sse' ? this.legacyEndpoint! : this.opts.url
    const notification: JsonRpcNotification = {
      jsonrpc: '2.0',
      method,
      ...(params === undefined
        ? {}
        : { params: params as Record<string, unknown> | unknown[] }),
    }
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: this.baseHeaders(),
      body: JSON.stringify(notification),
      signal: this.abortController?.signal,
    })
    const sessionId = response.headers.get('mcp-session-id')
    if (sessionId) this.sessionId = sessionId
    if (!response.ok) {
      throw new Error(
        `[mcp-http:${this.opts.serverName}] notification HTTP ${response.status} ${response.statusText}`,
      )
    }
  }

  private async _request(
    method: string,
    params?: unknown,
  ): Promise<JsonRpcResponse> {
    const id = this.nextId++
    const request: JsonRpcRequest = {
      jsonrpc: '2.0',
      id,
      method,
      params: (params as Record<string, unknown>) ?? {},
    }

    return new Promise<JsonRpcResponse>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(
          new Error(
            `[mcp-http:${this.opts.serverName}] request timeout: method=${method}, id=${id}`,
          ),
        )
      }, this.opts.callTimeoutMs)

      this.pending.set(id, {
        resolve: (response) => {
          clearTimeout(timer)
          resolve(response)
        },
        reject: (error) => {
          clearTimeout(timer)
          reject(error)
        },
        timer,
        method,
      })

      void this.postRequest(request)
        .then((inlineResponse) => {
          if (!inlineResponse) return
          const pending = this.pending.get(id)
          if (pending) {
            this.pending.delete(id)
            pending.resolve(inlineResponse)
          }
        })
        .catch((error) => {
          const pending = this.pending.get(id)
          if (pending) {
            this.pending.delete(id)
            pending.reject(error instanceof Error ? error : new Error(String(error)))
          }
          const normalized = error instanceof Error ? error : new Error(String(error))
          if (this.state === 'ready') this.state = 'crashed'
          this.failAll(normalized)
        })
    })
  }

  private async postRequest(request: JsonRpcRequest): Promise<JsonRpcResponse | null> {
    if (this.opts.mode === 'sse' && !this.legacyEndpoint) {
      await this.waitForEndpoint()
    }
    const endpoint = this.opts.mode === 'sse' ? this.legacyEndpoint! : this.opts.url
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: this.baseHeaders(),
      body: JSON.stringify(request),
      signal: this.abortController?.signal,
    })

    const sessionId = response.headers.get('mcp-session-id')
    if (sessionId) this.sessionId = sessionId

    if (!response.ok) {
      throw new Error(
        `[mcp-http:${this.opts.serverName}] HTTP ${response.status} ${response.statusText}`,
      )
    }

    // Legacy SSE acknowledges the POST and delivers the JSON-RPC response on
    // the persistent GET stream.
    if (this.opts.mode === 'sse') return null

    const contentType = response.headers.get('content-type') ?? ''
    if (contentType.includes('text/event-stream')) {
      const events = parseSseText(await readBoundedText(
        response,
        this.opts.maxMessageBytes,
        this.opts.serverName,
      ))
      for (const event of events) this.dispatchSseEvent(event)
      return this.pickResponse(events) ?? this.rejectMissingResponse()
    }
    if (contentType.includes('application/json')) {
      const raw = await readBoundedText(response, this.opts.maxMessageBytes, this.opts.serverName)
      const payload = JSON.parse(raw) as JsonRpcMessage
      const inlineResponse = this.dispatchIncomingMessage(payload)
      if (inlineResponse) return inlineResponse
      if ('method' in payload) return null
      throw new Error(`[mcp-http:${this.opts.serverName}] expected JSON-RPC response`)
    }
    if (response.status === 202 || response.status === 204) {
      throw new Error(
        `[mcp-http:${this.opts.serverName}] request ${request.id} was accepted but no JSON-RPC response was returned`,
      )
    }
    throw new Error(
      `[mcp-http:${this.opts.serverName}] unsupported response content-type: ${contentType || '(empty)'}`,
    )
  }

  private pickResponse(events: SseEvent[]): JsonRpcResponse | null {
    for (const event of events) {
      if (!event.data) continue
      try {
        const parsed = JSON.parse(event.data) as JsonRpcMessage
        if (isJsonRpcResponse(parsed)) return parsed
      } catch {
        // Ignore non-JSON events such as keepalive comments.
      }
    }
    return null
  }

  private rejectMissingResponse(): never {
    throw new Error(`[mcp-http:${this.opts.serverName}] SSE stream ended without JSON-RPC response`)
  }

  private async startLegacySse(): Promise<void> {
    const response = await fetch(this.opts.url, {
      method: 'GET',
      headers: {
        Accept: 'text/event-stream',
        ...this.opts.headers,
        ...(this.sessionId ? { 'Mcp-Session-Id': this.sessionId } : {}),
      },
      signal: this.abortController?.signal,
    })
    if (!response.ok) {
      this.state = 'crashed'
      throw new Error(
        `[mcp-http:${this.opts.serverName}] SSE HTTP ${response.status} ${response.statusText}`,
      )
    }
    if (!response.body) {
      this.state = 'crashed'
      throw new Error(`[mcp-http:${this.opts.serverName}] SSE response has no body`)
    }

    void this.readSseStream(response.body, true).catch((error) => {
      if (this.state === 'stopping' || this.state === 'stopped') return
      this.state = 'crashed'
      this.failAll(error instanceof Error ? error : new Error(String(error)))
    })
    await this.waitForEndpoint()
  }

  private async readSseStream(
    body: ReadableStream<Uint8Array>,
    closeIsError: boolean,
  ): Promise<void> {
    const reader = body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      let idx: number
      while ((idx = buffer.search(/\r?\n\r?\n/)) >= 0) {
        const match = buffer.match(/\r?\n\r?\n/)!
        const block = buffer.slice(0, idx)
        buffer = buffer.slice(idx + match[0].length)
        if (Buffer.byteLength(block, 'utf-8') > this.opts.maxMessageBytes) {
          throw new Error(
            `[mcp-http:${this.opts.serverName}] SSE event exceeds ${this.opts.maxMessageBytes} bytes`,
          )
        }
        const event = parseSseBlock(block)
        if (event) this.dispatchSseEvent(event)
      }
      if (Buffer.byteLength(buffer, 'utf-8') > this.opts.maxMessageBytes) {
        throw new Error(
          `[mcp-http:${this.opts.serverName}] SSE buffer exceeds ${this.opts.maxMessageBytes} bytes without an event boundary`,
        )
      }
    }
    if (closeIsError && this.state !== 'stopping' && this.state !== 'stopped') {
      throw new Error(`[mcp-http:${this.opts.serverName}] SSE stream closed`)
    }
  }

  private dispatchSseEvent(event: SseEvent): void {
    if (event.event === 'endpoint') {
      this.acceptLegacyEndpoint(event.data)
      return
    }
    let message: JsonRpcMessage
    try {
      message = JSON.parse(event.data) as JsonRpcMessage
    } catch {
      log.warn(`[mcp-http:${this.opts.serverName}] ignored malformed SSE data`)
      return
    }
    this.dispatchIncomingMessage(message)
  }

  private acceptLegacyEndpoint(raw: string): void {
    let endpoint: URL
    try {
      endpoint = new URL(raw, this.opts.url)
    } catch {
      this.rejectEndpointWaiters(
        new Error(`[mcp-http:${this.opts.serverName}] legacy SSE endpoint is invalid`),
      )
      return
    }
    const base = new URL(this.opts.url)
    if (
      (endpoint.protocol !== 'http:' && endpoint.protocol !== 'https:')
      || endpoint.origin !== base.origin
    ) {
      this.rejectEndpointWaiters(
        new Error(
          `[mcp-http:${this.opts.serverName}] legacy SSE endpoint must use the configured server origin`,
        ),
      )
      return
    }
    this.endpointError = null
    this.legacyEndpoint = endpoint.toString()
    for (const waiter of this.endpointWaiters) waiter.resolve(this.legacyEndpoint)
    this.endpointWaiters.clear()
  }

  private rejectEndpointWaiters(error: Error): void {
    this.endpointError = error
    for (const waiter of this.endpointWaiters) waiter.reject(error)
    this.endpointWaiters.clear()
  }

  private dispatchIncomingMessage(message: JsonRpcMessage): JsonRpcResponse | null {
    if ('method' in message) {
      log.debug(
        `[mcp-http:${this.opts.serverName}] received ${'id' in message ? 'request' : 'notification'}: ${message.method}`,
      )
      if ('id' in message) {
        void this.handleServerRequest(message as JsonRpcRequest)
      } else {
        this.handleServerNotification(message as JsonRpcNotification)
      }
      return null
    }
    if (!isJsonRpcResponse(message)) {
      log.warn(`[mcp-http:${this.opts.serverName}] ignored malformed JSON-RPC response`)
      return null
    }
    const response = message
    const pending = this.pending.get(response.id)
    if (!pending) return response
    this.pending.delete(response.id)
    pending.resolve(response)
    return response
  }

  private handleServerNotification(notification: JsonRpcNotification): void {
    if (!this.onServerNotification) return
    try {
      void Promise.resolve(this.onServerNotification(notification)).catch((error) => {
        log.warn(
          `[mcp-http:${this.opts.serverName}] server notification handler failed: ${String(error)}`,
        )
      })
    } catch (error) {
      log.warn(
        `[mcp-http:${this.opts.serverName}] server notification handler failed: ${String(error)}`,
      )
    }
  }

  private startServerRequestStream(): void {
    if (
      this.opts.mode !== 'http'
      || this.notificationStreamStarted
      || (!this.notificationStreamRequested && Object.keys(this.clientCapabilities).length === 0)
    ) {
      return
    }
    this.notificationStreamStarted = true
    void fetch(this.opts.url, {
      method: 'GET',
      headers: {
        Accept: 'text/event-stream',
        ...this.opts.headers,
        ...(this.sessionId ? { 'Mcp-Session-Id': this.sessionId } : {}),
        ...(this.protocolVersion
          ? { 'MCP-Protocol-Version': this.protocolVersion }
          : {}),
      },
      signal: this.abortController?.signal,
    }).then(async (response) => {
      if (response.status === 404 || response.status === 405) {
        await response.body?.cancel().catch(() => undefined)
        log.debug(
          `[mcp-http:${this.opts.serverName}] server does not expose a standalone SSE request stream`,
        )
        return
      }
      if (!response.ok || !response.body) {
        log.warn(
          `[mcp-http:${this.opts.serverName}] server-request stream unavailable: HTTP ${response.status}`,
        )
        await response.body?.cancel().catch(() => undefined)
        return
      }
      const contentType = response.headers.get('content-type') ?? ''
      if (!contentType.includes('text/event-stream')) {
        await response.body.cancel().catch(() => undefined)
        log.debug(
          `[mcp-http:${this.opts.serverName}] standalone GET was not an SSE stream`,
        )
        return
      }
      await this.readSseStream(response.body, false)
    }).catch((error) => {
      this.notificationStreamStarted = false
      if (this.state === 'stopping' || this.state === 'stopped') return
      if (error instanceof Error && error.name === 'AbortError') return
      log.warn(
        `[mcp-http:${this.opts.serverName}] server-request stream ended: ${String(error)}`,
      )
    })
  }

  startNotificationStream(): void {
    this.notificationStreamRequested = true
    this.startServerRequestStream()
  }

  private async handleServerRequest(request: JsonRpcRequest): Promise<void> {
    let response: JsonRpcResponse
    try {
      response = this.onServerRequest
        ? await this.onServerRequest(request)
        : {
            jsonrpc: '2.0',
            id: request.id,
            error: { code: -32601, message: `no client request handler for ${request.method}` },
          }
    } catch (error) {
      response = {
        jsonrpc: '2.0',
        id: request.id,
        error: {
          code: -32603,
          message: error instanceof Error ? error.message : String(error),
        },
      }
    }
    try {
      if (this.opts.mode === 'sse' && !this.legacyEndpoint) {
        await this.waitForEndpoint()
      }
      const endpoint = this.opts.mode === 'sse' ? this.legacyEndpoint! : this.opts.url
      const httpResponse = await fetch(endpoint, {
        method: 'POST',
        headers: this.baseHeaders(),
        body: JSON.stringify(response),
        signal: this.abortController?.signal,
      })
      if (!httpResponse.ok) {
        log.warn(
          `[mcp-http:${this.opts.serverName}] server-request response rejected: HTTP ${httpResponse.status}`,
        )
      }
      await httpResponse.body?.cancel().catch(() => undefined)
    } catch (error) {
      if (this.state !== 'stopping' && this.state !== 'stopped') {
        log.warn(
          `[mcp-http:${this.opts.serverName}] failed to send server-request response: ${String(error)}`,
        )
      }
    }
  }

  private waitForEndpoint(): Promise<string> {
    if (this.legacyEndpoint) return Promise.resolve(this.legacyEndpoint)
    if (this.endpointError) return Promise.reject(this.endpointError)
    return new Promise<string>((resolve, reject) => {
      const waiter = {
        resolve: (endpoint: string): void => {
          clearTimeout(timer)
          resolve(endpoint)
        },
        reject: (error: Error): void => {
          clearTimeout(timer)
          reject(error)
        },
      }
      const timer = setTimeout(() => {
        this.endpointWaiters.delete(waiter)
        reject(
          new Error(
            `[mcp-http:${this.opts.serverName}] SSE endpoint timeout (${this.opts.startupTimeoutMs}ms)`,
          ),
        )
      }, this.opts.startupTimeoutMs)
      this.endpointWaiters.add(waiter)
    })
  }

  private failAll(error: Error): void {
    for (const pending of this.pending.values()) {
      pending.reject(error)
    }
    this.pending.clear()
  }

  async stop(): Promise<void> {
    if (this.state === 'stopped') return
    this.state = 'stopping'
    this.abortController?.abort()
    this.abortController = null
    this.rejectEndpointWaiters(
      new Error(`[mcp-http:${this.opts.serverName}] transport stopped`),
    )
    this.failAll(new Error(`[mcp-http:${this.opts.serverName}] transport stopped`))
    this.state = 'stopped'
  }

  isReady(): boolean {
    return this.state === 'ready'
  }

  getState(): McpTransportState {
    return this.state
  }

  getInitializeResult(): McpServerInitializeResult | null {
    return this.initializeResult
  }
}
