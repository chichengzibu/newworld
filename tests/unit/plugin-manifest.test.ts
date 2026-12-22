/**
 * 插件 SDK 清单校验测试(parsePluginManifest,纯函数,fail-closed)。
 * 盯的是诚实边界:非法 id/version/路径/工具名一律拒绝,原型污染键拒绝,
 * 有界(工具数/权限数/字段长度),合法清单规范化。
 */
import { describe, expect, it } from 'vitest'
import { parsePluginManifest } from '../../electron/plugin/PluginManifest'

function baseManifest(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'demo-plugin',
    name: 'Demo Plugin',
    version: '1.0.0',
    description: 'A demo plugin',
    main: 'index.js',
    ...overrides,
  }
}

describe('parsePluginManifest', () => {
  it('接受合法最小清单并规范化', () => {
    const r = parsePluginManifest(baseManifest())
    expect(r.ok).toBe(true)
    expect(r.manifest?.id).toBe('demo-plugin')
    expect(r.manifest?.version).toBe('1.0.0')
    expect(r.manifest?.main).toBe('index.js')
    expect(r.manifest?.author).toBeUndefined()
  })

  it('接受全部可选字段', () => {
    const r = parsePluginManifest(
      baseManifest({
        author: '  Alice  ',
        license: 'MIT',
        permissions: ['network', 'filesystem'],
        contributes: {
          tools: [{ name: 'hello', description: 'Say hello' }],
        },
      }),
    )
    expect(r.ok).toBe(true)
    expect(r.manifest?.author).toBe('Alice')
    expect(r.manifest?.license).toBe('MIT')
    expect(r.manifest?.permissions).toEqual(['network', 'filesystem'])
    expect(r.manifest?.contributes?.tools?.[0].name).toBe('hello')
  })

  it('拒绝大写或非法起始字符的 id', () => {
    expect(parsePluginManifest(baseManifest({ id: 'Demo' })).ok).toBe(false)
    expect(parsePluginManifest(baseManifest({ id: '-leading' })).ok).toBe(false)
    expect(parsePluginManifest(baseManifest({ id: '.dot' })).ok).toBe(false)
    expect(parsePluginManifest(baseManifest({ id: 'has space' })).ok).toBe(false)
  })

  it('拒绝非 semver 版本', () => {
    expect(parsePluginManifest(baseManifest({ version: '1.0' })).ok).toBe(false)
    expect(parsePluginManifest(baseManifest({ version: 'v1.0.0' })).ok).toBe(false)
    expect(parsePluginManifest(baseManifest({ version: 'latest' })).ok).toBe(false)
  })

  it('接受带预发布后缀的版本', () => {
    const r = parsePluginManifest(baseManifest({ version: '1.0.0-beta.1' }))
    expect(r.ok).toBe(true)
  })

  it('拒绝缺失必填字段', () => {
    const { id, ...noId } = baseManifest()
    expect(parsePluginManifest(noId).ok).toBe(false)
    expect(parsePluginManifest(baseManifest({ name: '' })).ok).toBe(false)
    expect(parsePluginManifest(baseManifest({ description: '   ' })).ok).toBe(false)
    expect(parsePluginManifest(baseManifest({ main: '' })).ok).toBe(false)
  })

  it('拒绝不安全 main 路径', () => {
    expect(parsePluginManifest(baseManifest({ main: '/etc/passwd' })).ok).toBe(false)
    expect(parsePluginManifest(baseManifest({ main: 'C:/evil.js' })).ok).toBe(false)
    expect(parsePluginManifest(baseManifest({ main: '../escape.js' })).ok).toBe(false)
    expect(parsePluginManifest(baseManifest({ main: 'a/../../b.js' })).ok).toBe(false)
  })

  it('接受正常相对 main 路径', () => {
    expect(parsePluginManifest(baseManifest({ main: 'dist/index.cjs' })).ok).toBe(true)
  })

  it('拒绝非法工具名与重复工具名', () => {
    const bad = parsePluginManifest(
      baseManifest({ contributes: { tools: [{ name: 'has space', description: 'x' }] } }),
    )
    expect(bad.ok).toBe(false)
    const dup = parsePluginManifest(
      baseManifest({
        contributes: {
          tools: [
            { name: 'a', description: 'x' },
            { name: 'a', description: 'y' },
          ],
        },
      }),
    )
    expect(dup.ok).toBe(false)
  })

  it('拒绝原型污染键', () => {
    const polluted = JSON.parse('{"id":"x","name":"n","version":"1.0.0","description":"d","main":"i.js","__proto__":{"admin":true}}')
    const r = parsePluginManifest(polluted)
    expect(r.ok).toBe(false)
  })

  it('拒绝非对象根', () => {
    expect(parsePluginManifest(null).ok).toBe(false)
    expect(parsePluginManifest('string').ok).toBe(false)
    expect(parsePluginManifest([]).ok).toBe(false)
  })

  it('工具数与权限数有界', () => {
    const manyTools = Array.from({ length: 65 }, (_, i) => ({ name: `t${i}`, description: 'd' }))
    expect(parsePluginManifest(baseManifest({ contributes: { tools: manyTools } })).ok).toBe(false)
    const manyPerms = Array.from({ length: 33 }, (_, i) => `p${i}`)
    expect(parsePluginManifest(baseManifest({ permissions: manyPerms })).ok).toBe(false)
  })

  it('permissions 非字符串条目拒绝', () => {
    expect(parsePluginManifest(baseManifest({ permissions: [123] })).ok).toBe(false)
  })
})

