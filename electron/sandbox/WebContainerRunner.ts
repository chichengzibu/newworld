/**
 * New World - WebContainerRunner (W11.1)
 *
 * 职责:
 * 1. 集成 @webcontainer/api(浏览器内零容器前端运行时)
 * 2. 暴露 boot / mount / spawn / onServerReady 接口,供上层(P7 WebContainer Mode)使用
 *
 * W11 阶段:stub 实现,所有方法 log.warn + 返回可识别的失败结果
 * 真实集成需要 BrowserWindow 加载 webcontainer api,W12+ 评估
 *
 * 引入 @webcontainer/api 只是为了让类型存在,代码能 import;
 * 主进程实际不直接运行 WebContainer(浏览器-only)。
 */

import { LogManager } from '../core/LogManager'
import { EventBus } from '../runtime/bridge/EventBus'
import { Workspace, WorkspaceManager } from './workspace'

export interface WebContainerFile {
  path: string
  content: string
  /** 内部文件还是目录 */
  isDirectory?: boolean
}

export interface SpawnResult {
  ok: boolean
  exitCode: number
  stdout: string
  stderr: string
  durationMs: number
  /** 当前实现未接入真实 WebContainer */
  stub: boolean
}

export interface ServerReadyEvent {
  /** 容器内端口 */
  port: number
  /** 公开 URL(W11 stub:返回 placeholder) */
  url: string
  ts: number
}

type ServerReadyHandler = (e: ServerReadyEvent) => void

export class WebContainerRunner {
  private static instance: WebContainerRunner
  private log = LogManager.getInstance()
  private bus = EventBus.getInstance()
  private workspaceManager = WorkspaceManager.getInstance()
  private booted = false
  private serverReadyHandlers: ServerReadyHandler[] = []
  private mountedWorkspaceId: string | null = null

  private constructor() {}

  public static getInstance(): WebContainerRunner {
    if (!WebContainerRunner.instance) WebContainerRunner.instance = new WebContainerRunner()
    return WebContainerRunner.instance
  }

  async boot(): Promise<{ ok: boolean; stub: boolean }> {
    this.booted = false
    this.log.warn('WebContainerRunner.boot: 主进程 stub,真实 boot 在 renderer 监听 webcontainer:ipc-request')
    void this.bus.publish('webcontainer:ipc-request', { action: 'boot', ts: Date.now() })
    return { ok: false, stub: true }
  }

  async mount(workspaceId: string): Promise<{ ok: boolean; fileCount: number; stub: boolean }> {
    const ws: Workspace | undefined = this.workspaceManager.getWorkspace(workspaceId)
    if (!ws) return { ok: false, fileCount: 0, stub: true }
    const fileCount = await this.countFiles(ws.hostPath)
    this.log.info(`WebContainerRunner.mount: ${workspaceId} (${fileCount} files, stub)`)
    void this.bus.publish('webcontainer:ipc-request', { action: 'mount', workspaceId, ts: Date.now() })
    return { ok: false, fileCount, stub: true }
  }

  async spawn(cmd: string, args: string[] = []): Promise<SpawnResult> {
    if (!this.booted) {
      await this.boot()
    }
    this.log.warn(`WebContainerRunner.spawn: W11 stub (${cmd} ${args.join(' ')})`)
    void this.bus.publish('webcontainer:spawn', { cmd, args })
    void this.bus.publish('webcontainer:ipc-request', { action: 'spawn', cmd, args, ts: Date.now() })
    return {
      ok: false,
      exitCode: 1,
      stdout: '',
      stderr: `WebContainer is not available; no command was executed (${cmd} ${args.join(' ')})`,
      durationMs: 0,
      stub: true,
    }
  }

  onServerReady(handler: ServerReadyHandler): { dispose: () => void } {
    this.serverReadyHandlers.push(handler)
    return {
      dispose: () => {
        const idx = this.serverReadyHandlers.indexOf(handler)
        if (idx >= 0) this.serverReadyHandlers.splice(idx, 1)
      },
    }
  }

  __emitServerReady(port: number): { ok: boolean; error?: string } {
    if (!this.booted || !this.mountedWorkspaceId) {
      const error = 'WebContainer runtime is not booted and mounted; no server-ready URL was created'
      this.log.warn(`WebContainerRunner.__emitServerReady: ${error}`)
      return { ok: false, error }
    }
    const event: ServerReadyEvent = { port, url: `http://localhost:${port}`, ts: Date.now() }
    for (const h of this.serverReadyHandlers) h(event)
    void this.bus.publish('webcontainer:server-ready', event)
    return { ok: true }
  }

  isBooted(): boolean {
    return this.booted
  }

  getMountedWorkspaceId(): string | null {
    return this.mountedWorkspaceId
  }

  /** W11 helper:递归计数 workspace 文件 */
  private async countFiles(dir: string): Promise<number> {
    const fs = await import('node:fs/promises')
    let count = 0
    try {
      const entries = await fs.readdir(dir, { withFileTypes: true })
      for (const e of entries) {
        if (e.isDirectory()) {
          count += await this.countFiles(`${dir}/${e.name}`)
        } else {
          count += 1
        }
      }
    } catch {
      // ignore
    }
    return count
  }
}
