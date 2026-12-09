/**
 * New World — ProcessSandbox（进程隔离执行）
 * ═══════════════════════════════════════════════════════════════
 * 【要解决的问题】
 * 此前命令走 `execFile`,超时/中止时 Node 只杀**直接子进程**。
 * 实测(Windows):父进程被杀后,它起的长跑孙进程**仍然活着**
 *   → 孤儿进程堆积 → 用户的机器被慢慢拖垮(端口占着、内存吃着、CPU 烧着)
 *
 * 典型触发场景:
 *   - `npm install` 超时 → npm 死了,它起的 postinstall 子进程还在跑
 *   - 脚本里 `start-server &` → 父进程死了,后台服务永久驻留
 *   - 用户点了「停止」→ 只停住了最外层
 *
 * 【平台分支】
 *   POSIX(Linux/macOS): **进程组**隔离
 *     `detached: true` 让子进程成为新会话/新进程组的组长,
 *     杀进程组(`kill(-pgid)`) = 整棵树一起死。
 *   Windows: **AppContainer + Job Object + tree-kill**
 *     随包提供一个用系统 .NET Framework 编译的轻量启动器。目标进程以
 *     suspended 状态创建，先加入 Job Object 再恢复执行。高风险命令使用
 *     AppContainer 工作区 ACL 与默认断网，普通 Job Object 模式继续可用；
 *     句柄关闭时内核终止整棵进程树，并施加聚合内存与活动进程上限。
 *     `taskkill /T /F` 保留为中止和兼容兜底。
 *
 * 【为什么不是 N-API】
 * 原生模块需要为 Electron ABI 重编译。Windows 分支改用系统自带编译器
 * 构建独立 helper，因此仍保持 `package.json` 零原生依赖。AppContainer
 * 提供 Windows 工作区文件边界与默认断网；Job Object 负责进程生命周期和
 * 资源上限，两者职责不同。
 *
 * 【接口留出的扩展位】
 * `ProcessSandboxOptions.isolation` 显式声明用哪种隔离,
 * 调用方可以按风险场景选择 Job Object、进程组或显式降级。
 */
import { spawn } from 'node:child_process'
import path from 'node:path'
import { LogManager } from '../core/LogManager'
import { ProcessLimiter } from './ProcessLimiter'
import { IsolationHardening } from './IsolationHardening'
import { NetworkAttribution } from './NetworkAttribution'
import { deriveAppContainerName, wrapWithWindowsJobObject } from './WindowsJobObject'
import { buildWindowsContainerEnvironment } from './ContainerEnvironment'
import {
  resolveWindowsAppContainerCommand,
  type ResolvedWindowsCommand,
} from './WindowsCommandResolver'

const log = LogManager.getInstance()

function isCurrentNodeRuntime(command: string): boolean {
  try {
    return path.resolve(command).toLowerCase() === path.resolve(process.execPath).toLowerCase()
  } catch {
    return false
  }
}

export type IsolationMode =
  | 'windows-appcontainer'
  | 'windows-job-object'
  | 'process-group'
  | 'tree-kill'
  | 'none'

export interface ProcessSandboxOptions {
  /** 工作目录 */
  cwd?: string
  /** 环境变量(最小集,不继承 parent 敏感 env) */
  env?: Record<string, string>
  /** 超时(ms)—— 超时则**整棵树**被杀 */
  timeoutMs?: number
  /** stdout/stderr 各自上限(字节) */
  maxBuffer?: number
  /** 隔离方式;默认按平台自动选 */
  isolation?: IsolationMode
  /** 中止信号(用户点停止) */
  signal?: AbortSignal
  /**
   * 网络归因：把这次执行的网络请求归到哪个 opId 上（对应审计流的 opId）。
   *
   * 不传 = 不归因（env 里不会出现任何 PROXY 变量，行为与加此功能前一致）。
   * 传了但归因功能未启用时，beginOp 返回 {}，同样零影响。
   */
  attributionOpId?: string
  /**
   * 【M4.9 第三层·资源限额】是否启用资源采样。
   * 默认 true；测试可关掉（采样要 spawn 系统命令，单测里没必要）。
   */
  enforceLimits?: boolean
  /** 测试/集成注入 Job Object helper；生产环境从随包资源解析。 */
  windowsJobRunnerPath?: string
  /** 测试/集成注入自包含 Git 运行时；生产环境从 extraResources 解析。 */
  windowsGitRuntimePath?: string
  /** AppContainer 默认不授予网络能力；只有明确批准的执行才开启。 */
  appContainerNetwork?: boolean
  /** 同一产品使用稳定名称，便于复用 profiles 与工作区 ACL。 */
  appContainerName?: string
}

