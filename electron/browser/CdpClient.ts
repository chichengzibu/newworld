/**
 * CdpClient — Chrome DevTools Protocol 最小客户端（零重依赖）
 * ═══════════════════════════════════════════════════════════════
 * 只实现 browser 工具需要的 4 个域：Target / Page / Runtime / Network。
 * 用 `ws`（~100KB，纯 JS 无 native 编译）做 WebSocket，绝不引入 Playwright/Chromium。
 *
 * 【安全】
 *   · 只连 127.0.0.1 / localhost —— 防止网页内容诱导 LLM 连内网任意地址（SSRF）。
 *   · 只取 type==='page' 的 target，过滤 chrome:// / 扩展 / ServiceWorker。
 *   · Runtime.evaluate 的表达式由调用方用固定脚本模板 + JSON 序列化参数构造。
 */
import WebSocket from 'ws'
import { LogManager } from '../core/LogManager'

const CONNECT_TIMEOUT_MS = 8_000
const CALL_TIMEOUT_MS = 25_000

interface PendingCall {
  resolve: (value: unknown) => void
  reject: (err: Error) => void
  timer: NodeJS.Timeout
}

export interface CdpTarget {
  id: string
  title: string
  url: string
  type: string
}

export interface CdpFrame {
  frameId: string
  url: string
  /** 用于 Runtime.evaluate 的执行上下文；主帧可用 undefined（默认上下文） */
  contextId?: number
  parentId?: string
}

/**
 * 只接受本机地址。返回规范化后的调试端口 URL base。
 * 入参可以是纯端口（"9222"）或完整 URL（"http://127.0.0.1:9222"）。
 */
export function normalizeCdpEndpoint(input: string): { ok: true; base: string } | { ok: false; error: string } {
  const raw = String(input ?? '').trim()
  if (!raw) return { ok: false, error: 'CDP 地址为空' }
  let url: URL
  try {
    url = new URL(/^\d+$/.test(raw) ? `http://127.0.0.1:${raw}` : raw)
  } catch {
    return { ok: false, error: `CDP 地址格式无效: ${raw.slice(0, 120)}` }
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return { ok: false, error: `CDP 仅支持 http/https，收到 ${url.protocol}` }
  }
  const host = url.hostname.toLowerCase()
  if (host !== '127.0.0.1' && host !== 'localhost' && host !== '::1') {
    return { ok: false, error: `CDP 只允许连接本机地址，收到 ${host}（防止 SSRF）` }
  }
  return { ok: true, base: url.origin }
}

