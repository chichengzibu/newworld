<template>
  <el-config-provider :locale="epLocale">
    <div id="nw-app">
      <AppLayout />
      <DevPanel />
      <CommandConfirmDialog />
      <McpElicitationDialog />
    </div>
  </el-config-provider>
</template>

<script setup lang="ts">
import { computed, defineAsyncComponent, onMounted, onUnmounted } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRouter } from 'vue-router';
import { ElMessage } from 'element-plus/es/components/message/index';
import AppLayout from '@/components/layout/AppLayout.vue';
import { useAppStore } from '@/stores/app';
import { useGatewayStore } from '@/stores/gateway';
import { useScreenshotStore } from '@/stores/screenshot';
import { prefetchRoutes } from '@/router';
import zhCn from 'element-plus/dist/locale/zh-cn.mjs';
import enUs from 'element-plus/dist/locale/en.mjs';

const DevPanel = defineAsyncComponent(() => import('@/components/dev/DevPanel.vue'));
const CommandConfirmDialog = defineAsyncComponent(() => import('@/components/common/CommandConfirmDialog.vue'));
const McpElicitationDialog = defineAsyncComponent(() => import('@/components/common/McpElicitationDialog.vue'));

const appStore = useAppStore();
const gatewayStore = useGatewayStore();
const screenshotStore = useScreenshotStore();
const router = useRouter();
const { t, locale } = useI18n();
// 替代被移除的全局 app.use(ElementPlus,{locale}),由各 Element Plus 组件子树继承
const epLocale = computed(() => (locale.value === 'en-US' ? enUs : zhCn));
let unsubscribeScreenshot: (() => void) | void;

onMounted(() => {
  appStore.initialize();
  gatewayStore.initialize();
  // 大厂做法: 启动后空闲预载高频路由 chunk,减少后续切换白屏
  prefetchRoutes();
  unsubscribeScreenshot = window.electronAPI?.chat?.onScreenshotCaptured?.((payload) => {
    if (!payload.success || !payload.dataUrl) {
      ElMessage.error(payload.error || t('common.screenshotCaptureFailed'))
      return
    }
    screenshotStore.queue(payload)
    void router.push('/chat')
  })
});

onUnmounted(() => {
  unsubscribeScreenshot?.()
})
</script>

<style lang="scss">
#nw-app {
  width: 100%;
  height: 100%;
  overflow: hidden;
  background: var(--bg-base);
  color: var(--fg-primary);
  position: relative;
}
</style>
