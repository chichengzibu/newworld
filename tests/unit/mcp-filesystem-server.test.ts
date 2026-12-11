// @vitest-environment node
/**
 * filesystem-server.mjs shim 真实进程回归（inc-100）
 * ═══════════════════════════════════════════════════════════════
 * 这个文件守的是什么：MCP 文件系统 shim 是 agent 文件工具链真实触达的独立进程
 * （McpManager 随包拉起），resolveInSandbox 是它唯一的路径边界：
 *   · NTFS 交换数据流（:stream / ::$DATA / \\?\ 前缀）失败关闭（win32，与 WorkspacePolicy 同规则）；
 *   · 白名单根内常规读写往返不误伤（零误伤）；
 *   · `..` 逃逸仍被拒绝（既有行为回归守卫）。
 * 真实 node 进程拉起，newline-delimited JSON-RPC 通信，全程无 mock。
 */
import { describe, it, expect, afterAll } from 'vitest'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { spawn } from 'node:child_process'
import { TEST_USER_DATA } from './test-host'

const SHIM = path.join(process.cwd(), 'electron', 'mcp', 'bin', 'filesystem-server.mjs')
// TEST_USER_DATA 的 pid 目录由 setup beforeEach 或 TestHost.getPath() 创建;本行是模块顶层(import 期),
// 若本文件恰好是所在 worker 首个触碰该目录的文件,worker 调度不定会让 mkdtemp ENOENT
// (inc-142 全量复跑实测遇到)——先显式建父目录,消除 worker 顺序依赖
fs.mkdirSync(TEST_USER_DATA, { recursive: true })
const ROOT = fs.mkdtempSync(path.join(TEST_USER_DATA, 'fs-shim-'))

afterAll(() => {
  try { fs.rmSync(ROOT, { recursive: true, force: true }) } catch { /* ignore */ }
})

interface ShimResult { isError: boolean; text: string }

function callTool(name: string, args: Record<string, unknown>): Promise<ShimResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [SHIM, JSON.stringify([ROOT])])
    let out = ''
    let err = ''
    let settled = false
    const finish = (fn: () => void) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      try { child.kill() } catch { /* 已退出 */ }
      fn()
    }
    const timer = setTimeout(() => {
      finish(() => reject(new Error('shim timeout: ' + err.slice(0, 200))))
    }, 20000)
    child.stdout.on('data', (d: Buffer) => {
      out += d.toString()
      const line = out.split('\n').map((s) => s.trim()).filter(Boolean)[0]
      if (!line) return
      finish(() => {
        try {
          const msg = JSON.parse(line)
          const result = msg.result ?? {}
          const content = Array.isArray(result.content) ? result.content : []
          resolve({ isError: result.isError === true, text: String((content[0] as { text?: string } | undefined)?.text ?? '') })
        } catch (e) {
          reject(e as Error)
        }
      })
    })
    child.stderr.on('data', (d: Buffer) => { err += d.toString() })
    child.on('error', (e: Error) => { finish(() => reject(e)) })
    child.on('close', () => {
      finish(() => reject(new Error('shim exited without response: ' + err.slice(0, 200))))
    })
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) + '\n')
  })
}

describe('filesystem-server shim · 路径边界（真实进程）', () => {
  const isWin = process.platform === 'win32'

  it('白名单根内常规读写往返（零误伤）', async () => {
    const w = await callTool('write_file', { path: 'ok.txt', content: 'hello-世界' })
    expect(w.isError).toBe(false)
    expect(w.text).toContain('success')
    const r = await callTool('read_file', { path: path.join(ROOT, 'ok.txt') })
    expect(r.isError).toBe(false)
    expect(r.text).toContain('hello-世界')
  })

  it('`..` 逃逸仍被拒绝（既有行为回归守卫）', async () => {
    const r = await callTool('read_file', { path: '../escape.txt' })
    expect(r.isError).toBe(true)
    expect(r.text).toContain('outside sandbox')
  })

  it.skipIf(!isWin)('read_file 带 ADS 路径失败关闭，真实隐藏流内容不外泄（inc-100）', async () => {
    const f = path.join(ROOT, 'probe.txt')
    let hasAds = false
    try {
      fs.writeFileSync(f, 'main')
      fs.writeFileSync(f + ':adsdata', 'SECRET-ADS-MARKER')
      hasAds = true
    } catch { /* 非 NTFS 或策略禁止 ADS：词法失败关闭仍须验证 */ }
    try {
      const r = await callTool('read_file', { path: f + ':adsdata' })
      expect(r.isError).toBe(true)
      expect(r.text).toContain('alternate data stream')
      expect(r.text).not.toContain('SECRET-ADS-MARKER')
    } finally {
      if (hasAds) { try { fs.unlinkSync(f) } catch { /* ignore */ } }
    }
  })

  it.skipIf(!isWin)('write_file 写 ADS 路径失败关闭，不创建隐藏流（inc-100）', async () => {
    const target = path.join(ROOT, 'victim.txt')
    const r = await callTool('write_file', { path: target + ':payload', content: 'SECRET' })
    expect(r.isError).toBe(true)
    expect(r.text).toContain('alternate data stream')
    expect(fs.existsSync(target)).toBe(false)
    try {
      fs.readFileSync(target + ':payload')
      throw new Error('ADS must not exist')
    } catch (e) {
      expect((e as NodeJS.ErrnoException).code).toBe('ENOENT')
    }
  })

  it.skipIf(!isWin)('\\\\?\\ 扩展长度前缀 + ADS 同样拒绝（inc-100）', async () => {
    const r = await callTool('read_file', { path: '\\\\?\\' + path.join(ROOT, 'x.txt::$DATA') })
    expect(r.isError).toBe(true)
    expect(r.text).toContain('alternate data stream')
  })
})
