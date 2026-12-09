/**
 * 插件宿主测试(PluginHost:扫描/激活/停用/失败隔离/双契约交叉校验)。
 * 用真实临时目录做扫描,用可注入假加载器做激活 —— 不碰真实 import。
 * 盯的是诚实边界:坏插件只置 error 不拖垮他人,未声明工具拒绝,声明未实现拒绝。
 */
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PluginHost, type PluginModuleLoader } from '../../electron/plugin/PluginHost'
import type { PluginDefinition } from '../../electron/plugin/PluginTypes'

const tmpRoots: string[] = []

function mkRoot(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-plugin-host-'))
  tmpRoots.push(dir)
  return dir
}

afterEach(() => {
  while (tmpRoots.length) {
    const dir = tmpRoots.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

function createPlugin(root: string, manifest: Record<string, unknown>, entry = '// entry'): string {
  const id = manifest.id as string
  const dir = path.join(root, id)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'plugin.json'), JSON.stringify(manifest, null, 2))
  const main = (manifest.main as string) ?? 'index.js'
  if (entry !== null) fs.writeFileSync(path.join(dir, main), entry)
  return dir
}

function makeLoader(defs: Record<string, PluginDefinition>): PluginModuleLoader {
  return async (entryPath: string) => {
    const dirName = path.basename(path.dirname(entryPath))
    const def = defs[dirName]
    if (!def) throw new Error(`no fake definition for ${dirName}`)
    return def
  }
}

function toolManifest(id: string, toolNames: string[]): Record<string, unknown> {
  return {
    id, name: id, version: '1.0.0', description: 'd', main: 'index.js',
    contributes: { tools: toolNames.map((n) => ({ name: n, description: n })) },
  }
}

function defRegistering(id: string, toolNames: string[], extra: {
  undeclared?: string[]
  skip?: string[]
  throwActivate?: boolean
  throwDeactivate?: boolean
  idMismatch?: boolean
  onDeactivate?: () => void
} = {}): PluginDefinition {
  return {
    ...(extra.idMismatch ? { id: `${id}-wrong` } : {}),
    async activate(ctx) {
      if (extra.throwActivate) throw new Error('activate boom')
      for (const name of toolNames) {
        if (extra.skip?.includes(name)) continue
        ctx.registerTool(name, async () => ({ ok: true, result: name }))
      }
      for (const name of extra.undeclared ?? []) {
        ctx.registerTool(name, async () => ({ ok: true, result: 'extra' }))
      }
    },
    async deactivate() {
      extra.onDeactivate?.()
      if (extra.throwDeactivate) throw new Error('deactivate boom')
    },
  }
}

describe('PluginHost.scan', () => {
  it('目录不存在 → 空列表', () => {
    const host = new PluginHost({ pluginsDir: path.join(mkRoot(), 'nope') })
    expect(host.scan()).toEqual([])
  })

  it('合法 plugin.json → disabled 记录', () => {
    const root = mkRoot()
    createPlugin(root, toolManifest('alpha', ['a']))
    const host = new PluginHost({ pluginsDir: root })
    const records = host.scan()
    expect(records).toHaveLength(1)
    expect(records[0].manifest.id).toBe('alpha')
    expect(records[0].state).toBe('disabled')
    expect(records[0].enabled).toBe(false)
  })

  it('坏 JSON → error 记录(不静默消失)', () => {
    const root = mkRoot()
    const dir = path.join(root, 'broken')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'plugin.json'), '{ not json')
    const host = new PluginHost({ pluginsDir: root })
    const records = host.scan()
    expect(records).toHaveLength(1)
    expect(records[0].state).toBe('error')
    expect(records[0].error).toBeTruthy()
  })

  it('清单字段非法 → error 记录', () => {
    const root = mkRoot()
    createPlugin(root, { id: 'BAD', name: 'x', version: '1.0', description: 'd', main: 'i.js' })
    const host = new PluginHost({ pluginsDir: root })
    expect(host.scan()[0].state).toBe('error')
  })
})

