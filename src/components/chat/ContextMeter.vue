<!--
  上下文用量进度条 (v4.9)

  【为什么需要】
  ContextEngine 三级降级（裁剪 → 摘要 → 中止）已经在跑，但**用户看不见**：
  他不知道还剩多少空间，也不知道模型什么时候开始丢历史。等到 AI 突然忘事
  才反应过来，已经晚了。

  【数据来源优先级】（关键）
  1. 真实 usage：provider 回传的 promptTokens / contextWindow —— 精确
  2. 字符估算：会话消息字符数 / 4 —— 仅作兜底，真实值到了就被覆盖
  界面上必须**标明当前用的是哪种**：拿估算冒充精确，比不显示更糟。

  【交互】
  - 悬停：已用 / 总量 / 百分比 / 数据来源 / 明细
  - 接近上限（≥85%）：变色 + 提示"建议新开对话"
  - 满格（≥95%）：显示"已触发压缩"，点一下可重置计数

  【为什么不直接复用 NovaOrb 的环】
  那是个 28px 的装饰性小环，塞不下数值、悬停明细和重置入口。
  它是"氛围"，这里要的是"仪表" —— 两者并存，各司其职。
-->
<template>
  <div
    class="ctx-meter"
    :class="{ 'is-warn': ratio >= 0.85, 'is-full': ratio >= 0.95 }"
    role="meter"
    :aria-valuenow="percent"
    aria-valuemin="0"
    aria-valuemax="100"
    :title="tooltip"
    data-testid="context-meter"
  >
    <div class="ctx-meter-bar" aria-hidden="true">
      <div class="ctx-meter-fill" :style="{ width: percent + '%' }"></div>
    </div>
    <span class="ctx-meter-label">{{ percent }}%</span>
    <button
      v-if="ratio >= 0.95"
      class="ctx-meter-reset"
      :title="t('chat.ctxResetTitle')"
      @click.stop="emit('reset')"
    >
      {{ t('common.reset') }}
    </button>
  </div>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n';

const { t } = useI18n();

import { computed } from 'vue'

const props = withDefaults(defineProps<{
  /** 已用 token */
  used: number
  /** 窗口容量 token */
  limit: number
  /** 数据来源：exact = provider 真实回传；estimate = 字符估算兜底 */
  source?: 'exact' | 'estimate'
  /** 单轮明细（可选，悬停时展示） */
  promptTokens?: number
  completionTokens?: number
  model?: string
}>(), {
  source: 'estimate',
  promptTokens: 0,
  completionTokens: 0,
  model: '',
})

const emit = defineEmits<{ reset: [] }>()

const ratio = computed(() => {
  if (!props.limit || props.limit <= 0) return 0
  return Math.min(1, Math.max(0, props.used / props.limit))
})

const percent = computed(() => Math.round(ratio.value * 100))

const tooltip = computed(() => {
  const lines = [
    t('chat.ctxUsed', { used: fmt(props.used), limit: fmt(props.limit), percent: percent.value }),
    t('chat.ctxSource', { source: t(props.source === 'exact' ? 'chat.ctxSourceExact' : 'chat.ctxSourceEstimate') }),
  ]
  if (props.source === 'exact' && (props.promptTokens || props.completionTokens)) {
    lines.push(t('chat.ctxTurn', { input: fmt(props.promptTokens), output: fmt(props.completionTokens) }))
  }
  if (props.model) lines.push(t('chat.ctxModel', { model: props.model }))
  if (ratio.value >= 0.95) {
    lines.push('', t('chat.ctxNearLimit'))
  } else if (ratio.value >= 0.85) {
    lines.push('', t('chat.ctxOver85'))
  }
  return lines.join('\n')
})

function fmt(n: number): string {
  if (!Number.isFinite(n)) return '0'
  if (n >= 1000) return `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k`
  return String(Math.round(n))
}
</script>

<style scoped lang="scss">
.ctx-meter {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 24px;
  padding: 0 8px;
  border: 1px solid var(--border-base);
  border-radius: var(--radius-pill);
  background: transparent;
  cursor: default;
  flex-shrink: 0;
}

.ctx-meter-bar {
  width: 48px;
  height: 4px;
  border-radius: 2px;
  background: var(--bg-hover);
  overflow: hidden;
}

.ctx-meter-fill {
  height: 100%;
  border-radius: 2px;
  background: var(--accent-base);
  transition: width 0.3s ease, background-color 0.3s ease;
}

.ctx-meter-label {
  font-size: var(--font-size-caption-2);
  font-variant-numeric: tabular-nums;
  color: var(--fg-tertiary);
}

/* 接近上限：橙 */
.ctx-meter.is-warn {
  border-color: var(--warning);
  .ctx-meter-fill { background: var(--warning); }
  .ctx-meter-label { color: var(--warning); }
}

/* 满格：红 + 给重置入口 */
.ctx-meter.is-full {
  border-color: var(--danger);
  .ctx-meter-fill { background: var(--danger); }
  .ctx-meter-label { color: var(--danger); }
}

.ctx-meter-reset {
  padding: 0 6px;
  font-size: var(--font-size-caption-2);
  color: var(--danger);
  background: transparent;
  border: 1px solid var(--danger);
  border-radius: var(--radius-pill);
  cursor: pointer;
  line-height: 16px;

  &:hover { background: color-mix(in srgb, var(--danger) 12%, transparent); }
}
</style>
