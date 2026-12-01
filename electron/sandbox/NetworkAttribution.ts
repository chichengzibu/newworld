/**
 * 网络请求归因（Network Attribution）
 * ═══════════════════════════════════════════════════════════════
 * 【这个模块做什么】
 * 把 Agent 发出的每条网络请求，归因到"是哪个命令发起的"。
 *
 * 【必须先讲清楚它不能做什么 —— 否则就是骗人】
 *
 * 它**不是网络管控**，也**不是隔离**。原因很硬：
 *
 *   我们只有应用层能力，没有 Linux network namespace。
 *   Codex 能做到"强制所有流量走代理"，是因为它在内核层起了 netns，
 *   整个沙箱只有一个出口。我们做不到。
 *
 *   我们只能靠环境变量 HTTP_PROXY / HTTPS_PROXY 去"诱导"工具走代理。
 *   而环境变量不是强制：
 *     · curl --noproxy '*'        直接绕过
 *     · raw socket 直连           不读 env
 *     · Go / Rust 自带 HTTP 栈    未必读 env
 *
 * 所以本模块的定位是 **尽力而为的观测**：
 *   ✓ 记录走的代理的请求 + 发起命令（curl/npm/pip/git 这类主流工具都会读 env）
 *   ✓ 事后可审计"Agent 访问了什么"
 *   ✗ 不承诺"阻止未授权访问"
 *   ✗ 不承诺"覆盖全部流量"
 *
 * 【默认关闭，且必须可关】
 * 注入代理有真实风险：代理挂了 → 命令网络全断，比不注入更糟。
 * 所以：
 *   · 默认关闭（enabled: false）
 *   · 未启用时完全不影响任何现有行为（withProxyEnv 直接原样返回）
 *   · 代理启动失败 → 不注入 env，命令照常跑（fail-open，因为这只是观测）
 *
 * 【为什么 fail-open 而不是 fail-closed】
 * 审批/审计是安全边界，必须 fail-closed；
 * 但这个功能是"额外观测"，挂了不该让用户的命令跑不了。
 * 两者语义不同，不能一刀切。
 */

import { createServer, type Server, type IncomingMessage, type ServerResponse } from 'node:http'
import * as http from 'node:http'
import * as https from 'node:https'
import { connect } from 'node:net'
import { LogManager } from '../core/LogManager'

export interface AttributionEntry {
  /** 发起请求的命令操作 ID（与 openclaw.audit.jsonl 的 opId 对应） */
  opId: string
  /** 实际发起的命令（便于人读） */
  baseCmd: string
  method: string
  /** 目标 host（不含 path，避免记录敏感查询串） */
  host: string
  /** 目标端口 */
  port: number
  /** 是否 HTTPS（CONNECT 隧道） */
  tunnel: boolean
  /** 毫秒时间戳 */
  at: number
}

export type AttributionSink = (entry: AttributionEntry) => void

export interface AttributionOptions {
  /** 监听端口，默认 0 = 让系统分配 */
  port?: number
  /** 每个 opId 最多记多少条，防止一个疯狂重试的命令刷爆日志 */
  maxEntriesPerOp?: number
}

/** 由命令层在 spawn 前调用，登记"接下来这个 opId 会发请求" */
interface OpContext {
  opId: string
  baseCmd: string
  /** 该 op 共享的认证令牌 —— 代理靠它把请求归因回去 */
  token: string
  entries: number
}

const TUNNEL_TOKEN_HEADER = 'x-nw-attribution'

export class NetworkAttribution {
  private static instance: NetworkAttribution
  private log = LogManager.getInstance()

  private server: Server | null = null
  private port = 0
  private enabled = false
  private sink: AttributionSink | null = null

  /** token → op 上下文。命令 spawn 时登记，命令结束后注销 */
  private ops = new Map<string, OpContext>()
  /** token 索引，代理收到请求时用它反查 */
  private tokenIndex = new Map<string, string>()

  private maxEntriesPerOp: number

  public static getInstance(): NetworkAttribution {
    if (!NetworkAttribution.instance) NetworkAttribution.instance = new NetworkAttribution()
    return NetworkAttribution.instance
  }

  private constructor() {
    this.maxEntriesPerOp = 200
  }

  /** 是否已启用（UI 用它决定要不要显示"正在记录"） */
  isEnabled(): boolean {
    return this.enabled
  }

  /** 监听端口（0 表示没起来） */
  getPort(): number {
    return this.port
  }

  /** 设置归因结果的落点（默认由 main.ts 接到审计流） */
  setSink(sink: AttributionSink | null): void {
    this.sink = sink
  }