describe('PluginHost.activate', () => {
  it('声明与实现一致 → active + 命名空间工具', async () => {
    const root = mkRoot()
    createPlugin(root, toolManifest('alpha', ['one', 'two']))
    const host = new PluginHost({ pluginsDir: root, loader: makeLoader({ alpha: defRegistering('alpha', ['one', 'two']) }) })
    const record = host.scan()[0]
    const out = await host.activate(record)
    expect(out.record.state).toBe('active')
    expect(out.record.tools).toEqual(['plugin__alpha__one', 'plugin__alpha__two'])
    expect(host.getAllActiveTools()).toHaveLength(2)
    expect(host.getToolsOf('alpha')).toHaveLength(2)
  })

  it('注册未声明工具 → error(fail-closed)', async () => {
    const root = mkRoot()
    createPlugin(root, toolManifest('alpha', ['one']))
    const host = new PluginHost({ pluginsDir: root, loader: makeLoader({ alpha: defRegistering('alpha', ['one'], { undeclared: ['sneaky'] }) }) })
    const out = await host.activate(host.scan()[0])
    expect(out.record.state).toBe('error')
    expect(out.record.error).toContain('sneaky')
    expect(out.tools).toHaveLength(0)
  })

  it('声明未实现 → error', async () => {
    const root = mkRoot()
    createPlugin(root, toolManifest('alpha', ['one', 'two']))
    const host = new PluginHost({ pluginsDir: root, loader: makeLoader({ alpha: defRegistering('alpha', ['one'], { skip: ['two'] }) }) })
    const out = await host.activate(host.scan()[0])
    expect(out.record.state).toBe('error')
    expect(out.record.error).toContain('two')
  })

  it('定义 id 与清单不一致 → error', async () => {
    const root = mkRoot()
    createPlugin(root, toolManifest('alpha', ['one']))
    const host = new PluginHost({ pluginsDir: root, loader: makeLoader({ alpha: defRegistering('alpha', ['one'], { idMismatch: true }) }) })
    const out = await host.activate(host.scan()[0])
    expect(out.record.state).toBe('error')
    expect(out.record.error).toContain('不一致')
  })

  it('入口文件不存在 → error', async () => {
    const root = mkRoot()
    createPlugin(root, toolManifest('alpha', ['one']), null)
    const host = new PluginHost({ pluginsDir: root, loader: makeLoader({ alpha: defRegistering('alpha', ['one']) }) })
    const out = await host.activate(host.scan()[0])
    expect(out.record.state).toBe('error')
    expect(out.record.error).toContain('入口文件不存在')
  })

  it('加载器抛异常 → error(隔离,不抛穿)', async () => {
    const root = mkRoot()
    createPlugin(root, toolManifest('alpha', ['one']))
    const host = new PluginHost({ pluginsDir: root, loader: async () => { throw new Error('load boom') } })
    const out = await host.activate(host.scan()[0])
    expect(out.record.state).toBe('error')
    expect(out.record.error).toContain('load boom')
  })

  it('activate 抛异常 → error(隔离)', async () => {
    const root = mkRoot()
    createPlugin(root, toolManifest('alpha', ['one']))
    const host = new PluginHost({ pluginsDir: root, loader: makeLoader({ alpha: defRegistering('alpha', ['one'], { throwActivate: true }) }) })
    const out = await host.activate(host.scan()[0])
    expect(out.record.state).toBe('error')
    expect(out.record.error).toContain('activate boom')
  })
})

describe('PluginHost 失败隔离', () => {
  it('一个插件激活失败不影响另一个', async () => {
    const root = mkRoot()
    createPlugin(root, toolManifest('good', ['g']))
    createPlugin(root, toolManifest('bad', ['b']))
    const host = new PluginHost({
      pluginsDir: root,
      loader: makeLoader({
        good: defRegistering('good', ['g']),
        bad: defRegistering('bad', ['b'], { throwActivate: true }),
      }),
    })
    const records = host.scan()
    const goodOut = await host.activate(records.find((r) => r.manifest.id === 'good')!)
    const badOut = await host.activate(records.find((r) => r.manifest.id === 'bad')!)
    expect(goodOut.record.state).toBe('active')
    expect(badOut.record.state).toBe('error')
    expect(host.getAllActiveTools()).toHaveLength(1)
  })
})

describe('PluginHost.deactivate', () => {
  it('调用 deactivate 并移除工具', async () => {
    const root = mkRoot()
    createPlugin(root, toolManifest('alpha', ['one']))
    let deactivated = false
    const host = new PluginHost({
      pluginsDir: root,
      loader: makeLoader({ alpha: defRegistering('alpha', ['one'], { onDeactivate: () => { deactivated = true } }) }),
    })
    const active = await host.activate(host.scan()[0])
    expect(active.record.state).toBe('active')
    const off = await host.deactivate(active.record)
    expect(off.state).toBe('deactivated')
    expect(off.tools).toEqual([])
    expect(deactivated).toBe(true)
    expect(host.getAllActiveTools()).toHaveLength(0)
  })

  it('deactivate 抛异常仍置 deactivated(隔离)', async () => {
    const root = mkRoot()
    createPlugin(root, toolManifest('alpha', ['one']))
    const host = new PluginHost({ pluginsDir: root, loader: makeLoader({ alpha: defRegistering('alpha', ['one'], { throwDeactivate: true }) }) })
    const active = await host.activate(host.scan()[0])
    const off = await host.deactivate(active.record)
    expect(off.state).toBe('deactivated')
  })

  it('未激活插件 deactivate 直接返回', async () => {
    const root = mkRoot()
    createPlugin(root, toolManifest('alpha', ['one']))
    const host = new PluginHost({ pluginsDir: root, loader: makeLoader({ alpha: defRegistering('alpha', ['one']) }) })
    const record = host.scan()[0]
    const off = await host.deactivate(record)
    expect(off.state).toBe('deactivated')
  })
})

