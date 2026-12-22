/**
 * 插件管理器测试(PluginManager:扫描/启用/停用/持久化恢复/只读保护)。
 * 用 createForTest + 临时目录 + 假加载器,不碰单例与真实 import。
 * 盯的是:enabled 状态跨实例恢复、损坏 state 只读保护不崩、list 返回副本。
 */
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PluginManager } from '../../electron/plugin/PluginManager'
import type { PluginDefinition } from '../../electron/plugin/PluginTypes'
import type { PluginModuleLoader } from '../../electron/plugin/PluginHost'
import {
  allHookRuleProviderRules,
  listHookRuleProviderLabels,
  resetHookRuleRegistryForTest,
} from '../../electron/hooks/HookRuleRegistry'

const tmpRoots: string[] = []

function mkRoot(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-plugin-mgr-'))
  tmpRoots.push(dir)
  return dir
}

afterEach(() => {
  while (tmpRoots.length) {
    const dir = tmpRoots.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
  // inc-428: 注册表是模块级全局态, 逐用例复位防串
  resetHookRuleRegistryForTest()
})

function createPlugin(root: string, manifest: Record<string, unknown>, entry = '// entry'): string {
  const id = manifest.id as string
  const dir = path.join(root, id)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'plugin.json'), JSON.stringify(manifest, null, 2))
  const main = (manifest.main as string) ?? 'index.js'
  fs.writeFileSync(path.join(dir, main), entry)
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

function defRegistering(id: string, toolNames: string[]): PluginDefinition {
  return {
    async activate(ctx) {
      for (const name of toolNames) ctx.registerTool(name, async () => ({ ok: true, result: name }))
    },
  }
}

describe('PluginManager 扫描与启用', () => {
  it('空目录 initialize → 空列表', async () => {
    const manager = PluginManager.createForTest({ pluginsDir: mkRoot(), loader: makeLoader({}) })
    expect(await manager.initialize()).toEqual([])
  })

  it('initialize 列出插件(disabled)', async () => {
    const root = mkRoot()
    createPlugin(root, toolManifest('alpha', ['a']))
    const manager = PluginManager.createForTest({ pluginsDir: root, loader: makeLoader({ alpha: defRegistering('alpha', ['a']) }) })
    const records = await manager.initialize()
    expect(records).toHaveLength(1)
    expect(records[0].manifest.id).toBe('alpha')
    expect(records[0].state).toBe('disabled')
  })

  it('enable → active + 命名空间工具 + 持久化', async () => {
    const root = mkRoot()
    createPlugin(root, toolManifest('alpha', ['one']))
    const loader = makeLoader({ alpha: defRegistering('alpha', ['one']) })
    const manager = PluginManager.createForTest({ pluginsDir: root, loader })
    await manager.initialize()
    const rec = await manager.enable('alpha')
    expect(rec.state).toBe('active')
    expect(rec.tools).toEqual(['plugin__alpha__one'])
    expect(manager.getAllActiveTools()).toHaveLength(1)
    const stateFile = path.join(root, 'state.json')
    expect(fs.existsSync(stateFile)).toBe(true)
    const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'))
    expect(state.plugins.alpha.enabled).toBe(true)
  })

  it('disable → deactivated + 持久化 + 工具清空', async () => {
    const root = mkRoot()
    createPlugin(root, toolManifest('alpha', ['one']))
    const manager = PluginManager.createForTest({ pluginsDir: root, loader: makeLoader({ alpha: defRegistering('alpha', ['one']) }) })
    await manager.initialize()
    await manager.enable('alpha')
    const off = await manager.disable('alpha')
    expect(off.state).toBe('deactivated')
    expect(manager.getAllActiveTools()).toHaveLength(0)
    const state = JSON.parse(fs.readFileSync(path.join(root, 'state.json'), 'utf8'))
    expect(state.plugins.alpha.enabled).toBe(false)
  })

  it('enable 不存在的插件抛错', async () => {
    const manager = PluginManager.createForTest({ pluginsDir: mkRoot(), loader: makeLoader({}) })
    await manager.initialize()
    await expect(manager.enable('ghost')).rejects.toThrow(/插件不存在/)
  })
})