/** 探测本机 Chrome 是否在指定端口开了调试端点（GET /json/version） */
export async function probeCdpEndpoint(base: string, timeoutMs = 3_000): Promise<{ ok: boolean; browser?: string; error?: string }> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetch(`${base}/json/version`, { signal: controller.signal })
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}` }
    const data = await res.json() as { Browser?: string }
    return { ok: true, browser: data.Browser ?? '' }
  } catch (e) {
    return { ok: false, error: (e as Error).message }
  } finally {
    clearTimeout(timer)
  }
}

export class CdpClient {
  private log = LogManager.getInstance()
  private ws: WebSocket | null = null
  private nextId = 1
  private pending = new Map<number, PendingCall>()
  private listeners = new Map<string, Set<(params: unknown) => void>>()
  private base = ''
  private targetId = ''
  private onDisconnect?: (reason: string) => void

  /** 连接浏览器级 WS（/json/version 的 webSocketDebuggerUrl） */
  async connectBrowser(base: string, onDisconnect?: (reason: string) => void): Promise<void> {
    this.base = base
    this.onDisconnect = onDisconnect
    const versionRes = await fetch(`${base}/json/version`)
    if (!versionRes.ok) throw new Error(`CDP /json/version HTTP ${versionRes.status}`)
    const version = await versionRes.json() as { webSocketDebuggerUrl?: string }
    if (!version.webSocketDebuggerUrl) throw new Error('CDP 端点未提供 webSocketDebuggerUrl')
    await this.openSocket(version.webSocketDebuggerUrl)
  }

  /** 列出可接管的 page target（过滤内部页） */
  async listTargets(): Promise<CdpTarget[]> {
    const res = await this.call<{ targetInfos: Array<{ id: string; title: string; url: string; type: string }> }>(
      'Target.getTargets', {},
    )
    return (res.targetInfos ?? [])
      .filter(t => t.type === 'page' && /^https?:/.test(t.url))
      .map(t => ({ id: t.id, title: t.title, url: t.url, type: t.type }))
  }

  /** 附着到指定 target，后续 Page/Runtime 命令走扁平会话 */
  async attach(targetId: string): Promise<void> {
    const res = await this.call<{ sessionId: string }>('Target.attachToTarget', { targetId, flatten: true })
    if (!res.sessionId) throw new Error('Target.attachToTarget 未返回 sessionId')
    this.targetId = res.sessionId
  }

  getTargetSessionId(): string { return this.targetId }

  private async openSocket(url: string): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(url, { perMessageDeflate: false, maxPayload: 32 * 1024 * 1024 })
      const timer = setTimeout(() => { try { ws.terminate() } catch {}; reject(new Error('CDP WebSocket 连接超时')) }, CONNECT_TIMEOUT_MS)
      ws.once('open', () => { clearTimeout(timer); this.ws = ws; resolve() })
      ws.once('error', (err) => {
        clearTimeout(timer)
        if (this.ws !== ws) reject(err)
      })
      ws.on('message', (data) => this.onMessage(data.toString()))
      ws.on('close', (code, reason) => {
        const wasActive = this.ws === ws
        if (wasActive) {
          this.ws = null
          for (const [id, p] of this.pending) {
            clearTimeout(p.timer)
            p.reject(new Error('CDP 连接已断开'))
            this.pending.delete(id)
          }
          this.onDisconnect?.(`CDP 连接关闭 (${code}) ${String(reason).slice(0, 80)}`)
        }
      })
    })
  }

  private onMessage(text: string): void {
    let msg: { id?: number; method?: string; params?: unknown; result?: unknown; error?: { message: string } }
    try { msg = JSON.parse(text) } catch { return }
    if (msg.id !== undefined) {
      const p = this.pending.get(msg.id)
      if (!p) return
      clearTimeout(p.timer)
      this.pending.delete(msg.id)
      if (msg.error) p.reject(new Error(msg.error.message || 'CDP 调用失败'))
      else p.resolve(msg.result)
      return
    }
    if (msg.method) {
      const set = this.listeners.get(msg.method)
      if (set) for (const cb of set) cb(msg.params)
    }
  }

  /** 发 CDP 命令；带 target sessionId 时自动附着扁平会话 */
  async call<T = unknown>(method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<T> {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) throw new Error('CDP 未连接')
    const sid = sessionId ?? this.targetId
    const id = this.nextId++
    const payload: Record<string, unknown> = { id, method, params }
    if (sid) payload.sessionId = sid
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`CDP 调用超时: ${method}`))
      }, CALL_TIMEOUT_MS)
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer })
      try {
        this.ws!.send(JSON.stringify(payload))
      } catch (e) {
        clearTimeout(timer)
        this.pending.delete(id)
        reject(e as Error)
      }
    })
  }

  on(method: string, cb: (params: unknown) => void): () => void {
    let set = this.listeners.get(method)
    if (!set) { set = new Set(); this.listeners.set(method, set) }
    set.add(cb)
    return () => set!.delete(cb)
  }

  isConnected(): boolean { return !!this.ws && this.ws.readyState === WebSocket.OPEN }

  disconnect(): void {
    this.onDisconnect = undefined
    if (this.ws) {
      try { this.ws.close() } catch { /* ignore */ }
      this.ws = null
    }
    this.targetId = ''
    for (const [id, p] of this.pending) { clearTimeout(p.timer); p.reject(new Error('CDP 主动断开')); this.pending.delete(id) }
    this.listeners.clear()
  }
}
