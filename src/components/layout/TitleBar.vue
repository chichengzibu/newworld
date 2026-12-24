<template>
  <div class="title-bar">
    <div class="title-bar-drag">
      <div class="app-title">
        <PixelGlobe class="app-icon" :size="18" :speed="globeSpeed" />
        <span class="app-name">New World</span>
        <!-- 网关状态: 只显示状态点(运行=绿/停=灰/异常=红), 原型形态=字标后紧跟状态点。
             【设计审计 #P1-5】端口号是开发者信息, 收进 hover tooltip, 不常驻标题栏。 -->
        <div
          v-if="gatewayStore.status.port"
          class="gateway-indicator"
          :class="`is-${gatewayStore.status.state}`"
          :title="stateTitle"
        >
          <span class="gateway-dot"></span>
        </div>
      </div>
    </div>

    <div v-if="isElectron" class="window-controls">
      <button
        class="control-btn minimize"
        @click="handleMinimize"
        :title="t('titleBar.minimize')"
        :aria-label="t('titleBar.minimize')"
      >
        <el-icon><Minus /></el-icon>
      </button>

      <button
        class="control-btn maximize"
        @click="handleMaximize"
        :title="isMaximized ? t('titleBar.restore') : t('titleBar.maximize')"
        :aria-label="isMaximized ? t('titleBar.restore') : t('titleBar.maximize')"
      >
        <!-- 还原:两个嵌套方块 (Windows 标准 restore-down 图标) -->
        <svg
          v-if="isMaximized"
          class="control-svg"
          viewBox="0 0 16 16"
          fill="none"
          xmlns="http://www.w3.org/2000/svg"
          aria-hidden="true"
        >
          <rect x="5.5" y="5.5" width="8" height="8" rx="1" stroke="currentColor" stroke-width="1.5" fill="none" />
          <path d="M2.5 10.5V3.5C2.5 2.95 2.95 2.5 3.5 2.5H10.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" fill="none" />
        </svg>
        <el-icon v-else><FullScreen /></el-icon>
      </button>

      <button
        class="control-btn close"
        @click="handleClose"
        :title="t('titleBar.close')"
        :aria-label="t('titleBar.close')"
      >
        <el-icon><Close /></el-icon>
      </button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, onMounted, onUnmounted, computed } from 'vue';
import { Minus, FullScreen, Close } from '@element-plus/icons-vue';
import { useGatewayStore } from '@/stores/gateway';
import { useChatStore } from '@/stores/chat';
import { useI18n } from 'vue-i18n';
import PixelGlobe from '@/components/common/PixelGlobe.vue';

const isMaximized = ref(false);
/* 【inc-444】窗口控制键只在 Electron 桥下有意义; 纯浏览器模式不渲染,
   避免右上角三枚点了无反应的死按钮 */
const isElectron = !!window.electronAPI?.window;
const gatewayStore = useGatewayStore();
const chatStore = useChatStore();
const { t } = useI18n();

// 像素地球转速: agent 处理中(流式/发送/恢复执行)加速 —— 与聊天状态动效同一信号,
// 让「平台在思考」在标题栏也可见; 待机 1x 慢转保持生命感。
const globeSpeed = computed(() => {
  const msgs = chatStore.currentConversation?.messages ?? [];
  const last = msgs[msgs.length - 1];
  if (last && (last.status === 'streaming' || last.status === 'sending')) return 2.4;
  if (chatStore.currentRecoverableRun?.status === 'running') return 2.4;
  return 1;
});

// 圆点 hover 提示: 状态语义 + 端口(开发者细节收进 tooltip)
const stateTitle = computed(() => {
  const port = gatewayStore.status.port;
  const map: Record<string, string> = {
    running: t('titleBar.gateway.running', { port }),
    starting: t('titleBar.gateway.starting', { port }),
    stopping: t('titleBar.gateway.stopping'),
    stopped: t('titleBar.gateway.stopped'),
    failed: t('titleBar.gateway.failed')
  };
  return map[gatewayStore.status.state] ?? t('titleBar.gateway.label');
});

const handleMinimize = async (): Promise<void> => {
  try {
    if (window.electronAPI?.window) {
      await window.electronAPI.window.minimize();
    }
  } catch (error) {
    console.error('最小化失败:', error);
  }
};

const handleMaximize = async (): Promise<void> => {
  try {
    if (window.electronAPI?.window) {
      await window.electronAPI.window.maximize();
    }
  } catch (error) {
    console.error('最大化失败:', error);
  }
};

