/**
 * New World - useCostBudgetPanel 单测(自 Settings.vue 抽出)
 *
 * 成本预算面板簇此前只有全视图级覆盖, 本文件补 composable 直接单测:
 * 状态文案四档(disabled 固定口径 / ok 三值 / warning 剩余+只提醒 / exceeded 到达+只提醒)/
 * 上限变更(null/undefined 清除、非有限数与负数忽略、有限非负透传)/
 * 停用(setDailyLimit(null))/ 手动刷新(refresh)。
 * costBudget store 全替身(vi.hoisted holder 捕获调用口径);formatUsd 用真实实现同源替身。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'

const holder = vi.hoisted(() => ({
  store: null as any,
  formatUsdCalls: [] as number[],
}))

vi.mock('@/stores/costBudget', () => ({
  useCostBudgetStore: () => holder.store,
  formatUsd: (n: number) => {
    holder.formatUsdCalls.push(n)
    return `$${n.toFixed(2)}`
  },
}))

import { useCostBudgetPanel } from '../../src/composables/useCostBudgetPanel'

function setup(status: any) {
  holder.store = {
    status,
    setDailyLimit: vi.fn(),
    refresh: vi.fn(),
    dailyLimitUsd: status.dailyLimitUsd ?? null,
  }
  return { ...useCostBudgetPanel(), store: holder.store }
}

beforeEach(() => {
  holder.store = null
  holder.formatUsdCalls = []
})

describe('useCostBudgetPanel - budgetStatusText 四档', () => {
  it('disabled: 固定口径「日预算未启用」, 不调用 formatUsd', () => {
    const { budgetStatusText } = setup({ level: 'disabled' })
    expect(budgetStatusText.value).toContain('日预算未启用')
    expect(holder.formatUsdCalls).toHaveLength(0)
  })

  it('ok: 已用/日预算/剩余三值如实呈现', () => {
    const { budgetStatusText } = setup({ level: 'ok', todayCostUsd: 1.5, dailyLimitUsd: 10, remainingUsd: 8.5 })
    expect(budgetStatusText.value).toBe('今日已用 $1.50，日预算 $10.00（剩余 $8.50）。')
  })

  it('warning: 接近上限口径 + 只提醒不阻断', () => {
    const { budgetStatusText } = setup({ level: 'warning', todayCostUsd: 8.5, dailyLimitUsd: 10, remainingUsd: 1.5 })
    expect(budgetStatusText.value).toBe('今日已用 $8.50，接近日预算 $10.00（剩余 $1.50）。预算守卫只提醒，不会自动停止发送。')
  })

  it('exceeded: 到达上限口径 + 只提醒不阻断', () => {
    const { budgetStatusText } = setup({ level: 'exceeded', todayCostUsd: 10, dailyLimitUsd: 10, remainingUsd: 0 })
    expect(budgetStatusText.value).toBe('今日已用 $10.00，已到达日预算 $10.00。预算守卫只提醒，不会自动停止发送。')
  })

  it('dailyLimitUsd 为 null 时按 0 口径格式化', () => {
    const { budgetStatusText } = setup({ level: 'ok', todayCostUsd: 0, dailyLimitUsd: null, remainingUsd: null })
    expect(budgetStatusText.value).toBe('今日已用 $0.00，日预算 $0.00（剩余 $0.00）。')
  })
})

describe('useCostBudgetPanel - 上限变更与操作', () => {
  it('null/undefined 清除上限(setDailyLimit(null))', () => {
    const { handleBudgetLimitChange } = setup({ level: 'disabled' })
    handleBudgetLimitChange(null)
    handleBudgetLimitChange(undefined)
    expect(holder.store.setDailyLimit.mock.calls).toEqual([[null], [null]])
  })

  it('非有限数与负数忽略, 有限非负透传', () => {
    const { handleBudgetLimitChange } = setup({ level: 'disabled' })
    handleBudgetLimitChange('abc')
    handleBudgetLimitChange(-1)
    handleBudgetLimitChange('5.5')
    handleBudgetLimitChange(0)
    expect(holder.store.setDailyLimit.mock.calls).toEqual([[5.5], [0]])
  })

  it('handleBudgetDisable 清除上限', () => {
    const { handleBudgetDisable } = setup({ level: 'ok', dailyLimitUsd: 10 })
    handleBudgetDisable()
    expect(holder.store.setDailyLimit).toHaveBeenCalledWith(null)
  })

  it('refreshBudgetStatus 触发 store.refresh', () => {
    const { refreshBudgetStatus } = setup({ level: 'ok' })
    refreshBudgetStatus()
    expect(holder.store.refresh).toHaveBeenCalledTimes(1)
  })

  it('costBudget 实例透出供模板消费(dailyLimitUsd 绑定)', () => {
    const { costBudget } = setup({ level: 'ok', dailyLimitUsd: 7 })
    expect(costBudget).toBe(holder.store)
  })
})
