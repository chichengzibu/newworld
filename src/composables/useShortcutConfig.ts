/**
 * New World - 快捷键配置 composable
 *
 * 自 Settings.vue 机械抽出(代码结构整理):全局快捷键(截屏捕捉)配置 ——
 * 加载(缺失回退默认)/ ShortcutRecorder inline 自动保存(watch,失败仅日志)/
 * 显式保存(成功与失败提示)/ 恢复默认。消息文案经 t 注入 —— 行为与 i18n
 * 口径不变;模板绑定名保持原样。
 */
import { ref, watch } from 'vue';
import { ElMessage } from 'element-plus/es/components/message/index';

export interface UseShortcutConfigOptions {
  /** i18n 翻译函数(与 Settings.vue 同一 t 实例)。 */
  t: (key: string, named?: Record<string, unknown>) => string;
}

export function useShortcutConfig(options: UseShortcutConfigOptions) {
  const { t } = options;

  const shortcutConfig = ref({ toggle: 'Ctrl+Alt+P' });

  async function loadShortcutConfig(): Promise<void> {
    try {
      if ((window as any).electronAPI?.shortcut) {
        const result = await (window as any).electronAPI.shortcut.get();
        if (result?.success && result?.data) {
          shortcutConfig.value = {
            toggle: result.data.toggle || 'Ctrl+Alt+P'
          };
        }
      }
    } catch (error) {
      console.error('加载快捷键配置失败:', error);
    }
  }

  // v4.4: ShortcutRecorder 改用 inline save,自动 watch
  watch(
    () => shortcutConfig.value.toggle,
    async (newVal, oldVal) => {
      if (newVal && newVal !== oldVal) {
        try {
          await (window as any).electronAPI?.shortcut?.set('toggle', newVal);
        } catch (e) {
          console.error('快捷键自动保存失败:', e);
        }
      }
    }
  );

  async function saveShortcutConfig(): Promise<void> {
    try {
      if ((window as any).electronAPI?.shortcut) {
        const result = await (window as any).electronAPI.shortcut.set('toggle', shortcutConfig.value.toggle);
        if (result?.success) {
          ElMessage.success(t('settings.shortcutSaved'));
        } else {
          ElMessage.error(result?.error || t('settings.saveFailed'));
        }
      }
    } catch (error) {
      console.error('保存快捷键配置失败:', error);
      ElMessage.error(t('settings.saveFailed'));
    }
  }

  function resetShortcutConfig(): void {
    shortcutConfig.value.toggle = 'Ctrl+Alt+P';
    void saveShortcutConfig();
  }

  return {
    shortcutConfig,
    loadShortcutConfig,
    resetShortcutConfig,
  };
}
