<template>
  <!--
    【inc-430】检查点链条带 —— 挂在锚点 assistant 消息上的安全点可见面。
    每个菱形节点 = 一个 run 层 checkpoint 摘要;悬浮浮现「回退到此步 / 从此分叉」。
    运行中禁用入口(副作用提交中的步骤轨不可回退);锚点缺失的摘要不进链条带
    (store 的 checkpointsByAnchor 已过滤)。
    条尾「历史」按钮打开检查点历史对话框(inc-470: 命令面板退役后接管入口,
    与原面板「检查点历史」条目同语义;仅有检查点且非运行中时出现)。
    动效契约:节点入场 scale .6→1 spring 240ms = 「安全点已提交」;
    reduced-motion 下静态呈现。
  -->
  <div v-if="checkpoints.length > 0" class="ckpt-strip" role="group" :aria-label="t('chat.checkpointNode')">
    <div
      v-for="(cp, i) in checkpoints"
      :key="cp.id"
      class="ckpt-node"
      :class="{ 'is-current': cp.id === currentCheckpointId, 'is-disabled': disabled }"
      :style="nodeStyle(i)"
    >
      <el-tooltip :content="nodeTooltip(cp)" placement="top" :show-after="200">
        <span class="ckpt-node-head" tabindex="0">
          <span class="ckpt-diamond" :class="{ filled: cp.guardsSideEffect }" aria-hidden="true"></span>
      <span class="ckpt-ts">{{ tsLabel(cp) }}</span>
          <span v-if="cp.pendingTools.length > 0" class="ckpt-tools">
            {{ cp.pendingTools.slice(0, 2).join(' · ') }}<template v-if="cp.pendingTools.length > 2"> +{{ cp.pendingTools.length - 2 }}</template>
          </span>
        </span>
      </el-tooltip>
      <span v-if="!disabled" class="ckpt-actions">
        <el-tooltip :content="t('chat.rewindToStep')" placement="top">
          <button class="ckpt-act" type="button" @click="emit('rewind', cp)">
            <el-icon><RefreshLeft /></el-icon>
          </button>
        </el-tooltip>
        <el-tooltip :content="t('chat.forkFromHere')" placement="top">
          <button class="ckpt-act" type="button" @click="emit('fork', cp)">
            <el-icon><Share /></el-icon>
          </button>
        </el-tooltip>
      </span>
      <el-tooltip v-else :content="disabledHint" placement="top">
        <span class="ckpt-disabled-hint" aria-hidden="true"></span>
      </el-tooltip>
    </div>
    <!-- inc-470: 检查点历史对话框入口常驻条尾(入口性质,不同于逐节点悬浮动作) -->
    <el-tooltip v-if="!disabled" :content="t('chat.checkpointHistoryTitle')" placement="top">
      <button
        class="ckpt-act ckpt-history-btn"
        type="button"
        :aria-label="t('chat.checkpointHistoryTitle')"
        @click="emit('history')"
      >
        <el-icon><Clock /></el-icon>
      </button>
    </el-tooltip>
  </div>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { RefreshLeft, Share, Clock } from '@element-plus/icons-vue';
import type { CheckpointSummary } from '@/types/electron-api';

defineProps<{
  /** 挂在本消息上的检查点摘要(已按锚点过滤,按事件流顺序) */
  checkpoints: CheckpointSummary[];
  /** 运行中禁用回退入口(副作用提交期间不可回退) */
  disabled?: boolean;
  disabledHint?: string;
  /** 当前回退点检查点 id(节点高亮) */
  currentCheckpointId?: string;
}>();

const emit = defineEmits<{
  (e: 'rewind', cp: CheckpointSummary): void;
  (e: 'fork', cp: CheckpointSummary): void;
  (e: 'history'): void;
}>();

const { t } = useI18n();

function nodeStyle(i: number): Record<string, string> {
  return { animationDelay: `${i * 30}ms` };
}

function tsLabel(cp: CheckpointSummary): string {
  // ts 缺失(极旧事件)降级为只展示事件流序号(id 的 #seq 段)
  if (!cp.ts) {
    const seq = cp.id.split('#')[1];
    return seq ? `#${seq}` : '';
  }
  const d = new Date(cp.ts);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function nodeTooltip(cp: CheckpointSummary): string {
  const base = `${t('chat.checkpointNode')} · ${tsLabel(cp)}`;
  if (cp.pendingTools.length === 0) return `${base} · ${t('chat.checkpointHistoryNoTools')}`;
  return `${base} · ${t('chat.checkpointHistoryTools', { tools: cp.pendingTools.join(' · ') })}`;
}
</script>

<style scoped>
.ckpt-strip {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-sm);
  margin-top: var(--space-sm);
}

.ckpt-node {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 2px 8px 2px 6px;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-pill);
  background: var(--bg-elevated);
  animation: ckpt-node-in 240ms var(--ease-spring-soft) both;
}

.ckpt-node.is-current {
  border-color: var(--accent-subtle);
  background: var(--accent-soft);
}

.ckpt-node-head {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  cursor: default;
  outline: none;
}

.ckpt-diamond {
  width: 7px;
  height: 7px;
  transform: rotate(45deg);
  border: 1.5px solid var(--accent-base);
  border-radius: 1px;
  background: transparent;
  flex: none;
}

.ckpt-diamond.filled {
  background: var(--accent-base);
}

.ckpt-ts {
  font-size: var(--font-size-caption-2);
  color: var(--fg-tertiary);
  font-variant-numeric: tabular-nums;
}

.ckpt-tools {
  font-size: var(--font-size-caption-2);
  color: var(--fg-secondary);
  max-width: 160px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ckpt-actions {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  opacity: 0;
  transition: opacity 150ms var(--ease-enter);
}

.ckpt-node:hover .ckpt-actions,
.ckpt-node:focus-within .ckpt-actions {
  opacity: 1;
}

.ckpt-act {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  padding: 0;
  border: none;
  border-radius: var(--radius-xs);
  background: transparent;
  color: var(--fg-secondary);
  cursor: pointer;
}

.ckpt-act:hover {
  background: var(--accent-soft);
  color: var(--accent-base);
}

/* inc-470: 条尾历史入口 —— 常驻可见(弱化的 tertiary 色),悬浮提亮到品牌色 */
.ckpt-history-btn {
  color: var(--fg-tertiary);
}

.ckpt-history-btn:hover {
  color: var(--accent-base);
}

.ckpt-node.is-disabled .ckpt-node-head {
  opacity: 0.55;
}

.ckpt-disabled-hint {
  display: inline-block;
  width: 12px;
  height: 12px;
}

@keyframes ckpt-node-in {
  from {
    opacity: 0;
    transform: scale(0.6);
  }
  to {
    opacity: 1;
    transform: scale(1);
  }
}

@media (prefers-reduced-motion: reduce) {
  .ckpt-node {
    animation: none;
  }
  .ckpt-actions {
    transition: none;
  }
}
</style>
