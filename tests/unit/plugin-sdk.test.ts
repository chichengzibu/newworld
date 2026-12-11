/**
 * 插件 SDK 契约测试(definePlugin / createPluginContext / createToolContext)。
 * 盯的是「先收集后校验」语义:registerTool 只登记,重复/空名/缺 handler 立即抛,
 * 上下文无模块态(每次新建收集数组互不串扰)。
 */
import { describe, expect, it, vi } from 'vitest'
import {
  definePlugin,
  createPluginContext,
  createToolContext,
  type RegisteredTool,
} from '../../electron/plugin/PluginSdk'
import type { PluginDefinition } from '../../electron/plugin/PluginTypes'

describe('definePlugin', () => {
  it('原样返回输入(身份辅助)', () => {
    const def: PluginDefinition = { activate: () => undefined }
    expect(definePlugin(def)).toBe(def)
  })
})

describe('createPluginContext', () => {
  function makeCtx(collected: RegisteredTool[] = []) {
    return createPluginContext({
      pluginId: 'demo',
      pluginDir: '/tmp/demo',
      collected,
    })
  }

  it('registerTool 登记到收集数组', () => {
    const collected: RegisteredTool[] = []
    const ctx = makeCtx(collected)
    const handler = async () => ({ ok: true, result: 'x' })
    ctx.registerTool('hello', handler)
    expect(collected).toHaveLength(1)
    expect(collected[0].name).toBe('hello')
    expect(collected[0].handler).toBe(handler)
  })

  it('registerTool 携带 options', () => {
    const collected: RegisteredTool[] = []
    const ctx = makeCtx(collected)
    ctx.registerTool('t', async () => ({ ok: true }), { description: 'desc', sideEffect: false })
    expect(collected[0].options.description).toBe('desc')
    expect(collected[0].options.sideEffect).toBe(false)
  })

  it('重复注册同名工具抛错', () => {
    const collected: RegisteredTool[] = []
    const ctx = makeCtx(collected)
    ctx.registerTool('dup', async () => ({ ok: true }))
    expect(() => ctx.registerTool('dup', async () => ({ ok: true }))).toThrow(/重复注册/)
  })

  it('工具名两端去空白', () => {
    const collected: RegisteredTool[] = []
    const ctx = makeCtx(collected)
    ctx.registerTool('  spaced  ', async () => ({ ok: true }))
    expect(collected[0].name).toBe('spaced')
  })

  it('空名抛错', () => {
    const ctx = makeCtx()
    expect(() => ctx.registerTool('   ', async () => ({ ok: true }))).toThrow(/非空工具名/)
  })

  it('缺 handler 抛错', () => {
    const ctx = makeCtx()
    expect(() => ctx.registerTool('t', undefined as never)).toThrow(/缺少执行函数/)
  })

  it('暴露 pluginId / pluginDir / config', () => {
    const ctx = createPluginContext({ pluginId: 'p', pluginDir: '/d', config: { a: 1 }, collected: [] })
    expect(ctx.pluginId).toBe('p')
    expect(ctx.pluginDir).toBe('/d')
    expect(ctx.config).toEqual({ a: 1 })
  })

  it('默认 log 为 no-op(不抛)', () => {
    const ctx = makeCtx()
    expect(() => {
      ctx.log.info('i')
      ctx.log.warn('w')
      ctx.log.error('e')
    }).not.toThrow()
  })

  it('注入的 log 被透传', () => {
    const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() }
    const ctx = createPluginContext({ pluginId: 'p', pluginDir: '/d', log, collected: [] })
    ctx.log.info('hello')
    expect(log.info).toHaveBeenCalledWith('hello')
  })

  it('不同上下文的收集数组互不串扰(无模块态)', () => {
    const a: RegisteredTool[] = []
    const b: RegisteredTool[] = []
    makeCtx(a).registerTool('ta', async () => ({ ok: true }))
    makeCtx(b).registerTool('tb', async () => ({ ok: true }))
    expect(a.map((t) => t.name)).toEqual(['ta'])
    expect(b.map((t) => t.name)).toEqual(['tb'])
  })
})

describe('createToolContext', () => {
  it('透传 signal 与 onProgress', () => {
    const controller = new AbortController()
    const onProgress = vi.fn()
    const ctx = createToolContext({ pluginId: 'p', signal: controller.signal, onProgress })
    expect(ctx.pluginId).toBe('p')
    expect(ctx.signal).toBe(controller.signal)
    expect(ctx.onProgress).toBe(onProgress)
  })

  it('未提供时不含 signal / onProgress 键', () => {
    const ctx = createToolContext({ pluginId: 'p' })
    expect('signal' in ctx).toBe(false)
    expect('onProgress' in ctx).toBe(false)
  })
})
