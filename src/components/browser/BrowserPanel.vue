<template>
  <aside
    class="browser-panel"
    :style="{ width: browser.width + 'px' }"
    aria-label="应用内浏览器面板"
  >
    <!-- 拖拽手柄：调整面板宽度 -->
    <div
      class="browser-resize-handle"
      title="拖动调整宽度"
      @mousedown="onResizeStart"
    />

    <!-- 顶部工具栏：地址栏 + 关闭 -->
    <div class="browser-toolbar">
      <div class="browser-title-row">
        <span class="browser-dot" />
        <span class="browser-title" :title="browser.title || browser.url">
          {{ browser.title || (browser.backend === 'cdp' ? '系统 Chrome（CDP 接管）' : '应用内浏览器') }}
        </span>
        <span class="browser-backend-tag" :class="{ 'is-cdp': browser.backend === 'cdp' }">
          {{ browser.backend === 'cdp' ? 'CDP' : '内置' }}
        </span>
        <button class="browser-close" title="关闭面板" @click="onClose">✕</button>
      </div>
      <div class="browser-address-row">
        <input
          v-model="addressInput"
          class="browser-address"
          type="text"
          :placeholder="browser.backend === 'cdp' ? '接管模式下：在 Chrome 里手动导航，Agent 会跟随当前标签页' : '输入网址，回车打开（可在此手动登录 / 过验证码）'"
          :disabled="browser.backend === 'cdp'"
          @keydown.enter="onGo"
        />
        <button v-if="browser.backend !== 'cdp'" class="browser-go" title="打开" @click="onGo">打开</button>
        <button v-else class="browser-go" title="断开接管" @click="onDisconnectCdp">断开</button>
      </div>
      <!-- CDP 连接控件：仅内置模式显示，折叠式输入 -->
      <div v-if="browser.backend !== 'cdp'" class="browser-cdp-row">
        <input
          v-model="cdpEndpoint"
          class="browser-cdp-input"
          type="text"
          placeholder="接管系统 Chrome：输入本机调试端口 9222"
          @keydown.enter="onConnectCdp"
        />
        <button class="browser-cdp-btn" title="连接本机 Chrome 调试端点" @click="onConnectCdp">接管</button>
      </div>
      <div v-if="browser.cdpError" class="browser-cdp-error" :title="browser.cdpError">
        {{ browser.cdpError }}
      </div>
    </div>

    <!-- 内置后端：WebContentsView 的占位宿主，主进程把 view 精确叠在这个矩形上 -->
    <div v-if="browser.backend !== 'cdp'" ref="hostRef" class="browser-host">
      <div v-if="!hasBounds" class="browser-host-placeholder">
        正在准备浏览器面板…
      </div>
    </div>
    <!-- CDP 后端：接管的是用户系统 Chrome 窗口，无法嵌进本面板 -->
    <div v-else class="browser-host browser-host-cdp">
      <div class="browser-cdp-notice">
        <div class="browser-cdp-notice-title">已接管系统 Chrome</div>
        <p>浏览器窗口在你的桌面上，不在本面板内。Agent 与你共用这个 Chrome 标签页。</p>
        <p class="browser-cdp-notice-hint">
          Chrome 136+ 需以 <code>--remote-debugging-port=9222</code> 加独立
          <code>--user-data-dir</code> 启动；默认 profile 出于安全策略不可接管。
        </p>
        <button class="browser-cdp-disconnect" @click="onDisconnectCdp">断开接管，切回内置面板</button>
      </div>
    </div>

    <!-- 底部状态栏 -->
    <div class="browser-statusbar">
      <span class="browser-status-dot" />
      <span class="browser-status-text">
        {{ browser.backend === 'cdp' ? 'CDP 接管 · 代理与你共用系统 Chrome 标签页' : '与 Agent 共用会话 · 你可在此手动操作' }}
      </span>
    </div>
  </aside>
</template>

<script setup lang="ts">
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
  background: #f7f7f7;
  border-left: 1px solid #dcdcdc;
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
  background: #ededed;
  border-bottom: 1px solid #d5d5d5;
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
  background: #7c8db5;
  flex: 0 0 auto;
}

.browser-title {
  flex: 1;
  min-width: 0;
  font-size: 12px;
  color: #333;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.browser-close {
  border: none;
  background: transparent;
  color: #888;
  font-size: 13px;
  cursor: pointer;
  padding: 2px 6px;
  border-radius: 4px;
}
.browser-close:hover { background: #ddd; color: #333; }

.browser-address-row {
  display: flex;
  gap: 6px;
}

.browser-address {
  flex: 1;
  min-width: 0;
  height: 26px;
  padding: 0 8px;
  font-size: 12px;
  border: 1px solid #cfcfcf;
  border-radius: 4px;
  background: #fff;
  color: #222;
  outline: none;
}
.browser-address:focus { border-color: #7c8db5; }

.browser-go {
  height: 26px;
  padding: 0 10px;
  font-size: 12px;
  border: 1px solid #cfcfcf;
  border-radius: 4px;
  background: #fff;
  color: #333;
  cursor: pointer;
}
.browser-go:hover { background: #e8e8e8; }

.browser-host {
  flex: 1;
  min-height: 0;
  position: relative;
  background: #fff;
}

.browser-host-placeholder {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  color: #999;
  font-size: 12px;
  pointer-events: none;
}

.browser-statusbar {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 4px 10px;
  background: #ededed;
  border-top: 1px solid #d5d5d5;
  font-size: 11px;
  color: #777;
}

.browser-status-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #6f9c72;
}

.browser-backend-tag {
  margin-left: auto;
  padding: 1px 6px;
  border-radius: 3px;
  font-size: 10px;
  color: #666;
  background: #e3e3e3;
}
.browser-backend-tag.is-cdp {
  color: #fff;
  background: #7c8db5;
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
  border: 1px solid #d5d5d5;
  border-radius: 4px;
  font-size: 11px;
  color: #444;
  background: #fff;
}
.browser-cdp-btn {
  padding: 4px 9px;
  border: 1px solid #7c8db5;
  border-radius: 4px;
  font-size: 11px;
  color: #fff;
  background: #7c8db5;
  cursor: pointer;
}
.browser-cdp-error {
  margin-top: 4px;
  padding: 4px 7px;
  border-radius: 4px;
  font-size: 11px;
  line-height: 1.4;
  color: #993c1d;
  background: #faece7;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.browser-host-cdp {
  display: flex;
  align-items: center;
  justify-content: center;
  background: #f7f7f7;
}
.browser-cdp-notice {
  max-width: 380px;
  padding: 24px;
  text-align: center;
  color: #555;
}
.browser-cdp-notice-title {
  font-size: 14px;
  font-weight: 500;
  color: #333;
  margin-bottom: 10px;
}
.browser-cdp-notice p {
  font-size: 12px;
  line-height: 1.7;
  margin: 6px 0;
}
.browser-cdp-notice-hint {
  color: #888;
}
.browser-cdp-notice code {
  font-family: var(--font-mono, monospace);
  font-size: 11px;
  padding: 1px 4px;
  border-radius: 3px;
  background: #e8e8e8;
}
.browser-cdp-disconnect {
  margin-top: 14px;
  padding: 6px 12px;
  border: 1px solid #bbb;
  border-radius: 4px;
  font-size: 12px;
  color: #555;
  background: #fff;
  cursor: pointer;
}
</style>
