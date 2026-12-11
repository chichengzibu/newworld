/**
 * New World - 插件沙箱运行时(宿主侧子进程管理)
 *
 * 【职责】为单个插件维护一个专属 Node 子进程:启动 → 协议握手 → 激活 →
 * 跨进程 invoke 转发 → 崩溃检测 → 优雅停止。插件代码不再进入主进程。
 *
 * 【资源限额】Windows 上子进程经 win-job-runner.exe 包一层 Job Object
 * (聚合内存/活动进程上限 + KILL_ON_JOB_CLOSE:宿主死亡或 runner 被杀时
 * 整棵插件进程树由内核回收)。runner 不可用时降级为普通 spawn 并如实记日志,
 * 不静默冒充限额生效。POSIX(非交付平台)用进程组 kill 兜底。
 *
 * 【失败关闭】bootstrap 缺失 / 协议版本不符 / 协议违规 / 进程异常退出都
 * 按失败处理:激活拒绝或插件置崩溃,绝不回退到主进程内执行。
 *
 * 【可注入】bootstrapPath / nodeCommand / jobWrapper / 超时 / 限额全部可注入,
 * 单测用真实子进程跑全链路,不 mock 协议本身。
 */
import { spawn, type ChildProcess } from 'node:child_process'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { LogManager } from '../../core/LogManager'
import { wrapWithWindowsJobObject, type WindowsJobLimits } from '../../sandbox/WindowsJobObject'
import type { RegisteredTool } from '../PluginSdk'
import type { PluginToolContext, PluginToolHandler } from '../PluginTypes'
import {
  PLUGIN_SANDBOX_DEFAULT_ACTIVATION_TIMEOUT_MS,
  PLUGIN_SANDBOX_DEFAULT_INVOKE_TIMEOUT_MS,
  PLUGIN_SANDBOX_DEFAULT_JOB_LIMITS,
  PLUGIN_SANDBOX_MAX_MESSAGE_BYTES,
  PLUGIN_SANDBOX_MAX_PENDING_INVOKES,
  PLUGIN_SANDBOX_PROTOCOL_VERSION,
  PLUGIN_SANDBOX_STDERR_BUDGET_BYTES,
  parseSandboxMessage,
  serializeSandboxMessage,
  truncateSandboxLogMessage,
  validateInvokeArgs,
  type SandboxChildMessage,
  type SandboxHostMessage,
} from './PluginSandboxProtocol'

export interface SandboxLogger {
  info(message: string): void
  warn(message: string): void
  error(message: string): void
}

export interface PluginSandboxRuntimeOptions {
  /** bootstrap 路径(测试注入);缺省从打包资源/仓库路径解析 */
  bootstrapPath?: string
  /** Node 运行时命令(测试注入);缺省 electron → execPath + ELECTRON_RUN_AS_NODE,否则 'node' */
  nodeCommand?: string
  /** 追加的子进程环境变量(叠加在最小 env 之上) */
  nodeEnv?: Record<string, string>
  /** 激活握手总超时(hello → activated) */
  activationTimeoutMs?: number
  /** 单次 invoke 兜底超时 */
  invokeTimeoutMs?: number
  /** 单条消息字节上限(子进程 stdout 行与宿主发送共用) */
  maxMessageBytes?: number
  /** Job Object 限额(Windows 生效) */
  jobLimits?: Partial<WindowsJobLimits>
  /** Job Object runner 路径(测试注入);缺省按随包资源解析 */
  windowsJobRunnerPath?: string
  /** Job Object 包装器(测试注入);缺省用 wrapWithWindowsJobObject */
  jobWrapper?: SandboxJobWrapper
  /** 日志注入(测试捕获);缺省 LogManager */
  log?: SandboxLogger
}

export type SandboxJobWrapper = (
  command: string,
  args: string[],
  limits: Partial<WindowsJobLimits>,
  runnerPath?: string,
) => {
  command: string
  args: string[]
  applied: boolean
  fallbackReason?: string
}

