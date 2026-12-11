/**
 * 成本预算守卫 v1 单元测试
 *
 * 覆盖两层：
 * 1. 纯函数：computeBudgetStatus 分级/剩余/比例、formatUsd 格式化、常量
 * 2. store：日上限持久化（config KV）、chat:usage 触发刷新、静默降级
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import {
  BUDGET_LIMIT_CONFIG_KEY,
  BUDGET_WARNING_RATIO,
  computeBudgetStatus,
  formatUsd,
  useCostBudgetStore,
} from '../../src/stores/costBudget';

interface ElectronMockOptions {
  limitValue?: unknown;
  costTodayValues?: unknown[];
}

function makeElectronMock(options: ElectronMockOptions = {}) {
  const calls: Array<{ api: string; args: unknown[] }> = [];
  const usageCallbacks: Array<(data: unknown) => void> = [];
  const costTodayValues = options.costTodayValues ?? [{ totalCostUsd: 0 }];
  let costIndex = 0;
  const mock: Record<string, unknown> = {
    insight: {
      costToday: async (...args: unknown[]) => {
        calls.push({ api: 'insight.costToday', args });
        const value = costTodayValues[Math.min(costIndex, costTodayValues.length - 1)];
        costIndex += 1;
        return { success: true, data: value };
      },
    },
    config: {
      get: async (key: string) => {
        calls.push({ api: 'config.get', args: [key] });
        return { success: true, data: options.limitValue };
      },
      set: async (key: string, value: unknown) => {
        calls.push({ api: 'config.set', args: [key, value] });
        return { success: true, data: true };
      },
    },
    chat: {
      onUsage: (callback: (data: unknown) => void) => {
        calls.push({ api: 'chat.onUsage', args: [] });
        usageCallbacks.push(callback);
        return () => {
          const idx = usageCallbacks.indexOf(callback);
          if (idx >= 0) usageCallbacks.splice(idx, 1);
        };
      },
    },
  };
  return { mock, calls, usageCallbacks };
}

function flushAsync(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function countCalls(calls: Array<{ api: string }>, api: string): number {
  return calls.filter((c) => c.api === api).length;
}

describe('budget status pure functions', () => {
  it('treats null/NaN/negative limits as disabled', () => {
    for (const limit of [null, Number.NaN, -2]) {
      const s = computeBudgetStatus(1.5, limit);
      expect(s.level).toBe('disabled');
      expect(s.remainingUsd).toBeNull();
      expect(s.ratio).toBeNull();
      expect(s.dailyLimitUsd).toBeNull();
    }
  });

  it('classifies ok / warning / exceeded by ratio', () => {
    expect(computeBudgetStatus(0.5, 10).level).toBe('ok');
    expect(computeBudgetStatus(8, 10).level).toBe('warning');
    expect(computeBudgetStatus(9.99, 10).level).toBe('warning');
    expect(computeBudgetStatus(10, 10).level).toBe('exceeded');
    expect(computeBudgetStatus(12.5, 10).level).toBe('exceeded');
  });

  it('treats a zero limit as reached-on-any-spend', () => {
    expect(computeBudgetStatus(0, 0).level).toBe('ok');
    expect(computeBudgetStatus(0.01, 0).level).toBe('exceeded');
  });

  it('clamps invalid costs to zero', () => {
    const nan = computeBudgetStatus(Number.NaN, 10);
    expect(nan.todayCostUsd).toBe(0);
    expect(nan.level).toBe('ok');
    const neg = computeBudgetStatus(-3, 10);
    expect(neg.todayCostUsd).toBe(0);
    expect(neg.level).toBe('ok');
  });

  it('computes remaining and ratio, flooring remaining at zero', () => {
    const s = computeBudgetStatus(0.42, 1);
    expect(s.remainingUsd).toBeCloseTo(0.58, 10);
    expect(s.ratio).toBeCloseTo(0.42, 10);
    const over = computeBudgetStatus(5, 2);
    expect(over.remainingUsd).toBe(0);
    expect(over.ratio).toBeCloseTo(2.5, 10);
    const disabled = computeBudgetStatus(1, null);
    expect(disabled.remainingUsd).toBeNull();
  });

  it('formats USD amounts without persistent $0.00', () => {
    expect(formatUsd(0)).toBe('$0.00');
    expect(formatUsd(1.5)).toBe('$1.50');
    expect(formatUsd(0.42)).toBe('$0.42');
    expect(formatUsd(0.004)).toBe('$0.0040');
    expect(formatUsd(Number.NaN)).toBe('$0.00');
    expect(formatUsd(-1)).toBe('$0.00');
  });

  it('exposes the shared warning ratio and config key', () => {
    expect(BUDGET_WARNING_RATIO).toBe(0.8);
    expect(BUDGET_LIMIT_CONFIG_KEY).toBe('cost.budget.dailyLimitUsd');
  });
});

describe('cost budget store', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  afterEach(() => {
    delete (window as any).electronAPI;
  });

  it('loads persisted limit and today cost on init', async () => {
    const { mock, calls } = makeElectronMock({ limitValue: 2, costTodayValues: [{ totalCostUsd: 1.7 }] });
    (window as any).electronAPI = mock;
    const store = useCostBudgetStore();
    await flushAsync();
    expect(store.status.level).toBe('warning');
    expect(store.todayCostUsd).toBe(1.7);
    expect(store.dailyLimitUsd).toBe(2);
    expect(calls.some((c) => c.api === 'config.get' && c.args[0] === BUDGET_LIMIT_CONFIG_KEY)).toBe(true);
    expect(countCalls(calls, 'insight.costToday')).toBe(1);
  });

  it('persists a new limit through config.set and updates status', async () => {
    const { mock, calls } = makeElectronMock({ limitValue: null, costTodayValues: [{ totalCostUsd: 0.9 }] });
    (window as any).electronAPI = mock;
    const store = useCostBudgetStore();
    await flushAsync();
    expect(store.status.level).toBe('disabled');
    expect(await store.setDailyLimit(1)).toBe(true);
    expect(store.dailyLimitUsd).toBe(1);
    expect(store.status.level).toBe('warning');
    expect(calls.some((c) => c.api === 'config.set' && c.args[0] === BUDGET_LIMIT_CONFIG_KEY && c.args[1] === 1)).toBe(true);
  });

  it('rejects invalid limits and supports clearing to null', async () => {
    const { mock, calls } = makeElectronMock({ limitValue: 3, costTodayValues: [{ totalCostUsd: 0.5 }] });
    (window as any).electronAPI = mock;
    const store = useCostBudgetStore();
    await flushAsync();
    expect(store.dailyLimitUsd).toBe(3);
    expect(await store.setDailyLimit(-1)).toBe(false);
    expect(store.dailyLimitUsd).toBe(3);
    expect(await store.setDailyLimit(null)).toBe(true);
    expect(store.dailyLimitUsd).toBeNull();
    expect(store.status.level).toBe('disabled');
    expect(calls.some((c) => c.api === 'config.set' && c.args[0] === BUDGET_LIMIT_CONFIG_KEY && c.args[1] === null)).toBe(true);
  });

  it('refreshes today cost when chat usage events arrive', async () => {
    const { mock, calls, usageCallbacks } = makeElectronMock({
      limitValue: 5,
      costTodayValues: [{ totalCostUsd: 0.1 }, { totalCostUsd: 0.3 }],
    });
    (window as any).electronAPI = mock;
    const store = useCostBudgetStore();
    await flushAsync();
    expect(store.todayCostUsd).toBe(0.1);
    expect(usageCallbacks.length).toBe(1);
    usageCallbacks[0]?.({ conversationId: 'c1', usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15, model: 'model-a' } });
    await flushAsync();
    await flushAsync();
    expect(store.todayCostUsd).toBe(0.3);
    expect(countCalls(calls, 'insight.costToday')).toBe(2);
  });

  it('degrades silently without electronAPI and on malformed payloads', async () => {
    const store = useCostBudgetStore();
    await flushAsync();
    expect(store.status.level).toBe('disabled');
    expect(store.todayCostUsd).toBe(0);
    const { mock } = makeElectronMock({ limitValue: null });
    mock.insight = { costToday: async () => ({ success: true, data: { totalCostUsd: 'bad' } }) };
    (window as any).electronAPI = mock;
    await store.refresh();
    expect(store.todayCostUsd).toBe(0);
    expect(await store.setDailyLimit(2)).toBe(true);
    expect(store.dailyLimitUsd).toBe(2);
  });
});
