/**
 * New World - hook 规则提供者注册表 (inc-428)
 *
 * 【为什么有它】HookEngine v1 的规则源唯一 (HookConfigStore 用户规则)。
 * 插件清单的 contributes.hooks 要并入引擎规则集, 但插件域不能被 hooks 域
 * 反向 import (依赖方向纪律: plugin → hooks 单向)。本注册表就是两域之间
 * 的接缝: PluginManager 在激活/停用/崩溃生命周期里注册与注销插件规则
 * 提供者, 引擎每轮工具调用拉取合并 (用户规则在前, 插件规则在后)。
 *
 * 【纪律】
 *   · 提供者是纯拉取: rules() 在每次运行时调用, 返回副本; 注册表不缓存规则。
 *   · 逐提供者失败隔离: 某个 rules() 抛错 → warn + 跳过该提供者,
 *     不影响其他提供者与用户规则 (与 PluginHost 单插件失败隔离同精神)。
 *   · 同 sourceLabel 重复注册 → throw (防双重注册泄漏; 调用方应先注销再注册)。
 *   · 模块级单例 Map: 生产唯一 (PluginManager 单例); 测试用
 *     resetHookRuleRegistryForTest 复位, vitest 文件间模块隔离天然防串。
 *   · 零 electron 依赖 (LogManager 例外, 与 HookEngine 同款), node 直接单测。
 */
import { LogManager } from '../core/LogManager'
import type { HookRule } from './HookTypes'

const log = LogManager.getInstance()

export interface HookRuleProvider {
  /** 唯一标签 (插件域用 `plugin:<id>`); 重复注册 throw */
  sourceLabel: string
  /** 当前生效规则 (副本语义); 抛错 = 本次跳过该提供者 (失败隔离) */
  rules(): HookRule[]
}

const providers = new Map<string, HookRuleProvider>()

export function registerHookRuleProvider(provider: HookRuleProvider): void {
  const label = provider?.sourceLabel?.trim()
  if (!label) throw new Error('hook 规则提供者需要非空 sourceLabel')
  if (providers.has(label)) {
    throw new Error(`hook 规则提供者重复注册: ${label}`)
  }
  providers.set(label, provider)
}

export function unregisterHookRuleProvider(sourceLabel: string): void {
  providers.delete(sourceLabel)
}

/** 清空全部 (应用退出路径; 不 throw) */
export function clearHookRuleProviders(): void {
  providers.clear()
}

/** 当前注册的提供者标签 (副本; 测试与诊断用) */
export function listHookRuleProviderLabels(): string[] {
  return Array.from(providers.keys())
}

/** 引擎拉取合并: 逐提供者隔离, 单个抛错不影响整体 (返回拼接副本) */
export function allHookRuleProviderRules(): HookRule[] {
  const out: HookRule[] = []
  for (const provider of providers.values()) {
    try {
      const rules = provider.rules()
      if (Array.isArray(rules)) out.push(...rules.map((rule) => ({ ...rule })))
    } catch (error) {
      log.warn(
        `HookRuleRegistry: 提供者 ${provider.sourceLabel} rules() 异常, 本次跳过 — ` +
          `${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }
  return out
}

/** 测试用: 复位注册表 (null 语义无 —— 直接清空) */
export function resetHookRuleRegistryForTest(): void {
  providers.clear()
}
