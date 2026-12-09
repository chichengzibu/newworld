/**
 * New World - 成本预算守卫（Budget Guard v1，只提醒不阻断）
 *
 * 【口径】今日成本以主进程 CostTracker 账本为准（insight:cost:today，
 * 与 Orb 遥测、洞察面板同源）；未配置定价的模型按 $0 计。
 * 本 store 只负责：日上限持久化（config KV）、状态计算、刷新触发
 * （chat:usage 事件）。
 *
 * 【语义】到达上限只提醒，不自动停止发送 —— 强制语义（阻断/确认）
 * 留给 v2，不在 v1 假装存在。
 */

import { defineStore } from 'pinia';
import { computed, ref } from 'vue';

export type BudgetLevel = 'disabled' | 'ok' | 'warning' | 'exceeded';

/** 到达上限的这一比例即提醒；到达 1 为「exceeded」。 */
export const BUDGET_WARNING_RATIO = 0.8;

/** 日上限持久化键（config KV）；值 null 表示未启用预算守卫。 */
export const BUDGET_LIMIT_CONFIG_KEY = 'cost.budget.dailyLimitUsd';

export interface BudgetStatus {
  level: BudgetLevel;
  /** 今日实际已记账成本（USD）。 */
  todayCostUsd: number;
  /** 日上限（USD）；null 表示未启用。 */
  dailyLimitUsd: number | null;
  /** 剩余金额；未启用为 null；到达后为 0。 */
  remainingUsd: number | null;
  /** 已用比例；未启用为 null；可能大于 1。 */
  ratio: number | null;
}

/** 纯计算：由今日成本与上限制定 level/remaining/ratio（不依赖 store/IPC，便于测试）。 */
export function computeBudgetStatus(todayCostUsd: number, dailyLimitUsd: number | null): BudgetStatus {
  const cost = Number.isFinite(todayCostUsd) && todayCostUsd > 0 ? todayCostUsd : 0;
  if (dailyLimitUsd === null || !Number.isFinite(dailyLimitUsd) || dailyLimitUsd < 0) {
    return { level: 'disabled', todayCostUsd: cost, dailyLimitUsd: null, remainingUsd: null, ratio: null };
  }
  // 上限为 0 时按「任何花费都到达」处理；0 花费仍为 ok，避免 0/0。
  const ratio = dailyLimitUsd > 0 ? cost / dailyLimitUsd : (cost > 0 ? Number.POSITIVE_INFINITY : 0);
  const level: BudgetLevel = ratio >= 1 ? 'exceeded' : (ratio >= BUDGET_WARNING_RATIO ? 'warning' : 'ok');
  return {
    level,
    todayCostUsd: cost,
    dailyLimitUsd,
    remainingUsd: Math.max(0, dailyLimitUsd - cost),
    ratio,
  };
}

/** 美元短文本：>=1 美分显示两位小数，更小额显示四位，避免「恒为 $0.00」。 */
export function formatUsd(amount: number): string {
  if (!Number.isFinite(amount) || amount <= 0) return '$0.00';
  return amount >= 0.01 ? `$${amount.toFixed(2)}` : `$${amount.toFixed(4)}`;
}

export const useCostBudgetStore = defineStore('costBudget', () => {
  const dailyLimitUsd = ref<number | null>(null);
  const todayCostUsd = ref(0);

  const status = computed<BudgetStatus>(() => computeBudgetStatus(todayCostUsd.value, dailyLimitUsd.value));

  /** 从主进程账本拉取今日已记账成本；失败静默降级，保持上次已知值。 */
  async function refresh(): Promise<void> {
    if (typeof window === 'undefined') return;
    const costToday = window.electronAPI?.insight?.costToday;
    if (typeof costToday !== 'function') return;
    try {
      const response = await costToday();
      if (!response?.success) return;
      const total = Number(response.data?.totalCostUsd);
      if (Number.isFinite(total) && total >= 0) todayCostUsd.value = total;
    } catch {
      /* 记账读取失败非致命：保持上次已知值 */
    }
  }

  /** 上限归一化：null / 非法 / 负数 -> null（未启用）。 */
  function normalizeLimit(value: unknown): number | null {
    if (value === null || value === undefined) return null;
    const num = Number(value);
    if (!Number.isFinite(num) || num < 0) return null;
    return num;
  }

  async function loadLimit(): Promise<void> {
    if (typeof window === 'undefined') return;
    const configGet = window.electronAPI?.config?.get;
    if (typeof configGet !== 'function') return;
    try {
      const response = await configGet(BUDGET_LIMIT_CONFIG_KEY);
      if (!response?.success) return;
      dailyLimitUsd.value = normalizeLimit(response.data);
    } catch {
      /* 配置读取失败非致命：按未启用处理 */
    }
  }

  /** 写入日上限：先持久化 config KV，成功后才更新内存；失败返回 false。 */
  async function setDailyLimit(value: number | null): Promise<boolean> {
    const normalized = value === null ? null : normalizeLimit(value);
    if (value !== null && normalized === null) return false;
    const configSet = typeof window === 'undefined' ? undefined : window.electronAPI?.config?.set;
    if (typeof configSet === 'function') {
      try {
        const response = await configSet(BUDGET_LIMIT_CONFIG_KEY, normalized);
        if (!response?.success) return false;
      } catch {
        return false;
      }
    }
    dailyLimitUsd.value = normalized;
    return true;
  }

  let unsubscribeUsage: (() => void) | null = null;

  /** 订阅 chat:usage：每条消息记账落地后刷新今日成本。 */
  function startUsageSubscription(): void {
    if (typeof window === 'undefined') return;
    if (unsubscribeUsage) return;
    const onUsage = window.electronAPI?.chat?.onUsage;
    if (typeof onUsage !== 'function') return;
    const result = onUsage(() => {
      void refresh();
    });
    if (typeof result === 'function') unsubscribeUsage = result;
  }

  void loadLimit();
  void refresh();
  startUsageSubscription();

  return { dailyLimitUsd, todayCostUsd, status, refresh, loadLimit, setDailyLimit };
});
