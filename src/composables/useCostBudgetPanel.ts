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
import i18n from '@/locales';

export function useCostBudgetPanel() {
  const costBudget = useCostBudgetStore();

  // ===== 成本预算 v1：日上限即时生效；状态行如实标注「只提醒不阻断」 =====
  const budgetStatusText = computed(() => {
    const s = costBudget.status;
    if (s.level === 'disabled') return i18n.global.t('costBudget.statusDisabled');
    const used = formatUsd(s.todayCostUsd);
    const limit = formatUsd(s.dailyLimitUsd ?? 0);
    const remaining = formatUsd(s.remainingUsd ?? 0);
    if (s.level === 'exceeded') return i18n.global.t('costBudget.statusExceeded', { used, limit });
    if (s.level === 'warning') return i18n.global.t('costBudget.statusWarning', { used, limit, remaining });
    return i18n.global.t('costBudget.statusOk', { used, limit, remaining });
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