  /**
   * 启用：起本地代理。
   * 【fail-open】起不来就保持 disabled，调用方据此不注入 env —— 命令照常跑。
   */
  async enable(opts: AttributionOptions = {}): Promise<{ ok: boolean; port?: number; error?: string }> {
    if (this.enabled && this.server) return { ok: true, port: this.port }
    this.maxEntriesPerOp = opts.maxEntriesPerOp ?? 200
    try {
      const server = createServer((req, res) => this.handleHttp(req, res))
      // CONNECT 用于 HTTPS 隧道
      server.on('connect', (req, socket, head) => this.handleConnect(req, socket as never, head))

      await new Promise<void>((resolve, reject) => {
        server.once('error', reject)
        server.listen(opts.port ?? 0, '127.0.0.1', () => resolve())
      })

      const addr = server.address()
      this.port = typeof addr === 'object' && addr ? addr.port : 0
      this.server = server
      this.enabled = true
      this.log.info('[NetworkAttribution] 归因代理已启动', { port: this.port })
      return { ok: true, port: this.port }
    } catch (e) {
      this.log.warn('[NetworkAttribution] 代理启动失败，归因功能保持关闭（不影响命令执行）', {
        error: String(e),
      })
      this.enabled = false
      this.port = 0
      return { ok: false, error: String(e) }
    }
  }

  async disable(): Promise<void> {
    if (this.server) {
      await new Promise<void>((resolve) => this.server!.close(() => resolve()))
      this.server = null
    }
    this.enabled = false
    this.port = 0
    this.ops.clear()
    this.tokenIndex.clear()
    this.log.info('[NetworkAttribution] 归因代理已停止')
  }

  /**
   * 命令 spawn 前登记。
   * 返回要注入的环境变量；未启用时返回空对象（调用方原样 spawn）。
   */
  beginOp(opId: string, baseCmd: string): Record<string, string> {
    if (!this.enabled || !this.port) return {}

    const token = `${opId}.${Math.random().toString(36).slice(2, 10)}`
    this.ops.set(opId, { opId, baseCmd, token, entries: 0 })
    this.tokenIndex.set(token, opId)

    const proxyUrl = `http://127.0.0.1:${this.port}`
    // 令牌通过 env 传给子进程，再由子进程的 proxy 客户端带回来。
    // 注意：这只在"工具自己组装 Proxy-Authorization 或用我们提供的 proxy URL"时生效；
    // curl 支持 http://user:pass@host:port 形式，所以把 token 塞进 URL 的 userinfo。
    const authedUrl = `http://${token}:@127.0.0.1:${this.port}`
    return {
      HTTP_PROXY: authedUrl,
      HTTPS_PROXY: authedUrl,
      http_proxy: authedUrl,
      https_proxy: authedUrl,
      // 不让 NO_PROXY 意外放行 localhost —— 本地回环请求也要能记录
      NO_PROXY: '',
      no_proxy: '',
      // 给自定义客户端读的显式令牌
      NW_ATTRIBUTION_TOKEN: token,
      // 兜底：部分工具认这个
      NW_PROXY_URL: proxyUrl,
    }
  }

  /** 命令结束，注销 */
  endOp(opId: string): void {
    const ctx = this.ops.get(opId)
    if (ctx) this.tokenIndex.delete(ctx.token)
    this.ops.delete(opId)
  }

  /** 从 Proxy-Authorization 或 URL userinfo 里取 token */
  private extractToken(req: IncomingMessage): string | null {
    const explicit = req.headers[TUNNEL_TOKEN_HEADER]
    if (typeof explicit === 'string' && explicit) return explicit

    const auth = req.headers['proxy-authorization']
    if (typeof auth === 'string') {
      const m = /^Basic\s+(.+)$/i.exec(auth)
      if (m) {
        try {
          const decoded = Buffer.from(m[1], 'base64').toString('utf8')
          const [user] = decoded.split(':')
          if (user) return user
        } catch { /* 解析失败，继续找别的 */ }
      }
    }
    return null
  }

  /** 记录一条归因（受 maxEntriesPerOp 限制） */
  private record(opId: string, baseCmd: string, method: string, host: string, port: number, tunnel: boolean): void {
    const ctx = this.ops.get(opId)
    if (!ctx) return
    if (ctx.entries >= this.maxEntriesPerOp) {
      if (ctx.entries === this.maxEntriesPerOp) {
        ctx.entries++
        this.log.warn('[NetworkAttribution] 单个命令的记录条数已达上限，后续请求不再记录', {
          opId,
          baseCmd,
          max: this.maxEntriesPerOp,
        })
      }
      return
    }
    ctx.entries++
    this.sink?.({ opId, baseCmd, method, host, port, tunnel, at: Date.now() })
  }

