/**
 * New World - 诊断历史对比面: 相邻诊断运行的 findings 差分(inc-355)
 *
 * SonarQube 分析间比较语义(官方文档 2026-12-14 活体取证):
 *   - added(新增检测): next 有而 prev 无 —— current issue has no match in the previous analysis;
 *   - removed(已修复): prev 有而 next 无 —— 修复状态由比较自动判定, 非用户选择;
 *   - 两者皆有 = still present(匹配保留)。
 *
 * checkId 是 finding 的身份键(SonarQube rule 等价); 复发语义: 消失后复现
 * 按新增重新计(per-transition 差分诚实呈现, 与 SonarQube reopen 一致)。
 */

/** 参与差分的 finding 身份形状(仅消费 checkId; 具体类型经结构子类型兼容)。 */
export interface HistoryDiffItem {
  checkId: string;
}

/** 相邻运行差分结果: added = 较上次新增, removed = 较上次已修复。 */
export interface HistoryDiffResult<T extends HistoryDiffItem = HistoryDiffItem> {
  added: T[];
  removed: T[];
}

/**
 * 按 checkId 做相邻运行集合差(泛型保留元素类型; 保持输入顺序, 不改动入参):
 * - added: next 中 checkId 不在 prev 的;
 * - removed: prev 中 checkId 不在 next 的。
 */
export function diffFindingsByCheckId<T extends HistoryDiffItem>(
  prev: readonly T[],
  next: readonly T[],
): HistoryDiffResult<T> {
  const prevIds = new Set(prev.map((f) => f.checkId));
  const nextIds = new Set(next.map((f) => f.checkId));
  return {
    added: next.filter((f) => !prevIds.has(f.checkId)),
    removed: prev.filter((f) => !nextIds.has(f.checkId)),
  };
}