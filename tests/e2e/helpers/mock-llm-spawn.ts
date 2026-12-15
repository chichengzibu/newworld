import { spawn, type ChildProcess } from 'node:child_process'
import path from 'node:path'

/**
 * 【inc-407】spec 自启 mock LLM 的统一入口 —— C1 教训(run 49454266332 九败)的结构性防治。
 *
 * 旧模式的问题: 各 spec 自行 spawn(scripts/mock-llm-server.mjs, <port>) + stdio:'ignore' +
 * 30×200ms 轮询 /health。端口被占(EADDRINUSE)等启动失败完全静默 —— 进程带着报错退出,
 * 没人知道, 测试只看到轮询超时, triage 要绕一大圈(run 49454266332 的九个失败全是这个形态)。
 *
 * 本 helper 的契约:
 *  - stdout/stderr 收进环形缓冲(200 条), 启动失败时随错误一并抛出 —— 响亮, 不静默;
 *  - 健康等待期间进程提前退出(exit 事件) → 立即失败, 不等满轮询;
 *  - 端口解析由 mock-llm-server.mjs 负责(argv > env > 9999, inc-405 已修),
 *    这里显式传参, 不依赖 env。
 */
export interface MockLlmHandle {
  /** mock 监听端口 */
  readonly port: number
  /** 基址, 如 http://127.0.0.1:9972 */
  readonly baseUrl: string
  /** 底层进程(需要直接操作时使用, 一般用 kill 即可) */
  readonly process: ChildProcess
  /** 终止 mock(幂等) */
  kill(): void
  /** 最近一次启动诊断(stderr/stdout 尾部) —— 失败排查用 */
  diagnostics(): string
}

const HEALTH_POLL_INTERVAL_MS = 200
const DEFAULT_TIMEOUT_MS = 8000

export interface SpawnMockLlmOptions {
  /** 附加环境变量(如 goal-mode 的 MOCK_GOAL_DONE_AFTER) */
  env?: Record<string, string>
  /** 健康等待上限, 默认 8000ms(旧模式 30×200ms=6000ms 的超集) */
  timeoutMs?: number
}

export async function spawnMockLlm(port: number, opts: SpawnMockLlmOptions = {}): Promise<MockLlmHandle> {
  const repoRoot = path.resolve(__dirname, '..', '..', '..')
  const script = path.join(repoRoot, 'scripts', 'mock-llm-server.mjs')
  const chunks: string[] = []
  let exitCode: number | null = null
  let exited = false
  let killed = false

  const proc = spawn(process.execPath, [script, String(port)], {
    cwd: repoRoot,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: opts.env ? { ...process.env, ...opts.env } : process.env,
  })
  const record = (d: Buffer | string): void => {
    chunks.push(d.toString())
    if (chunks.length > 200) chunks.shift()
  }
  proc.stdout?.on('data', record)
  proc.stderr?.on('data', record)
  proc.on('exit', (code) => {
    exited = true
    exitCode = code
  })

  const diagnostics = (): string =>
    `mock LLM(port ${port}) 启动诊断: exited=${exited} exitCode=${exitCode ?? 'n/a'} killed=${killed}\n` +
    `--- output tail ---\n${chunks.slice(-20).join('') || '(无输出)'}`

  const handle: MockLlmHandle = {
    port,
    baseUrl: `http://127.0.0.1:${port}`,
    process: proc,
    kill(): void {
      if (killed) return
      killed = true
      try { proc.kill() } catch { /* 已退出 */ }
    },
    diagnostics,
  }

  const deadline = Date.now() + (opts.timeoutMs ?? DEFAULT_TIMEOUT_MS)
  while (Date.now() < deadline) {
    if (exited) {
      handle.kill()
      throw new Error(`${diagnostics()}\n(进程在健康等待期间退出 —— 常见原因: 端口被占 EADDRINUSE)`)
    }
    try {
      const r = await fetch(`http://127.0.0.1:${port}/health`)
      if (r.ok) {
        r.body?.cancel().catch(() => { /* 忽略取消错误 */ })
        return handle
      }
    } catch { /* 还没起来 */ }
    await new Promise((res) => setTimeout(res, HEALTH_POLL_INTERVAL_MS))
  }
  handle.kill()
  throw new Error(`${diagnostics()}\n(健康等待超时 ${opts.timeoutMs ?? DEFAULT_TIMEOUT_MS}ms)`)
}