describe('PluginManager 持久化恢复', () => {
  it('新实例 initialize 恢复上次启用的插件为 active', async () => {
    const root = mkRoot()
    createPlugin(root, toolManifest('alpha', ['one', 'two']))
    createPlugin(root, toolManifest('beta', ['b']))
    const loader = makeLoader({
      alpha: defRegistering('alpha', ['one', 'two']),
      beta: defRegistering('beta', ['b']),
    })
    const m1 = PluginManager.createForTest({ pluginsDir: root, loader })
    await m1.initialize()
    await m1.enable('alpha')

    // 模拟重启:新实例读同一目录 + 同一加载器
    const m2 = PluginManager.createForTest({ pluginsDir: root, loader })
    const records = await m2.initialize()
    const alpha = records.find((r) => r.manifest.id === 'alpha')
    const beta = records.find((r) => r.manifest.id === 'beta')
    expect(alpha?.state).toBe('active')
    expect(beta?.state).toBe('disabled')
    expect(m2.getAllActiveTools()).toHaveLength(2)
  })

  it('损坏 state.json → 只读保护,initialize 不崩', async () => {
    const root = mkRoot()
    createPlugin(root, toolManifest('alpha', ['one']))
    fs.writeFileSync(path.join(root, 'state.json'), '{ corrupted !!!')
    const manager = PluginManager.createForTest({ pluginsDir: root, loader: makeLoader({ alpha: defRegistering('alpha', ['one']) }) })
    const records = await manager.initialize()
    expect(records).toHaveLength(1)
    expect(records[0].state).toBe('disabled')
    expect(manager.getHealth()?.status).toBeDefined()
  })

  it('未来 schema 的 state.json → 只读保护,不静默覆盖', async () => {
    const root = mkRoot()
    createPlugin(root, toolManifest('alpha', ['one']))
    fs.writeFileSync(path.join(root, 'state.json'), JSON.stringify({ schemaVersion: 99, plugins: {} }))
    const manager = PluginManager.createForTest({ pluginsDir: root, loader: makeLoader({ alpha: defRegistering('alpha', ['one']) }) })
    await manager.initialize()
    // 只读保护下启用不应崩溃(写被阻断)
    const rec = await manager.enable('alpha')
    expect(rec.state).toBe('active')
    const onDisk = JSON.parse(fs.readFileSync(path.join(root, 'state.json'), 'utf8'))
    expect(onDisk.schemaVersion).toBe(99)
  })
})

describe('PluginManager 返回副本', () => {
  it('list / get 返回副本,改它不影响内部状态', async () => {
    const root = mkRoot()
    createPlugin(root, toolManifest('alpha', ['one']))
    const manager = PluginManager.createForTest({ pluginsDir: root, loader: makeLoader({ alpha: defRegistering('alpha', ['one']) }) })
    await manager.initialize()
    const list = manager.list()
    list[0].state = 'active'
    expect(manager.list()[0].state).toBe('disabled')
    const one = manager.get('alpha')
    one!.state = 'active'
    expect(manager.get('alpha')?.state).toBe('disabled')
  })

  it('get 不存在返回 null', async () => {
    const manager = PluginManager.createForTest({ pluginsDir: mkRoot(), loader: makeLoader({}) })
    await manager.initialize()
    expect(manager.get('ghost')).toBeNull()
  })
})

