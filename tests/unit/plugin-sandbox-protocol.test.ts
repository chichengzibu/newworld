/**
 * 插件沙箱协议单测(纯函数):消息解析 fail-closed、options/args 白名单清洗、
 * 尺寸上限、日志截断。协议是沙箱的边界契约,这里盯的是「坏消息一律拒绝」。
 */
import { describe, expect, it } from 'vitest'
import {
  PLUGIN_SANDBOX_MAX_LOG_MESSAGE_BYTES,
  PLUGIN_SANDBOX_PROTOCOL_VERSION,
  parseSandboxMessage,
  sanitizeToolOptions,
  serializeSandboxMessage,
  truncateSandboxLogMessage,
  validateInvokeArgs,
} from '../../electron/plugin/sandbox/PluginSandboxProtocol'

describe('parseSandboxMessage', () => {
  it('拒绝非 JSON 与非对象', () => {
    expect(parseSandboxMessage('not json').ok).toBe(false)
    expect(parseSandboxMessage('[1,2]').ok).toBe(false)
    expect(parseSandboxMessage('"str"').ok).toBe(false)
    expect(parseSandboxMessage('null').ok).toBe(false)
  })

  it('拒绝未知消息类型', () => {
    const result = parseSandboxMessage(JSON.stringify({ t: 'hack', v: 1 }))
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error).toContain('未知消息类型')
  })

  it('解析 hello 并校验版本字段', () => {
    const ok = parseSandboxMessage(JSON.stringify({ t: 'hello', v: PLUGIN_SANDBOX_PROTOCOL_VERSION, node: '22.1.0' }))
    expect(ok.ok).toBe(true)
    expect(parseSandboxMessage(JSON.stringify({ t: 'hello', v: 'x', node: '22' })).ok).toBe(false)
    expect(parseSandboxMessage(JSON.stringify({ t: 'hello', v: 1 })).ok).toBe(false)
  })

  it('解析 registered 并清洗 options', () => {
    const line = JSON.stringify({
      t: 'registered',
      name: ' echo ',
      options: { description: 'd', sideEffect: true, evil: 'dropped' },
    })
    const result = parseSandboxMessage(line)
    expect(result.ok).toBe(true)
    if (result.ok && result.message.t === 'registered') {
      expect(result.message.name).toBe('echo')
      expect(result.message.options.description).toBe('d')
      expect(result.message.options.sideEffect).toBe(true)
      expect('evil' in result.message.options).toBe(false)
    }
    expect(parseSandboxMessage(JSON.stringify({ t: 'registered', name: '', options: {} })).ok).toBe(false)
    expect(parseSandboxMessage(JSON.stringify({ t: 'registered', name: 'x', options: { sideEffect: 'yes' } })).ok).toBe(false)
  })

  it('解析 log 并截断超长消息', () => {
    const long = 'x'.repeat(PLUGIN_SANDBOX_MAX_LOG_MESSAGE_BYTES + 500)
    const result = parseSandboxMessage(JSON.stringify({ t: 'log', level: 'info', message: long }))
    expect(result.ok).toBe(true)
    if (result.ok && result.message.t === 'log') {
      expect(result.message.message.length).toBe(PLUGIN_SANDBOX_MAX_LOG_MESSAGE_BYTES)
    }
    expect(parseSandboxMessage(JSON.stringify({ t: 'log', level: 'trace', message: 'x' })).ok).toBe(false)
  })

  it('解析 fatal / activated / deactivated', () => {
    const fatal = parseSandboxMessage(JSON.stringify({ t: 'fatal', stage: 'load', message: 'boom' }))
    expect(fatal.ok).toBe(true)
    if (fatal.ok && fatal.message.t === 'fatal') expect(fatal.message.stage).toBe('load')
    expect(parseSandboxMessage(JSON.stringify({ t: 'fatal', message: 'no stage' })).ok).toBe(false)
    expect(parseSandboxMessage(JSON.stringify({ t: 'activated' })).ok).toBe(true)
    expect(parseSandboxMessage(JSON.stringify({ t: 'deactivated', ok: true })).ok).toBe(true)
    expect(parseSandboxMessage(JSON.stringify({ t: 'deactivated' })).ok).toBe(false)
  })

  it('解析 result:thrown 与 hasValue 两种形态', () => {
    const thrown = parseSandboxMessage(JSON.stringify({ t: 'result', callId: 'c1', thrown: 'failed' }))
    expect(thrown.ok).toBe(true)
    if (thrown.ok && thrown.message.t === 'result') {
      expect(thrown.message.thrown).toBe('failed')
      expect(thrown.message.hasValue).toBeUndefined()
    }
    const value = parseSandboxMessage(JSON.stringify({ t: 'result', callId: 'c2', hasValue: true, value: { ok: true } }))
    expect(value.ok).toBe(true)
    if (value.ok && value.message.t === 'result') {
      expect(value.message.hasValue).toBe(true)
      expect(value.message.value).toEqual({ ok: true })
    }
    expect(parseSandboxMessage(JSON.stringify({ t: 'result', callId: 'c3', thrown: 42 })).ok).toBe(false)
    expect(parseSandboxMessage(JSON.stringify({ t: 'result', value: 1 })).ok).toBe(false)
  })

  it('解析 progress 并校验数值', () => {
    const ok = parseSandboxMessage(JSON.stringify({ t: 'progress', callId: 'c1', progress: 0.5, total: 2, message: 'm' }))
    expect(ok.ok).toBe(true)
    expect(parseSandboxMessage(JSON.stringify({ t: 'progress', callId: 'c1', progress: 'half' })).ok).toBe(false)
    expect(parseSandboxMessage(JSON.stringify({ t: 'progress', progress: 1 })).ok).toBe(false)
  })
})

