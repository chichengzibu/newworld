/**
 * New World - Agent / AgentTypes
 *
 * Shared internal types for the Agent domain. Kept separate from contracts/types.ts
 * so contract surface stays small and internal evolution does not break consumers.
 *
 * 【v4.8 收敛】原文件另有 ThinkingStep / ThinkingContext / AgentMetricsSnapshot /
 * AgentDecisionRecord / AgentCheckpointState / SubAgentSpec 六个类型，它们都是
 * AgentBrainImpl 配套模块（AgentConfig/AgentLogger/AgentMetrics/AgentEventBus）
 * 使用的。stub 与那四个模块删除后，这六个类型零引用，一并清掉。
 * 现在只保留 ToolMetadata —— 它被所有工具（BrowserTool/ScreenTool/BashTool…）
 * 用来声明自己的元信息，是活的。
 */

export interface ToolMetadata {
  name: string
  description: string
  parametersJson: Record<string, unknown>
  /** Whether invocation must pass permission gate */
  requiresPermission: boolean
  /**
   * Whether re-running an interrupted invocation can change external state.
   *
   * Missing means unknown and is treated as true by the run loop. Read-only
   * tools must opt in with false so checkpoint recovery can safely retry them.
   */
  sideEffect?: boolean
  /** Owning domain (used for routing / RBAC display) */
  domain?: string
}
