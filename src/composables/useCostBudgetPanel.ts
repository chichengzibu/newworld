/**
 * New World - 成本预算面板簇(自 Settings.vue 抽出)
 *
 * 日预算状态文案(disabled/ok/warning/exceeded 四档,如实标注「只提醒不阻断」)/
 * 上限变更即时生效(null/undefined 清除上限,非有限数与负数忽略)/ 停用 / 手动刷新。
 * costBudget 经 useCostBudgetStore() 在 composable 内获取(与 Settings.vue 同一单例),
 * store 实例一并透出 —— 模板直接消费 costBudget.dailyLimitUsd;
 * 行为与文案口径与抽出源完全一致;模板绑定名保持原样。
 */
import { computed } from 'vue';
import { useCostBudgetStore, formatUsd } from '@/stores/costBudget';

export function useCostBudgetPanel() {
  const costBudget = useCostBudgetStore();

  // ===== 成本预算 v1：日上限即时生效；状态行如实标注「只提醒不阻断」 =====
  const budgetStatusText = computed(() => {
    const s = costBudget.status;
    if (s.level === 'disabled') return '日预算未启用。设置上限后，当日记账成本接近或到达上限时，聊天工具条会出现提醒 pill。';
    const used = formatUsd(s.todayCostUsd);
    const limit = formatUsd(s.dailyLimitUsd ?? 0);
    const remaining = formatUsd(s.remainingUsd ?? 0);
    if (s.level === 'exceeded') return `今日已用 ${used}，已到达日预算 ${limit}。预算守卫只提醒，不会自动停止发送。`;
    if (s.level === 'warning') return `今日已用 ${used}，接近日预算 ${limit}（剩余 ${remaining}）。预算守卫只提醒，不会自动停止发送。`;
    return `今日已用 ${used}，日预算 ${limit}（剩余 ${remaining}）。`;
  });
  function handleBudgetLimitChange(value: unknown) {
    if (value === null || value === undefined) {
      void costBudget.setDailyLimit(null);
      return;
    }
    const num = Number(value);
    if (Number.isFinite(num) && num >= 0) void costBudget.setDailyLimit(num);
  }
  function handleBudgetDisable() {
    void costBudget.setDailyLimit(null);
  }
  function refreshBudgetStatus() {
    void costBudget.refresh();
  }

  return {
    costBudget,
    budgetStatusText,
    handleBudgetLimitChange,
    handleBudgetDisable,
    refreshBudgetStatus,
  };
}