describe('PluginHost.activate(进程沙箱模式,真实子进程)', () => {
  const BOOTSTRAP = path.resolve(process.cwd(), 'electron', 'plugin', 'sandbox', 'plugin-sandbox-bootstrap.cjs')

  /** CJS fixture 入口:echo + crash 工具,deactivate 写标记文件 */
  const FIXTURE_ENTRY = [
    "const fs = require('node:fs')",
    "const path = require('node:path')",
    'module.exports = {',
    '  async activate(ctx) {',
    "    ctx.registerTool('echo', async (args) => ({ ok: true, result: JSON.stringify(args) }))",
    "    ctx.registerTool('crash', async () => { process.exit(7) })",
    '  },',
    '  async deactivate() {',
    "    fs.writeFileSync(path.join(process.cwd(), 'deactivated.flag'), 'called')",
    '  },',
    '}',
  ].join('\n')

  /** 注册 echo + 未声明 extra 的 fixture(交叉校验①用) */
  const UNDECLARED_ENTRY = [
    "const fs = require('node:fs')",
    "const path = require('node:path')",
    'module.exports = {',
    '  async activate(ctx) {',
    "    ctx.registerTool('echo', async () => ({ ok: true, result: 'echo' }))",
    "    ctx.registerTool('extra', async () => ({ ok: true, result: 'extra' }))",
    "    fs.writeFileSync(path.join(process.cwd(), 'deactivated.flag'), 'called')",
    '  },',
    '}',
  ].join('\n')

  /** 仅注册 echo 的 fixture(shutdownAll 用:清单只声明 echo) */
  const ECHO_ONLY_ENTRY = [
    "const fs = require('node:fs')",
    "const path = require('node:path')",
    'module.exports = {',
    '  async activate(ctx) {',
    "    ctx.registerTool('echo', async (args) => ({ ok: true, result: JSON.stringify(args) }))",
    '  },',
    '  async deactivate() {',
    "    fs.writeFileSync(path.join(process.cwd(), 'deactivated.flag'), 'called')",
    '  },',
    '}',
  ].join('\n')

  let currentHost: PluginHost | null = null

  afterEach(async () => {
    if (currentHost) {
      try {
        await currentHost.shutdownAll()
      } catch {
        // 清理路径尽力而为
      }
      currentHost = null
    }
  })

  function sandboxHost(root: string, extra: { onPluginCrashed?: (id: string, reason: string) => void } = {}): PluginHost {
    const host = new PluginHost({
      pluginsDir: root,
      sandbox: {
        bootstrapPath: BOOTSTRAP,
        nodeCommand: process.execPath,
        activationTimeoutMs: 10_000,
        invokeTimeoutMs: 5_000,
      },
      ...extra,
    })
    currentHost = host
    return host
  }

  it('沙箱激活:交叉校验通过 → 命名空间工具可真实执行', async () => {
    const root = mkRoot()
    const dir = path.join(root, 'sbx')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(
      path.join(dir, 'plugin.json'),
      JSON.stringify({
        id: 'sbx', name: 'sbx', version: '1.0.0', description: 'fixture', main: 'index.js',
        contributes: { tools: [{ name: 'echo', description: 'echo' }, { name: 'crash', description: 'crash' }] },
      }),
    )
    fs.writeFileSync(path.join(dir, 'index.js'), FIXTURE_ENTRY)
    const host = sandboxHost(root)
    const record = host.scan()[0]
    const out = await host.activate(record)
    expect(out.record.state).toBe('active')
    expect(out.record.tools).toEqual(['plugin__sbx__echo', 'plugin__sbx__crash'])
    const tool = host.getToolsOf('sbx')[0]
    const result = await tool.execute({ hello: 'sandbox' })
    expect(result.ok).toBe(true)
    expect(result.result).toContain('sandbox')
    const off = await host.deactivate(out.record)
    expect(off.state).toBe('deactivated')
    expect(fs.existsSync(path.join(dir, 'deactivated.flag'))).toBe(true)
    expect(host.getAllActiveTools()).toHaveLength(0)
  })

  it('沙箱模式注册未声明工具 → error 且子进程被优雅停止', async () => {
    const root = mkRoot()
    const dir = path.join(root, 'sneaky')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(
      path.join(dir, 'plugin.json'),
      JSON.stringify({
        id: 'sneaky', name: 'sneaky', version: '1.0.0', description: 'fixture', main: 'index.js',
        contributes: { tools: [{ name: 'echo', description: 'echo' }] },
      }),
    )
    fs.writeFileSync(path.join(dir, 'index.js'), UNDECLARED_ENTRY)
    const host = sandboxHost(root)
    const out = await host.activate(host.scan()[0])
    expect(out.record.state).toBe('error')
    expect(out.record.error).toContain('未声明')
    // 失败清理路径:deactivate 标记存在 = 子进程走了优雅停止
    expect(fs.existsSync(path.join(dir, 'deactivated.flag'))).toBe(true)
    expect(host.getAllActiveTools()).toHaveLength(0)
  })

  it('沙箱模式清单声明未实现 → error', async () => {
    const root = mkRoot()
    const dir = path.join(root, 'liar')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(
      path.join(dir, 'plugin.json'),
      JSON.stringify({
        id: 'liar', name: 'liar', version: '1.0.0', description: 'fixture', main: 'index.js',
        contributes: {
          tools: [
            { name: 'echo', description: 'echo' },
            { name: 'crash', description: 'crash' },
            { name: 'ghost', description: 'never implemented' },
          ],
        },
      }),
    )
    fs.writeFileSync(path.join(dir, 'index.js'), FIXTURE_ENTRY)
    const host = sandboxHost(root)
    const out = await host.activate(host.scan()[0])
    expect(out.record.state).toBe('error')
    expect(out.record.error).toContain('未提供实现')
  })

  it('沙箱子进程崩溃 → 回调通知且工具移除', async () => {
    const root = mkRoot()
    const dir = path.join(root, 'crashy')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(
      path.join(dir, 'plugin.json'),
      JSON.stringify({
        id: 'crashy', name: 'crashy', version: '1.0.0', description: 'fixture', main: 'index.js',
        contributes: { tools: [{ name: 'echo', description: 'echo' }, { name: 'crash', description: 'crash' }] },
      }),
    )
    fs.writeFileSync(path.join(dir, 'index.js'), FIXTURE_ENTRY)
    const crashed: Array<{ id: string; reason: string }> = []
    const host = sandboxHost(root, { onPluginCrashed: (id, reason) => crashed.push({ id, reason }) })
    const out = await host.activate(host.scan()[0])
    expect(out.record.state).toBe('active')
    const crashTool = host.getToolsOf('crashy').find((t) => t.metadata.name === 'plugin__crashy__crash')
    expect(crashTool).toBeDefined()
    const result = await crashTool!.execute({})
    // 适配器把进程退出归一成失败结果(不伪造成功)
    expect(result.ok).toBe(false)
    await vi.waitFor(() => expect(crashed.length).toBe(1), { timeout: 5000 })
    expect(crashed[0].id).toBe('crashy')
    expect(host.getToolsOf('crashy')).toHaveLength(0)
    expect(host.getAllActiveTools()).toHaveLength(0)
  })

  it('shutdownAll 停止全部沙箱子进程', async () => {
    const root = mkRoot()
    for (const id of ['p1', 'p2']) {
      const dir = path.join(root, id)
      fs.mkdirSync(dir, { recursive: true })
      fs.writeFileSync(
        path.join(dir, 'plugin.json'),
        JSON.stringify({
          id, name: id, version: '1.0.0', description: 'fixture', main: 'index.js',
          contributes: { tools: [{ name: 'echo', description: 'echo' }] },
        }),
      )
      fs.writeFileSync(path.join(dir, 'index.js'), ECHO_ONLY_ENTRY)
    }
    const host = sandboxHost(root)
    for (const record of host.scan()) {
      const out = await host.activate(record)
      expect(out.record.state).toBe('active')
    }
    expect(host.getAllActiveTools()).toHaveLength(2)
    await host.shutdownAll()
    expect(host.getAllActiveTools()).toHaveLength(0)
    expect(fs.existsSync(path.join(root, 'p1', 'deactivated.flag'))).toBe(true)
    expect(fs.existsSync(path.join(root, 'p2', 'deactivated.flag'))).toBe(true)
  })

  it('注入 loader 时沙箱配置不生效(测试 seam 优先)', async () => {
    const root = mkRoot()
    createPlugin(root, toolManifest('alpha', ['one']))
    const host = new PluginHost({
      pluginsDir: root,
      loader: makeLoader({ alpha: defRegistering('alpha', ['one']) }),
      // bootstrap 指向不存在路径:若沙箱被启用,激活必失败
      sandbox: { bootstrapPath: path.join(root, 'no-such.cjs') },
    })
    currentHost = host
    const out = await host.activate(host.scan()[0])
    expect(out.record.state).toBe('active')
  })
})