export interface ProcessSandboxResult {
  ok: boolean
  stdout: string
  stderr: string
  /** 退出码;被信号杀死时为 null */
  exitCode: number | null
  /** 是否因超时/中止被杀 */
  killed: boolean
  /** 杀人的原因 */
  killReason?: 'timeout' | 'aborted' | 'resource'
  durationMs: number
  /** 隔离方式(实际用的) */
  isolation: IsolationMode
  /** 【M4.9】超限被杀时的具体原因（内存/进程数） */
  limitReason?: string
}

/** 按平台选默认隔离方式 */
export function defaultIsolation(): IsolationMode {
  return process.platform === 'win32' ? 'windows-job-object' : 'process-group'
}

/**
 * 杀整棵树。
 *
 * - Windows: `taskkill /pid <pid> /T /F`(/T = 连同子进程,/F = 强制)
 * - POSIX: 杀**进程组**(负 pid)——子进程是组长时,整组一起死
 */
export async function killProcessTree(pid: number, isolation: IsolationMode): Promise<void> {
  if (isolation === 'none') return
  if (process.platform === 'win32') {
    await new Promise<void>((resolve) => {
      try {
        const killer = spawn('taskkill', ['/pid', String(pid), '/T', '/F'], {
          windowsHide: true,
          stdio: 'ignore',
        })
        killer.on('close', () => resolve())
        killer.on('error', () => resolve())
        // 兜底:taskkill 本身卡住时不能无限等
        setTimeout(resolve, 3000).unref?.()
      } catch {
        resolve()
      }
    })
    return
  }
  // POSIX: 先杀进程组(负 pid),失败再杀单进程
  try {
    process.kill(-pid, 'SIGKILL')
  } catch {
    try { process.kill(pid, 'SIGKILL') } catch { /* 已退出 */ }
  }
}

/**
 * 在隔离环境里跑一条命令。
 *
 * 【与 execFile 的差别】
 *   1. 超时/中止时杀的是**整棵树**(execFile 只杀直接子进程)
 *   2. 返回结构化结果(不抛异常),调用方自己决定怎么记账
 *   3. stdout/stderr 超限时**截断并标注**,而不是直接报错丢全部输出
 */