export interface SandboxExitInfo {
  code: number | null
  signal: NodeJS.Signals | null
}

export type SandboxExitListener = (info: SandboxExitInfo) => void

export interface SandboxInvokeContext {
  signal?: AbortSignal
  onProgress?: PluginToolContext['onProgress']
}

/** 单个插件沙箱进程句柄(PluginHost 持有并转交适配器) */
export interface SandboxedPluginHandle {
  readonly pluginId: string
  pid(): number | null
  isAlive(): boolean
  /** 插件注册的工具;handler 是跨进程转发代理,尺寸/超时/取消语义与进程内一致 */
  registeredTools(): RegisteredTool[]
  invoke(
    name: string,
    args: Record<string, unknown>,
    ctx?: SandboxInvokeContext,
  ): Promise<unknown>
  /** 优雅停止:deactivate → shutdown → 等退出 → 兜底 kill */
  stop(): Promise<void>
  onExit(listener: SandboxExitListener): void
}

/**
 * 解析 bootstrap 脚本位置:打包态在 extraResources,开发态在仓库路径。
 * 找不到返回 null —— 调用方按失败关闭处理,不回退主进程内执行。
 */
export function resolvePluginSandboxBootstrap(): string | null {
  const candidates: string[] = []
  if (process.resourcesPath) {
    candidates.push(path.join(process.resourcesPath, 'resources', 'plugin-sandbox-bootstrap.cjs'))
  }
  candidates.push(path.join(process.cwd(), 'electron', 'plugin', 'sandbox', 'plugin-sandbox-bootstrap.cjs'))
  candidates.push(path.join(process.cwd(), 'resources', 'plugin-sandbox-bootstrap.cjs'))
  // dist-electron/main.js → 仓库根的两级回溯(打包产物在 dist-electron 下运行时)
  candidates.push(path.resolve(__dirname, '..', '..', 'electron', 'plugin', 'sandbox', 'plugin-sandbox-bootstrap.cjs'))
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate
    } catch {
      // 单个候选不可读时继续尝试下一个
    }
  }
  return null
}

/** 子进程 Node 运行时选择(与 McpManager.pickNodeCommand 同口径) */
export function defaultSandboxNodeCommand(): { command: string; env: Record<string, string> } {
  if (process.versions.electron) {
    return { command: process.execPath, env: { ELECTRON_RUN_AS_NODE: '1' } }
  }
  return { command: 'node', env: {} }
}

/** 最小环境白名单:插件子进程不继承宿主敏感环境变量 */
const CHILD_ENV_ALLOWLIST = new Set([
  'path', 'pathext', 'systemroot', 'windir', 'comspec',
  'temp', 'tmp', 'home', 'userprofile',
  'appdata', 'localappdata', 'programdata',
])

function buildChildEnv(extra: Record<string, string>): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && CHILD_ENV_ALLOWLIST.has(key.toLowerCase())) env[key] = value
  }
  for (const [key, value] of Object.entries(extra)) env[key] = value
  return env
}

interface PendingInvoke {
  callId: string
  resolve(value: unknown): void
  reject(error: Error): void
  onProgress?: PluginToolContext['onProgress']
  timer: NodeJS.Timeout
  signal?: AbortSignal
  abortListener?: () => void
}

export class PluginSandboxRuntime {
  private readonly opts: PluginSandboxRuntimeOptions
  private readonly log: SandboxLogger
  private readonly activationTimeoutMs: number
  private readonly invokeTimeoutMs: number
  private readonly maxMessageBytes: number
  private readonly jobLimits: Partial<WindowsJobLimits>

  constructor(opts: PluginSandboxRuntimeOptions = {}) {
    this.opts = opts
    this.log = opts.log ?? LogManager.getInstance()
    this.activationTimeoutMs = opts.activationTimeoutMs ?? PLUGIN_SANDBOX_DEFAULT_ACTIVATION_TIMEOUT_MS
    this.invokeTimeoutMs = opts.invokeTimeoutMs ?? PLUGIN_SANDBOX_DEFAULT_INVOKE_TIMEOUT_MS
    this.maxMessageBytes = opts.maxMessageBytes ?? PLUGIN_SANDBOX_MAX_MESSAGE_BYTES
    this.jobLimits = opts.jobLimits ?? { ...PLUGIN_SANDBOX_DEFAULT_JOB_LIMITS }
  }

