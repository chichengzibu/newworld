/**
 * New World - 应用状态管理
 *
 * 主题系统(从 5 套彩色主题 → 2 套极简主题):
 *   - light (白) - Tare 风格
 *   - dark  (黑) - Cursor 风格
 *   - 跟随系统 prefers-color-scheme
 */

import { defineStore } from 'pinia';
import { ref, computed } from 'vue';
import type { AppRuntimeInfo, IpcResponse } from '@/types/electron-api';
import i18n from '@/locales';

export type ThemeMode = 'light' | 'dark' | 'system';

export const useAppStore = defineStore('app', () => {
  // ==================== 状态定义 ====================

  /** 应用版本 */
  const version = ref<string>('1.0.0');

  /** 应用环境 */
  const env = ref<'development' | 'production'>('development');

  /** 平台信息 */
  const platform = ref<string>('win32');

  /** 主题模式(用户设置) */
  // inc-435: 默认主题取浅色纸墨 —— 与已批准效果图美术方向对齐(纸墨底 + 赤陶强调);
  // 'system'/'dark' 仍可在基础设置选择, 已存配置优先于默认值。
  const themeMode = ref<ThemeMode>('light');

  /** 显示思维链(inc-169):ThinkingBlock 渲染门;持久化于 config 'app.showThinking',与 Chat.vue 共享 */
  const showThinking = ref<boolean>(true);

  /** 当前实际主题(从 mode + system 解析得出) */
  const currentTheme = computed<'light' | 'dark'>(() => {
    if (themeMode.value === 'system') {
      return detectSystemTheme();
    }
    return themeMode.value;
  });

  /** 语言 - 固定简体中文 */
  const language = ref<string>('zh-CN');

  /** 是否初始化完成 */
  const initialized = ref<boolean>(false);

  /** 初始化状态描述 */
  const initStatus = ref<string>('');

  /** 是否首次启动（v4.8：引导已移除，仅保留状态供未来空态/提示使用） */
  const isFirstLaunch = ref<boolean>(true);

  /** 启动恢复状态：安全模式会真实跳过网关、MCP、IM 和用户技能 */
  const recovery = ref<AppRuntimeInfo | null>(null);

  // ==================== 动作方法 ====================

  /**
   * 初始化应用
   */
  async function initialize(): Promise<void> {
    initStatus.value = i18n.global.t('app.initInitializing');

    try {
      // 获取应用版本
      if (window.electronAPI) {
        const versionResult = await window.electronAPI.app.getVersion();
        if (versionResult?.data) {
          version.value = versionResult.data;
        }

        // 获取平台信息
        platform.value = window.electronAPI.app.getPlatform();

        if (typeof window.electronAPI.app.getRuntimeInfo === 'function') {
          try {
            const runtimeInfo = await window.electronAPI.app.getRuntimeInfo();
            if (runtimeInfo?.success && runtimeInfo.data) {
              recovery.value = runtimeInfo.data;
            }
          } catch (error) {
            // 恢复状态查询失败不应阻断主题与首启初始化。
            console.warn('读取启动恢复状态失败(非致命):', error);
          }
        }

        // 检查是否首次启动（v4.8：首次引导已移除，仅保留状态供未来空态/提示使用）
        const firstRunResult = await window.electronAPI.config.get('firstRun');
        isFirstLaunch.value = firstRunResult?.success && firstRunResult.data === true;

        // 读取用户保存的主题
        // P1-7 bugfix: key 必须是 'app.theme' 匹配 ConfigStore 默认 schema (v4.2 重构遗留)
        // 之前用 'theme' 会写到顶层,与 ConfigStore 默认键不在同一层级,导致读取永远 undefined
        let savedThemeResult = await window.electronAPI.config.get('app.theme');
        // 兼容旧版顶层 'theme' key(v4.2 之前),自动迁移到 'app.theme'
        if (!savedThemeResult?.success || !savedThemeResult.data) {
          const legacyResult = await window.electronAPI.config.get('theme');
          if (legacyResult?.success && legacyResult.data) {
            const legacy = legacyResult.data as string;
            if (legacy === 'light' || legacy === 'dark' || legacy === 'system') {
              savedThemeResult = { success: true, data: legacy };
              // 异步迁移,失败也不阻塞启动
              window.electronAPI.config.set('app.theme', legacy).catch(() => {});
              window.electronAPI.config.set('theme', undefined).catch(() => {});
            }
          }
        }
        if (savedThemeResult?.success && savedThemeResult.data) {
          const saved = savedThemeResult.data as string;
          if (saved === 'light' || saved === 'dark' || saved === 'system') {
            themeMode.value = saved;
          }
        }

        // 读取「显示思维链」设置(inc-169;仅接受布尔,缺失/坏形状保持默认 true)
        const savedShowThinkingResult = await window.electronAPI.config.get('app.showThinking');
        if (savedShowThinkingResult?.success && typeof savedShowThinkingResult.data === 'boolean') {
          showThinking.value = savedShowThinkingResult.data;
        }

        // 监听系统主题变化(仅当 mode = system 时生效)
        if (window.matchMedia) {
          const mq = window.matchMedia('(prefers-color-scheme: dark)');
          mq.addEventListener('change', () => {
            if (themeMode.value === 'system') {
              applyTheme();
            }
          });
        }
      }

      // inc-459: Web 预览时 electronAPI 守卫块整体跳过 —— 主题回退读 localStorage
      // (与 setTheme 写入 else 分支同键同校验口径), applyTheme 在其后统一生效
      if (!window.electronAPI) {
        const savedTheme = localStorage.getItem('nw:theme');
        if (savedTheme === 'light' || savedTheme === 'dark' || savedTheme === 'system') {
          themeMode.value = savedTheme;
        }
      }

      // 设置环境
      const mode = (import.meta as { env?: { MODE?: string } })?.env?.MODE;
      env.value = mode === 'production' ? 'production' : 'development';

      // 应用主题
      applyTheme();

      initialized.value = true;
      initStatus.value = i18n.global.t('app.initDone');
    } catch (error) {
      console.error('应用初始化失败:', error);
      initStatus.value = i18n.global.t('app.initFailed');
    }
  }

  /**
   * 切换主题(light ↔ dark),如果当前是 system 则切到相反的实际值
   */
  function toggleTheme(): void {
    const next: ThemeMode = currentTheme.value === 'light' ? 'dark' : 'light';
    setTheme(next);
  }

  /**
   * 设置主题
   */
  function setTheme(mode: ThemeMode): void {
    themeMode.value = mode;
    applyTheme();

    // 持久化 — 与读取路径一致,用 'app.theme'
    if (window.electronAPI) {
      window.electronAPI.config.set('app.theme', mode).catch((err) => {
        console.error('保存主题配置失败:', err);
      });
    } else {
      // inc-459: Web 预览无 electronAPI —— 主题持久化回退 localStorage(与 locale 'nw:locale' 同款先例),
      // 否则预览环境每次刷新主题都回到浅色
      localStorage.setItem('nw:theme', mode);
    }
  }

  /**
   * 设置「显示思维链」(inc-169)
   * 持久化成功才更新 ref(不乐观翻转);API 缺失/失败信封/异常均落账并返回 false,
   * 由调用方显式提示(同 inc-166 窗口模式口径)
   */
  async function setShowThinking(value: boolean): Promise<boolean> {
    if (!window.electronAPI) {
      console.error('electronAPI 不可用,无法保存显示思维链设置');
      return false;
    }
    try {
      const res = await window.electronAPI.config.set('app.showThinking', value);
      if (res?.success) {
        showThinking.value = value;
        return true;
      }
      console.error('保存显示思维链设置失败:', res?.error);
      return false;
    } catch (error) {
      console.error('保存显示思维链设置失败:', error);
      return false;
    }
  }

  /**
   * 应用主题到 documentElement(短动画过渡)
   */
  function applyTheme(): void {
    if (typeof document === 'undefined') return;
    const root = document.documentElement;

    // 启用过渡(只在切换时短暂启用,避免首次加载闪烁)
    root.classList.add('theme-transition');

    // 设置 data-theme(空值 = 跟随系统)
    if (themeMode.value === 'system') {
      root.removeAttribute('data-theme');
    } else {
      root.dataset.theme = themeMode.value;
    }

    // Element Plus dark 模式同步
    root.classList.toggle('dark', currentTheme.value === 'dark');

    // 切换完后 300ms 移除过渡 class(避免影响后续 hover 动画)
    window.setTimeout(() => {
      root.classList.remove('theme-transition');
    }, 320);
  }

  /**
   * 检测系统主题
   */
  function detectSystemTheme(): 'light' | 'dark' {
    if (typeof window === 'undefined' || !window.matchMedia) return 'light';
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }

  /**
   * 设置语言
   */
  function setLanguage(lang: string): void {
    language.value = lang;
  }

  /**
   * 标记首次启动已完成
   */
  async function markFirstLaunchComplete(): Promise<void> {
    isFirstLaunch.value = false;

    if (window.electronAPI) {
      try {
        await window.electronAPI.config.set('firstRun', false);
      } catch (error) {
        console.error('更新首次启动配置失败:', error);
      }
    }
  }

  async function restartNormal(): Promise<IpcResponse<boolean>> {
    if (!window.electronAPI) {
      return { success: false, error: i18n.global.t('app.electronApiUnavailable') };
    }
    return window.electronAPI.app.restartNormal();
  }

  async function rollbackUpdate(): Promise<IpcResponse<{ targetVersion: string }>> {
    if (!window.electronAPI) {
      return { success: false, error: i18n.global.t('app.electronApiUnavailable') };
    }
    return window.electronAPI.app.rollbackUpdate();
  }

  /** inc-352: 恢复模式路径接线 —— 用户主动安全模式请求(一次性请求落盘, 下次启动 beginBoot 消费) */
  async function requestSafeMode(): Promise<IpcResponse<boolean>> {
    if (!window.electronAPI) {
      return { success: false, error: i18n.global.t('app.electronApiUnavailable') };
    }
    return window.electronAPI.app.requestSafeMode();
  }

  /** inc-372: 安全模式请求取消面 —— 取消待处理的一次性请求(诚实返回 data.canceled) */
  async function cancelSafeModeRequest(): Promise<IpcResponse<{ canceled: boolean }>> {
    if (!window.electronAPI) {
      return { success: false, error: i18n.global.t('app.electronApiUnavailable') };
    }
    return window.electronAPI.app.cancelSafeModeRequest();
  }

  /** inc-373: 安全模式请求状态可见面 —— 读 runtimeInfo 的一次性请求挂起态(fail-open: 无 API 或失败回 null, 可见面是建议态) */
  async function fetchSafeModeRequestState(): Promise<{ requested: boolean; reason: string | null } | null> {
    if (!window.electronAPI) return null;
    try {
      const result = await window.electronAPI.app.getRuntimeInfo();
      if (!result.success || !result.data) return null;
      return {
        requested: result.data.safeModeRequested === true,
        reason: result.data.safeModeRequestReason ?? null,
      };
    } catch {
      return null;
    }
  }

  return {
    // 状态
    version,
    env,
    platform,
    themeMode,
    currentTheme,
    showThinking,
    language,
    initialized,
    initStatus,
    isFirstLaunch,
    recovery,

    // 方法
    initialize,
    toggleTheme,
    setTheme,
    setShowThinking,
    applyTheme,
    setLanguage,
    markFirstLaunchComplete,
    restartNormal,
    rollbackUpdate,
    requestSafeMode,
    cancelSafeModeRequest,
    fetchSafeModeRequestState,
  };
});
