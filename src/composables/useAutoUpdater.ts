/**
 * New World - 自动更新状态机 composable
 *
 * 自 Settings.vue 机械抽出(代码结构整理):版本号加载(autoUpdater → app 双通道回退)、
 * 检查 / 下载 / 安装更新、主进程事件绑定(update-available / update-downloaded / error)。
 * 状态 ref 由 composable 持有并整体返回, 消息文案经 t 注入 —— 行为与 i18n 口径不变;
 * 模板绑定名保持原样。
 */
import { ref } from 'vue';
import { ElMessage } from 'element-plus/es/components/message/index';

// inc-454: 构建期注入版本(vite define, 见 src/types/vite-defines.d.ts) —— IPC 不可用时的回退通道
const APP_VERSION: string = __APP_VERSION__;

export type UpdateStatus = 'idle' | 'checking' | 'up-to-date' | 'available' | 'downloading' | 'downloaded' | 'error';

export interface UseAutoUpdaterOptions {
  /** i18n 翻译函数(与 Settings.vue 同一 t 实例)。 */
  t: (key: string, named?: Record<string, unknown>) => string;
}

export function useAutoUpdater(options: UseAutoUpdaterOptions) {
  const { t } = options;

  const appVersion = ref('');
  const updateStatus = ref<UpdateStatus>('idle');
  const availableVersion = ref('');
  const updateError = ref('');
  const isChecking = ref(false);
  const isDownloading = ref(false);

  async function loadAppVersion(): Promise<void> {
    try {
      const result = await (window as any).electronAPI?.autoUpdater?.getVersion?.();
      if (result?.success && typeof result.data === 'string') {
        appVersion.value = result.data;
      } else {
        const v = await (window as any).electronAPI?.app?.getVersion?.();
        if (v?.success && typeof v.data === 'string') {
          appVersion.value = v.data;
        }
        // inc-454: 双通道 IPC 都缺失(Web 预览)时回退构建期版本,
        // 否则关于页版本行永远挂在「加载中…」
        if (!appVersion.value) {
          appVersion.value = APP_VERSION;
        }
      }
    } catch (e) {
      console.error('加载版本号失败:', e);
    }
  }

  async function handleCheckUpdate(): Promise<void> {
    const api = (window as any).electronAPI?.autoUpdater;
    if (!api?.check) {
      ElMessage.warning(t('about.notSupported'));
      return;
    }
    isChecking.value = true;
    updateError.value = '';
    updateStatus.value = 'checking';
    try {
      const result = await api.check();
      if (!result?.success) {
        updateStatus.value = 'error';
        updateError.value = result?.error || t('about.checkFailed');
        ElMessage.error(updateError.value);
      } else {
        const version = result?.data?.version;
        if (version && version !== appVersion.value) {
          availableVersion.value = version;
          updateStatus.value = 'available';
          ElMessage.success(t('about.newVersionFound', { version }));
        } else {
          updateStatus.value = 'up-to-date';
          ElMessage.success(t('about.alreadyLatest'));
        }
      }
    } catch (e: any) {
      updateStatus.value = 'error';
      updateError.value = String(e?.message || e);
      ElMessage.error(updateError.value);
    } finally {
      isChecking.value = false;
    }
  }

  async function handleDownloadUpdate(): Promise<void> {
    const api = (window as any).electronAPI?.autoUpdater;
    if (!api?.download) {
      ElMessage.warning(t('about.notSupported'));
      return;
    }
    isDownloading.value = true;
    updateStatus.value = 'downloading';
    try {
      const result = await api.download();
      if (result?.success) {
        ElMessage.success(t('about.downloadStarted'));
      } else {
        updateStatus.value = 'available';
        ElMessage.error(result?.error || t('about.downloadFailed'));
      }
    } catch (e: any) {
      updateStatus.value = 'error';
      updateError.value = String(e?.message || e);
      ElMessage.error(updateError.value);
    } finally {
      isDownloading.value = false;
    }
  }

  async function handleInstallUpdate(): Promise<void> {
    const api = (window as any).electronAPI?.autoUpdater;
    if (!api?.install) {
      ElMessage.warning(t('about.notSupported'));
      return;
    }
    try {
      await api.install();
    } catch (e: any) {
      ElMessage.error(String(e?.message || e));
    }
  }

  function bindAutoUpdaterEvents(): void {
    const api = (window as any).electronAPI?.autoUpdater;
    if (!api) return;
    api.onUpdateAvailable?.((data: { version: string }) => {
      availableVersion.value = data.version;
      if (data.version !== appVersion.value) {
        updateStatus.value = 'available';
      }
    });
    api.onUpdateDownloaded?.((data: { version: string }) => {
      availableVersion.value = data.version;
      updateStatus.value = 'downloaded';
      ElMessage.success(t('about.downloadedHint', { version: data.version }));
    });
    api.onError?.((data: { message: string }) => {
      if (updateStatus.value === 'checking' || updateStatus.value === 'downloading') {
        updateStatus.value = 'error';
        updateError.value = data.message;
      }
    });
  }

  return {
    appVersion,
    updateStatus,
    availableVersion,
    updateError,
    isChecking,
    isDownloading,
    loadAppVersion,
    handleCheckUpdate,
    handleDownloadUpdate,
    handleInstallUpdate,
    bindAutoUpdaterEvents,
  };
}