  private handleHttp(req: IncomingMessage, res: ServerResponse): void {
    const token = this.extractToken(req)
    const opId = token ? this.tokenIndex.get(token) : undefined
    const ctx = opId ? this.ops.get(opId) : undefined

    // 目标地址：代理请求的 URL 是绝对地址
    let target: URL | null = null
    let host = ''
    let port = 80
    try {
      target = new URL(req.url ?? '')
      host = target.hostname
      port = Number(target.port) || (target.protocol === 'https:' ? 443 : 80)
    } catch {
      host = req.headers.host ?? 'unknown'
    }

    // 没归因到具体命令：记一条 unknown 便于排查"哪个工具没走我们的 env"，
    // 但仍然**照常转发** —— 观测功能不能因为归因失败就断用户的网。
    if (!ctx) {
      this.sink?.({
        opId: 'unattributed',
        baseCmd: '?',
        method: req.method ?? '?',
        host,
        port,
        tunnel: false,
        at: Date.now(),
      })
    } else {
      this.record(ctx.opId, ctx.baseCmd, req.method ?? 'GET', host, port, false)
    }

    if (!target) {
      res.writeHead(400, { 'content-type': 'text/plain' })
      res.end('New World attribution proxy: bad request target\n')
      return
    }

    // 真转发（观测不改行为）
    void this.forwardHttp(req, res, target, ctx?.opId ?? 'unattributed')
  }

  /** HTTP 真转发：拿到响应原样回给客户端 */
  private forwardHttp(req: IncomingMessage, res: ServerResponse, target: URL, tag: string): void {
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => chunks.push(c))
    req.on('end', () => {
      const body = Buffer.concat(chunks)
      const lib = target.protocol === 'https:' ? https : http

      const proxyReq = lib.request(
        {
          hostname: target.hostname,
          port: Number(target.port) || (target.protocol === 'https:' ? 443 : 80),
          path: target.pathname + target.search,
          method: req.method,
          headers: { ...req.headers, host: target.host },
          timeout: 30_000,
        },
        (proxyRes) => {
          res.writeHead(proxyRes.statusCode ?? 502, proxyRes.headers)
          proxyRes.pipe(res)
        },
      )
      proxyReq.on('timeout', () => {
        this.log.warn('[NetworkAttribution] 转发超时', { tag, host: target.hostname })
        proxyReq.destroy(new Error('upstream timeout'))
      })
      proxyReq.on('error', (e) => {
        // 转发失败要让调用方知道，但只影响这一条请求，不影响代理本身
        if (!res.headersSent) {
          res.writeHead(502, { 'content-type': 'text/plain' })
          res.end(`New World attribution proxy: upstream error ${String(e)}\n`)
        } else {
          res.destroy()
        }
      })
      if (body.length > 0) proxyReq.write(body)
      proxyReq.end()
    })
  }

  /**
   * HTTPS 隧道（CONNECT）。
   *
   * 【这里只记录 host:port，不解密内容】
   * 做 TLS 中间人需要本地签发证书并让客户端信任 —— 那会引入证书管理、
   * 首次信任弹窗、以及"我们能看到用户 HTTPS 明文"这类高风险面。
   * 归因只需要回答"哪个命令连了哪个域名"，host:port 已经足够。
   *
   * 记录后建立真实隧道，流量原样透传（我们看不到内容，也不影响连通性）。
   */
  private handleConnect(
    req: IncomingMessage,
    clientSocket: import('node:net').Socket,
    head: Buffer,
  ): void {
    const token = this.extractToken(req)
    const opId = token ? this.tokenIndex.get(token) : undefined
    const ctx = opId ? this.ops.get(opId) : undefined

    const [host, portStr] = (req.url ?? '').split(':')
    const port = Number(portStr) || 443

    if (!ctx) {
      this.sink?.({
        opId: 'unattributed', baseCmd: '?', method: 'CONNECT',
        host: host ?? '?', port, tunnel: true, at: Date.now(),
      })
    } else {
      this.record(ctx.opId, ctx.baseCmd, 'CONNECT', host, port, true)
    }

    if (!host) {
      clientSocket.end('HTTP/1.1 400 Bad Request\r\n\r\n')
      return
    }

    const upstream = connect({
      host,
      port,
      timeout: 30_000,
    })

    upstream.on('connect', () => {
      clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      if (head && head.length > 0) upstream.write(head)
      upstream.pipe(clientSocket)
      clientSocket.pipe(upstream)
    })
    upstream.on('timeout', () => {
      upstream.destroy()
      clientSocket.destroy()
    })
    upstream.on('error', () => {
      clientSocket.end('HTTP/1.1 502 Bad Gateway\r\n\r\n')
    })
    clientSocket.on('error', () => upstream.destroy())
  }
}
