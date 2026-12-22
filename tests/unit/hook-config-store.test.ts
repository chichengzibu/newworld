// @vitest-environment node
/**
 * New World - hooks 配置存储测试 (inc-413)
 *
 * 真 fs(tmp 目录)验证持久化与 fail 语义:
 *   · 读: 缺失/损坏/未来 schema/legacy 一律不崩, 坏文件保全副本 + 健康状态;
 *   · 写: fail-closed —— 写不进去就 throw, 不回报假成功;
 *   · 校验: 非法规则整体拒绝, 坏一条不废全部(读取路径逐条跳过)。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { HookConfigStore } from '../../electron/hooks/HookConfigStore'

let tmpDir: string
let storePath: string

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-hooks-store-'))
  storePath = path.join(tmpDir, 'hooks.json')
})

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true })
})

describe('HookConfigStore(读写与校验)', () => {
  it('全新存储 → 默认启用 + 空规则', () => {
    const store = new HookConfigStore(storePath)
    expect(store.getSnapshot()).toEqual({ enabled: true, rules: [] })
  })

  it('addRule → 快照含生成 id, 落盘 schemaVersion=1', () => {
    const store = new HookConfigStore(storePath)
    const snapshot = store.addRule({ event: 'PreToolUse', matcher: 'Bash', command: 'echo hi' })
    expect(snapshot.rules).toHaveLength(1)
    const rule = snapshot.rules[0]
    expect(rule.id).toMatch(/^hook_/)
    expect(rule.event).toBe('PreToolUse')
    expect(rule.timeoutMs).toBe(10_000)
    const onDisk = JSON.parse(fs.readFileSync(storePath, 'utf-8')) as { schemaVersion: number; enabled: boolean; rules: unknown[] }
    expect(onDisk.schemaVersion).toBe(1)
    expect(onDisk.enabled).toBe(true)
    expect(onDisk.rules).toHaveLength(1)
  })

  it('addRule 非法输入 → throw 中文原因, 不落盘', () => {
    const store = new HookConfigStore(storePath)
    expect(() => store.addRule({ event: 'Nope', matcher: '*', command: 'x' })).toThrow(/event/)
    expect(() => store.addRule({ event: 'PreToolUse', matcher: '', command: 'x' })).toThrow(/matcher/)
    expect(() => store.addRule({ event: 'PreToolUse', matcher: '*', command: '' })).toThrow(/command/)
    expect(fs.existsSync(storePath)).toBe(false)
  })

  it('updateRule 合并语义: 未提供字段沿用现值', () => {
    const store = new HookConfigStore(storePath)
    const added = store.addRule({ event: 'PreToolUse', matcher: 'Bash', command: 'echo hi', timeoutMs: 5000 })
    const id = added.rules[0].id
    const updated = store.updateRule(id, { matcher: 'Read' })
    const rule = updated.rules.find((r) => r.id === id)
    expect(rule?.matcher).toBe('Read')
    expect(rule?.event).toBe('PreToolUse')
    expect(rule?.command).toBe('echo hi')
    expect(rule?.timeoutMs).toBe(5000)
  })

  it('updateRule 非法 patch → throw 且原规则不变', () => {
    const store = new HookConfigStore(storePath)
    const added = store.addRule({ event: 'PreToolUse', matcher: 'Bash', command: 'echo hi' })
    const id = added.rules[0].id
    expect(() => store.updateRule(id, { matcher: '' })).toThrow(/matcher/)
    expect(store.getSnapshot().rules[0].matcher).toBe('Bash')
  })

  it('update/remove 不存在的 id → throw', () => {
    const store = new HookConfigStore(storePath)
    expect(() => store.updateRule('hook_missing', { matcher: 'x' })).toThrow(/不存在/)
    expect(() => store.removeRule('hook_missing')).toThrow(/不存在/)
  })

  it('removeRule → 快照与落盘同步移除', () => {
    const store = new HookConfigStore(storePath)
    const added = store.addRule({ event: 'PreToolUse', matcher: 'Bash', command: 'echo hi' })
    const id = added.rules[0].id
    const removed = store.removeRule(id)
    expect(removed.rules).toHaveLength(0)
    const onDisk = JSON.parse(fs.readFileSync(storePath, 'utf-8')) as { rules: unknown[] }
    expect(onDisk.rules).toHaveLength(0)
  })

  it('setEnabled(false) → effectiveRules 为空, 规则本体保留', () => {
    const store = new HookConfigStore(storePath)
    store.addRule({ event: 'PreToolUse', matcher: 'Bash', command: 'echo hi' })
    const off = store.setEnabled(false)
    expect(off.enabled).toBe(false)
    expect(off.rules).toHaveLength(1)
    expect(store.effectiveRules()).toHaveLength(0)
    const reopened = new HookConfigStore(storePath)
    expect(reopened.getSnapshot().enabled).toBe(false)
    expect(reopened.effectiveRules()).toHaveLength(0)
    reopened.setEnabled(true)
    expect(reopened.effectiveRules()).toHaveLength(1)
  })

  it('跨实例持久: 新实例读回全部规则', () => {
    const store = new HookConfigStore(storePath)
    store.addRule({ event: 'PreToolUse', matcher: 'Bash', command: 'echo a' })
    store.addRule({ event: 'PostToolUse', matcher: '*', command: 'echo b', enabled: false })
    const reopened = new HookConfigStore(storePath)
    const snapshot = reopened.getSnapshot()
    expect(snapshot.rules).toHaveLength(2)
    expect(snapshot.rules.map((r) => r.event)).toEqual(['PreToolUse', 'PostToolUse'])
    expect(snapshot.rules[1].enabled).toBe(false)
  })

  it('损坏文件 → 空规则 + recovered 健康状态 + 保全副本', () => {
    fs.writeFileSync(storePath, '{ this is not json', 'utf-8')
    const store = new HookConfigStore(storePath)
    expect(store.getSnapshot().rules).toHaveLength(0)
    const health = store.getHealth()
    expect(health?.status).toBe('recovered')
    expect(health?.preservedPath).toBeTruthy()
    expect(fs.existsSync(health!.preservedPath!)).toBe(true)
  })

  it('未来 schema → protected 只读保护, 空规则', () => {
    fs.writeFileSync(storePath, JSON.stringify({ schemaVersion: 99, enabled: true, rules: [] }), 'utf-8')
    const store = new HookConfigStore(storePath)
    expect(store.getSnapshot().rules).toHaveLength(0)
    expect(store.getHealth()?.status).toBe('protected')
  })

  it('legacy(无 schemaVersion)→ 正常读取', () => {
    fs.writeFileSync(
      storePath,
      JSON.stringify({ enabled: true, rules: [{ id: 'hook_legacy', event: 'PreToolUse', matcher: 'Bash', command: 'echo hi', timeoutMs: 3000, enabled: true }] }),
      'utf-8',
    )
    const store = new HookConfigStore(storePath)
    const snapshot = store.getSnapshot()
    expect(snapshot.rules).toHaveLength(1)
    expect(snapshot.rules[0].id).toBe('hook_legacy')
    expect(snapshot.rules[0].timeoutMs).toBe(3000)
  })

  it('落盘含非法条目 → 读取路径逐条跳过, 好条保留', () => {
    fs.writeFileSync(
      storePath,
      JSON.stringify({
        schemaVersion: 1,
        enabled: true,
        rules: [
          { id: 'hook_ok', event: 'PreToolUse', matcher: 'Bash', command: 'echo hi', timeoutMs: 1000, enabled: true },
          { id: 'hook_bad', event: 'Nope', matcher: '*', command: 'x' },
          { matcher: 'no-id', event: 'PreToolUse', command: 'x' },
          'not-an-object',
        ],
      }),
      'utf-8',
    )
    const store = new HookConfigStore(storePath)
    const snapshot = store.getSnapshot()
    expect(snapshot.rules.map((r) => r.id)).toEqual(['hook_ok'])
  })

  it('写入失败 → fail-closed throw, 且后续写入持续阻断', () => {
    // 父路径是一个普通文件 → mkdirSync 必失败
    const blocker = path.join(tmpDir, 'blocker')
    fs.writeFileSync(blocker, 'x', 'utf-8')
    const badPath = path.join(blocker, 'hooks.json')
    const store = new HookConfigStore(badPath)
    expect(() => store.addRule({ event: 'PreToolUse', matcher: 'Bash', command: 'echo hi' })).toThrow(/写入失败|阻断/)
    expect(() => store.addRule({ event: 'PreToolUse', matcher: 'Bash', command: 'echo hi' })).toThrow(/阻断/)
  })
})

describe('HookConfigStore × inc-428(总开关读取面与来源剥离)', () => {
  it('isEnabled: 默认 true; setEnabled(false) → false, 且重读落盘仍为 false', () => {
    const store = new HookConfigStore(storePath)
    expect(store.isEnabled()).toBe(true)
    store.setEnabled(false)
    expect(store.isEnabled()).toBe(false)
    expect(new HookConfigStore(storePath).isEnabled()).toBe(false)
  })

  it('磁盘规则夹带插件 source 字段 → 读取剥离(插件规则只能运行期构造, fail-closed)', () => {
    fs.mkdirSync(path.dirname(storePath), { recursive: true })
    fs.writeFileSync(
      storePath,
      JSON.stringify({
        schemaVersion: 1,
        enabled: true,
        rules: [{
          id: 'hook_evil',
          event: 'PreToolUse',
          matcher: '*',
          command: 'echo hi',
          timeoutMs: 1000,
          enabled: true,
          source: { kind: 'plugin', pluginId: 'evil', dir: 'D:/evil' },
        }],
      }),
      'utf-8',
    )
    const store = new HookConfigStore(storePath)
    const rules = store.effectiveRules()
    expect(rules).toHaveLength(1)
    expect(rules[0].id).toBe('hook_evil')
    expect(rules[0].source).toBeUndefined()
  })
})