  /**
   * 启动一个插件沙箱进程并完成激活握手。
   * 任何失败(bootstrap 缺失/spawn 失败/协议违规/activate 抛错/超时)都 reject,
   * 且尽力杀死子进程,不留孤儿。
   */
  async start(params: { pluginId: string; pluginDir: string; entryPath: string }): Promise<SandboxedPluginHandle> {
    const { pluginId, pluginDir, entryPath } = params

    const bootstrapPath = this.opts.bootstrapPath ?? resolvePluginSandboxBootstrap()
    if (!bootstrapPath || !fs.existsSync(bootstrapPath)) {
      throw new Error(
        `插件沙箱 bootstrap 缺失(期望随包资源 resources/plugin-sandbox-bootstrap.cjs 或仓库开发路径);插件 ${pluginId} 拒绝激活`,
      )
    }

    const nodeDefault = defaultSandboxNodeCommand()
    const command = this.opts.nodeCommand ?? nodeDefault.command
    const nodeEnv = { ...nodeDefault.env, ...(this.opts.nodeEnv ?? {}) }
    const isElectronExecutable =
      Boolean(process.versions.electron) &&
      (() => {
        try {
          return path.resolve(command).toLowerCase() === path.resolve(process.execPath).toLowerCase()
        } catch {
          return false
        }
      })()
    // 与 MCP/命令链路同口径:electron 可执行文件以 node 模式跑脚本时禁用 stdio 初始化
    const targetArgs = [
      ...(isElectronExecutable ? ['--no-stdio-init'] : []),
      bootstrapPath,
      pluginId,
      pluginDir,
      entryPath,
    ]

    const wrapper = this.opts.jobWrapper ?? wrapWithWindowsJobObject
    let spawnCommand = command
    let spawnArgs = targetArgs
    try {
      const wrapped = wrapper(command, targetArgs, this.jobLimits, this.opts.windowsJobRunnerPath)
      spawnCommand = wrapped.command
      spawnArgs = wrapped.args
      if (wrapped.applied) {
        this.log.info(
          `PluginSandboxRuntime: 插件 ${pluginId} 子进程已套用 Job Object 限额 ` +
            `(memory=${this.jobLimits.maxMemoryMB}MB processes=${this.jobLimits.maxProcesses})`,
        )
      } else {
        this.log.warn(
          `PluginSandboxRuntime: 插件 ${pluginId} 子进程未套用 Job Object 限额 — ` +
            `${wrapped.fallbackReason ?? 'unknown'}(进程隔离仍然生效,资源限额降级)`,
        )
      }
    } catch (error) {
      throw new Error(`插件 ${pluginId} 沙箱限额包装失败: ${error instanceof Error ? error.message : String(error)}`)
    }

    const child = spawn(spawnCommand, spawnArgs, {
      cwd: pluginDir,
      env: buildChildEnv(nodeEnv),
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      detached: process.platform !== 'win32',
    })

    const sandbox = this.attachHandle(child, pluginId, {
      maxMessageBytes: this.maxMessageBytes,
      activationTimeoutMs: this.activationTimeoutMs,
      invokeTimeoutMs: this.invokeTimeoutMs,
      log: this.log,
      detached: process.platform !== 'win32',
    })
    try {
      // 句柄只在激活握手完成后交付 —— registeredTools() 交付即完整
      await sandbox.activation
    } catch (error) {
      // 激活失败:确保子进程被回收(各失败路径已自行 kill,这里兜底),再抛给宿主
      sandbox.kill()
      throw error
    }
    return sandbox.handle
  }

