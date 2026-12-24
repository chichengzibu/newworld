<template>
  <!--
    【inc-430】回退 UX 三合一(全部 store 驱动,挂一次即可):
      1. 确认对话框  —— pendingRewind 非空时弹出;如实陈述折叠什么/保留什么/副作用不回滚。
      2. 撤销 toast  —— lastRewindInfo 非空且撤销窗 > 0 时右下角滑入;进度条 = 剩余时间;
                        窗口结束/撤销/分叉/会话切换后消失(undo 只对发生回退的会话有意义)。
      3. 检查点历史对话框 —— showCheckpointHistory 控制;全量安全点列表 + 逐行回退/分叉。
    动效契约:确认框 pop 180ms(el-dialog 默认过渡承载);toast 右滑入 + 进度条 =
    「可反悔,窗口有限」。reduced-motion 下静态呈现。
  -->
  <div class="rewind-ux">
    <!-- ═══ 1. 回退确认对话框 ═══ -->
    <el-dialog
      v-model="confirmVisible"
      :title="t('chat.rewindConfirmTitle')"
      width="440px"
      align-center
      append-to-body
    >
      <div v-if="pendingCkpt" class="rw-confirm">
        <p class="rw-confirm-body">{{ t('chat.rewindConfirmBody', { n: foldedPreview.items.length }) }}</p>
        <div class="rw-confirm-sec">
          <div class="rw-confirm-sec-title">{{ t('chat.rewindConfirmFolded') }}</div>
          <div v-for="item in foldedPreview.items" :key="item.id" class="rw-confirm-li">
            <span class="dot warn" aria-hidden="true"></span>
            <span class="rw-li-role">{{ item.role === 'user' ? t('chat.quotedYou') : 'AI' }}</span>
            <span class="rw-li-text">{{ item.text }}</span>
          </div>
          <div v-if="foldedPreview.more > 0" class="rw-confirm-more">…{{ t('chat.rewindConfirmFolded') }} +{{ foldedPreview.more }}</div>
        </div>
        <div class="rw-confirm-sec">
          <div class="rw-confirm-sec-title">{{ t('chat.rewindConfirmKeep') }}</div>
          <div class="rw-confirm-li">
            <span class="dot ok" aria-hidden="true"></span>
            <span class="rw-li-text">{{ t('chat.rewindConfirmKeepHint', { n: keptCount }) }}</span>
          </div>
        </div>
      </div>
      <template #footer>
        <el-button @click="store.cancelPendingRewind()">{{ t('common.cancel') }}</el-button>
        <el-button type="primary" @click="store.confirmPendingRewind()">{{ t('common.confirm') }}</el-button>
      </template>
    </el-dialog>

    <!-- ═══ 2. 撤销 toast(右下角,进度条 = 剩余撤销窗) ═══ -->
    <Transition name="rw-toast">
      <div v-if="toastVisible && lastInfo" class="rw-toast" role="status">
        <span class="rw-toast-bar" aria-hidden="true"></span>
        <div class="rw-toast-body">
          <div class="rw-toast-title">{{ t('chat.undoToastBody', { n: lastInfo.foldedCount }) }}</div>
          <div class="rw-toast-hint">{{ t('chat.undoToastHint') }} · {{ Math.ceil(remainingMs / 1000) }}s</div>
          <div class="rw-toast-progress" aria-hidden="true">
            <div class="rw-toast-progress-fill" :style="{ width: progressPct + '%' }"></div>
          </div>
        </div>
        <div class="rw-toast-acts">
          <el-button size="small" type="primary" @click="handleUndo">{{ t('chat.undoBtn') }}</el-button>
          <el-button size="small" @click="handleToastFork">{{ t('chat.forkFromHere') }}</el-button>
          <el-button size="small" text circle @click="store.clearLastRewindInfo()" :aria-label="t('common.close')">
            <el-icon><Close /></el-icon>
          </el-button>
        </div>
      </div>
    </Transition>

    <!-- ═══ 3. 检查点历史对话框 ═══ -->
    <el-dialog
      v-model="historyVisible"
      :title="t('chat.checkpointHistoryTitle')"
      width="520px"
      align-center
      append-to-body
    >
      <div v-if="store.checkpoints.length === 0" class="rw-history-empty">
        {{ t('chat.checkpointHistoryEmpty') }}
      </div>
      <div v-else class="rw-history-list">
        <div
          v-for="cp in store.checkpoints"
          :key="cp.id"
          class="rw-history-row"
          :class="{ 'is-current': cp.id === currentRewindCheckpointId, 'is-anchorless': !cp.anchorMessageId }"
        >
          <span class="ckpt-diamond" :class="{ filled: cp.guardsSideEffect }" aria-hidden="true"></span>
          <div class="rw-history-main">
            <div class="rw-history-title">
              {{ t('chat.checkpointHistoryItem', { n: cp.iteration, time: historyTs(cp) }) }}
              <el-tag v-if="cp.id === currentRewindCheckpointId" size="small" type="warning" class="rw-current-tag">
                {{ t('chat.ghostTag') }}
              </el-tag>
            </div>
            <div class="rw-history-sub">
              <template v-if="cp.pendingTools.length > 0">
                {{ t('chat.checkpointHistoryTools', { tools: cp.pendingTools.join(' · ') }) }}
              </template>
              <template v-else>{{ t('chat.checkpointHistoryNoTools') }}</template>
            </div>
          </div>
          <div class="rw-history-acts">
            <el-button
              size="small"
              :disabled="running || !cp.anchorMessageId"
              @click="historyRewind(cp)"
            >
{{ t('chat.checkpointRewindAction') }}
</el-button>
            <el-button
              size="small"
              :disabled="running || !cp.anchorMessageId"
              @click="historyFork(cp)"
            >
{{ t('chat.checkpointForkAction') }}
</el-button>
          </div>
        </div>
      </div>
      <template #footer>
        <el-button @click="store.closeCheckpointHistory()">{{ t('common.close') }}</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { Close } from '@element-plus/icons-vue';
