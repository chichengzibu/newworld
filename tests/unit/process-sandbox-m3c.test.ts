/**
 * New World — ProcessSandbox 测试（M3-C）
 * ═══════════════════════════════════════════════════════════════
 * 【这一批锁的是什么】
 * 此前命令走 execFile,超时/中止时 Node 只杀**直接子进程**。
 * 实测(Windows):父进程被杀后,它起的长跑孙进程**仍然活着** ——
 * 孤儿进程堆积,用户的机器被慢慢拖垮。
 *
 * 本批锁死:
 *   ① 超时 → **整棵树**被杀(不是只杀父)
 *   ② 中止(AbortSignal)→ 整棵树被杀
 *   ③ 正常退出 → 退出码/stdout/stderr 正确
 *   ④ 输出超限 → 截断并标注(不丢全部输出,也不报错)
 *   ⑤ 命令不存在 → 报失败而不是抛异常
 *
 * 【为什么 ① ② 是核心】
 * 它们是「用户点了停止,进程还在跑」这类问题的唯一解。
 * 而 execFile 的语义做不到 —— 这正是换掉它的理由。
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runInSandbox, killProcessTree, defaultIsolation } from '../../electron/sandbox/ProcessSandbox'

/** 该平台的隔离方式 */
const ISOLATION = defaultIsolation()