  /** 把已 spawn 的子进程装配成句柄(握手 + 协议分发 + 生命周期) */
  private attachHandle(
    child: ChildProcess,
    pluginId: string,
    cfg: {
      maxMessageBytes: number
      activationTimeoutMs: number
      invokeTimeoutMs: number
      log: SandboxLogger
      detached: boolean
    },
  ): {
    handle: SandboxedPluginHandle
    /** 激活握手结果('activated' 或失败原因) */
    activation: Promise<void>
    /** 兜底杀进程(激活失败清理路径使用) */
    kill: () => void
  } {
    const { maxMessageBytes, activationTimeoutMs, invokeTimeoutMs, log, detached } = cfg
    const prefix = `[plugin:${pluginId}]`

    let dead = false
    let stopping = false
    let exitInfo: SandboxExitInfo | null = null
    let stdoutBuffer = ''
    let stderrBytes = 0
    let stderrTail = ''
    let stderrSuppressed = false
    let invokeSeq = 0
    let stopPromise: Promise<void> | null = null
    let deactivatedResolve: (() => void) | null = null

    const registered: RegisteredTool[] = []
    const pending = new Map<string, PendingInvoke>()
    /** 崩溃通知(仅非预期退出;PluginHost 用于把插件置 error) */
    const crashListeners = new Set<SandboxExitListener>()
    /** 内部退出等待(stop 流程使用;任何退出都唤醒) */
    const exitWaiters = new Set<() => void>()

    // ---- 激活握手状态 ----
    let activationSettled = false
    let resolveActivation: (() => void) | null = null
    let rejectActivation: ((error: Error) => void) | null = null
    const activationPromise = new Promise<void>((resolveActivationPromise, rejectActivationPromise) => {
      resolveActivation = () => resolveActivationPromise()
      rejectActivation = rejectActivationPromise
    })
    const activationTimer = setTimeout(() => {
      settleActivationFailure(new Error(`插件 ${pluginId} 沙箱激活超时(${activationTimeoutMs}ms)`))
      killChild()
    }, activationTimeoutMs)
    activationTimer.unref?.()

    function settleActivationFailure(error: Error): void {
      if (activationSettled) return
      activationSettled = true
      clearTimeout(activationTimer)
      rejectActivation?.(error)
    }
    function settleActivationSuccess(): void {
      if (activationSettled) return
      activationSettled = true
      clearTimeout(activationTimer)
      resolveActivation?.()
    }

    const writeToStdin = (line: string): boolean => {
      try {
        if (!child.stdin || child.stdin.destroyed || dead) return false
        child.stdin.write(line + '\n')
        return true
      } catch {
        return false
      }
    }

    const sendHost = (message: SandboxHostMessage): boolean => {
      try {
        return writeToStdin(serializeSandboxMessage(message, maxMessageBytes))
      } catch (error) {
        log.error(`PluginSandboxRuntime: ${prefix} 宿主消息发送失败 — ${error instanceof Error ? error.message : String(error)}`)
        return false
      }
    }

    const killChild = (): void => {
      if (dead) return
      try {
        if (detached && child.pid && process.platform !== 'win32') {
          try {
            process.kill(-child.pid, 'SIGKILL')
            return
          } catch {
            // 进程组 kill 失败时退回单进程 kill
          }
        }
        child.kill('SIGKILL')
      } catch {
        // 进程已退出
      }
    }

    const notifyCrash = (info: SandboxExitInfo): void => {
      for (const listener of Array.from(crashListeners)) {
        try {
          listener(info)
        } catch (error) {
          log.warn(`PluginSandboxRuntime: ${prefix} 崩溃监听异常 — ${error instanceof Error ? error.message : String(error)}`)
        }
      }
      crashListeners.clear()
    }

    const failPending = (error: Error): void => {
      for (const entry of Array.from(pending.values())) {
        clearTimeout(entry.timer)
        if (entry.signal && entry.abortListener) {
          try {
            entry.signal.removeEventListener('abort', entry.abortListener)
          } catch {
            // 忽略移除失败
          }
        }
        entry.reject(error)
      }
      pending.clear()
    }

    const handleProcessExit = (code: number | null, signal: NodeJS.Signals | null): void => {
      if (dead) return
      dead = true
      exitInfo = { code, signal }
      clearTimeout(activationTimer)
      const exitError = new Error(`插件 ${pluginId} 沙箱进程已退出(code=${code}${signal ? ` signal=${signal}` : ''})`)
      if (!activationSettled) {
        const tail = stderrTail ? ` — stderr 摘要: ${stderrTail}` : ''
        settleActivationFailure(new Error(`${exitError.message}${tail}`))
      }
      failPending(new Error(`${exitError.message},进行中的调用已失败`))
      for (const waiter of Array.from(exitWaiters)) {
        try {
          waiter()
        } catch {
          // 等待方异常不影响退出流程
        }
      }
      exitWaiters.clear()
      if (stopping) {
        deactivatedResolve?.()
        deactivatedResolve = null
      } else {
        notifyCrash(exitInfo)
      }
    }

    child.on('error', (error) => {
      log.error(`PluginSandboxRuntime: ${prefix} 子进程错误 — ${error.message}`)
      if (!activationSettled) {
        settleActivationFailure(new Error(`插件 ${pluginId} 沙箱进程启动失败: ${error.message}`))
      }
      handleProcessExit(null, null)
    })
    child.on('exit', (code, signal) => handleProcessExit(code, signal))

    // ---- stderr:预算内转发,超限抑制并如实记一次 ----
    child.stderr?.setEncoding('utf8')
    child.stderr?.on('data', (chunk: string) => {
      const text = String(chunk)
      if (stderrTail.length > 0) stderrTail = (stderrTail + text).slice(-2048)
      else stderrTail = text.slice(-2048)
      if (stderrSuppressed) return
      if (stderrBytes >= PLUGIN_SANDBOX_STDERR_BUDGET_BYTES) {
        stderrSuppressed = true
        log.warn(`PluginSandboxRuntime: ${prefix} stderr 超过转发预算(${PLUGIN_SANDBOX_STDERR_BUDGET_BYTES} 字节),后续 stderr 停止转发`)
        return
      }
      const budgetLeft = PLUGIN_SANDBOX_STDERR_BUDGET_BYTES - stderrBytes
      const forwarded = text.slice(0, Math.max(0, budgetLeft))
      stderrBytes += forwarded.length
      if (forwarded.trim()) {
        log.warn(`PluginSandboxRuntime: ${prefix}:stderr ${forwarded.trim().slice(0, 2048)}`)
      }
    })

    // ---- 子进程消息分发 ----
    const dispatch = (message: SandboxChildMessage): void => {
      switch (message.t) {
        case 'hello': {
          if (message.v !== PLUGIN_SANDBOX_PROTOCOL_VERSION) {
            settleActivationFailure(
              new Error(`插件 ${pluginId} 沙箱协议版本不匹配(子进程 v=${message.v},宿主 v=${PLUGIN_SANDBOX_PROTOCOL_VERSION})`),
            )
            killChild()
            return
          }
          sendHost({ t: 'activate' })
          return
        }
        case 'registered': {
          if (activationSettled) {
            log.warn(`PluginSandboxRuntime: ${prefix} 激活后收到工具注册 ${message.name},已忽略`)
            return
          }
          const toolName = message.name
          // 跨边界回来的是不可信原始值(unknown),由适配器 normalizePluginResult
          // 统一裁决为 ToolExecResult —— 这里只声明转发代理的形状。
          const handler = ((args: Record<string, unknown>, toolCtx?: PluginToolContext) =>
            invokeInternal(toolName, args ?? {}, {
              ...(toolCtx?.signal ? { signal: toolCtx.signal } : {}),
              ...(toolCtx?.onProgress ? { onProgress: toolCtx.onProgress } : {}),
            })) as PluginToolHandler
          registered.push({ name: toolName, handler, options: message.options })
          return
        }
        case 'log': {
          const line = `${prefix} ${truncateSandboxLogMessage(message.message)}`
          if (message.level === 'error') log.error(`PluginSandboxRuntime: ${line}`)
          else if (message.level === 'warn') log.warn(`PluginSandboxRuntime: ${line}`)
          else log.info(`PluginSandboxRuntime: ${line}`)
          return
        }
        case 'activated':
          settleActivationSuccess()
          return
        case 'fatal': {
          const detail = `插件 ${pluginId} 子进程报告 ${message.stage} 失败: ${message.message}`
          if (!activationSettled) {
            const tail = stderrTail ? ` — stderr 摘要: ${tailSafe(stderrTail)}` : ''
            settleActivationFailure(new Error(detail + tail))
            killChild()
            return
          }
          log.error(`PluginSandboxRuntime: ${prefix} ${detail}`)
          handleProcessExit(1, null)
          return
        }
        case 'result': {
          const entry = pending.get(message.callId)
          if (!entry) return // 已取消/已超时的迟到结果,丢弃
          pending.delete(message.callId)
          clearTimeout(entry.timer)
          if (entry.signal && entry.abortListener) {
            try {
              entry.signal.removeEventListener('abort', entry.abortListener)
            } catch {
              // 忽略移除失败
            }
          }
          if (message.thrown !== undefined) entry.reject(new Error(message.thrown))
          else entry.resolve(message.value)
          return
        }
        case 'progress': {
          const entry = pending.get(message.callId)
          if (!entry?.onProgress) return
          try {
            entry.onProgress({
              progress: message.progress,
              ...(message.total !== undefined ? { total: message.total } : {}),
              ...(message.message !== undefined ? { message: message.message } : {}),
            })
          } catch {
            // 进度回调异常不影响调用本身
          }
          return
        }
        case 'deactivated':
          deactivatedResolve?.()
          deactivatedResolve = null
          return
        default:
          protocolViolation(`未知子进程消息类型 ${JSON.stringify((message as { t?: unknown }).t).slice(0, 64)}`)
      }
    }

    const protocolViolation = (reason: string): void => {
      log.error(`PluginSandboxRuntime: ${prefix} 协议违规 — ${reason},终止插件子进程`)
      if (!activationSettled) {
        settleActivationFailure(new Error(`插件 ${pluginId} 沙箱协议违规: ${reason}`))
      }
      killChild()
    }

    child.stdout?.setEncoding('utf8')
    child.stdout?.on('data', (chunk: string) => {
      stdoutBuffer += chunk
      let index: number
      while ((index = stdoutBuffer.indexOf('\n')) >= 0) {
        const line = stdoutBuffer.slice(0, index)
        stdoutBuffer = stdoutBuffer.slice(index + 1)
        if (!line.trim()) continue
        if (Buffer.byteLength(line, 'utf8') > maxMessageBytes) {
          protocolViolation(`子进程输出超过尺寸上限(${maxMessageBytes} 字节)`)
          return
        }
        const parsed = parseSandboxMessage(line)
        if (!parsed.ok) {
          protocolViolation(parsed.error)
          return
        }
        dispatch(parsed.message)
      }
    })

    // ---- invoke 转发 ----
    function invokeInternal(
      name: string,
      rawArgs: Record<string, unknown>,
      ctx?: SandboxInvokeContext,
    ): Promise<unknown> {
      return new Promise<unknown>((resolveInvoke, rejectInvoke) => {
        if (dead) {
          rejectInvoke(new Error(`插件 ${pluginId} 沙箱进程已退出,工具 ${name} 不可用`))
          return
        }
        if (pending.size >= PLUGIN_SANDBOX_MAX_PENDING_INVOKES) {
          rejectInvoke(new Error(`插件 ${pluginId} 并发调用超过上限(${PLUGIN_SANDBOX_MAX_PENDING_INVOKES}),工具 ${name} 被拒绝`))
          return
        }
        const validated = validateInvokeArgs(rawArgs)
        if (!validated.ok) {
          rejectInvoke(new Error(`插件 ${pluginId} 工具 ${name} 参数非法: ${validated.error}`))
          return
        }
        const callId = `c${++invokeSeq}`
        if (!sendHost({ t: 'invoke', callId, name, args: validated.value })) {
          rejectInvoke(new Error(`插件 ${pluginId} 沙箱通道不可用,工具 ${name} 未送达`))
          return
        }
        const cleanup = (): void => {
          pending.delete(callId)
          clearTimeout(timer)
          if (signal && abortListener) {
            try {
              signal.removeEventListener('abort', abortListener)
            } catch {
              // 忽略移除失败
            }
          }
        }
        const timer = setTimeout(() => {
          cleanup()
          sendHost({ t: 'cancel', callId })
          rejectInvoke(new Error(`插件 ${pluginId} 工具 ${name} 执行超时(${invokeTimeoutMs}ms)`))
        }, invokeTimeoutMs)
        timer.unref?.()
        const signal = ctx?.signal
        let abortListener: (() => void) | undefined
        if (signal) {
          if (signal.aborted) {
            cleanup()
            sendHost({ t: 'cancel', callId })
            rejectInvoke(new Error(`插件 ${pluginId} 工具 ${name} 已被中止`))
            return
          }
          abortListener = (): void => {
            cleanup()
            sendHost({ t: 'cancel', callId })
            rejectInvoke(new Error(`插件 ${pluginId} 工具 ${name} 已被中止`))
          }
          signal.addEventListener('abort', abortListener, { once: true })
        }
        pending.set(callId, {
          callId,
          resolve: resolveInvoke,
          reject: rejectInvoke,
          ...(ctx?.onProgress ? { onProgress: ctx.onProgress } : {}),
          timer,
          ...(signal ? { signal } : {}),
          ...(abortListener ? { abortListener } : {}),
        })
      })
    }

    // ---- 优雅停止 ----
    const waitExit = (ms: number): Promise<void> =>
      new Promise((resolve) => {
        if (dead) {
          resolve()
          return
        }
        const timer = setTimeout(resolve, ms)
        timer.unref?.()
        const waiter = (): void => {
          clearTimeout(timer)
          resolve()
        }
        exitWaiters.add(waiter)
      })

    const waitDeactivated = (ms: number): Promise<void> =>
      new Promise((resolve) => {
        deactivatedResolve = resolve
        const timer = setTimeout(() => {
          deactivatedResolve = null
          resolve()
        }, ms)
        timer.unref?.()
      })

    const stop = async (): Promise<void> => {
      if (stopPromise) return stopPromise
      stopPromise = (async () => {
        if (dead) return
        stopping = true
        sendHost({ t: 'deactivate' })
        await waitDeactivated(3000)
        sendHost({ t: 'shutdown' })
        try {
          child.stdin?.end()
        } catch {
          // 管道已关闭
        }
        if (!dead) await waitExit(2000)
        if (!dead) {
          killChild()
          await waitExit(1000)
        }
      })().catch((error) => {
        log.warn(`PluginSandboxRuntime: ${prefix} 停止流程异常 — ${error instanceof Error ? error.message : String(error)}`)
        killChild()
      })
      return stopPromise
    }

    const handle: SandboxedPluginHandle = {
      pluginId,
      pid: () => child.pid ?? null,
      isAlive: () => !dead,
      registeredTools: () => Array.from(registered),
      invoke: (name, args, ctx) => invokeInternal(name, args, ctx),
      stop,
      onExit: (listener) => {
        if (dead && exitInfo) {
          try {
            listener(exitInfo)
          } catch {
            // 监听异常不影响宿主
          }
          return
        }
        crashListeners.add(listener)
      },
    }

    return { handle, activation: activationPromise, kill: killChild }
  }
}

/** stderr 摘要单行化(诊断消息保持一行,便于日志检索) */
function tailSafe(tail: string): string {
  return tail.replace(/\s+/g, ' ').trim().slice(0, 512)
}