/**
 * [inc-353] ConfigStore 配置变更监听基座单测 —— VS Code onDidChangeConfiguration 等价。
 *
 * 覆盖: set 发精确键 / delete 实际删除发事件而键不存在不发 / reset 与 importAll
 * 发 '*' 整体替换 / 退订 / 多监听器全收 / 单监听器异常不阻塞其他监听器与写入本身。
 * TestHost 真实目录; electron 与 electron-log 由全局 electron-setup 提供 mock。
 */
import { describe, it, expect, beforeEach } from 'vitest'
import { TestHost } from './test-host'

describe('[inc-353] ConfigStore 配置变更监听基座', () => {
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

  it('set 发出精确键', () => {
    const store = fresh()
    const seen: string[] = []
    store.onDidChange((change: { key: string }) => seen.push(change.key))
    store.set('nova.audio.cli.command', 'whisper-cli')
    expect(seen).toEqual(['nova.audio.cli.command'])
  })

  it('delete 实际删除发事件; 键不存在不发', () => {
    const store = fresh()
    store.set('nova.audio.cli.args', '["-m"]')
    const seen: string[] = []
    store.onDidChange((change: { key: string }) => seen.push(change.key))
    store.delete('nova.audio.cli.args')
    store.delete('nova.audio.cli.absent-key')
    expect(seen).toEqual(['nova.audio.cli.args'])
  })

  it('reset 与 importAll 发 * 整体替换', () => {
    const store = fresh()
    const seen: string[] = []
    store.onDidChange((change: { key: string }) => seen.push(change.key))
    store.set('nova.audio.cli.command', 'x')
    store.reset()
    store.set('nova.audio.cli.command', 'y')
    store.importAll({})
    expect(seen).toEqual(['nova.audio.cli.command', '*', 'nova.audio.cli.command', '*'])
  })

  it('退订后停止接收事件', () => {
    const store = fresh()
    const seen: string[] = []
    const off = store.onDidChange((change: { key: string }) => seen.push(change.key))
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
    store.onDidChange((change: { key: string }) => seen.push(change.key))
    store.set('nova.audio.cli.command', 'whisper-cli')
    expect(seen).toEqual(['nova.audio.cli.command'])
    expect(store.get('nova.audio.cli.command')).toBe('whisper-cli')
  })
})