describe('PluginManager × hooks 提供者注册(inc-428,进程内模式)', () => {
  function hooksOnlyManifest(id: string, hooks: unknown[]): Record<string, unknown> {
    return { id, name: id, version: '1.0.0', description: 'd', main: 'index.js', contributes: { hooks } }
  }

  const noopDef: PluginDefinition = { activate() {} }

  it('启用声明 hooks 的插件 → 提供者注册, 规则带 source/cwd 与归一 timeout', async () => {
    const root = mkRoot()
    createPlugin(root, hooksOnlyManifest('alpha', [
      { event: 'PreToolUse', matcher: 'Glob', command: 'node h.cjs' },
    ]))
    const manager = PluginManager.createForTest({ pluginsDir: root, loader: makeLoader({ alpha: noopDef }) })
    await manager.initialize()
    await manager.enable('alpha')
    expect(listHookRuleProviderLabels()).toContain('plugin:alpha')
    const rules = allHookRuleProviderRules()
    expect(rules).toHaveLength(1)
    expect(rules[0].id).toBe('plugin__alpha__h0')
    expect(rules[0].matcher).toBe('Glob')
    expect(rules[0].timeoutMs).toBe(10_000)
    expect(rules[0].source).toEqual({ kind: 'plugin', pluginId: 'alpha', dir: path.join(root, 'alpha') })
  })

  it('停用 → 提供者注销', async () => {
    const root = mkRoot()
    createPlugin(root, hooksOnlyManifest('alpha', [
      { event: 'PreToolUse', matcher: '*', command: 'node h.cjs' },
    ]))
    const manager = PluginManager.createForTest({ pluginsDir: root, loader: makeLoader({ alpha: noopDef }) })
    await manager.initialize()
    await manager.enable('alpha')
    await manager.disable('alpha')
    expect(listHookRuleProviderLabels()).not.toContain('plugin:alpha')
    expect(allHookRuleProviderRules()).toHaveLength(0)
  })

  it('未声明 hooks 的插件 → 不注册(激活本身照常)', async () => {
    const root = mkRoot()
    createPlugin(root, toolManifest('alpha', ['one']))
    const manager = PluginManager.createForTest({
      pluginsDir: root,
      loader: makeLoader({ alpha: defRegistering('alpha', ['one']) }),
    })
    await manager.initialize()
    await manager.enable('alpha')
    expect(manager.get('alpha')?.state).toBe('active')
    expect(listHookRuleProviderLabels()).not.toContain('plugin:alpha')
  })

  it('清单 hooks 非法 → 插件 error 态、无法启用、不注册', async () => {
    const root = mkRoot()
    createPlugin(root, hooksOnlyManifest('bad', [{ event: 'Nope', matcher: '*', command: 'x' }]))
    const manager = PluginManager.createForTest({ pluginsDir: root, loader: makeLoader({}) })
    const records = await manager.initialize()
    expect(records[0].state).toBe('error')
    await expect(manager.enable('bad')).rejects.toThrow()
    expect(listHookRuleProviderLabels()).not.toContain('plugin:bad')
  })

  it('插件目录被删后 initialize 重建 → 无残留提供者注册', async () => {
    const root = mkRoot()
    createPlugin(root, hooksOnlyManifest('alpha', [
      { event: 'PreToolUse', matcher: '*', command: 'node h.cjs' },
    ]))
    const manager = PluginManager.createForTest({ pluginsDir: root, loader: makeLoader({ alpha: noopDef }) })
    await manager.initialize()
    await manager.enable('alpha')
    expect(listHookRuleProviderLabels()).toContain('plugin:alpha')
    fs.rmSync(path.join(root, 'alpha'), { recursive: true, force: true })
    await manager.refresh()
    expect(listHookRuleProviderLabels()).not.toContain('plugin:alpha')
  })
})