/** 进程是否还活着 */
async function isAlive(pid: number): Promise<boolean> {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/** 等一会儿让 OS 回收 */
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

/** 从 stdout 里挑出第一个纯数字行(孙进程 pid) */
function firstPidLine(stdout: string): string | undefined {
  return stdout
    .split(/\r?\n/)
    .map(s => s.trim())
    .find(s => /^[0-9]+$/.test(s))
}

describe('M3-C ProcessSandbox', () => {
  it('正常退出 → 退出码 0 + stdout 正确', async () => {
    const r = await runInSandbox(
      process.execPath,
      ['-e', 'process.stdout.write("hello-sandbox")'],
      { timeoutMs: 15000 },
    )
    expect(r.ok).toBe(true)
    expect(r.exitCode).toBe(0)
    expect(r.stdout).toContain('hello-sandbox')
    expect(r.killed).toBe(false)
  })

  it('非零退出 → ok=false 且退出码正确', async () => {
    const r = await runInSandbox(
      process.execPath,
      ['-e', 'process.exit(3)'],
      { timeoutMs: 15000 },
    )
    expect(r.ok).toBe(false)
    expect(r.exitCode).toBe(3)
  })

  it('stderr 被捕获', async () => {
    const r = await runInSandbox(
      process.execPath,
      ['-e', 'process.stderr.write("err-text")'],
      { timeoutMs: 15000 },
    )
    expect(r.stderr).toContain('err-text')
  })

  it('超时 → 进程被杀,killed=true 且标出原因', async () => {
    const r = await runInSandbox(
      process.execPath,
      ['-e', 'setTimeout(()=>{},60000)'],
      {
        timeoutMs: 1200,
        // Keep timeout and resource-kill assertions independent. Running a
        // full suite can create memory/sample pressure that legitimately
        // trips the resource guard first; that path is covered separately.
        enforceLimits: false,
      },
    )
    expect(r.killed).toBe(true)
    expect(r.killReason).toBe('timeout')
    expect(r.ok).toBe(false)
  })

  it('中止(AbortSignal)→ 进程被杀,killReason=aborted', async () => {
    const ac = new AbortController()
    setTimeout(() => ac.abort(), 500)
    const r = await runInSandbox(
      process.execPath,
      ['-e', 'setTimeout(()=>{},60000)'],
      { timeoutMs: 30000, signal: ac.signal, enforceLimits: false },
    )
    expect(r.killed).toBe(true)
    expect(r.killReason).toBe('aborted')
  })

  /**
   * 【核心回归钉】超时后**孙进程不能活下来**。
   *
   * 这是本批存在的全部理由:execFile 做不到这件事(实测孙进程会残留)。
   *
   * 【测法】被沙箱跑的命令自己起一个长跑孙进程,并把孙进程 pid 打到 stdout;
   * 超时后检查那个 pid 是否还活着。
   * (不能另起一个进程树来测 —— 那样验的不是被沙箱命令的树。)
   */
  it('超时 → 整棵树被杀(孙进程不残留) —— execFile 做不到这件事', async () => {
    const parentScript = [
      "const { spawn } = require('node:child_process')",
      "const p = spawn(process.execPath, ['-e', 'setTimeout(()=>{},60000)'], { stdio: 'ignore' })",
      "process.stdout.write(String(p.pid) + '\\n')",
      "setTimeout(()=>{},60000)",
    ].join('; ')
    const r = await runInSandbox(
      process.execPath,
      ['-e', parentScript],
      { timeoutMs: 2500, enforceLimits: false },
    )
    expect(r.killed).toBe(true)

    // stdout 里应有孙进程 pid
    const pidLine = firstPidLine(r.stdout)
    expect(pidLine, `stdout 应含孙进程 pid,实际: ${JSON.stringify(r.stdout)}`).toBeTruthy()
    const grandchildPid = Number(pidLine)
    expect(grandchildPid).toBeGreaterThan(0)

    // 父进程死了之后,孙进程也必须死
    await sleep(1500)
    const stillAlive = await isAlive(grandchildPid)
    if (stillAlive) { try { await killProcessTree(grandchildPid, ISOLATION) } catch { /* ignore */ } }
    expect(stillAlive).toBe(false)
  }, 60000)

  it('资源超限 → 真实子进程树被杀并返回 resource 原因', async () => {
    const { ProcessLimiter } = await import('../../electron/sandbox/ProcessLimiter')
    const limiter = ProcessLimiter.getInstance()
    limiter.__resetForTest()
    limiter.setLimits({ maxChildProcesses: 2, sampleIntervalMs: 500 })

    const parentScript = [
      "const { spawn } = require('node:child_process')",
      "const a = spawn(process.execPath, ['-e', 'setTimeout(()=>{},60000)'], { stdio: 'ignore' })",
      "const b = spawn(process.execPath, ['-e', 'setTimeout(()=>{},60000)'], { stdio: 'ignore' })",
      "process.stdout.write(String(a.pid) + ',' + String(b.pid) + '\\n')",
      "setTimeout(()=>{},60000)",
    ].join('; ')
    try {
      const r = await runInSandbox(
        process.execPath,
        ['-e', parentScript],
        {
          timeoutMs: 15000,
          enforceLimits: true,
          // This case verifies the application-level polling reason. The
          // Windows Job Object hard cap is covered separately.
          isolation: 'tree-kill',
        },
      )
      expect(r.killed).toBe(true)
      expect(r.killReason).toBe('resource')
      expect(r.limitReason).toMatch(/进程树子进程数超限/)

      if (process.platform === 'win32') {
        for (const raw of r.stdout.split(/[,\r\n]+/)) {
          const pid = Number(raw)
          if (!Number.isSafeInteger(pid) || pid <= 0) continue
          await sleep(800)
          if (await isAlive(pid)) {
            try { await killProcessTree(pid, ISOLATION) } catch { /* ignore */ }
          }
          expect(await isAlive(pid)).toBe(false)
        }
      }
    } finally {
      limiter.__resetForTest()
    }
  }, 30000)

  it('输出超限 → 截断并标注(不抛异常,也不丢全部)', async () => {
    const r = await runInSandbox(
      process.execPath,
      ['-e', 'process.stdout.write("x".repeat(50000))'],
      {
        timeoutMs: 10000,
        maxBuffer: 1024,
        // Output budgeting is independent of the Windows job wrapper, which
        // has dedicated lifecycle and resource tests in this suite.
        isolation: 'none',
      },
    )
    expect(r.stdout.length).toBeLessThan(50000)
    expect(r.stdout).toContain('已截断')
  }, 30_000)

  it('命令不存在 → 报失败而不是抛异常', async () => {
    const r = await runInSandbox(
      'definitely-not-a-real-command-xyz-9911',
      [],
      { timeoutMs: 8000 },
    )
    expect(r.ok).toBe(false)
    // 错误文案随 spawn 形态不同: win32 直接 spawn 报 ENOENT(含 'spawn'); POSIX 经
    // ulimit 包装层由 sh 报 'not found'。两者都是诚实失败上报, 按平台分别钉住。
    expect(r.stderr).toContain(process.platform === 'win32' ? 'spawn' : 'not found')
  })

  it('Windows Job Object 缺失时拒绝执行，不静默降级', async () => {
    if (process.platform !== 'win32') return
    const r = await runInSandbox(
      process.execPath,
      ['-e', 'process.stdout.write("must-not-run")'],
      {
        timeoutMs: 8000,
        windowsJobRunnerPath: path.join(os.tmpdir(), 'definitely-missing-job-runner.exe'),
      },
    )
    expect(r.ok).toBe(false)
    expect(r.stdout).toBe('')
    expect(r.stderr).toContain('隔离不可用，已拒绝执行')
    expect(r.isolation).toBe('none')
  })

  it('Windows AppContainer blocks reads outside the workspace', async () => {
    if (process.platform !== 'win32') return
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-process-appcontainer-'))
    const workspace = path.join(root, 'workspace')
    const outside = path.join(root, 'outside')
    fs.mkdirSync(workspace, { recursive: true })
    fs.mkdirSync(outside, { recursive: true })
    const insideFile = path.join(workspace, 'inside.txt')
    const outsideFile = path.join(outside, 'secret.txt')
    fs.writeFileSync(insideFile, 'inside-ok')
    fs.writeFileSync(outsideFile, 'outside-secret')
    const script = [
      "const fs=require('fs')",
      "const out={}",
      "try{out.inside=fs.readFileSync(process.argv[1],'utf8')}catch(e){out.inside='ERR:'+e.code}",
      "try{out.outside=fs.readFileSync(process.argv[2],'utf8')}catch(e){out.outside='ERR:'+e.code}",
      "process.stdout.write(JSON.stringify(out))",
    ].join(';')
    try {
      const r = await runInSandbox(
        process.execPath,
        ['-e', script, insideFile, outsideFile],
        {
          cwd: workspace,
          timeoutMs: 15000,
          isolation: 'windows-appcontainer',
        },
      )
      expect(r.ok, r.stderr).toBe(true)
      expect(r.isolation).toBe('windows-appcontainer')
      expect(JSON.parse(r.stdout)).toEqual({
        inside: 'inside-ok',
        outside: 'ERR:EPERM',
      })
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  }, 30000)

  it('cwd 生效', async () => {
    const r = await runInSandbox(
      process.execPath,
      ['-e', 'process.stdout.write(process.cwd())'],
      { cwd: process.cwd(), timeoutMs: 15000 },
    )
    expect(r.stdout).toContain(process.cwd())
  })

  it('isolation=none 时直接子进程仍会被杀(显式退出的逃生口)', async () => {
    const r = await runInSandbox(
      process.execPath,
      ['-e', 'setTimeout(()=>{},60000)'],
      { timeoutMs: 1000, isolation: 'none' },
    )
    expect(r.killed).toBe(true)
  })

  /**
   * 【接线验证】中止信号必须一路传到命令执行 ——
   * 用户点「停止」时,正在跑的命令(及其孙进程)必须真的停下来。
   *
   * 链路：brain.run 的 AbortController → toolCtx.signal → BashTool → execCommand → sandbox
   */
  it('接线：BashTool 收到中止信号 → 命令被中止', async () => {
    const { BashTool } = await import('../../electron/agent/tools/BashTool')
    const ac = new AbortController()
    setTimeout(() => ac.abort(), 600)
    const t0 = Date.now()
    const r = await new BashTool().execute(
      { command: process.execPath, args: ['-e', 'setTimeout(()=>{},60000)'] },
      { contextKind: 'ui', signal: ac.signal } as any,
    )
    const elapsed = Date.now() - t0
    expect(r.ok).toBe(false)
    // 应当在中止后很快返回(而不是等 60s 命令跑完)
    expect(elapsed).toBeLessThan(15000)
  }, 30000)

  it('平台默认隔离方式正确', () => {
    if (process.platform === 'win32') expect(ISOLATION).toBe('windows-job-object')
    else expect(ISOLATION).toBe('process-group')
  })
})
