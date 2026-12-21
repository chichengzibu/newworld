/**
 * New World - 执行模式状态管理 (Pinia Store)
 *
 * 【v4.6 两档收敛，对齐 Codex】
 * 原来 safe / plan / craft 三档里，plan 与 craft 的行为完全相同
 * （ChatManager 对两者都走完整计划确认门），UI 等于给了一个假选项。
 * 现在只保留两档：
 *   · safe  = 纯对话，任何执行路径都不进入
 *   · craft = 允许执行；"问不问"由审批层（ToolGate / commandDecide /
 *             ApprovalGate 沙箱档位）决定，模式只管开不开执行
 *
 * 删除的死代码：
 *   · checkOperation（IPC execution:mode:check）—— 零组件调用，
 *     其职责已分别由 ToolGate 确认桥、commandDecide 三级判定、RBAC 承担
 *   · ExecutionCheckResult / ExecutionPlan / ExecutionPlanStep / ConfirmDialogState
 *     —— "计划预演"的残留类型，确认流程实际走 chat store 的
 *     pendingTaskPlan + 主进程 requestPlanConfirmation
 */

import { defineStore } from 'pinia';
import { ref, computed } from 'vue';
import i18n from '@/locales';

/** 【v4.6】两档。历史 'plan' 由主进程归一化为 'craft'。 */
export type ExecutionMode = 'safe' | 'craft';

export interface ExecutionModeConfig {
  mode: ExecutionMode;
  name: string;
  description: string;
  icon: string;
}

// 【inc-427】EXECUTION_MODE_LIST 移入 store 内部 computed（i18n.global.t 语言切换响应式）;
// 模块级导出全仓零消费方, 删除; 文案统一走 executionMode.safe/craft/safeDesc/craftDesc 键
// （原 safe 描述与语言包 safeDesc 同义, 归一为单一事实源）。

const electronAPI = window.electronAPI as any;

export const useExecutionModeStore = defineStore('executionMode', () => {
  // 【inc-201】fail-safe 默认: fetchMode 返回前一律按纯对话对待。
  // 此前默认 craft: 启动窗口(持久值未回)执行开关会误亮, 而 UI 上切到 craft
  // 需要二次确认, 默认值却跳过了这道确认, 口径不一致。
  const currentMode = ref<ExecutionMode>('safe');
  const loading = ref(false);

  const EXECUTION_MODE_LIST = computed<ExecutionModeConfig[]>(() => [
    {
      mode: 'safe',
      name: i18n.global.t('executionMode.safe'),
      description: i18n.global.t('executionMode.safeDesc'),
      icon: 'Lock',
    },
    {
      mode: 'craft',
      name: i18n.global.t('executionMode.craft'),
      description: i18n.global.t('executionMode.craftDesc'),
      icon: 'Unlock',
    },
  ]);

  const currentModeConfig = computed(() =>
    EXECUTION_MODE_LIST.value.find(m => m.mode === currentMode.value)
  );

  /** 是否允许执行（safe 时 false） */
  const allowExecution = computed(() => currentMode.value === 'craft');

  async function fetchMode(): Promise<void> {
    loading.value = true;
    try {
      const result = await electronAPI?.execution?.getMode();
      if (result?.success && result.data) {
        // 主进程已做归一化；这里反向严格归一: 只认 'craft' 为执行档,
        // 其余(旧值/非法值/意外形状)一律落纯对话, 与默认值同 fail-safe 口径
        currentMode.value = result.data === 'craft' ? 'craft' : 'safe';
      }
    } catch (err) {
      console.error('[ExecutionModeStore] 获取执行模式失败:', err);
    } finally {
      loading.value = false;
    }
  }

  async function setMode(mode: ExecutionMode): Promise<boolean> {
    try {
      const result = await electronAPI?.execution?.setMode(mode);
      if (result?.success) {
        currentMode.value = mode;
        return true;
      }
    } catch (err) {
      console.error('[ExecutionModeStore] 设置执行模式失败:', err);
    }
    return false;
  }

  return {
    currentMode,
    currentModeConfig,
    allowExecution,
    loading,
    fetchMode,
    setMode,
    EXECUTION_MODE_LIST
  };
});