import { useChatStore } from '@/stores/chat';
import type { CheckpointSummary } from '@/types/electron-api';

const store = useChatStore();
const { t } = useI18n();

const running = computed(() => store.sending || store.isGenerating);

// ===== 1. 确认对话框 =====
const confirmVisible = computed({
  get: () => store.pendingRewind !== null,
  set: (v: boolean) => { if (!v) store.cancelPendingRewind(); },
});

const pendingCkpt = computed(() => store.pendingRewind);

/** 确认框的折叠预览:锚点之后的全部消息(回退时刻即折叠它们),最多列 4 条 */
const foldedPreview = computed(() => {
  const cp = pendingCkpt.value;
  const conv = store.currentConversation;
  if (!cp || !cp.anchorMessageId || !conv) return { items: [] as Array<{ id: string; role: string; text: string }>, more: 0 };
  const idx = conv.messages.findIndex((m) => m.id === cp.anchorMessageId);
  if (idx < 0) return { items: [], more: 0 };
  const after = conv.messages.slice(idx + 1);
  const items = after.slice(0, 4).map((m) => ({
    id: m.id,
    role: m.role,
    text: (m.content || '').replace(/\s+/g, ' ').slice(0, 42) + ((m.content || '').length > 42 ? '…' : ''),
  }));
  return { items, more: Math.max(0, after.length - items.length) };
});

const keptCount = computed(() => {
  const cp = pendingCkpt.value;
  const conv = store.currentConversation;
  if (!cp || !cp.anchorMessageId || !conv) return 0;
  const idx = conv.messages.findIndex((m) => m.id === cp.anchorMessageId);
  return idx < 0 ? 0 : idx + 1;
});

// ===== 2. 撤销 toast =====
const lastInfo = computed(() => store.lastRewindInfo);
const toastVisible = computed(() => !!lastInfo.value && lastInfo.value.undoSeconds > 0);

const remainingMs = ref(0);
const totalMs = ref(1);
const progressPct = computed(() => (totalMs.value > 0 ? Math.max(0, Math.min(100, (remainingMs.value / totalMs.value) * 100)) : 0));

let toastTimer: ReturnType<typeof setInterval> | null = null;

function stopToastTimer(): void {
  if (toastTimer) {
    clearInterval(toastTimer);
    toastTimer = null;
  }
}

watch(
  () => store.lastRewindInfo,
  (info) => {
    stopToastTimer();
    if (!info || info.undoSeconds <= 0) return;
    totalMs.value = info.undoSeconds * 1000;
    remainingMs.value = totalMs.value;
    // 100ms 粒度足够进度条平滑;到期清状态(下次回退重新开窗)
    toastTimer = setInterval(() => {
      remainingMs.value = Math.max(0, remainingMs.value - 100);
      if (remainingMs.value <= 0) {
        stopToastTimer();
        store.clearLastRewindInfo();
      }
    }, 100);
  },
  { immediate: true },
);

// 会话切换后 undo 只对原会话有意义(store.undoRewind 作用于当前会话),
// 故切换即收窗 —— 宁可少一次反悔机会,不可撤销错会话。
watch(() => store.currentConversationId, () => {
  stopToastTimer();
  if (store.lastRewindInfo) store.clearLastRewindInfo();
});

onUnmounted(stopToastTimer);

async function handleUndo(): Promise<void> {
  stopToastTimer();
  await store.undoRewind();
  store.clearLastRewindInfo();
}

async function handleToastFork(): Promise<void> {
  const info = lastInfo.value;
  stopToastTimer();
  store.clearLastRewindInfo();
  if (!info) return;
  const cp = store.checkpoints.find((c) => c.id === info.checkpointId);
  if (cp) await store.forkFromCheckpoint(cp);
}

// ===== 3. 检查点历史对话框 =====
const historyVisible = computed({
  get: () => store.showCheckpointHistory,
  set: (v: boolean) => { if (!v) store.closeCheckpointHistory(); },
});

const currentRewindCheckpointId = computed(() => store.currentConversation?.rewindTo?.checkpointId ?? '');

