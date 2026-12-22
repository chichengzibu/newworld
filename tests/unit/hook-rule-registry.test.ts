// @vitest-environment node
/**
 * New World - hook 规则提供者注册表测试 (inc-428)
 *
 * 盯的是插件规则源并入引擎前的接缝纪律:
 *   · 注册/注销/清空的幂等与重复注册拒绝;
 *   · 逐提供者失败隔离 —— 一个 rules() 抛错不拖垮其他提供者;
 *   · 拉取返回副本 —— 外部改动不回写注册表。
 * 纯内存,零 fs/零 electron/零真实进程。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  allHookRuleProviderRules,
  clearHookRuleProviders,
  listHookRuleProviderLabels,
  registerHookRuleProvider,
  resetHookRuleRegistryForTest,
  unregisterHookRuleProvider,
} from '../../electron/hooks/HookRuleRegistry'
import type { HookRule } from '../../electron/hooks/HookTypes'

function makeRule(id: string): HookRule {
  return {
    id,
    event: 'PreToolUse',
    matcher: '*',
    command: 'echo hi',
    timeoutMs: 10_000,
    enabled: true,
  }
}

beforeEach(() => {
  resetHookRuleRegistryForTest()
})

afterEach(() => {
  resetHookRuleRegistryForTest()
})

describe('HookRuleRegistry(提供者注册表)', () => {
  it('注册 → 标签可见 → 拉取合并(按注册序)', () => {
    registerHookRuleProvider({ sourceLabel: 'plugin:a', rules: () => [makeRule('ra')] })
    registerHookRuleProvider({ sourceLabel: 'plugin:b', rules: () => [makeRule('rb')] })
    expect(listHookRuleProviderLabels()).toEqual(['plugin:a', 'plugin:b'])
    expect(allHookRuleProviderRules().map((r) => r.id)).toEqual(['ra', 'rb'])
  })

  it('重复 sourceLabel 注册 → throw(防双重注册泄漏)', () => {
    registerHookRuleProvider({ sourceLabel: 'plugin:a', rules: () => [] })
    expect(() => registerHookRuleProvider({ sourceLabel: 'plugin:a', rules: () => [] })).toThrow(/重复注册/)
  })

  it('空 sourceLabel → throw', () => {
    expect(() => registerHookRuleProvider({ sourceLabel: '  ', rules: () => [] })).toThrow(/sourceLabel/)
  })

  it('注销 → 标签消失、规则不再拉取(幂等:重复注销不 throw)', () => {
    registerHookRuleProvider({ sourceLabel: 'plugin:a', rules: () => [makeRule('ra')] })
    unregisterHookRuleProvider('plugin:a')
    unregisterHookRuleProvider('plugin:a')
    expect(listHookRuleProviderLabels()).toEqual([])
    expect(allHookRuleProviderRules()).toEqual([])
  })

  it('某提供者 rules() 抛错 → 隔离跳过,其他提供者不受影响', () => {
    registerHookRuleProvider({
      sourceLabel: 'plugin:bad',
      rules: () => {
        throw new Error('boom')
      },
    })
    registerHookRuleProvider({ sourceLabel: 'plugin:good', rules: () => [makeRule('rg')] })
    const rules = allHookRuleProviderRules()
    expect(rules.map((r) => r.id)).toEqual(['rg'])
  })

  it('rules() 返回非数组 → 视为空,不崩', () => {
    registerHookRuleProvider({ sourceLabel: 'plugin:weird', rules: () => undefined as unknown as HookRule[] })
    expect(allHookRuleProviderRules()).toEqual([])
  })

  it('拉取返回副本 —— 改动拉取结果不回写注册表', () => {
    registerHookRuleProvider({ sourceLabel: 'plugin:a', rules: () => [makeRule('ra')] })
    const pulled = allHookRuleProviderRules()
    pulled[0].command = 'tampered'
    expect(allHookRuleProviderRules()[0].command).toBe('echo hi')
  })

  it('clearHookRuleProviders 全清', () => {
    registerHookRuleProvider({ sourceLabel: 'plugin:a', rules: () => [makeRule('ra')] })
    registerHookRuleProvider({ sourceLabel: 'plugin:b', rules: () => [makeRule('rb')] })
    clearHookRuleProviders()
    expect(listHookRuleProviderLabels()).toEqual([])
  })
})
