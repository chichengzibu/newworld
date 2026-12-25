<template>
  <aside
    class="browser-panel"
    :style="{ width: browser.width + 'px' }"
    :aria-label="t('browserPanel.aria')"
  >
    <!-- 拖拽手柄：调整面板宽度 -->
    <div
      class="browser-resize-handle"
      :title="t('browserPanel.resizeHint')"
      @mousedown="onResizeStart"
    />

    <!-- 顶部工具栏：地址栏 + 关闭 -->
    <div class="browser-toolbar">
      <div class="browser-title-row">
        <span class="browser-dot" />
        <span class="browser-title" :title="browser.title || browser.url">
          {{ browser.title || t(browser.backend === 'cdp' ? 'browserPanel.cdpTitle' : 'browserPanel.inAppTitle') }}
        </span>
        <span class="browser-backend-tag" :class="{ 'is-cdp': browser.backend === 'cdp' }">
          {{ browser.backend === 'cdp' ? 'CDP' : t('browserPanel.builtin') }}
        </span>
        <button class="browser-close" :title="t('browserPanel.closePanel')" @click="onClose">✕</button>
      </div>
      <div class="browser-address-row">
        <input
          v-model="addressInput"
          class="browser-address"
          type="text"
          :placeholder="browser.backend === 'cdp' ? t('browserPanel.cdpNavPlaceholder') : t('browserPanel.inAppNavPlaceholder')"
          :disabled="browser.backend === 'cdp'"
          @keydown.enter="onGo"
        />
        <button v-if="browser.backend !== 'cdp'" class="browser-go" :title="t('browserPanel.open')" @click="onGo">{{ t('browserPanel.open') }}</button>
        <button v-else class="browser-go" :title="t('browserPanel.disconnect')" @click="onDisconnectCdp">{{ t('browserPanel.disconnectShort') }}</button>
      </div>
      <!-- CDP 连接控件：仅内置模式显示，折叠式输入 -->
      <div v-if="browser.backend !== 'cdp'" class="browser-cdp-row">
        <input
          v-model="cdpEndpoint"
          class="browser-cdp-input"
          type="text"
          :placeholder="t('browserPanel.cdpPortPlaceholder')"
          @keydown.enter="onConnectCdp"
        />
        <button class="browser-cdp-btn" :title="t('browserPanel.cdpConnectTitle')" @click="onConnectCdp">{{ t('browserPanel.cdpConnect') }}</button>
      </div>
      <div v-if="browser.cdpError" class="browser-cdp-error" :title="browser.cdpError">
        {{ browser.cdpError }}
      </div>
    </div>

    <!-- 内置后端：WebContentsView 的占位宿主，主进程把 view 精确叠在这个矩形上 -->
    <div v-if="browser.backend !== 'cdp'" ref="hostRef" class="browser-host">
      <div v-if="!hasBounds" class="browser-host-placeholder">
        {{ t('browserPanel.preparing') }}
      </div>
    </div>
    <!-- CDP 后端：接管的是用户系统 Chrome 窗口，无法嵌进本面板 -->
    <div v-else class="browser-host browser-host-cdp">
      <div class="browser-cdp-notice">
        <div class="browser-cdp-notice-title">{{ t('browserPanel.cdpActiveTitle') }}</div>
        <p>{{ t('browserPanel.cdpActiveDesc') }}</p>
        <p class="browser-cdp-notice-hint">
          {t('browserPanel.cdpReqSeg1')} <code>--remote-debugging-port=9222</code> {t('browserPanel.cdpReqSeg2')}
          <code>--user-data-dir</code> {t('browserPanel.cdpReqSeg3')}
        </p>
        <button class="browser-cdp-disconnect" @click="onDisconnectCdp">{{ t('browserPanel.cdpDisconnect') }}</button>
      </div>
    </div>

    <!-- 底部状态栏 -->
    <div class="browser-statusbar">
      <span class="browser-status-dot" />
      <span class="browser-status-text">
        {{ browser.backend === 'cdp' ? t('browserPanel.cdpFoot') : t('browserPanel.inAppFoot') }}
      </span>
    </div>
  </aside>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n';

