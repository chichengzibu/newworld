/**
 * New World — ProcessLimiter（进程资源限额）
 * ═══════════════════════════════════════════════════════════════
 * 【要解决的问题】
 * `resourceLimits.ts` 里写好了「2 核 / 4GB / 10GB 磁盘 / 30 分钟 / 并发 3」
 * 的配置与 `acquire/release` 计数器，但 `acquire()` **全仓库零调用** ——
 * 也就是说模型执行 `yes > /dev/null` 或 `:(){ :|:& };:` 时，
 * 没有任何东西会拦住它把用户机器拖死。
 *
 * 【与 AppContainer / Job Object 的分工】
 * Windows 命令与 MCP stdio 已通过独立 helper 进入 AppContainer 和 Job
 * Object：AppContainer 负责工作区文件 ACL 与默认断网，Job Object 负责
 * 关闭句柄时终止整树，并施加聚合内存/活动进程硬上限。本模块继续做应用层
 * 并发闸和周期采样，用于给出可读的超限原因、覆盖不带 Job 的平台，以及
 * 在进程接近硬上限前主动终止并记录审计结果。
 *
 * 【本模块的做法：三层务实约束】
 *   ① **并发闸**：同时执行的命令数上限（默认 3）—— 挡住 fork 风暴式并发
 *   ② **资源轮询**：定期采样进程树的内存占用与子进程数，超限即杀整棵树
 *   ③ **时长上限**：所有命令都有硬超时（由 ProcessSandbox 已有的机制执行）
 *
 * 采样失败时静默放行，但 Windows 的 Job Object 仍在内核中生效。采样
 * 不是文件系统或网络边界；这两类边界在 Windows 由 AppContainer 负责，
 * 应用层路径策略、审批和审计继续做纵深防御。
 *
 * 【红线】
 *   · 采样失败绝不影响命令执行（只 warn）
 *   · 超限杀树后必须让调用方拿到明确原因
 *   · 单例；实例内可变态不导出
 */

import { LogManager } from '../core/LogManager'
import { spawn } from 'node:child_process'

/** 默认额度（与 resourceLimits.ts 的默认值对齐，但独立可调） */
export const DEFAULT_LIMITS = {
  /** 并发执行的命令数上限 */
  maxConcurrent: 3,
  /** 单个进程树的内存上限（MB） */
  maxMemoryMB: 4096,
  /** 进程树内的子进程数上限（防 fork 炸弹） */
  maxChildProcesses: 64,
  /** 采样间隔（ms） */
  sampleIntervalMs: 1000,
} as const

export interface LimitVerdict {
  ok: boolean
  reason?: string
}

interface RunningEntry {
  pid: number
  startedAt: number
}

export interface WindowsProcessRecord {
  pid: number
  parentPid: number
  workingSetBytes: number
}

/**
 * Parse the line-oriented output produced by sampleWindows().
 * Kept pure so the process-tree logic can be tested without spawning PowerShell.
 */
export function parseWindowsProcessSnapshot(
  output: string,
): Map<number, WindowsProcessRecord> | null {
  const records = new Map<number, WindowsProcessRecord>()
  for (const line of output.split(/\r?\n/)) {
    const match = /^(\d+),(\d+),(\d+)$/.exec(line.trim())
    if (!match) continue
    const pid = Number(match[1])
    const parentPid = Number(match[2])
    const workingSetBytes = Number(match[3])
    if (!Number.isSafeInteger(pid) || pid <= 0) continue
    if (!Number.isSafeInteger(parentPid) || parentPid < 0) continue
    if (!Number.isSafeInteger(workingSetBytes) || workingSetBytes < 0) continue
    records.set(pid, { pid, parentPid, workingSetBytes })
  }
  return records.size > 0 ? records : null
}

/**
 * 资源限额器。
 *
 * 用法：
 *   const lease = ProcessLimiter.getInstance().acquire()
 *   if (!lease.ok) return denied
 *   try { ...执行... } finally { lease.release() }
 */
export class ProcessLimiter {
  private static instance: ProcessLimiter
  private log = LogManager.getInstance()
  private running = new Map<number, RunningEntry>()
  private limits = { ...DEFAULT_LIMITS }
  /** 单调递增的临时 id 计数器（pid 未定前占位） */
  private slots = 0

  private constructor() {}

  public static getInstance(): ProcessLimiter {
    if (!ProcessLimiter.instance) ProcessLimiter.instance = new ProcessLimiter()
    return ProcessLimiter.instance
  }

  /** 测试/设置页调额度 */
  setLimits(patch: Partial<typeof DEFAULT_LIMITS>): void {
    this.limits = { ...this.limits, ...patch }
    this.log.info('[ProcessLimiter] 额度已更新', this.limits)
  }

  getLimits(): typeof DEFAULT_LIMITS {
    return { ...this.limits }
  }

  /** 测试用：清空所有占用的配额（生产零调用） */
  __resetForTest(): void {
    this.running.clear()
    this.limits = { ...DEFAULT_LIMITS }
  }

  /** 当前在跑的条数 */
  activeCount(): number {
    return this.running.size
  }

  /**
   * 申请一个执行配额。
   *
   * 返回 lease 对象，必须在结束时 `release()` —— 用 try/finally 包住。
   * 超并发上限时返回 `{ ok: false, reason }`，调用方应把命令判为拒绝
   * （而不是排队 —— 排队会让用户以为卡住了）。
   */
  acquire(): { ok: true; release: () => void } | { ok: false; reason: string } {
    if (this.running.size >= this.limits.maxConcurrent) {
      return {
        ok: false,
        reason: `并发执行已达上限 ${this.limits.maxConcurrent}，请等待其他命令结束`,
      }
    }
    const slot = ++this.slots
    this.running.set(-slot, { pid: -slot, startedAt: Date.now() })
    let released = false
    return {
      ok: true,
      release: () => {
        if (released) return
        released = true
        this.running.delete(-slot)
      },
    }
  }

