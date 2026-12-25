<template>
  <!-- 大厂做法: 开发者面板 (类似 Vite / Chrome DevTools / VS Code 调试 HUD)
       默认隐身: 折叠态的红色性能点常驻在正式界面右下角, 对用户既突兀又像
       "程序出错"的告警。改为 Ctrl+Shift+D 唤醒时才出现, 收起后重新隐身。
       DOM 常驻(不 v-if), 既有 e2e 的 .dev-panel 计数断言不受影响。 -->
  <div class="dev-panel" :class="{ 'is-dormant': !open }">
    <button class="dev-toggle" :class="{ active: open }" title="开发者面板 (FPS / 内存 / Web Vitals)" @click="toggle">
      <span class="dev-dot" :class="fpsClass"></span>
    </button>
    <transition name="dev-fade">
      <div v-if="open" class="dev-body">
        <div class="dev-head">
          <span>New World 开发者面板</span>
          <button class="dev-close" @click="toggle">×</button>
        </div>
        <div class="dev-grid">
          <div class="dev-row"><span>FPS</span><b :class="fpsClass">{{ perf.fps }}</b></div>
          <div class="dev-row"><span>内存</span><b>{{ perf.memUsedMB }} MB</b></div>
        </div>
        <div class="dev-sub">Web Vitals</div>
        <div class="dev-grid">
          <div class="dev-row"><span>LCP</span><b>{{ fmt(perf.vitals.LCP) }} ms</b></div>
          <div class="dev-row"><span>CLS</span><b>{{ perf.vitals.CLS.toFixed(3) }}</b></div>
          <div class="dev-row"><span>INP</span><b>{{ fmt(perf.vitals.INP) }} ms</b></div>
          <div class="dev-row"><span>FCP</span><b>{{ fmt(perf.vitals.FCP) }} ms</b></div>
          <div class="dev-row"><span>TTFB</span><b>{{ fmt(perf.vitals.TTFB) }} ms</b></div>
        </div>
        <div class="dev-foot">
          <div class="dev-route">路由: <b>{{ routeName }}</b></div>
          <div class="dev-build">{{ perf.build.version }} · {{ perf.build.time }}</div>
        </div>
      </div>
    </transition>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted } from 'vue';
import { useRoute } from 'vue-router';
import { usePerfStore } from '@/stores/perf';

const perf = usePerfStore();
const route = useRoute();
const open = ref(false);

const routeName = computed(() => (route.name as string) || '-');
const fpsClass = computed(() =>
  perf.fps >= 50 ? 'good' : perf.fps >= 30 ? 'warn' : 'bad'
);

function fmt(v: number): string {
  return v ? Math.round(v).toString() : '-';
}

function toggle() {
  open.value = !open.value;
  if (open.value) perf.start();
  else perf.stop();
}

// 快捷键 Ctrl+Shift+D 切换面板 (大厂常见调试开关)
function onKey(e: KeyboardEvent) {
  if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'd') {
    e.preventDefault();
    toggle();
  }
}

onMounted(() => window.addEventListener('keydown', onKey));
onUnmounted(() => {
  window.removeEventListener('keydown', onKey);
  perf.stop();
});
</script>

<style scoped>
.dev-panel {
  position: fixed;
  right: 16px;
  bottom: 16px;
  z-index: 99990;
  font-family: var(--font-family-mono);
  transition: opacity 180ms ease;
}

/* 折叠态隐身: 右下角不再有孤立的红点。Ctrl+Shift+D 展开时移除该 class。 */
.dev-panel.is-dormant {
  opacity: 0;
  visibility: hidden;
  pointer-events: none;
}

.dev-toggle {
  width: 30px;
  height: 30px;
  border-radius: 50%;
  border: 1px solid rgba(255, 255, 255, 0.12);
  background: rgba(20, 20, 28, 0.92);
  color: #cfd3dc;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.4);
  -webkit-app-region: no-drag;
}
.dev-toggle:hover { border-color: rgba(255, 255, 255, 0.3); }
.dev-toggle.active { border-color: #4ade80; }

.dev-dot {
  width: 9px;
  height: 9px;
  border-radius: 50%;
  background: #ef4444;
}
.dev-dot.good { background: #4ade80; box-shadow: 0 0 6px #4ade80; }
.dev-dot.warn { background: #facc15; box-shadow: 0 0 6px #facc15; }
.dev-dot.bad { background: #ef4444; box-shadow: 0 0 6px #ef4444; }

.dev-body {
  position: absolute;
  right: 0;
  bottom: 38px;
  width: 240px;
  background: rgba(20, 20, 28, 0.96);
  border: 1px solid rgba(255, 255, 255, 0.12);
  border-radius: var(--radius-lg);
  padding: 10px 12px;
  color: #cfd3dc;
  font-size: var(--font-size-caption-1);
  box-shadow: 0 8px 32px rgba(0, 0, 0, 0.5);
}

.dev-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: var(--font-size-caption-2);
  color: #9aa0ac;
  margin-bottom: 8px;
}
.dev-close {
  background: none;
  border: none;
  color: #9aa0ac;
  cursor: pointer;
  font-size: 16px; /* 关闭按钮字形光学尺寸 (inc-447 先例) */
  line-height: 1;
}
.dev-close:hover { color: #fff; }

.dev-sub {
  margin: 8px 0 4px;
  font-size: var(--font-size-caption-2);
  letter-spacing: 0.5px;
  color: #6b7280;
  text-transform: uppercase;
}
.dev-grid { display: flex; flex-direction: column; gap: 3px; }
.dev-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
}
.dev-row span { color: #9aa0ac; }
.dev-row b { color: #e5e7eb; font-weight: 600; }
.dev-row b.good { color: #4ade80; }
.dev-row b.warn { color: #facc15; }
.dev-row b.bad { color: #ef4444; }

.dev-foot {
  margin-top: 8px;
  padding-top: 8px;
  border-top: 1px solid rgba(255, 255, 255, 0.08);
  font-size: var(--font-size-caption-2);
  color: #6b7280;
}
.dev-route b { color: #cfd3dc; }

.dev-fade-enter-active, .dev-fade-leave-active { transition: opacity 0.15s ease; }
.dev-fade-enter-from, .dev-fade-leave-to { opacity: 0; }
</style>
