/**
 * [inc-377] ConfigStore 配置文件监视面单测 —— 应用外编辑失效
 * (userData 目录监视 + config.json 过滤 + 300ms 防抖 + fail-safe 重载 + fileWatch 差异事件)。
 *
 * 覆盖: 外部写重载反射新值并发 fileWatch 精确差异事件(无 undefined 键噪声) /
 * 自写不触发外部事件(空差异纪律) / corrupt 外部文件 fail-safe 保内存不碰盘 /
 * 更高版本 schemaVersion 保护 / 缺失与零值 schemaVersion 拒载 /
 * start/stop 幂等 / 真实 fs.watch 集成(唯一时序依赖用例) / 外部同内容写不发事件。
 * TestHost 真实目录; electron 与 electron-log 由全局 electron-setup 提供 mock。
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { writeFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { TestHost, TEST_USER_DATA } from './test-host'

const CONFIG_PATH = join(TEST_USER_DATA, 'config.json')

describe('[inc-377] ConfigStore 配置文件监视面', () => {
  let ConfigStore: any

  beforeEach(async () => {
    const { setHost } = await import('../../electron/platform/runtime')
    setHost(new TestHost())
    const mod = await import('../../electron/core/ConfigStore')
    ConfigStore = mod.ConfigStore
    ConfigStore.getInstance().destroy()
  })

  afterEach(() => {
    ConfigStore.getInstance().stopFileWatch()
  })

  function fresh() {
    return ConfigStore.getInstance()
  }

  function watch(store: any) {
    const seen: any[] = []
    store.onDidChange((change: any) => seen.push(change))
    return seen
  }

  function reload(store: any) {
    const handle = (store as any).handleExternalConfigChange.bind(store)
    handle()
  }

  function readRaw(): any {
    return JSON.parse(readFileSync(CONFIG_PATH, 'utf8'))
  }

  function writeRaw(next: any) {
    writeFileSync(CONFIG_PATH, JSON.stringify(next, null, 2), 'utf8')
  }

  it('外部写重载: get 反射新值并发 fileWatch 精确差异事件', () => {
    const store = fresh()
    store.set('nova.audio.cli.command', 'internal-cli')
    const seen = watch(store)
    const raw = readRaw()
    raw.nova.audio.cli.command = 'external-cli'
    writeRaw(raw)
    reload(store)
    expect(store.get('nova.audio.cli.command')).toBe('external-cli')
    expect(seen).toHaveLength(1)
    expect(seen[0].source).toBe('fileWatch')
    expect(Array.from(seen[0].affectedKeys)).toEqual(['nova.audio.cli.command'])
    expect(seen[0].affectsConfiguration('nova.audio.cli')).toBe(true)
  })

  it('自写不触发外部事件: 重载差异为空(空差异纪律)', () => {
    const store = fresh()
    store.set('nova.audio.cli.command', 'self-written')
    const seen = watch(store)
    reload(store)
    expect(seen).toHaveLength(0)
    expect(store.get('nova.audio.cli.command')).toBe('self-written')
  })

  it('corrupt 外部文件 fail-safe: 保内存不发事件不碰盘', () => {
    const store = fresh()
    store.set('nova.audio.cli.command', 'keep-me')
    const seen = watch(store)
    writeFileSync(CONFIG_PATH, 'not-json{{{', 'utf8')
    reload(store)
    expect(store.get('nova.audio.cli.command')).toBe('keep-me')
    expect(seen).toHaveLength(0)
    expect(readFileSync(CONFIG_PATH, 'utf8')).toBe('not-json{{{')
  })

  it('更高版本 schemaVersion 保护: 只读拒载保内存不发事件', () => {
    const store = fresh()
    store.set('nova.audio.cli.command', 'current')
    const seen = watch(store)
    const raw = readRaw()
    raw.schemaVersion = 999
    raw.nova.audio.cli.command = 'future'
    writeRaw(raw)
    reload(store)
    expect(store.get('nova.audio.cli.command')).toBe('current')
    expect(seen).toHaveLength(0)
  })

  it('缺失与零值 schemaVersion 拒载: 保内存不发事件', () => {
    const store = fresh()
    store.set('nova.audio.cli.command', 'stable')
    const seen = watch(store)
    const raw = readRaw()
    delete raw.schemaVersion
    writeRaw(raw)
    reload(store)
    expect(store.get('nova.audio.cli.command')).toBe('stable')
    expect(seen).toHaveLength(0)
    raw.schemaVersion = 0
    writeRaw(raw)
    reload(store)
    expect(store.get('nova.audio.cli.command')).toBe('stable')
    expect(seen).toHaveLength(0)
  })

  it('startFileWatch 幂等与 stopFileWatch 停止清理', () => {
    const store = fresh()
    store.startFileWatch()
    const first = (store as any).fileWatcher
    expect(first).toBeTruthy()
    store.startFileWatch()
    expect((store as any).fileWatcher).toBe(first)
    store.stopFileWatch()
    expect((store as any).fileWatcher).toBeNull()
    expect((store as any).watchDebounceTimer).toBeNull()
    store.stopFileWatch()
  })

  it('真实 fs.watch: 外部写入经防抖后触发 fileWatch 事件并反射新值', async () => {
    const store = fresh()
    const seen = watch(store)
    store.set('nova.audio.cli.command', 'before-watch')
    seen.length = 0
    store.startFileWatch()
    const raw = readRaw()
    raw.nova.audio.cli.command = 'after-watch'
    writeRaw(raw)
    const deadline = Date.now() + 8000
    while (seen.length === 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    store.stopFileWatch()
    expect(seen.length).toBeGreaterThan(0)
    expect(seen[0].source).toBe('fileWatch')
    expect(store.get('nova.audio.cli.command')).toBe('after-watch')
  })

  it('外部同内容写: 差异为空不发事件', () => {
    const store = fresh()
    store.set('nova.audio.cli.command', 'same')
    const seen = watch(store)
    const raw = readRaw()
    writeRaw(raw)
    reload(store)
    expect(seen).toHaveLength(0)
  })
})