  /**
   * 把真实 pid 绑定到配额上（spawn 之后调用），供采样时定位进程树。
   */
  attachPid(slotPid: number, realPid: number): void {
    const entry = this.running.get(slotPid)
    if (entry) {
      this.running.delete(slotPid)
      entry.pid = realPid
      this.running.set(realPid, entry)
    }
  }

  /**
   * 采样一次：检查某进程树是否超限。
   *
   * @returns 超限时返回原因；未超限或采样失败返回 null
   */
  async checkTree(pid: number): Promise<string | null> {
    if (pid <= 0) return null
    try {
      const stats = await this.sampleProcessTree(pid)
      if (!stats) return null // 采样失败 → 放行

      if (stats.memoryMB > this.limits.maxMemoryMB) {
        return `进程树内存超限：${Math.round(stats.memoryMB)}MB > ${this.limits.maxMemoryMB}MB`
      }
      if (stats.count > this.limits.maxChildProcesses) {
        return `进程树子进程数超限：${stats.count} > ${this.limits.maxChildProcesses}`
      }
      return null
    } catch (e) {
      this.log.warn('[ProcessLimiter] 采样失败（放行）', e)
      return null
    }
  }

  /**
   * 采样进程树的内存与进程数。
   *
   * Windows: PowerShell Get-CimInstance 读取 Win32_Process 的
   * ProcessId/ParentProcessId/WorkingSetSize，再自行 BFS 求和。
   * 实测本机全量采样约 150ms，能正确覆盖子进程和孙进程。
   *
   * POSIX: `ps -o pid=,ppid=,rss=` 全量读，自己建树再求和（精度高）。
   */
  private async sampleProcessTree(rootPid: number): Promise<{ memoryMB: number; count: number } | null> {
    if (process.platform === 'win32') {
      return await this.sampleWindows(rootPid)
    }
    return await this.samplePosix(rootPid)
  }

  private async samplePosix(rootPid: number): Promise<{ memoryMB: number; count: number } | null> {
    const out = await this.runCapture('ps', ['-eo', 'pid=,ppid=,rss='], 4000)
    if (!out) return null
    const children = new Map<number, number[]>()
    const rss = new Map<number, number>()
    for (const line of out.split('\n')) {
      const m = line.trim().match(/^(\d+)\s+(\d+)\s+(\d+)$/)
      if (!m) continue
      const pid = Number(m[1])
      const ppid = Number(m[2])
      const kb = Number(m[3])
      rss.set(pid, kb)
      const arr = children.get(ppid) ?? []
      arr.push(pid)
      children.set(ppid, arr)
    }
    // BFS 遍历子树
    let count = 0
    let totalKb = 0
    const stack = [rootPid]
    const seen = new Set<number>()
    while (stack.length > 0) {
      const p = stack.pop()!
      if (seen.has(p)) continue
      seen.add(p)
      count += 1
      totalKb += rss.get(p) ?? 0
      for (const c of children.get(p) ?? []) stack.push(c)
    }
    if (count === 0) return null
    return { memoryMB: totalKb / 1024, count }
  }

  private async sampleWindows(rootPid: number): Promise<{ memoryMB: number; count: number } | null> {
    const script = [
      "$ErrorActionPreference = 'Stop'",
      'Get-CimInstance Win32_Process | ForEach-Object {',
      '  "{0},{1},{2}" -f $_.ProcessId,$_.ParentProcessId,[int64]$_.WorkingSetSize',
      '}',
    ].join('\n')
    const out = await this.runCapture(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', script],
      8000,
    )
    if (!out) return null
    const processes = parseWindowsProcessSnapshot(out)
    if (!processes || !processes.has(rootPid)) return null

    const children = new Map<number, number[]>()
    for (const record of processes.values()) {
      const siblings = children.get(record.parentPid) ?? []
      siblings.push(record.pid)
      children.set(record.parentPid, siblings)
    }

    let count = 0
    let totalBytes = 0
    const stack = [rootPid]
    const seen = new Set<number>()
    while (stack.length > 0) {
      const pid = stack.pop()!
      if (seen.has(pid)) continue
      seen.add(pid)
      const record = processes.get(pid)
      if (!record) continue
      count += 1
      totalBytes += record.workingSetBytes
      for (const child of children.get(pid) ?? []) stack.push(child)
    }
    if (count === 0) return null
    return { memoryMB: totalBytes / 1024 / 1024, count }
  }

  /** 跑一个短命采样命令并拿 stdout（失败返回 null，绝不抛） */
  private runCapture(cmd: string, args: string[], timeoutMs: number): Promise<string | null> {
    return new Promise((resolve) => {
      let done = false
      let buf = ''
      let child: ReturnType<typeof spawn>
      const finish = (v: string | null) => {
        if (done) return
        done = true
        try {
          child?.kill()
        } catch {
          /* ignore */
        }
        resolve(v)
      }
      try {
        child = spawn(cmd, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] })
      } catch {
        return resolve(null)
      }
      const timer = setTimeout(() => finish(null), timeoutMs)
      child.stdout?.on('data', (c: Buffer) => {
        buf += c.toString('utf8')
        if (buf.length > 2_000_000) finish(null) // 防采样本身吃满内存
      })
      child.on('error', () => {
        clearTimeout(timer)
        finish(null)
      })
      child.on('close', () => {
        clearTimeout(timer)
        finish(buf || null)
      })
    })
  }
}
