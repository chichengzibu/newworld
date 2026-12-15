/**
 * 插件沙箱运行时集成测试 —— 全部用真实 Node 子进程跑全链路,不 mock 协议。
 * 盯的是诚实边界:激活握手、注册收集、invoke 转发、超时/取消/崩溃/超尺寸
 * 都失败关闭;Job Object 包装可注入,Windows 有 runner 时另跑真实限额路径。
 */
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  PluginSandboxRuntime,
  resolvePluginSandboxBootstrap,
  type SandboxedPluginHandle,
  type SandboxLogger,
} from '../../electron/plugin/sandbox/PluginSandboxRuntime'
import { resolveWindowsJobRunnerPath } from '../../electron/sandbox/WindowsJobObject'
import { waitForEvent } from '../helpers/eventual'

const BOOTSTRAP = path.resolve(process.cwd(), 'electron', 'plugin', 'sandbox', 'plugin-sandbox-bootstrap.cjs')

const tmpRoots: string[] = []
const liveHandles: SandboxedPluginHandle[] = []

afterEach(async () => {
  while (liveHandles.length) {
    const handle = liveHandles.pop()
    if (handle) {
      try {
        await handle.stop()
      } catch {
        // 清理路径尽力而为
      }
    }
  }
  while (tmpRoots.length) {
    const dir = tmpRoots.pop()
    if (dir) {
      try {
        fs.rmSync(dir, { recursive: true, force: true })
      } catch {
        // 清理路径尽力而为
      }
    }
  }
})

function mkRoot(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-plugin-sandbox-'))
  tmpRoots.push(dir)
  return dir
}

interface CaptureLogger extends SandboxLogger {
  infos: string[]
  warns: string[]
  errors: string[]
}

function captureLogger(): CaptureLogger {
  const logger: CaptureLogger = { infos: [], warns: [], errors: [] }
  logger.info = (m) => logger.infos.push(m)
  logger.warn = (m) => logger.warns.push(m)
  logger.error = (m) => logger.errors.push(m)
  return logger
}

/** 全能力 fixture 插件:echo/boom/hang/logtest/progress1/big/crash + deactivate 标记 */
const FULL_ENTRY = [
  "const fs = require('node:fs')",
  "const path = require('node:path')",
  'module.exports = {',
  '  async activate(ctx) {',
  "    ctx.registerTool('echo', async (args) => ({ ok: true, result: JSON.stringify(args) }))",
  "    ctx.registerTool('boom', async () => { throw new Error('boom failed') })",
  '    ctx.registerTool(' + "'hang', () => new Promise(() => {}))",
  "    ctx.registerTool('logtest', async () => {",
  "      ctx.log.info('hello from plugin')",
  "      return { ok: true, result: 'logged' }",
  '    })',
  "    ctx.registerTool('progress1', async (args, toolCtx) => {",
  '      if (toolCtx && typeof toolCtx.onProgress === \'function\') {',
  "        toolCtx.onProgress({ progress: 1, total: 2, message: 'halfway' })",
  '      }',
  "      return { ok: true, result: 'done' }",
  '    })',
  "    ctx.registerTool('big', async (args) => ({ ok: true, result: 'x'.repeat(Number(args && args.size || 0)) }))",
  "    ctx.registerTool('crash', async () => { process.exit(7) })",
  "    ctx.log.info('activated')",
  '  },',
  '  async deactivate() {',
  "    fs.writeFileSync(path.join(process.cwd(), 'deactivated.flag'), 'called')",
  '  },',
  '}',
].join('\n')

const FULL_TOOLS = ['echo', 'boom', 'hang', 'logtest', 'progress1', 'big', 'crash']

function writePlugin(root: string, id: string, entry: string, toolNames: string[]): string {
  const dir = path.join(root, id)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(
    path.join(dir, 'plugin.json'),
    JSON.stringify({
      id,
      name: id,
      version: '1.0.0',
      description: 'fixture',
      main: 'index.cjs',
      contributes: { tools: toolNames.map((n) => ({ name: n, description: n })) },
    }),
  )
  fs.writeFileSync(path.join(dir, 'index.cjs'), entry)
  return dir
}

