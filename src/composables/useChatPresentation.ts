/**
 * New World - 聊天呈现文案簇(自 Chat.vue 抽出)
 *
 * orbTooltip(生命体征悬浮说明:呼吸周期/神经激活/生成速率/上下文占用;
 * 真实 usage 与流式估算如实区分,思考 token 与模型行只在 provider 真回传时显示)/
 * greetingText(时段问候)/ stepStatusIcon(任务步骤状态 → Element Plus icon 组件)。
 * orbStore 经 useOrbStore() 在 composable 内获取(与 Chat.vue 同一 Pinia 单例,
 * Chat.vue 模板与 NOVA watch 仍直接消费自己的 orbStore 实例);
 * 消息文案经 t 注入 —— 行为与文案口径与抽出源完全一致;模板绑定名保持原样。
 */
import { computed, type Component } from 'vue';
import { CircleCheck, CircleClose, Refresh, Clock } from '@element-plus/icons-vue';
import { useOrbStore } from '@/stores/orb';

export interface UseChatPresentationOptions {
  /** i18n 翻译函数(与 Chat.vue 同一 t 实例)。 */
  t: (key: string, named?: Record<string, unknown>) => string;
}

export function useChatPresentation(options: UseChatPresentationOptions) {
  const { t } = options;
  const orbStore = useOrbStore();

  // NW: 生命体征悬浮说明 — 呼吸快慢/神经放电/token 消耗都有数据含义
  const orbTooltip = computed(() => {
    const ctx = Math.round(orbStore.contextUsage * 100);
    const exact = orbStore.usageSource === 'exact';
    const source = exact ? '真实 usage' : '流式估算';
    const lines = [
      `状态: ${t(orbStore.statusText)}`,
      `呼吸周期: ${(orbStore.breathDuration / 1000).toFixed(2)}s`,
      `神经激活: ${Math.round(orbStore.activity * 100)}%`,
      `生成速率: ${orbStore.tokenRate} tok/s（${source}）`,
      `上下文占用: ${ctx}%（累计 ${orbStore.tokenCount} tokens）`,
    ];
    if (exact) {
      lines.push(`输入: ${orbStore.exactPromptTokens} / 输出: ${orbStore.exactCompletionTokens} tokens`);
      // 只在 provider 真回传时显示 —— 没有数据就别拿估算值冒充
      if (orbStore.exactReasoningTokens > 0) lines.push(`思考: ${orbStore.exactReasoningTokens} tokens`);
      if (orbStore.usageModel) lines.push(`模型: ${orbStore.usageModel}`);
    }
    return lines.join('\n');
  });

  const greetingText = computed(() => {
    const hour = new Date().getHours()
    if (hour < 6) return '夜深了 — 还有我能帮的吗?'
    if (hour < 12) return '早上好'
    if (hour < 14) return '中午好,该吃饭啦'
    if (hour < 18) return '下午好,继续加油'
    if (hour < 22) return '晚上好,辛苦了一天'
    return '深夜了 — 别忘了休息'
  })

  /** 任务步骤状态 → Element Plus icon 组件 */
  function stepStatusIcon(status: string): Component {
    switch (status) {
      case 'success': return CircleCheck
      case 'failed': return CircleClose
      case 'running': return Refresh
      default: return Clock
    }
  }

  return { orbTooltip, greetingText, stepStatusIcon };
}
