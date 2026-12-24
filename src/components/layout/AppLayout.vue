<template>
  <div class="app-layout">
    <TitleBar />

    <RecoveryBanner />

    <!-- 更新提示 banner(非阻塞) -->
    <UpdateBanner />

    <div class="app-content">
      <SideNav />

      <main class="main-content">
        <!-- 不用 transition 包裹,避免组件切换失败 (B1-Bugfix)
             页面进入/离开动画由各 view 内部 Transition 处理 -->
        <router-view />
      </main>

      <!-- 应用内浏览器面板（v4.16）：WebContentsView 叠在占位 div 上，与 Agent 共用会话 -->
      <BrowserPanel v-if="browser.visible" />
    </div>


    <!-- 【inc-429】调度失败浮面:全局壳层常驻,fail 意图驱动右下角双按钮卡片 -->
    <ScheduleFailToast />

    <!-- 全局命令面板 (Cmd+K) -->
    <CommandPalette />
  </div>
</template>

<script setup lang="ts">
import { defineAsyncComponent, onMounted, onUnmounted } from 'vue';
import { ElMessage } from "element-plus/es/components/message/index";
import { useAppStore } from '@/stores/app';

import { useGatewayStore } from '@/stores/gateway';
import TitleBar from './TitleBar.vue';
import SideNav from './SideNav.vue';
import CommandPalette from '@/components/common/CommandPalette.vue';
import UpdateBanner from '@/components/common/UpdateBanner.vue';
import RecoveryBanner from '@/components/common/RecoveryBanner.vue';
import ScheduleFailToast from '@/components/common/ScheduleFailToast.vue';
import { useBrowserStore } from '@/stores/browser';
import { useScheduleNotificationsStore } from '@/stores/scheduleNotifications';

const BrowserPanel = defineAsyncComponent(() => import('@/components/browser/BrowserPanel.vue'));

const appStore = useAppStore();
const gatewayStore = useGatewayStore();
const browser = useBrowserStore();
const scheduleNotifications = useScheduleNotificationsStore();

/** 【inc-429】调度通知订阅退订句柄(onUnmounted 调用,防重复订阅/泄漏)。 */
let unsubscribeScheduleNotification: (() => void) | null = null;
/** 【inc-429 保真修正】持久失败计数广播订阅的退订句柄(onUnmounted 调用,防重复订阅/泄漏)。 */
let unsubscribeScheduleFailCount: (() => void) | null = null;

/**
 * 【inc-429】调度通知接入:实时订阅主进程广播的意图 → store.ingest(fail 驱动浮面);
 * 启动时回放环形缓冲 + 失败计数快照 → store.seed。【保真修正】另订阅
 * schedule:fail-count 广播 → store.setFailCount:角标/横幅计数独立于推送开关,
 * 随失败实时增长。
 * API 缺失(非 Electron/降级环境)静默跳过,不阻塞壳层其余初始化。
 */
function initScheduleNotifications(): void {
  const schedule = (window as unknown as { electronAPI?: { schedule?: Record<string, any> } }).electronAPI?.schedule;
  if (!schedule) return;
  if (typeof schedule.onNotification === 'function') {
    unsubscribeScheduleNotification = schedule.onNotification((intent: unknown) => {
      scheduleNotifications.ingest(intent as never);
    });
  }
  if (typeof schedule.onFailCount === 'function') {
    unsubscribeScheduleFailCount = schedule.onFailCount((payload: unknown) => {
      scheduleNotifications.setFailCount((payload as { count?: unknown })?.count);
    });
  }
  if (typeof schedule.notificationsList === 'function') {
    schedule.notificationsList()
      .then((res: { success?: boolean; data?: unknown; failCount24h?: unknown }) => {
        if (res?.success && Array.isArray(res.data)) {
          scheduleNotifications.seed(res.data as never, typeof res.failCount24h === 'number' ? res.failCount24h : undefined);
        }
      })
      .catch(() => {
        // 回放失败不阻塞:实时订阅仍工作,角标/横幅从下一次计数广播起恢复。
      });
  }
}

function openPalette(): void {
  window.dispatchEvent(new CustomEvent('cmd:open-palette'));
}


interface ToastDetail {
  type: 'success' | 'error' | 'warning' | 'info';
  text: string;
}

function onToast(e: Event): void {
  const ce = e as CustomEvent<ToastDetail>;
  const { type, text } = ce.detail || { type: 'info', text: '' };
  if (!text) return;
  switch (type) {
    case 'success': ElMessage.success(text); break;
    case 'error': ElMessage.error(text); break;
    case 'warning': ElMessage.warning(text); break;
    default: ElMessage.info(text);
  }
}

onMounted(() => {
  appStore.initialize();
  gatewayStore.initialize();
  browser.initBridge(); // 应用内浏览器面板：常驻订阅，先于 v-if 面板挂载
  window.addEventListener('cmd:toast', onToast);
  window.addEventListener('keydown', onGlobalKeydown);
  initScheduleNotifications();
});

onUnmounted(() => {
  window.removeEventListener('cmd:toast', onToast);
  window.removeEventListener('keydown', onGlobalKeydown);
  unsubscribeScheduleNotification?.();
  unsubscribeScheduleNotification = null;
  unsubscribeScheduleFailCount?.();
  unsubscribeScheduleFailCount = null;
});

function onGlobalKeydown(e: KeyboardEvent): void {
  const candidates: (HTMLElement | null)[] = [
    e.target as HTMLElement | null,
    document.activeElement as HTMLElement | null
  ];
  for (const el of candidates) {
    if (!el) continue;
    const tag = el.tagName?.toLowerCase();
    if (tag === 'input' || tag === 'textarea' || el.isContentEditable) {
      return;
    }
  }
  const isMod = e.metaKey || e.ctrlKey;
  if (!isMod) return;
  if (e.key === 'k' || e.key === 'K') {
    e.preventDefault();
    openPalette();
    return;
  }
  if (e.key === '/') {
    e.preventDefault();
    openPalette();
    return;
  }
}
</script>

<style lang="scss" scoped>
.app-layout {
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  overflow: hidden;
  background: var(--bg-base);
  -webkit-font-smoothing: antialiased;
}

.app-content {
  display: flex;
  flex: 1;
  min-height: 0;
  overflow: hidden;
}

.main-content {
  flex: 1;
  min-width: 0;
  /* inc-455: 页面级返回键(Voice)绝对定位的定位上下文 —— 页面区真·左上角 */
  position: relative;
  overflow-y: auto;
  overflow-x: hidden;
  background: var(--bg-base);
  /* padding 由各 view 自管 — 防止重复 padding */
}

</style>