const { t } = useI18n();

import { ref, onMounted, onUnmounted, nextTick, watch } from 'vue';
import { useBrowserStore } from '@/stores/browser';

const browser = useBrowserStore();
const hostRef = ref<HTMLElement | null>(null);
const addressInput = ref('');
const cdpEndpoint = ref('9222');
const hasBounds = ref(false);
let rafId = 0;
let resizeObserver: ResizeObserver | null = null;
let unbindResize: (() => void) | null = null;

/** 测量占位 div 的 CSS 像素矩形 → 主进程换算 zoom 后 setBounds */
function reportBounds(): void {
  if (rafId) return;
  rafId = requestAnimationFrame(() => {
    rafId = 0;
    const el = hostRef.value;
    // CDP 模式接管的是系统 Chrome 窗口，无需给内置 view 定位
    if (!el || !browser.visible || browser.backend === 'cdp') return;
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return;
    void window.electronAPI.browser.setBounds({
      x: r.left,
      y: r.top,
      width: r.width,
      height: r.height,
    }).then((res: { ok?: boolean }) => {
      if (res?.ok) hasBounds.value = true;
    }).catch(() => { /* 主进程尚未就绪，下一次 resize 再试 */ });
  });
}

function onGo(): void {
  const url = addressInput.value.trim();
  if (!url) return;
  void window.electronAPI.browser.go(url);
}

async function onClose(): Promise<void> {
  await window.electronAPI.browser.close();
  browser.hide();
}

async function onConnectCdp(): Promise<void> {
  const endpoint = cdpEndpoint.value.trim() || '9222';
  await browser.connectCdp(endpoint);
}

async function onDisconnectCdp(): Promise<void> {
  await browser.disconnectCdp();
  await nextTick(() => reportBounds());
}

function onResizeStart(e: MouseEvent): void {
  e.preventDefault();
  const startX = e.clientX;
  const startW = browser.width;
  const onMove = (ev: MouseEvent) => browser.setWidth(startW + (startX - ev.clientX));
  const onUp = () => {
    document.removeEventListener('mousemove', onMove);
    document.removeEventListener('mouseup', onUp);
    document.body.style.cursor = '';
  };
  document.body.style.cursor = 'col-resize';
  document.addEventListener('mousemove', onMove);
  document.addEventListener('mouseup', onUp);
}

// 地址栏随导航结果同步（事件订阅在 store 常驻桥里，不在这里）
watch(() => browser.url, (u) => {
  if (u) addressInput.value = u;
}, { immediate: true });

onMounted(() => {
  resizeObserver = new ResizeObserver(() => reportBounds());
  if (hostRef.value) resizeObserver.observe(hostRef.value);
  window.addEventListener('resize', reportBounds);
  unbindResize = () => window.removeEventListener('resize', reportBounds);

  // 初次布局：等 DOM 稳定后测量
  void nextTick(() => reportBounds());
});

watch(() => browser.visible, (v) => {
  if (v) void nextTick(() => reportBounds());
});

onUnmounted(() => {
  if (rafId) cancelAnimationFrame(rafId);
  resizeObserver?.disconnect();
  unbindResize?.();
});
</script>

<style scoped>
.browser-panel {
  position: relative;
  display: flex;
  flex-direction: column;
  flex: 0 0 auto;
  height: 100%;
  min-width: 360px;
  max-width: 1100px;
  background: var(--bg-secondary);
  border-left: 1px solid var(--border-base);
  overflow: hidden;
}

.browser-resize-handle {
  position: absolute;
  left: -3px;
  top: 0;
  bottom: 0;
  width: 6px;
  cursor: col-resize;
  z-index: 5;
}

.browser-toolbar {
  flex: 0 0 auto;
  padding: 8px 10px;
  background: var(--bg-tertiary);
  border-bottom: 1px solid var(--border-base);
}

.browser-title-row {
  display: flex;
  align-items: center;
  gap: 7px;
  margin-bottom: 7px;
}

.browser-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--accent-base);
  flex: 0 0 auto;
}

