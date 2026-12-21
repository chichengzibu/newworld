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
    const source = exact ? t('orb.tooltipSourceExact') : t('orb.tooltipSourceEstimated');
    const lines = [
      t('orb.tooltipStateLine', { state: t(orbStore.statusText) }),
      t('orb.tooltipBreathLine', { seconds: (orbStore.breathDuration / 1000).toFixed(2) }),
      t('orb.tooltipNeuralLine', { pct: Math.round(orbStore.activity * 100) }),
      t('orb.tooltipRateLine', { rate: orbStore.tokenRate, source }),
      t('orb.tooltipContextLine', { pct: ctx, tokens: orbStore.tokenCount }),
    ];
    if (exact) {
      lines.push(t('orb.tooltipIOLine', { input: orbStore.exactPromptTokens, output: orbStore.exactCompletionTokens }));
      // 只在 provider 真回传时显示 —— 没有数据就别拿估算值冒充
      if (orbStore.exactReasoningTokens > 0) lines.push(t('orb.tooltipThinkingLine', { tokens: orbStore.exactReasoningTokens }));
      if (orbStore.usageModel) lines.push(t('orb.tooltipModelLine', { model: orbStore.usageModel }));
    }
    return lines.join('\n');
  });

  const greetingText = computed(() => {
    const hour = new Date().getHours()
    if (hour < 6) return t('chat.greetingSmallHours')
    if (hour < 12) return t('chat.greetingMorning')
    if (hour < 14) return t('chat.greetingNoon')
    if (hour < 18) return t('chat.greetingAfternoon')
    if (hour < 22) return t('chat.greetingEvening')
    return t('chat.greetingLateNight')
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