describe('sanitizeToolOptions', () => {
  it('undefined/null 归一为空对象', () => {
    expect(sanitizeToolOptions(undefined)).toEqual({ ok: true, value: {} })
    expect(sanitizeToolOptions(null)).toEqual({ ok: true, value: {} })
  })

  it('拒绝非对象与原型污染键', () => {
    expect(sanitizeToolOptions('str').ok).toBe(false)
    expect(sanitizeToolOptions([]).ok).toBe(false)
    expect(sanitizeToolOptions(JSON.parse('{"__proto__":{"x":1}}')).ok).toBe(false)
    expect(sanitizeToolOptions({ constructor: 1 }).ok).toBe(false)
  })

  it('校验字段类型与长度', () => {
    expect(sanitizeToolOptions({ description: 42 }).ok).toBe(false)
    expect(sanitizeToolOptions({ description: 'x'.repeat(5000) }).ok).toBe(false)
    expect(sanitizeToolOptions({ parameters: 'str' }).ok).toBe(false)
    expect(sanitizeToolOptions({ requiresPermission: 'yes' }).ok).toBe(false)
    expect(sanitizeToolOptions({ sideEffect: 1 }).ok).toBe(false)
    const ok = sanitizeToolOptions({ parameters: { type: 'object' }, requiresPermission: false, sideEffect: false })
    expect(ok.ok).toBe(true)
  })
})

describe('validateInvokeArgs', () => {
  it('接受 plain object,拒绝数组与污染键', () => {
    expect(validateInvokeArgs({ a: 1 })).toEqual({ ok: true, value: { a: 1 } })
    expect(validateInvokeArgs({}).ok).toBe(true)
    expect(validateInvokeArgs([]).ok).toBe(false)
    expect(validateInvokeArgs('str').ok).toBe(false)
    expect(validateInvokeArgs(JSON.parse('{"__proto__":{}}')).ok).toBe(false)
    expect(validateInvokeArgs(JSON.parse('{"constructor":{}}')).ok).toBe(false)
  })
})

describe('serializeSandboxMessage / truncateSandboxLogMessage', () => {
  it('序列化合法宿主消息', () => {
    const line = serializeSandboxMessage({ t: 'invoke', callId: 'c1', name: 'echo', args: { a: 1 } })
    expect(JSON.parse(line)).toEqual({ t: 'invoke', callId: 'c1', name: 'echo', args: { a: 1 } })
  })

  it('超过尺寸上限抛错,不静默截断', () => {
    expect(() => serializeSandboxMessage({ t: 'invoke', callId: 'c1', name: 'x', args: { s: 'y'.repeat(200) } }, 64)).toThrow(/尺寸上限/)
  })

  it('日志截断按上限执行', () => {
    expect(truncateSandboxLogMessage('short')).toBe('short')
    expect(truncateSandboxLogMessage('x'.repeat(PLUGIN_SANDBOX_MAX_LOG_MESSAGE_BYTES + 10)).length)
      .toBe(PLUGIN_SANDBOX_MAX_LOG_MESSAGE_BYTES)
  })
})