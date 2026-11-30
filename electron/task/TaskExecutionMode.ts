/**
 * New World - 任务执行模式定义
 *
 * 【v4.6 收敛：三档 → 两档，对齐 Codex 的两轴模型】
 *
 * 历史问题：safe / plan / craft 三档里，plan 与 craft 的行为完全相同 ——
 * ChatManager 对两者都走完整的计划确认门（`if (mode !== 'safe')`），
 * 而 `EXECUTION_MODE_CONFIGS` 里的 allowExecution / requireConfirmation /
 * highRiskOperations 全仓库零消费。等于 UI 给了用户一个假选项。
 *
 * 现在只保留两档，语义与 Codex 对齐：
 *   · safe  = 纯对话，任何执行路径（agent loop 与旧管道）都不进入
 *   · craft = 允许执行；"要不要问人"由审批层决定，不由模式决定：
 *       - ToolGate 的工具级确认桥（写文件、越界路径）
 *       - commandDecide 的命令三级判定（AUTO / CONFIRM / deny）
 *       - ApprovalGate 的沙箱档位（read-only / workspace / full）
 * 即：**沙箱定边界、审批定交互**，模式只管"开不开执行"这一个开关。
 */

/**
 * 执行模式枚举（两档）
 */
export enum ExecutionMode {
  /** 纯对话模式：拦截所有执行类指令，不进入任何执行路径 */
  SAFE = 'safe',

  /** 执行模式：允许执行，交互频率由审批层决定 */
  CRAFT = 'craft'
}

/** 全部取值（校验 / UI 列表共用单一真源） */
export const EXECUTION_MODES: readonly ExecutionMode[] = [ExecutionMode.SAFE, ExecutionMode.CRAFT]

/** 判定一个任意字符串是否为合法执行模式 */
export function isExecutionMode(v: unknown): v is ExecutionMode {
  return v === ExecutionMode.SAFE || v === ExecutionMode.CRAFT
}

/**
 * 历史值迁移：已持久化的 'plan' 归一到 'craft'。
 *
 * 【为什么归到 craft 而不是 safe】plan 与 craft 的实际行为本来就相同
 * （都执行、都先确认），归到 craft 保持用户可感知行为不变；
 * 归到 safe 会让用户的助手突然不能干活。这是保守迁移。
 */
export function normalizeExecutionMode(raw: unknown): ExecutionMode {
  if (raw === 'plan') return ExecutionMode.CRAFT
  return isExecutionMode(raw) ? raw : ExecutionMode.CRAFT
}