export async function runInSandbox(
  command: string,
  args: string[],
  opts: ProcessSandboxOptions = {},
): Promise<ProcessSandboxResult> {
  const requestedIsolation = opts.isolation ?? defaultIsolation()
  const timeoutMs = opts.timeoutMs ?? 30_000
  const maxBuffer = opts.maxBuffer ?? 1024 * 1024
  const startedAt = Date.now()
  const usesWindowsContainer = requestedIsolation === 'windows-appcontainer'

  /**
   * 【OS 级资源约束（POSIX）】
   * 在应用层（超时/进程树）之外，再加一层内核约束：
   *   ulimit -f 限制单文件大小、-u 限制进程数、-t 限制 CPU 时间。
   * 效果是即使命令内部疯狂 fork 或写超大文件，内核会先拦住。
   *
   * Windows 上 withUlimit 原样返回（那层靠 Job Object + ACL），
   * 所以这里不需要平台分支 —— 细节收在 IsolationHardening 里。
   */
  const ulimited = IsolationHardening.getInstance().withUlimit(command, args)
  const resolved: ResolvedWindowsCommand = process.platform === 'win32'
    ? resolveWindowsAppContainerCommand(
        ulimited.command,
        ulimited.args,
        usesWindowsContainer
          ? {
              envPath: opts.env?.PATH ?? process.env.PATH ?? '',
              gitRuntimePath: opts.windowsGitRuntimePath,
              appContainer: true,
            }
          : { envPath: opts.env?.PATH ?? process.env.PATH ?? '', appContainer: false },
      )
    : ulimited
  if (resolved.unavailableReason) {
    return {
      ok: false,
      stdout: '',
      stderr: `[隔离不可用，已拒绝执行] ${resolved.unavailableReason}`,
      exitCode: null,
      killed: false,
      durationMs: Date.now() - startedAt,
      isolation: 'none',
    }
  }
  const limiter = ProcessLimiter.getInstance()
  if (usesWindowsContainer && !opts.cwd) {
    return {
      ok: false,
      stdout: '',
      stderr: '[隔离不可用，已拒绝执行] AppContainer requires an explicit workspace cwd',
      exitCode: null,
      killed: false,
      durationMs: Date.now() - startedAt,
      isolation: 'none',
    }
  }
  const jobWrapped = requestedIsolation === 'windows-job-object' || usesWindowsContainer
    ? wrapWithWindowsJobObject(resolved.command, resolved.args, {
        maxMemoryMB: limiter.getLimits().maxMemoryMB,
        maxProcesses: limiter.getLimits().maxChildProcesses,
      }, opts.windowsJobRunnerPath, usesWindowsContainer
        ? {
            workspace: opts.cwd as string,
            networkAccess: opts.appContainerNetwork === true,
            name: opts.appContainerName ?? deriveAppContainerName('CLI', opts.cwd as string),
            allowAllAppPackages: isCurrentNodeRuntime(resolved.command),
            skipExecutableAncestorGrants: isCurrentNodeRuntime(resolved.command),
            readOnlyGrantPaths: resolved.readOnlyGrantPaths,
          }
        : undefined)
    : null
  if (
    (requestedIsolation === 'windows-job-object' || usesWindowsContainer) &&
    !jobWrapped?.applied
  ) {
    const reason = jobWrapped?.fallbackReason || 'Windows Job Object helper unavailable'
    log.error(`[ProcessSandbox] 拒绝执行：${reason}`)
    return {
      ok: false,
      stdout: '',
      stderr: `[隔离不可用，已拒绝执行] ${reason}`,
      exitCode: null,
      killed: false,
      durationMs: Date.now() - startedAt,
      isolation: 'none',
    }
  }
  const wrapped = jobWrapped?.applied ? jobWrapped : resolved
  const isolation: IsolationMode = requestedIsolation

  return await new Promise<ProcessSandboxResult>((resolve) => {
    let stdout = ''
    let stderr = ''
    let stdoutTruncated = false
    let stderrTruncated = false
    let settled = false
    let killReason: 'timeout' | 'aborted' | 'resource' | undefined
    /** 超限被杀时的具体原因（内存/进程数），随结果返回 */
    let limitDetail: string | undefined

    // 用 wrapped 里的命令/参数（POSIX 上多一层 ulimit，Windows 上多一层 Job Object）
    const baseEnv = usesWindowsContainer && opts.cwd
      ? buildWindowsContainerEnvironment(opts.cwd, opts.env ?? {})
      : opts.env ?? {
          PATH: process.env.PATH ?? '',
          SYSTEMROOT: process.env.SYSTEMROOT ?? '',
          USERPROFILE: process.env.USERPROFILE ?? '',
        }
    const commandEnv = 'env' in resolved ? resolved.env : undefined
    /**
     * 网络归因：把子进程的 HTTP(S)_PROXY 指向本地代理，让它发出的请求可被记录。
     *
     * 【未启用时返回 {}】—— 行为与加这个功能之前完全一致，零影响。
     * 这是"默认关"落地的关键：不启用时连 env 合并都不发生。
     *
     * 【它不保证覆盖全部流量】命令仍可用 --noproxy / raw socket 绕过，
     * 这是应用层能力的天花板，已在 NetworkAttribution 头部写明。
     */
    const attribution = NetworkAttribution.getInstance()
    const attributionOpId = opts.attributionOpId
    const attributionEnv = attributionOpId ? attribution.beginOp(attributionOpId, command) : {}

    const child = spawn(wrapped.command, wrapped.args, {
      cwd: opts.cwd,
      // POSIX: 让子进程成为新进程组组长(否则 kill(-pid) 杀不到树)
      // Windows: Job Object helper 是直接子进程，taskkill /T 仍可用作中止兜底
      detached: isolation === 'process-group',
      windowsHide: true,
      env: {
        ...baseEnv,
        ...(commandEnv ?? {}),
        ...attributionEnv,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })

    const append = (which: 'out' | 'err', chunk: Buffer) => {
      const text = chunk.toString('utf8')
      if (which === 'out') {
        if (stdout.length + text.length > maxBuffer) {
          stdout += text.slice(0, Math.max(0, maxBuffer - stdout.length))
          stdoutTruncated = true
        } else stdout += text
      } else {
        if (stderr.length + text.length > maxBuffer) {
          stderr += text.slice(0, Math.max(0, maxBuffer - stderr.length))
          stderrTruncated = true
        } else stderr += text
      }
    }

    child.stdout?.on('data', (c: Buffer) => append('out', c))
    child.stderr?.on('data', (c: Buffer) => append('err', c))

    /** 收尾:只做一次 */
    const finalize = (exitCode: number | null) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      opts.signal?.removeEventListener('abort', onAbort)
      // 注销归因上下文 —— 不注销会让 tokenIndex 无限增长
      if (attributionOpId) attribution.endOp(attributionOpId)
      if (stdoutTruncated) stdout += '\n[输出超出上限,已截断]'
      if (stderrTruncated) stderr += '\n[输出超出上限,已截断]'
      const payload: ProcessSandboxResult = {
        ok: !killReason && exitCode === 0,
        stdout,
        stderr,
        exitCode,
        killed: !!killReason,
        ...(killReason ? { killReason } : {}),
        ...(limitDetail ? { limitReason: limitDetail } : {}),
        durationMs: Date.now() - startedAt,
        isolation,
      }
      if (limitDetail) {
        payload.stderr += `\n[资源超限，已终止] ${limitDetail}`
      }
      resolve(payload)
    }

    const killTree = async (reason: 'timeout' | 'aborted' | 'resource', limitReason?: string) => {
      if (settled) return
      killReason = reason
      if (limitReason) limitDetail = limitReason
      try {
        await killProcessTree(child.pid!, isolation)
      } catch (e) {
        log.warn(`[ProcessSandbox] 杀进程树失败 pid=${child.pid}: ${String(e)}`)
      }
      // 杀完给一个短窗口让 close 事件到达;再兜底 finalize
      setTimeout(() => finalize(null), 1500).unref?.()
    }

    const timer = setTimeout(() => { void killTree('timeout') }, timeoutMs)
    timer.unref?.()

    const onAbort = () => { void killTree('aborted') }
    if (opts.signal) {
      if (opts.signal.aborted) { void killTree('aborted') }
      else opts.signal.addEventListener('abort', onAbort, { once: true })
    }

    /**
     * 【M4.9 第三层·资源限额采样】
     *
     * 每 sampleIntervalMs 采一次进程树的内存与进程数。
     * 超限 → 杀整棵树，并把具体原因带回给调用方。
     *
     * Windows 已有 Job Object 硬上限；轮询仍保留，用于在接近/达到上限时
     * 给出可读原因并主动终止，而不是只让目标进程收到分配失败错误。
     * POSIX 侧继续作为进程组与 ulimit 之上的可观测护栏。
     *
     * 采样失败一律放行 —— 限额是护栏，不是安全边界。
     */
    let limitTimer: NodeJS.Timeout | undefined
    if (opts.enforceLimits !== false && child.pid) {
      const interval = limiter.getLimits().sampleIntervalMs
      limitTimer = setInterval(() => {
        if (settled) return
        void limiter
          .checkTree(child.pid!)
          .then((reason) => {
            if (reason && !settled) {
              log.warn(`[ProcessSandbox] 资源超限，杀进程树 pid=${child.pid}: ${reason}`)
              void killTree('resource', reason)
            }
          })
          .catch(() => {
            /* 检查失败放行 */
          })
      }, interval)
      limitTimer.unref?.()
    }

    child.on('error', (err) => {
      stderr += `\n[spawn 失败] ${err.message}`
      finalize(null)
    })
    child.on('close', (code, signal) => {
      if (limitTimer) clearInterval(limitTimer)
      // 被信号杀死时 exitCode 为 null
      finalize(code === null && signal ? null : code)
    })
  })
}
