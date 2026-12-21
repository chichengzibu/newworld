/**
 * New World - 浏览器面板状态（v4.16 内置 + v4.17 CDP 接管双后端）
 * 面板由主进程 browser 工具触发显示；用户也可手动关闭。
 * 内置后端与 Agent 共用同一 WebContentsView / partition 会话；
 * CDP 后端接管的是用户系统 Chrome 的调试实例（独立 profile）。
 */
import { defineStore } from 'pinia';
import i18n from '@/locales';
import { ref } from 'vue';

export type BrowserBackend = 'webcontents' | 'cdp';

export const useBrowserStore = defineStore('browser', () => {
  const visible = ref(false);
  const url = ref('');
  const title = ref('');
  const backend = ref<BrowserBackend>('webcontents');
  const cdpError = ref(''); // CDP 连接失败原因（显示在面板里，不吞错）
  const width = ref(620); // 面板宽度（CSS px），localStorage 持久化
  let bridgeBound = false;

  try {
    const saved = Number(localStorage.getItem('nw.browserPanelWidth'));
    if (Number.isFinite(saved) && saved >= 360 && saved <= 1100) width.value = saved;
  } catch { /* localStorage 不可用时用默认值 */ }

  function show(): void { visible.value = true; }
  function hide(): void { visible.value = false; backend.value = 'webcontents'; cdpError.value = ''; }
  function setNavigated(info: { url: string; title: string }): void {
    url.value = info.url || '';
    title.value = info.title || '';
  }
  function setWidth(px: number): void {
    width.value = Math.max(360, Math.min(1100, Math.round(px)));
    try { localStorage.setItem('nw.browserPanelWidth', String(width.value)); } catch { /* ignore */ }
  }

  /** 用户手动接管系统 Chrome；失败原因如实存 cdpError */
  async function connectCdp(endpoint: string): Promise<boolean> {
    cdpError.value = '';
    try {
      const res = await window.electronAPI.browser.connectCdp(endpoint);
      if (res?.ok) { backend.value = 'cdp'; show(); return true; }
      cdpError.value = res?.error || i18n.global.t('browserPanel.cdpConnectFailed');
      return false;
    } catch (e) {
      cdpError.value = String(e);
      return false;
    }
  }

  async function disconnectCdp(): Promise<void> {
    try { await window.electronAPI.browser.disconnectCdp(); } catch { /* ignore */ }
    backend.value = 'webcontents';
    cdpError.value = '';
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
    void window.electronAPI.browser.state().then((st: { open?: boolean; url?: string; title?: string; backend?: BrowserBackend }) => {
      if (st?.open) {
        backend.value = st.backend || 'webcontents';
        show();
        if (st.url) setNavigated({ url: st.url, title: st.title || '' });
      }
    }).catch(() => { /* 主进程尚未就绪 */ });
  }

  return {
    visible, url, title, width, backend, cdpError,
    show, hide, setNavigated, setWidth, connectCdp, disconnectCdp, initBridge,
  };
});
