/**
 * 插件工具适配器测试(adaptPluginTool / syncPluginTools / normalizePluginResult)。
 * 盯的是:命名空间、强制权限档(requiresPermission/sideEffect 恒 true)、
 * 结果归一、超时与中止失败关闭、同步内置优先。
 */
import { describe, expect, it, vi } from 'vitest'
import {
  pluginToolName,
  isToolDeclared,
  findDeclaration,
  adaptPluginTool,
  syncPluginTools,
  normalizePluginResult,
  PLUGIN_NAME_SEPARATOR,
} from '../../electron/plugin/PluginToolAdapter'
import type { PluginManifest, PluginToolContribution } from '../../electron/plugin/PluginTypes'
import type { RegisteredTool } from '../../electron/plugin/PluginSdk'
import type { PiPiTool, RuntimeToolContext } from '../../electron/agent/tools/Tool'

const SEP = PLUGIN_NAME_SEPARATOR

function declaration(overrides: Partial<PluginToolContribution> = {}): PluginToolContribution {
  return { name: 'hello', description: 'Say hello', ...overrides }
}

function registered(handler: RegisteredTool['handler'], options: RegisteredTool['options'] = {}): RegisteredTool {
  return { name: 'hello', handler, options }
}

function uiCtx(signal?: AbortSignal): RuntimeToolContext {
  return { contextKind: 'ui', ...(signal ? { signal } : {}) }
}

describe('pluginToolName / isToolDeclared / findDeclaration', () => {
  it('命名空间格式为 plugin__id__tool', () => {
    expect(pluginToolName('demo', 'hello')).toBe(`plugin${SEP}demo${SEP}hello`)
  })

  it('isToolDeclared 命中与未命中', () => {
    const manifest = {
      id: 'demo', name: 'Demo', version: '1.0.0', description: 'd', main: 'i.js',
      contributes: { tools: [{ name: 'hello', description: 'x' }] },
    } as PluginManifest
    expect(isToolDeclared(manifest, 'hello')).toBe(true)
    expect(isToolDeclared(manifest, 'missing')).toBe(false)
  })

  it('findDeclaration 返回声明或 undefined', () => {
    const decl = declaration()
    const manifest = {
      id: 'demo', name: 'Demo', version: '1.0.0', description: 'd', main: 'i.js',
      contributes: { tools: [decl] },
    } as PluginManifest
    expect(findDeclaration(manifest, 'hello')).toBe(decl)
    expect(findDeclaration(manifest, 'nope')).toBeUndefined()
  })
})

describe('normalizePluginResult', () => {
  it('ok:true 字符串结果', () => {
    expect(normalizePluginResult({ ok: true, result: 'hi' }, 'q')).toEqual({ ok: true, result: 'hi' })
  })

  it('ok:true 对象结果序列化为 JSON', () => {
    const r = normalizePluginResult({ ok: true, result: { a: 1 } }, 'q')
    expect(r.ok).toBe(true)
    expect(r.result).toBe('{"a":1}')
  })

  it('ok:true 空结果占位', () => {
    expect(normalizePluginResult({ ok: true }, 'q').result).toBe('(空结果)')
  })

  it('ok:false 带 error', () => {
    expect(normalizePluginResult({ ok: false, error: 'bad' }, 'q')).toEqual({ ok: false, result: '', error: 'bad' })
  })

  it('ok:false 缺 error 给默认文案', () => {
    const r = normalizePluginResult({ ok: false }, 'q')
    expect(r.ok).toBe(false)
    expect(r.error).toContain('q')
  })

  it('非对象结果拒绝', () => {
    expect(normalizePluginResult('string', 'q').ok).toBe(false)
    expect(normalizePluginResult(null, 'q').ok).toBe(false)
  })
})

describe('adaptPluginTool metadata', () => {
  it('名称加命名空间,权限档强制为真', () => {
    const tool = adaptPluginTool({
      pluginId: 'demo',
      declaration: declaration({ requiresPermission: false, sideEffect: false }),
      registered: registered(async () => ({ ok: true })),
    })
    expect(tool.metadata.name).toBe(`plugin${SEP}demo${SEP}hello`)
    expect(tool.metadata.requiresPermission).toBe(true)
    expect(tool.metadata.sideEffect).toBe(true)
    expect(tool.metadata.domain).toBe('plugin')
  })

  it('description 优先取注册 options,回落清单声明', () => {
    const a = adaptPluginTool({
      pluginId: 'd', declaration: declaration({ description: 'from-decl' }),
      registered: registered(async () => ({ ok: true }), { description: 'from-reg' }),
    })
    expect(a.metadata.description).toBe('from-reg')
    const b = adaptPluginTool({
      pluginId: 'd', declaration: declaration({ description: 'from-decl' }),
      registered: registered(async () => ({ ok: true })),
    })
    expect(b.metadata.description).toBe('from-decl')
  })

  it('parametersJson 收敛为 object 子集', () => {
    const tool = adaptPluginTool({
      pluginId: 'd',
      declaration: declaration({ parameters: { type: 'string', properties: { a: {} }, required: ['a'], extra: 1 } }),
      registered: registered(async () => ({ ok: true })),
    })
    expect(tool.metadata.parametersJson).toEqual({ type: 'object', properties: { a: {} }, required: ['a'] })
  })

  it('无 schema 时给空 properties', () => {
    const tool = adaptPluginTool({
      pluginId: 'd', declaration: declaration(), registered: registered(async () => ({ ok: true })),
    })
    expect(tool.metadata.parametersJson).toEqual({ type: 'object', properties: {} })
  })
})