function historyTs(cp: CheckpointSummary): string {
  if (!cp.ts) return `#${cp.id.split('#')[1] ?? ''}`;
  const d = new Date(cp.ts);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function historyRewind(cp: CheckpointSummary): void {
  store.closeCheckpointHistory();
  store.requestRewind(cp);
}

async function historyFork(cp: CheckpointSummary): Promise<void> {
  store.closeCheckpointHistory();
  await store.forkFromCheckpoint(cp);
}
</script>

<style scoped>
.rewind-ux {
  /* 挂载容器无布局;三个浮层各自定位 */
}

/* ===== 确认框 ===== */
.rw-confirm-body {
  margin: 0 0 var(--space-3);
  font-size: var(--font-size-callout);
  line-height: 1.6;
  color: var(--fg-secondary);
}

.rw-confirm-sec + .rw-confirm-sec {
  margin-top: var(--space-3);
}

.rw-confirm-sec-title {
  font-size: var(--font-size-caption-1);
  font-weight: 600;
  color: var(--fg-primary);
  margin-bottom: 6px;
}

.rw-confirm-li {
  display: flex;
  align-items: baseline;
  gap: 6px;
  font-size: var(--font-size-caption-1);
  color: var(--fg-secondary);
  padding: 2px 0;
}

.rw-confirm-li .dot {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  flex: none;
  align-self: center;
}

.rw-confirm-li .dot.warn { background: var(--accent-base); }
.rw-confirm-li .dot.ok { background: var(--fg-quaternary); }

.rw-li-role {
  flex: none;
  font-size: var(--font-size-caption-2);
  color: var(--fg-tertiary);
}

.rw-li-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rw-confirm-more {
  font-size: var(--font-size-caption-2);
  color: var(--fg-tertiary);
  padding: 2px 0 2px 11px;
}

/* ===== 撤销 toast ===== */
.rw-toast {
  position: fixed;
  right: 24px;
  bottom: 24px;
  z-index: 3000;
  display: flex;
  align-items: stretch;
  gap: 10px;
  max-width: 380px;
  padding: 10px 12px 10px 14px;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  background: var(--bg-elevated);
  box-shadow: 0 8px 24px rgba(31, 30, 27, 0.12);
  overflow: hidden;
}

.rw-toast-bar {
  position: absolute;
  left: 0;
  top: 0;
  bottom: 0;
  width: 3px;
  background: var(--accent-base);
}

.rw-toast-body {
  min-width: 0;
}

.rw-toast-title {
  font-size: var(--font-size-callout);
  font-weight: 600;
  color: var(--fg-primary);
}

.rw-toast-hint {
  font-size: var(--font-size-caption-2);
  color: var(--fg-tertiary);
  margin-top: 2px;
}

.rw-toast-progress {
  height: 2px;
  margin-top: 6px;
  border-radius: 1px;
  background: var(--bg-tertiary);
  overflow: hidden;
}

.rw-toast-progress-fill {
  height: 100%;
  background: var(--accent-base);
  transition: width 100ms linear;
}

.rw-toast-acts {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: none;
}

.rw-toast-enter-active {
  transition: transform 240ms var(--ease-spring-soft), opacity 240ms var(--ease-enter);
}
.rw-toast-enter-from {
  transform: translateX(24px);
  opacity: 0;
}
.rw-toast-leave-active {
  transition: transform 150ms var(--ease-exit), opacity 150ms var(--ease-exit);
}
.rw-toast-leave-to {
  transform: translateX(24px);
  opacity: 0;
}

/* ===== 检查点历史 ===== */
.rw-history-empty {
  padding: 24px 0;
  text-align: center;
  font-size: var(--font-size-callout);
  color: var(--fg-tertiary);
}

.rw-history-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-height: 50vh;
  overflow-y: auto;
}

.rw-history-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 10px;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
  background: var(--bg-base);
}

.rw-history-row.is-current {
  border-color: var(--accent-subtle);
  background: var(--accent-soft);
}

.rw-history-row.is-anchorless {
  opacity: 0.55;
}

.rw-history-row .ckpt-diamond {
  width: 7px;
  height: 7px;
  transform: rotate(45deg);
  border: 1.5px solid var(--accent-base);
  border-radius: 1px;
  flex: none;
}

.rw-history-row .ckpt-diamond.filled {
  background: var(--accent-base);
}

.rw-history-main {
  min-width: 0;
  flex: 1;
}

.rw-history-title {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: var(--font-size-callout);
  color: var(--fg-primary);
}

.rw-current-tag {
  transform: scale(0.9);
}

.rw-history-sub {
  font-size: var(--font-size-caption-2);
  color: var(--fg-tertiary);
  margin-top: 2px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rw-history-acts {
  display: flex;
  gap: 6px;
  flex: none;
}

@media (prefers-reduced-motion: reduce) {
  .rw-toast-progress-fill {
    transition: none;
  }
  .rw-toast-enter-active,
  .rw-toast-leave-active {
    transition: none;
  }
}
</style>
