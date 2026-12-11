/**
 * New World - PortForwarder
 *
 * 真实运行时就绪后，这里负责把容器端口映射为 renderer 可访问的 origin。
 * 当前 WebContainer 和 Docker 都没有接通；在拿到可验证的内部服务地址前，
 * 不分配 host 端口，也不返回一个没有监听者的 localhost URL。
 */

import { LogManager } from '../core/LogManager'
import { SandboxProxy, type ProxyRequest, type ProxyResponse } from './proxy'

export interface ForwardEntry {
  id: string
  /** 容器内端口 */
  containerPort: number
  /** host 上分配的端口 */
  hostPort: number
  /** 公开 URL(供 renderer iframe 用) */
  url: string
  /** workspace id(关联) */
  workspaceId?: string
  /** 创建时间 */
  createdAt: number
}

export interface ForwardResult {
  ok: boolean
  entry?: ForwardEntry
  error?: string
}

export class PortForwarder {
  private static instance: PortForwarder
  private log = LogManager.getInstance()
  private proxy = SandboxProxy.getInstance()
  private entries: Map<string, ForwardEntry> = new Map()

  private constructor() {}

  public static getInstance(): PortForwarder {
    if (!PortForwarder.instance) PortForwarder.instance = new PortForwarder()
    return PortForwarder.instance
  }

  forwardPort(containerPort: number, workspaceId?: string): ForwardResult {
    this.log.warn(
      `PortForwarder.forwardPort: runtime unavailable for container port ${containerPort}`,
      workspaceId ? { workspaceId } : undefined,
    )
    return {
      ok: false,
      error: '容器运行时和真实端口监听尚未接通，未创建预览 URL。',
    }
  }

  listForwarded(): ForwardEntry[] {
    return [...this.entries.values()]
  }

  getForward(id: string): ForwardEntry | undefined {
    return this.entries.get(id)
  }

  closeForward(id: string): boolean {
    const e = this.entries.get(id)
    if (!e) return false
    this.entries.delete(id)
    return true
  }

  closeWorkspace(workspaceId: string): number {
    let count = 0
    for (const [id, e] of this.entries) {
      if (e.workspaceId === workspaceId) {
        this.closeForward(id)
        count += 1
      }
    }
    return count
  }

  async proxyRequest(id: string, req: ProxyRequest): Promise<ProxyResponse> {
    const e = this.entries.get(id)
    if (!e) {
      return {
        statusCode: 503,
        body: 'port forwarding is unavailable',
        headers: { 'content-type': 'text/plain; charset=utf-8' },
        durationMs: 0,
        stub: true,
      }
    }
    return this.proxy.forward(req, `http://localhost:${e.containerPort}`)
  }
}
