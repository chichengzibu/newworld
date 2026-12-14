/**
 * [inc-376] ConfigStore 配置变更事件批次化单测 —— VS Code IConfigurationChangeEvent 等价
 * (affectedKeys 集合 + source 维度 + affectsConfiguration 节过滤)。
 *
 * 覆盖: set/delete 发精确键集合与 source / reset 与 importAll 发新旧差异叶键集合(不再 '*') /
 * 空差异不发事件 / affectsConfiguration 精确与段前缀命中、非段前缀不命中 / 退订 /
 * 多监听器全收 / 单监听器异常不阻塞其他监听器与写入本身 / importAll 差异仅含实际变更叶路径。
 * TestHost 真实目录; electron 与 electron-log 由全局 electron-setup 提供 mock。
 */
import { describe, it, expect, beforeEach } from 'vitest'
import { TestHost } from './test-host'

describe('[inc-376] ConfigStore 配置变更事件批次化', () => {
  let ConfigStore: any

  beforeEach(async () => {
    const { setHost } = await import('../../electron/platform/runtime')
    setHost(new TestHost())
    const mod = await import('../../electron/core/ConfigStore')
    ConfigStore = mod.ConfigStore
    ConfigStore.getInstance().destroy()
  })

  function fresh() {
    return ConfigStore.getInstance()
  }

  function watch(store: any) {
    const seen: any[] = []
    store.onDidChange((change: any) => seen.push(change))
    return seen
  }

  it('set 发出精确键集合与 source', () => {
    const store = fresh()
    const seen = watch(store)
    store.set('nova.audio.cli.command', 'whisper-cli')
    expect(seen).toHaveLength(1)
    expect(Array.from(seen[0].affectedKeys)).toEqual(['nova.audio.cli.command'])
    expect(seen[0].source).toBe('set')
  })

  it('delete 实际删除发事件; 键不存在不发', () => {
    const store = fresh()
    store.set('nova.audio.cli.args', '["-m"]')
    const seen = watch(store)
    store.delete('nova.audio.cli.args')
    store.delete('nova.audio.cli.absent-key')
    expect(seen).toHaveLength(1)
    expect(Array.from(seen[0].affectedKeys)).toEqual(['nova.audio.cli.args'])
    expect(seen[0].source).toBe('delete')
  })

  it('reset 与 importAll 发新旧差异键集合与 source 维度', () => {
    const store = fresh()
    store.set('nova.audio.cli.command', 'x')
    const seen = watch(store)
    store.reset()
    store.set('nova.audio.cli.command', 'y')
    store.importAll({})
    expect(seen.map((s: any) => s.source)).toEqual(['reset', 'set', 'importAll'])
    for (const item of seen) {
      expect(Array.from(item.affectedKeys)).toEqual(['nova.audio.cli.command'])
    }
  })

  it('空差异不发事件: 重置默认配置与导入相同备份', () => {
    const store = fresh()
    const seen = watch(store)
    store.reset()
    expect(seen).toHaveLength(0)
    store.set('nova.audio.cli.command', 'x')
    expect(seen).toHaveLength(1)
    seen.length = 0
    store.importAll({ nova: { audio: { cli: { command: 'x' } } } })
    expect(seen).toHaveLength(0)
  })

  it('affectsConfiguration 精确键与段前缀命中, 非段前缀不命中', () => {
    const store = fresh()
    const seen = watch(store)
    store.set('nova.audio.cli.command', 'x')
    const change = seen[0]
    expect(change.affectsConfiguration('nova.audio.cli')).toBe(true)
    expect(change.affectsConfiguration('nova.audio.cli.command')).toBe(true)
    expect(change.affectsConfiguration('nova.audio')).toBe(true)
    expect(change.affectsConfiguration('nova.audio.cliX')).toBe(false)
    expect(change.affectsConfiguration('nova.voice')).toBe(false)
  })

  it('退订后停止接收事件', () => {
    const store = fresh()
    const seen: string[] = []
    const off = store.onDidChange((change: any) => {
      for (const key of change.affectedKeys) seen.push(key)
    })
    store.set('a.b', 1)
    off()
    store.set('a.c', 2)
    expect(seen).toEqual(['a.b'])
  })

  it('多监听器全收; 单监听器异常不阻塞其他监听器与写入本身', () => {
    const store = fresh()
    const seen: string[] = []
    store.onDidChange(() => {
      throw new Error('listener boom')
    })
    store.onDidChange((change: any) => {
      for (const key of change.affectedKeys) seen.push(key)
    })
    store.set('nova.audio.cli.command', 'whisper-cli')
    expect(seen).toEqual(['nova.audio.cli.command'])
    expect(store.get('nova.audio.cli.command')).toBe('whisper-cli')
  })

  it('importAll 差异键集合仅含实际变更叶路径', () => {
    const store = fresh()
    store.set('nova.audio.cli.command', 'x')
    store.set('nova.voice.settings', 'y')
    const seen = watch(store)
    store.importAll({ nova: { audio: { cli: { command: 'x' } }, voice: { settings: 'z' } } })
    expect(seen).toHaveLength(1)
    expect(seen[0].source).toBe('importAll')
    expect(Array.from(seen[0].affectedKeys)).toEqual(['nova.voice.settings'])
  })
})