function startRuntime(overrides: Record<string, unknown> = {}): { runtime: PluginSandboxRuntime; logger: CaptureLogger } {
  const logger = captureLogger()
  const runtime = new PluginSandboxRuntime({
    bootstrapPath: BOOTSTRAP,
    nodeCommand: process.execPath,
    invokeTimeoutMs: 2000,
    activationTimeoutMs: 10_000,
    log: logger,
    ...overrides,
  })
  return { runtime, logger }
}

async function startFull(overrides: Record<string, unknown> = {}): Promise<{
  runtime: PluginSandboxRuntime
  logger: CaptureLogger
  handle: SandboxedPluginHandle
  dir: string
}> {
  const root = mkRoot()
  const dir = writePlugin(root, 'full', FULL_ENTRY, FULL_TOOLS)
  const { runtime, logger } = startRuntime(overrides)
  const handle = await runtime.start({ pluginId: 'full', pluginDir: dir, entryPath: path.join(dir, 'index.cjs') })
  liveHandles.push(handle)
  return { runtime, logger, handle, dir }
}

describe('PluginSandboxRuntime(真实子进程)', () => {
  it('bootstrap 解析:仓库开发路径可找到', () => {
    expect(resolvePluginSandboxBootstrap()).toBeTruthy()
    expect(fs.existsSync(BOOTSTRAP)).toBe(true)
  })

  it('激活握手收集注册工具,echo 调用返回参数', async () => {
    const { handle } = await startFull()
    expect(handle.pluginId).toBe('full')
    expect(handle.isAlive()).toBe(true)
    expect(typeof handle.pid()).toBe('number')
    expect(handle.registeredTools().map((t) => t.name)).toEqual(FULL_TOOLS)
    const raw = await handle.invoke('echo', { x: 1, s: 'hi' })
    expect(raw).toEqual({ ok: true, result: JSON.stringify({ x: 1, s: 'hi' }) })
  })

  it('插件日志跨边界转发到宿主日志', async () => {
    const { logger, handle } = await startFull()
    await handle.invoke('logtest', {})
    expect(logger.infos.some((m) => m.includes('hello from plugin'))).toBe(true)
  })

  it('progress 回调跨边界转发', async () => {
    const { handle } = await startFull()
    const events: Array<Record<string, unknown>> = []
    const raw = await handle.invoke('progress1', {}, {
      onProgress: (e) => events.push(e as Record<string, unknown>),
    })
    expect(raw).toEqual({ ok: true, result: 'done' })
    expect(events.some((e) => e.progress === 1 && e.total === 2 && e.message === 'halfway')).toBe(true)
  })

  it('handler 抛错转成 reject(不伪造成功)', async () => {
    const { handle } = await startFull()
    await expect(handle.invoke('boom', {})).rejects.toThrow(/boom failed/)
  })

  it('invoke 超时诚实失败,进程存活可继续服务', async () => {
    const { handle } = await startFull({ invokeTimeoutMs: 300 })
    await expect(handle.invoke('hang', {})).rejects.toThrow(/超时/)
    expect(handle.isAlive()).toBe(true)
    const raw = await handle.invoke('echo', { after: 'timeout' })
    expect(raw).toEqual({ ok: true, result: JSON.stringify({ after: 'timeout' }) })
  })

  it('子进程崩溃:进行中调用 reject 并通知退出', async () => {
    const { handle } = await startFull()
    const exits: Array<{ code: number | null; signal: NodeJS.Signals | null }> = []
    handle.onExit((info) => exits.push(info))
    await expect(handle.invoke('crash', {})).rejects.toThrow(/已退出/)
    await vi.waitFor(() => expect(exits.length).toBe(1), { timeout: 5000 })
    expect(exits[0].code).toBe(7)
    expect(handle.isAlive()).toBe(false)
  })

  it('activate 抛错 → start reject,不回退进程内', async () => {
    const root = mkRoot()
    const dir = writePlugin(root, 'bad', [
      'module.exports = {',
      '  async activate() {',
      "    throw new Error('activate exploded')",
      '  },',
      '}',
    ].join('\n'), [])
    const { runtime } = startRuntime()
    await expect(
      runtime.start({ pluginId: 'bad', pluginDir: dir, entryPath: path.join(dir, 'index.cjs') }),
    ).rejects.toThrow(/activate exploded/)
  })

  it('入口加载失败 → start reject(load 阶段)', async () => {
    const root = mkRoot()
    const dir = writePlugin(root, 'broken', ['module.exports = { activate( {', '[] // syntax error'].join('\n'), [])
    const { runtime } = startRuntime()
    await expect(
      runtime.start({ pluginId: 'broken', pluginDir: dir, entryPath: path.join(dir, 'index.cjs') }),
    ).rejects.toThrow(/load|语法|Unexpected|Unexpected token/i)
  })

  it('重复注册工具 → activate 失败', async () => {
    const root = mkRoot()
    const dir = writePlugin(root, 'dup', [
      'module.exports = {',
      '  async activate(ctx) {',
      "    ctx.registerTool('dup', async () => ({ ok: true }))",
      "    ctx.registerTool('dup', async () => ({ ok: true }))",
      '  },',
      '}',
    ].join('\n'), ['dup'])
    const { runtime } = startRuntime()
    await expect(
      runtime.start({ pluginId: 'dup', pluginDir: dir, entryPath: path.join(dir, 'index.cjs') }),
    ).rejects.toThrow(/重复注册/)
  })

  it('插件定义 id 与清单不一致 → start reject', async () => {
    const root = mkRoot()
    const dir = writePlugin(root, 'mismatch', [
      'module.exports = {',
      "  id: 'other-plugin',",
      '  async activate() {}',
      '}',
    ].join('\n'), [])
    const { runtime } = startRuntime()
    await expect(
      runtime.start({ pluginId: 'mismatch', pluginDir: dir, entryPath: path.join(dir, 'index.cjs') }),
    ).rejects.toThrow(/id/)
  })

  it('stop:deactivate 转发子进程并关闭进程', async () => {
    const { handle, dir } = await startFull()
    await handle.stop()
    expect(fs.existsSync(path.join(dir, 'deactivated.flag'))).toBe(true)
    expect(handle.isAlive()).toBe(false)
  })

  it('Job Object 包装器注入:按包装结果启动并记录限额', async () => {
    const calls: Array<{ command: string; args: string[]; limits: Record<string, unknown> }> = []
    const { handle } = await startFull({
      jobLimits: { maxMemoryMB: 512, maxProcesses: 8 },
      jobWrapper: (command, args, limits) => {
        calls.push({ command, args, limits: limits as Record<string, unknown> })
        return { command, args, applied: true }
      },
    })
    expect(calls.length).toBe(1)
    expect(calls[0].command).toBe(process.execPath)
    expect(calls[0].args).toContain(BOOTSTRAP)
    expect(calls[0].args).toContain('full')
    expect(calls[0].limits).toEqual({ maxMemoryMB: 512, maxProcesses: 8 })
    expect(handle.isAlive()).toBe(true)
  })

  it('Job Object 不可用:如实降级记日志,进程隔离仍生效', async () => {
    const { logger, handle } = await startFull({
      // 与真实 wrapWithWindowsJobObject 同语义:不可用时原样返回命令
      jobWrapper: (command, args) => ({ command, args, applied: false, fallbackReason: 'runner missing (test)' }),
    })
    expect(logger.warns.some((m) => m.includes('未套用') && m.includes('runner missing (test)'))).toBe(true)
    expect(handle.isAlive()).toBe(true)
    const raw = await handle.invoke('echo', { degraded: true })
    expect(raw).toEqual({ ok: true, result: JSON.stringify({ degraded: true }) })
  })

  it('结果超子进程尺寸上限:诚实失败,进程存活', async () => {
    const { handle } = await startFull({ nodeEnv: { NW_PLUGIN_SANDBOX_MAX_BYTES: '65536' } })
    await expect(handle.invoke('big', { size: 200_000 })).rejects.toThrow(/size limit/)
    expect(handle.isAlive()).toBe(true)
    const raw = await handle.invoke('echo', { alive: true })
    expect(raw).toEqual({ ok: true, result: JSON.stringify({ alive: true }) })
  })

  it('宿主侧超大输出:协议违规杀进程(fail-closed)', async () => {
    const { handle } = await startFull({ maxMessageBytes: 65_536 })
    // 子进程默认 4 MiB 上限,会真的发出 1 MiB 结果行;宿主按协议违规处理
    await expect(handle.invoke('big', { size: 1_000_000 })).rejects.toThrow()
    expect(handle.isAlive()).toBe(false)
  })

  it('并发上限:超限调用立即诚实拒绝', async () => {
    const { handle } = await startFull({ invokeTimeoutMs: 30_000 })
    const inflight: Promise<unknown>[] = []
    for (let i = 0; i < 16; i += 1) {
      inflight.push(handle.invoke('hang', {}).catch(() => undefined))
    }
    await expect(handle.invoke('hang', {})).rejects.toThrow(/并发调用超过上限/)
    // 16 个挂起调用由 afterEach 的 stop 收尾(failPending 拒绝,catch 兜住)
  })

  it('已中止 signal:立即 reject 并尽力取消', async () => {
    const { handle } = await startFull()
    const controller = new AbortController()
    controller.abort()
    await expect(handle.invoke('echo', {}, { signal: controller.signal })).rejects.toThrow(/已被中止/)
    expect(handle.isAlive()).toBe(true)
  })

  it('bootstrap 缺失 → 拒绝启动(不回退进程内)', async () => {
    const root = mkRoot()
    const dir = writePlugin(root, 'orphan', FULL_ENTRY, FULL_TOOLS)
    const { runtime } = startRuntime({ bootstrapPath: path.join(root, 'no-such-bootstrap.cjs') })
    await expect(
      runtime.start({ pluginId: 'orphan', pluginDir: dir, entryPath: path.join(dir, 'index.cjs') }),
    ).rejects.toThrow(/bootstrap 缺失/)
  })

  it('stderr 在预算内转发为 warn 日志', async () => {
    const root = mkRoot()
    const dir = writePlugin(root, 'noisy', [
      'module.exports = {',
      '  async activate(ctx) {',
      "    ctx.registerTool('noisy', async () => {",
      "      process.stderr.write('plugin stderr line\\n')",
      "      return { ok: true, result: 'done' }",
      '    })',
      '  },',
      '}',
    ].join('\n'), ['noisy'])
    const { runtime, logger } = startRuntime()
    const handle = await runtime.start({ pluginId: 'noisy', pluginDir: dir, entryPath: path.join(dir, 'index.cjs') })
    liveHandles.push(handle)
    await handle.invoke('noisy', {})
    // 工具结果走 stdout 协议, stderr 是独立管道, 两者到达顺序无保证 ——
    // invoke 返回后立即断言在 Linux 上踩竞态(stderr 事件晚一拍)。轮询等待
    // warn 到达, 与 inc-401 确定性等待原语同款模式。
    await waitForEvent(
      () => logger.warns.some((m) => m.includes('plugin stderr line')),
      '插件 stderr 未能在预算内转发为 warn 日志',
    )
  })

  it.skipIf(process.platform !== 'win32' || !resolveWindowsJobRunnerPath().available)(
    'Windows 真实 Job Object 限额路径:激活、调用、停止全链路',
    async () => {
      const { runtime, logger } = startRuntime({ jobLimits: { maxMemoryMB: 1024, maxProcesses: 16 } })
      const root = mkRoot()
      const dir = writePlugin(root, 'jobbed', FULL_ENTRY, FULL_TOOLS)
      const handle = await runtime.start({ pluginId: 'jobbed', pluginDir: dir, entryPath: path.join(dir, 'index.cjs') })
      liveHandles.push(handle)
      expect(logger.infos.some((m) => m.includes('已套用 Job Object 限额'))).toBe(true)
      const raw = await handle.invoke('echo', { jobbed: true })
      expect(raw).toEqual({ ok: true, result: JSON.stringify({ jobbed: true }) })
      await handle.stop()
      expect(handle.isAlive()).toBe(false)
    },
    20_000,
  )
})