/**
 * New World - 窗口模式设置簇(inc-166,决策队列 D「窗口模式不可改」收口)
 *
 * 窗口置顶/贴边隐藏此前「不可改」:主进程 WindowManager 的设置+持久化
 * (ConfigStore window.alwaysOnTop / window.edgeHideEnabled)与启动应用链路
 * (main.ts 第 7 步)齐备,IPC 通道(window:setAlwaysOnTop/setEdgeHide 与 is*
 * 查询)与 preload 投影也齐备,但渲染端没有任何调用点。本簇把设置页两个
 * 开关接到既有 IPC 面(零新增通道):
 *   - 加载:isAlwaysOnTop / isEdgeHide 查询(registry schema 声明裸布尔,
 *     inc-166 handler 已对齐;=== true 防御读取,旧信封形态不会误判为开)
 *   - 切换:setAlwaysOnTop / setEdgeHide(动作类 { success, error? } 信封口径,
 *     同 inc-157 shortcut.set 先例);失败显式提示,API 缺失显式提示不可用,
 *     不静默、不做乐观翻转(主进程成功后才更新开关状态)
 *   - 持久化由主进程负责(设置即落 ConfigStore,重启后 main.ts 应用);
 *     非 Electron 环境(浏览器直开/单测)加载静默保持默认,切换显式提示
 */
import { ref } from 'vue';
import { ElMessage } from 'element-plus/es/components/message/index';

export interface UseWindowModeSettingsOptions {
  /** i18n 翻译函数(与 Settings.vue 同一 t 实例)。 */
  t: (key: string, named?: Record<string, unknown>) => string;
}

export function useWindowModeSettings(options: UseWindowModeSettingsOptions) {
  const { t } = options;

  const alwaysOnTop = ref(false);
  const edgeHide = ref(false);

  /** 加载当前窗口模式(设置页挂载时调用);API 缺失静默保持默认,读取异常显式落日志 */
  async function loadWindowMode(): Promise<void> {
    const api = window.electronAPI;
    if (!api?.window?.isAlwaysOnTop || !api?.window?.isEdgeHide) return;
    try {
      const [top, hide] = await Promise.all([api.window.isAlwaysOnTop(), api.window.isEdgeHide()]);
      alwaysOnTop.value = top === true;
      edgeHide.value = hide === true;
    } catch (error) {
      console.error('加载窗口模式失败:', error);
    }
  }

  /** 切换窗口置顶;主进程成功后才更新开关状态,失败/不可用显式提示 */
  async function handleAlwaysOnTopChange(next: boolean): Promise<void> {
    const api = window.electronAPI;
    if (!api?.window?.setAlwaysOnTop) {
      ElMessage.warning(t('settings.windowModeUnavailable'));
      return;
    }
    try {
      const result = await api.window.setAlwaysOnTop(next);
      if (result?.success) {
        alwaysOnTop.value = next;
      } else {
        ElMessage.error(result?.error || t('settings.windowModeFailed'));
      }
    } catch (error) {
      console.error('设置窗口置顶失败:', error);
      ElMessage.error(t('settings.windowModeFailed'));
    }
  }

  /** 切换贴边隐藏;口径与置顶一致 */
  async function handleEdgeHideChange(next: boolean): Promise<void> {
    const api = window.electronAPI;
    if (!api?.window?.setEdgeHide) {
      ElMessage.warning(t('settings.windowModeUnavailable'));
      return;
    }
    try {
      const result = await api.window.setEdgeHide(next);
      if (result?.success) {
        edgeHide.value = next;
      } else {
        ElMessage.error(result?.error || t('settings.windowModeFailed'));
      }
    } catch (error) {
      console.error('设置贴边隐藏失败:', error);
      ElMessage.error(t('settings.windowModeFailed'));
    }
  }

  return {
    alwaysOnTop,
    edgeHide,
    loadWindowMode,
    handleAlwaysOnTopChange,
    handleEdgeHideChange,
  };
}
