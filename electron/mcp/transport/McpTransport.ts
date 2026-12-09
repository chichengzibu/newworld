import type {
  JsonRpcNotification,
  JsonRpcRequest,
  JsonRpcResponse,
  McpServerInitializeResult,
} from '../types'

export type McpTransportState = 'spawning' | 'ready' | 'crashed' | 'stopped' | 'stopping'

export type McpServerRequestHandler = (
  request: JsonRpcRequest,
) => Promise<JsonRpcResponse>

export type McpServerNotificationHandler = (
  notification: JsonRpcNotification,
) => void | Promise<void>

/**
 * Shared transport contract consumed by McpManager.
 *
 * Implementations own framing and session state; the manager owns discovery,
 * policy, and the public lifecycle.
 */
export interface McpTransport {
  start(): Promise<void>
  request(method: string, params?: unknown): Promise<JsonRpcResponse>
  notify(method: string, params?: unknown): Promise<void>
  stop(): Promise<void>
  isReady(): boolean
  getState(): McpTransportState
  getInitializeResult?(): McpServerInitializeResult | null
  /**
   * Start a server-initiated notification stream when the transport has a
   * separate channel (Streamable HTTP GET / legacy SSE). No-op transports
   * such as stdio may omit this method.
   */
  startNotificationStream?(): void
}
