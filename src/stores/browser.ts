/**
 * New World - 应用内浏览器面板状态（v4.16）
 * 面板由主进程 browser 工具触发显示；用户也可手动关闭。
 * 与 Agent 共用同一 WebContentsView / partition 会话。
 */
import { defineStore } from 'pinia';
import { ref } from 'vue';

export const useBrowserStore = defineStore('browser', () => {
  const visible = ref(false);
  const url = ref('');
  const title = ref('');
  const width = ref(620); // 面板宽度（CSS px），localStorage 持久化
  let bridgeBound = false;

  try {
    const saved = Number(localStorage.getItem('nw.browserPanelWidth'));
    if (Number.isFinite(saved) && saved >= 360 && saved <= 1100) width.value = saved;
  } catch { /* localStorage 不可用时用默认值 */ }

  function show(): void { visible.value = true; }
  function hide(): void { visible.value = false; }
  function setNavigated(info: { url: string; title: string }): void {
    url.value = info.url || '';
    title.value = info.title || '';
  }
  function setWidth(px: number): void {
    width.value = Math.max(360, Math.min(1100, Math.round(px)));
    try { localStorage.setItem('nw.browserPanelWidth', String(width.value)); } catch { /* ignore */ }
  }

  /**
   * 常驻事件桥：AppLayout onMounted 调用一次。
   * 必须在组件挂载前订阅 —— 否则 Agent 先 navigate 发的 show 事件会被漏掉，
   * 而 v-if 面板没挂载就永远收不到事件（死锁）。
   */
  function initBridge(): void {
    if (bridgeBound || typeof window === 'undefined' || !window.electronAPI?.browser) return;
    bridgeBound = true;
    window.electronAPI.browser.onShow(show);
    window.electronAPI.browser.onHide(hide);
    window.electronAPI.browser.onNavigated(setNavigated);
    // 补一次状态对齐（Agent 可能在组件挂载前已 navigate）
    void window.electronAPI.browser.state().then((st: { open?: boolean; url?: string; title?: string }) => {
      if (st?.open) {
        show();
        if (st.url) setNavigated({ url: st.url, title: st.title || '' });
      }
    }).catch(() => { /* 主进程尚未就绪 */ });
  }

  return { visible, url, title, width, show, hide, setNavigated, setWidth, initBridge };
});
