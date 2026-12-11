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
import { useBrowserStore } from '@/stores/browser';

const BrowserPanel = defineAsyncComponent(() => import('@/components/browser/BrowserPanel.vue'));

const appStore = useAppStore();
const gatewayStore = useGatewayStore();
const browser = useBrowserStore();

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
});

onUnmounted(() => {
  window.removeEventListener('cmd:toast', onToast);
  window.removeEventListener('keydown', onGlobalKeydown);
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
  overflow-y: auto;
  overflow-x: hidden;
  background: var(--bg-base);
  /* padding 由各 view 自管 — 防止重复 padding */
}

</style>