const handleClose = async (): Promise<void> => {
  try {
    if (window.electronAPI?.window) {
      await window.electronAPI.window.close();
    }
  } catch (error) {
    console.error('关闭失败:', error);
  }
};

let unsubscribe: (() => void) | undefined;

onMounted(async () => {
  try {
    if (window.electronAPI?.window) {
      isMaximized.value = await window.electronAPI.window.isMaximized();
      unsubscribe = window.electronAPI.window.onMaximizeChange((maximized) => {
        isMaximized.value = maximized;
      });
    }
  } catch (error) {
    console.error('初始化最大化状态失败:', error);
  }
});

onUnmounted(() => {
  if (unsubscribe) {
    unsubscribe();
  }
});
</script>

<style lang="scss" scoped>
@use "@/styles/variables.scss" as *;

.title-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  height: $title-bar-height;
  flex-shrink: 0;
  background: var(--bg-base);
  border-bottom: 1px solid var(--border-base);
  -webkit-app-region: drag;
  user-select: none;
}

.title-bar-drag {
  flex: 1;
  display: flex;
  align-items: center;
  height: 100%;
  padding-left: 12px;
}

// 字标后网关状态:小圆点无文字装饰(间距由 .app-title gap 提供)
.gateway-indicator {
  display: flex;
  align-items: center;
  gap: 6px;
  -webkit-app-region: drag;
  user-select: none;
}

.gateway-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--fg-muted, #9ca3af);
  box-shadow: 0 0 0 0 transparent;
  transition: background-color var(--duration-fast) var(--ease-standard);
}

/* .gateway-port 已移除 — 端口号收进 hover tooltip(审计 #P1-5) */

// 状态着色 (仅圆点)
.gateway-indicator.is-running .gateway-dot {
  background: #22c55e;
  box-shadow: 0 0 6px 0 rgba(34, 197, 94, 0.55);
}

/* 活信号: 运行态圆点慢速心跳(2.4s), 语义是「网关活着」;
   非运行态静止, 不抢注意力; 受全局 reduced-motion 守卫关闭。 */
.gateway-indicator.is-running .gateway-dot {
  animation: nw-dot-pulse 2.4s var(--ease-standard) infinite;
}
@keyframes nw-dot-pulse {
  0% {
    box-shadow: 0 0 6px 0 rgba(34, 197, 94, 0.55), 0 0 0 0 rgba(34, 197, 94, 0.40);
  }
  70% {
    box-shadow: 0 0 6px 0 rgba(34, 197, 94, 0.55), 0 0 0 6px rgba(34, 197, 94, 0);
  }
  100% {
    box-shadow: 0 0 6px 0 rgba(34, 197, 94, 0.55), 0 0 0 0 rgba(34, 197, 94, 0);
  }
}
.gateway-indicator.is-stopped .gateway-dot {
  background: #6b7280;
}
.gateway-indicator.is-starting .gateway-dot,
.gateway-indicator.is-stopping .gateway-dot {
  background: #f59e0b;
}
.gateway-indicator.is-failed .gateway-dot {
  background: #ef4444;
  box-shadow: 0 0 6px 0 rgba(239, 68, 68, 0.55);
}

.app-title {
  display: flex;
  align-items: center;
  gap: 8px;
}

.app-icon {
  /* 像素地球: 墨色 currentColor 驱动(浅主题黑块/深主题白块), 旧版赤陶色 Setting 图标已移除 */
  color: var(--fg-primary);
  flex-shrink: 0;
}

.app-name {
  font-size: 13px;
  font-weight: 500;
  color: var(--fg-primary);
}

.window-controls {
  display: flex;
  align-items: center;
  height: 100%;
  -webkit-app-region: no-drag;
  border-left: 1px solid var(--border-base);
  margin-left: 8px;
}

.control-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 46px;
  height: 100%;
  border: none;
  background: transparent;
  color: var(--fg-secondary);
  cursor: pointer;
  transition: background-color var(--duration-fast) var(--ease-standard),
    color var(--duration-fast) var(--ease-standard);

  .el-icon {
    font-size: 16px;
  }

  // 自定义 inline SVG(还原图标)尺寸
  .control-svg {
    width: 16px;
    height: 16px;
  }
}

.control-btn:hover {
  background: var(--bg-hover);
  color: var(--fg-primary);
}

.control-btn:active {
  background: var(--bg-active);
}

// 关闭按钮:静止时就有 danger 软底,提示"危险操作"
.control-btn.close {
  color: var(--fg-secondary);

  &:hover {
    background: var(--danger);
    color: var(--fg-on-accent);
  }
}
</style>