describe('parsePluginManifest · contributes.hooks(inc-428)', () => {
  const hooksManifest = (hooks: unknown): Record<string, unknown> =>
    baseManifest({ contributes: { hooks } })

  it('接受合法 hooks 声明并归一 timeoutMs(缺省 10s / 夹到 [1s,120s])', () => {
    const r = parsePluginManifest(hooksManifest([
      { event: 'PreToolUse', matcher: 'Glob', command: 'node h.cjs', timeoutMs: 5000 },
      { event: 'PostToolUse', matcher: '*', command: 'node p.cjs' },
    ]))
    expect(r.ok).toBe(true)
    const hooks = r.manifest?.contributes?.hooks
    expect(hooks).toHaveLength(2)
    expect(hooks![0]).toEqual({ event: 'PreToolUse', matcher: 'Glob', command: 'node h.cjs', timeoutMs: 5000 })
    expect(hooks![1].timeoutMs).toBe(10_000)
    const clamped = parsePluginManifest(hooksManifest([
      { event: 'PreToolUse', matcher: '*', command: 'x', timeoutMs: 999_999 },
    ]))
    expect(clamped.manifest?.contributes?.hooks?.[0].timeoutMs).toBe(120_000)
  })

  it('hooks 与 tools 共存互不干扰', () => {
    const r = parsePluginManifest(baseManifest({
      contributes: {
        tools: [{ name: 'hello', description: 'd' }],
        hooks: [{ event: 'PreToolUse', matcher: '*', command: 'node h.cjs' }],
      },
    }))
    expect(r.ok).toBe(true)
    expect(r.manifest?.contributes?.tools).toHaveLength(1)
    expect(r.manifest?.contributes?.hooks).toHaveLength(1)
  })

  it('非法 hooks 形态族拒绝(event/matcher/command/timeoutMs/非对象条目)', () => {
    expect(parsePluginManifest(hooksManifest([{ event: 'Nope', matcher: '*', command: 'x' }])).ok).toBe(false)
    expect(parsePluginManifest(hooksManifest([{ event: 'PreToolUse', matcher: '', command: 'x' }])).ok).toBe(false)
    expect(parsePluginManifest(hooksManifest([{ event: 'PreToolUse', matcher: '*', command: '' }])).ok).toBe(false)
    expect(parsePluginManifest(hooksManifest([{ event: 'PreToolUse', matcher: '*', command: 'a\nb' }])).ok).toBe(false)
    expect(parsePluginManifest(hooksManifest([{ event: 'PreToolUse', matcher: '*', command: 'x', timeoutMs: 0 }])).ok).toBe(false)
    expect(parsePluginManifest(hooksManifest(['not-an-object'])).ok).toBe(false)
  })

  it('hooks 非数组 / 超 32 条 / 原型污染键 → 拒绝', () => {
    expect(parsePluginManifest(hooksManifest('nope')).ok).toBe(false)
    const many = Array.from({ length: 33 }, () => ({ event: 'PreToolUse', matcher: '*', command: 'x' }))
    expect(parsePluginManifest(hooksManifest(many)).ok).toBe(false)
    const polluted = JSON.parse(
      '{"id":"demo-plugin","name":"n","version":"1.0.0","description":"d","main":"i.js","contributes":{"hooks":[{"__proto__":{"admin":true},"event":"PreToolUse","matcher":"*","command":"x"}]}}',
    )
    expect(parsePluginManifest(polluted).ok).toBe(false)
  })

  it('空 hooks 数组 → 不产生 contributes', () => {
    const r = parsePluginManifest(hooksManifest([]))
    expect(r.ok).toBe(true)
    expect(r.manifest?.contributes).toBeUndefined()
  })
})