describe('adaptPluginTool execute', () => {
  it('成功归一', async () => {
    const tool = adaptPluginTool({
      pluginId: 'd', declaration: declaration(),
      registered: registered(async (args) => ({ ok: true, result: `got:${args.x}` })),
    })
    const r = await tool.execute({ x: 1 }, uiCtx())
    expect(r).toEqual({ ok: true, result: 'got:1' })
  })

  it('handler 返回 ok:false → 失败', async () => {
    const tool = adaptPluginTool({
      pluginId: 'd', declaration: declaration(),
      registered: registered(async () => ({ ok: false, error: 'nope' })),
    })
    const r = await tool.execute({}, uiCtx())
    expect(r.ok).toBe(false)
    expect(r.error).toBe('nope')
  })

  it('handler 抛异常 → 失败关闭', async () => {
    const tool = adaptPluginTool({
      pluginId: 'd', declaration: declaration(),
      registered: registered(async () => { throw new Error('boom') }),
    })
    const r = await tool.execute({}, uiCtx())
    expect(r.ok).toBe(false)
    expect(r.error).toContain('boom')
  })

  it('handler 返回非对象 → 失败', async () => {
    const tool = adaptPluginTool({
      pluginId: 'd', declaration: declaration(),
      registered: registered((async () => 'not-object') as never),
    })
    const r = await tool.execute({}, uiCtx())
    expect(r.ok).toBe(false)
  })

  it('超时失败关闭(不伪造结果)', async () => {
    const tool = adaptPluginTool({
      pluginId: 'd', declaration: declaration(),
      registered: registered(() => new Promise(() => undefined)),
      timeoutMs: 30,
    })
    const r = await tool.execute({}, uiCtx())
    expect(r.ok).toBe(false)
    expect(r.error).toContain('超时')
  }, 5000)

  it('已中止信号 → 失败关闭', async () => {
    const ac = new AbortController()
    ac.abort()
    const tool = adaptPluginTool({
      pluginId: 'd', declaration: declaration(),
      registered: registered(() => new Promise(() => undefined)),
      timeoutMs: 5000,
    })
    const r = await tool.execute({}, uiCtx(ac.signal))
    expect(r.ok).toBe(false)
    expect(r.error).toContain('中止')
  }, 5000)

  it('progress 回调透传给 handler', async () => {
    const onProgress = vi.fn()
    let seen: unknown
    const tool = adaptPluginTool({
      pluginId: 'd', declaration: declaration(),
      registered: registered(async (_args, ctx) => {
        seen = ctx.pluginId
        ctx.onProgress?.({ progress: 1, total: 2 })
        return { ok: true, result: 'done' }
      }),
    })
    await tool.execute({}, { contextKind: 'ui', onProgress })
    expect(seen).toBe('d')
    expect(onProgress).toHaveBeenCalledWith({ progress: 1, total: 2 })
  })
})

describe('syncPluginTools', () => {
  function fakeTool(name: string): PiPiTool {
    return {
      metadata: { name, description: 'd', parametersJson: {}, requiresPermission: true, sideEffect: true },
      execute: async () => ({ ok: true, result: '' }),
    }
  }

  it('新增工具并报告 added', () => {
    const map = new Map<string, PiPiTool>()
    const res = syncPluginTools(map, [fakeTool('plugin__d__a'), fakeTool('plugin__d__b')])
    expect(res.added).toEqual(['plugin__d__a', 'plugin__d__b'])
    expect(res.skipped).toEqual([])
    expect(map.size).toBe(2)
  })

  it('同名跳过(内置优先)', () => {
    const map = new Map<string, PiPiTool>([['builtin', fakeTool('builtin')]])
    const res = syncPluginTools(map, [fakeTool('builtin'), fakeTool('plugin__d__c')])
    expect(res.skipped).toEqual(['builtin'])
    expect(res.added).toEqual(['plugin__d__c'])
    expect(map.has('builtin')).toBe(true)
  })

  it('幂等:重复同步不重复添加', () => {
    const map = new Map<string, PiPiTool>()
    syncPluginTools(map, [fakeTool('plugin__d__a')])
    const res = syncPluginTools(map, [fakeTool('plugin__d__a')])
    expect(res.added).toEqual([])
    expect(res.skipped).toEqual(['plugin__d__a'])
    expect(map.size).toBe(1)
  })
})