describe('PluginManager 沙箱模式(真实子进程)', () => {
  const BOOTSTRAP = path.resolve(process.cwd(), 'electron', 'plugin', 'sandbox', 'plugin-sandbox-bootstrap.cjs')

  /** 激活后 80ms 自杀退出的 fixture(崩溃路径用) */
  const SUICIDE_ENTRY = [
    'module.exports = {',
    '  async activate(ctx) {',
    "    ctx.registerTool('echo', async () => ({ ok: true, result: 'echo' }))",
    '    setTimeout(() => process.exit(3), 80)',
    '  },',
    '}',
  ].join('\n')

  /** 正常 fixture:echo 工具 + deactivate 标记 */
  const GOOD_ENTRY = [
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

  const liveManagers: PluginManager[] = []

  afterEach(async () => {
    while (liveManagers.length) {
      const manager = liveManagers.pop()
      if (manager) {
        try {
          await manager.shutdownAll()
        } catch {
          // 清理路径尽力而为
        }
      }
    }
  })

  function createManager(root: string): PluginManager {
    const manager = PluginManager.createForTest({
      pluginsDir: root,
      sandbox: {
        bootstrapPath: BOOTSTRAP,
        nodeCommand: process.execPath,
        activationTimeoutMs: 10_000,
        invokeTimeoutMs: 5_000,
      },
    })
    liveManagers.push(manager)
    return manager
  }

  it('沙箱启用 → 工具进 getAllActiveTools;停用 → 移除', async () => {
    const root = mkRoot()
    createPlugin(root, toolManifest('good', ['echo']), GOOD_ENTRY)
    const manager = createManager(root)
    await manager.initialize()
    const record = await manager.enable('good')
    expect(record.state).toBe('active')
    expect(manager.getToolNamesOf('good')).toEqual(['plugin__good__echo'])
    expect(manager.getAllActiveTools()).toHaveLength(1)
    const off = await manager.disable('good')
    expect(off.state).toBe('deactivated')
    expect(manager.getAllActiveTools()).toHaveLength(0)
    expect(fs.existsSync(path.join(root, 'good', 'deactivated.flag'))).toBe(true)
  })

  it('沙箱崩溃 → 记录置 error、持久化 enabled=false、回调触发', async () => {
    const root = mkRoot()
    createPlugin(root, toolManifest('crashy', ['echo']), SUICIDE_ENTRY)
    const manager = createManager(root)
    const crashed: Array<{ id: string; reason: string }> = []
    manager.setCrashHandler((id, reason) => crashed.push({ id, reason }))
    await manager.initialize()
    const record = await manager.enable('crashy')
    expect(record.state).toBe('active')
    await vi.waitFor(() => expect(crashed.length).toBe(1), { timeout: 5000 })
    expect(crashed[0].id).toBe('crashy')
    const after = manager.get('crashy')
    expect(after?.state).toBe('error')
    expect(after?.error).toContain('沙箱进程崩溃')
    expect(after?.tools).toEqual([])
    // 持久化:崩溃后不再自动激活
    const state = JSON.parse(fs.readFileSync(path.join(root, 'state.json'), 'utf8')) as {
      plugins: Record<string, { enabled: boolean }>
    }
    expect(state.plugins.crashy?.enabled).toBe(false)
    expect(manager.getAllActiveTools()).toHaveLength(0)
  })

  it('沙箱崩溃 → hooks 提供者同步注销(inc-428)', async () => {
    // 自杀延迟放大到 1500ms: enable 返回后的注册断言不与崩溃竞态
    const delayedSuicideEntry = [
      'module.exports = {',
      '  async activate(ctx) {',
      "    ctx.registerTool('echo', async () => ({ ok: true, result: 'echo' }))",
      '    setTimeout(() => process.exit(3), 1500)',
      '  },',
      '}',
    ].join('\n')
    const root = mkRoot()
    createPlugin(root, {
      id: 'crashy', name: 'crashy', version: '1.0.0', description: 'd', main: 'index.js',
      contributes: {
        tools: [{ name: 'echo', description: 'echo' }],
        hooks: [{ event: 'PreToolUse', matcher: '*', command: 'node h.cjs' }],
      },
    }, delayedSuicideEntry)
    const manager = createManager(root)
    const crashed: Array<{ id: string }> = []
    manager.setCrashHandler((id) => crashed.push({ id }))
    await manager.initialize()
    await manager.enable('crashy')
    expect(listHookRuleProviderLabels()).toContain('plugin:crashy')
    await vi.waitFor(() => expect(crashed.length).toBe(1), { timeout: 8000 })
    // 崩溃回调前管理器已同步注销提供者(handlePluginCrashed 先 sync 后回调)
    expect(listHookRuleProviderLabels()).not.toContain('plugin:crashy')
    expect(allHookRuleProviderRules()).toHaveLength(0)
  })

  it('崩溃后新实例 initialize 不自动复活插件', async () => {
    const root = mkRoot()
    createPlugin(root, toolManifest('crashy', ['echo']), SUICIDE_ENTRY)
    const first = createManager(root)
    await first.initialize()
    await first.enable('crashy')
    await vi.waitFor(() => expect(first.get('crashy')?.state).toBe('error'), { timeout: 5000 })
    const second = createManager(root)
    const records = await second.initialize()
    expect(records.find((r) => r.manifest.id === 'crashy')?.state).toBe('disabled')
    expect(second.getAllActiveTools()).toHaveLength(0)
  })

  it('shutdownAll 停止全部沙箱子进程(deactivate 标记可观察)', async () => {
    const root = mkRoot()
    createPlugin(root, toolManifest('p1', ['echo']), GOOD_ENTRY)
    createPlugin(root, toolManifest('p2', ['echo']), GOOD_ENTRY)
    const manager = createManager(root)
    await manager.initialize()
    await manager.enable('p1')
    await manager.enable('p2')
    expect(manager.getAllActiveTools()).toHaveLength(2)
    await manager.shutdownAll()
    expect(manager.getAllActiveTools()).toHaveLength(0)
    expect(fs.existsSync(path.join(root, 'p1', 'deactivated.flag'))).toBe(true)
    expect(fs.existsSync(path.join(root, 'p2', 'deactivated.flag'))).toBe(true)
  })
})
