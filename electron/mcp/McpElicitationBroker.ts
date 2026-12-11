import { randomUUID } from 'node:crypto'
import { BrowserWindow, ipcMain } from 'electron'
import type {
  McpElicitationPrompt,
  McpElicitationRequest,
  McpElicitationResponse,
} from './types'

export const MCP_ELICITATION_REQUEST = 'mcp:elicit-request'
export const MCP_ELICITATION_REPLY = 'mcp:elicit-reply'

interface PendingElicitation {
  server: string
  resolve: (response: McpElicitationResponse) => void
  timer: NodeJS.Timeout
}

function normalizeResponse(value: unknown): McpElicitationResponse | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const record = value as Record<string, unknown>
  if (
    record.action !== 'accept'
    && record.action !== 'decline'
    && record.action !== 'cancel'
  ) {
    return null
  }
  if (record.action !== 'accept') return { action: record.action }
  if (!record.content || typeof record.content !== 'object' || Array.isArray(record.content)) {
    return null
  }
  return {
    action: 'accept',
    content: record.content as McpElicitationResponse['content'],
  }
}

export class McpElicitationBroker {
  private readonly pending = new Map<string, PendingElicitation>()

  request(
    request: McpElicitationRequest,
    send: (prompt: McpElicitationPrompt) => void,
    timeoutMs: number,
  ): Promise<McpElicitationResponse> {
    // Keep one human prompt in flight globally. Concurrent requests receive an
    // immediate cancel instead of queueing behind an unknown timeout.
    if (this.pending.size > 0) {
      return Promise.resolve({ action: 'cancel' })
    }
    const requestId = randomUUID()
    const boundedTimeout = Number.isFinite(timeoutMs)
      ? Math.min(300_000, Math.max(5_000, Math.floor(timeoutMs)))
      : 120_000
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId)
        resolve({ action: 'cancel' })
      }, boundedTimeout)
      this.pending.set(requestId, {
        server: request.server,
        resolve,
        timer,
      })
      try {
        send({ ...request, requestId })
      } catch {
        clearTimeout(timer)
        this.pending.delete(requestId)
        resolve({ action: 'cancel' })
      }
    })
  }

  respond(requestId: string, value: unknown): boolean {
    const pending = this.pending.get(requestId)
    if (!pending) return false
    const response = normalizeResponse(value)
    if (!response) return false
    clearTimeout(pending.timer)
    this.pending.delete(requestId)
    pending.resolve(response)
    return true
  }

  cancelServer(server: string): void {
    for (const [requestId, pending] of this.pending) {
      if (pending.server !== server) continue
      clearTimeout(pending.timer)
      this.pending.delete(requestId)
      pending.resolve({ action: 'cancel' })
    }
  }

  cancelAll(): void {
    for (const [requestId, pending] of this.pending) {
      clearTimeout(pending.timer)
      this.pending.delete(requestId)
      pending.resolve({ action: 'cancel' })
    }
  }

  get pendingCount(): number {
    return this.pending.size
  }
}

export const mcpElicitationBroker = new McpElicitationBroker()

let rendererReplyHandlerInstalled = false

function ensureRendererReplyHandler(): void {
  if (rendererReplyHandlerInstalled) return
  rendererReplyHandlerInstalled = true
  ipcMain.on(MCP_ELICITATION_REPLY, (_event, payload: unknown) => {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return
    const record = payload as Record<string, unknown>
    if (typeof record.requestId !== 'string') return
    mcpElicitationBroker.respond(record.requestId, record.response)
  })
}

export function requestMcpElicitation(
  request: McpElicitationRequest,
  timeoutMs: number,
): Promise<McpElicitationResponse> {
  try {
    ensureRendererReplyHandler()
    const windows = BrowserWindow.getAllWindows()
    const win = windows.find(candidate =>
      !candidate.isDestroyed()
      && candidate.isVisible()
      && !candidate.isMinimized()
    )
    if (!win) return Promise.resolve({ action: 'cancel' })
    return mcpElicitationBroker.request(
      request,
      prompt => win.webContents.send(MCP_ELICITATION_REQUEST, prompt),
      timeoutMs,
    )
  } catch {
    return Promise.resolve({ action: 'cancel' })
  }
}