.browser-title {
  flex: 1;
  min-width: 0;
  font-size: var(--font-size-caption-1);
  color: var(--fg-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.browser-close {
  border: none;
  background: transparent;
  color: var(--fg-tertiary);
  font-size: var(--font-size-callout);
  cursor: pointer;
  padding: 2px 6px;
  border-radius: var(--radius-xs);
}
.browser-close:hover { background: var(--bg-hover); color: var(--fg-primary); }

.browser-address-row {
  display: flex;
  gap: 6px;
}

.browser-address {
  flex: 1;
  min-width: 0;
  height: 26px;
  padding: 0 8px;
  font-size: var(--font-size-caption-1);
  border: 1px solid var(--border-base);
  border-radius: var(--radius-xs);
  background: var(--bg-elevated);
  color: var(--fg-primary);
  outline: none;
}
.browser-address:focus { border-color: var(--accent-base); }

.browser-go {
  height: 26px;
  padding: 0 10px;
  font-size: var(--font-size-caption-1);
  border: 1px solid var(--border-base);
  border-radius: var(--radius-xs);
  background: var(--bg-elevated);
  color: var(--fg-primary);
  cursor: pointer;
}
.browser-go:hover { background: var(--bg-hover); }

.browser-host {
  flex: 1;
  min-height: 0;
  position: relative;
  background: var(--bg-elevated);
}

.browser-host-placeholder {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--fg-tertiary);
  font-size: var(--font-size-caption-1);
  pointer-events: none;
}

.browser-statusbar {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 4px 10px;
  background: var(--bg-tertiary);
  border-top: 1px solid var(--border-base);
  font-size: var(--font-size-caption-2);
  color: var(--fg-tertiary);
}

.browser-status-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--el-color-success);
}

.browser-backend-tag {
  margin-left: auto;
  padding: 1px 6px;
  border-radius: 3px;
  font-size: var(--font-size-caption-2);
  color: var(--fg-secondary);
  background: var(--bg-quaternary);
}
.browser-backend-tag.is-cdp {
  color: var(--fg-on-accent);
  background: var(--accent-base);
}

.browser-cdp-row {
  display: flex;
  gap: 6px;
  margin-top: 5px;
}
.browser-cdp-input {
  flex: 1;
  min-width: 0;
  padding: 4px 7px;
  border: 1px solid var(--border-base);
  border-radius: var(--radius-xs);
  font-size: var(--font-size-caption-2);
  color: var(--fg-primary);
  background: var(--bg-elevated);
}
.browser-cdp-btn {
  padding: 4px 9px;
  border: 1px solid var(--accent-base);
  border-radius: var(--radius-xs);
  font-size: var(--font-size-caption-2);
  color: var(--fg-on-accent);
  background: var(--accent-base);
  cursor: pointer;
}
.browser-cdp-error {
  margin-top: 4px;
  padding: 4px 7px;
  border-radius: var(--radius-xs);
  font-size: var(--font-size-caption-2);
  line-height: 1.4;
  color: var(--el-color-danger);
  background: color-mix(in srgb, var(--el-color-danger) 10%, transparent);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.browser-host-cdp {
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--bg-secondary);
}
.browser-cdp-notice {
  max-width: 380px;
  padding: 24px;
  text-align: center;
  color: var(--fg-secondary);
}
.browser-cdp-notice-title {
  font-size: var(--font-size-body);
  font-weight: 500;
  color: var(--fg-primary);
  margin-bottom: 10px;
}
.browser-cdp-notice p {
  font-size: var(--font-size-caption-1);
  line-height: 1.7;
  margin: 6px 0;
}
.browser-cdp-notice-hint {
  color: var(--fg-tertiary);
}
.browser-cdp-notice code {
  font-family: var(--font-family-mono);
  font-size: var(--font-size-caption-2);
  padding: 1px 4px;
  border-radius: 3px;
  background: var(--bg-quaternary);
}
.browser-cdp-disconnect {
  margin-top: 14px;
  padding: 6px 12px;
  border: 1px solid var(--border-base);
  border-radius: var(--radius-xs);
  font-size: var(--font-size-caption-1);
  color: var(--fg-secondary);
  background: var(--bg-elevated);
  cursor: pointer;
}
</style>
