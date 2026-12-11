/**
 * New World - 核心记忆 composable
 *
 * 自 Settings.vue 机械抽出(代码结构整理):核心记忆编辑簇 —— 输入防抖保存
 * (500ms)/ 显式保存 / 清空全部记忆(确认门,取消静默)。hermesMemoryStore 经
 * useHermesMemoryStore() 在 composable 内获取(与 Settings.vue 同一单例);
 * 消息文案经 t 注入 —— 行为与 i18n 口径不变;模板绑定名保持原样。
 */
import { ElMessage } from 'element-plus/es/components/message/index';
import { ElMessageBox } from 'element-plus/es/components/message-box/index';
import { useHermesMemoryStore } from '@/stores/hermesMemory';

export interface UseCoreMemoryOptions {
  /** i18n 翻译函数(与 Settings.vue 同一 t 实例)。 */
  t: (key: string, named?: Record<string, unknown>) => string;
}

export function useCoreMemory(options: UseCoreMemoryOptions) {
  const { t } = options;
  const hermesMemoryStore = useHermesMemoryStore();

  let memorySaveTimer: any = null;
  function handleCoreMemoryChange(value: string): void {
    if (memorySaveTimer) {
      clearTimeout(memorySaveTimer);
    }
    memorySaveTimer = setTimeout(async () => {
      await hermesMemoryStore.updateCoreMemory(value);
    }, 500);
  }

  async function saveCoreMemory(): Promise<void> {
    await hermesMemoryStore.updateCoreMemory(hermesMemoryStore.editingCoreMemory);
    ElMessage.success(t('settings.coreMemorySaved'));
  }

  async function clearAllMemories(): Promise<void> {
    try {
      await ElMessageBox.confirm(t('dialog.confirmClearMemory'), t('dialog.clearMemoryTitle'), {
        confirmButtonText: t('dialog.clearMemoryButton'),
        cancelButtonText: t('dialog.cancelButton'),
        type: t('dialog.warningType') as 'warning'
      });
      hermesMemoryStore.setCoreMemory('');
      hermesMemoryStore.setExperienceMemory('');
      hermesMemoryStore.setMemories([]);
      hermesMemoryStore.editingCoreMemory = '';
      await hermesMemoryStore.saveCoreMemory('');
      ElMessage.success(t('settings.memoriesCleared'));
    } catch {}
  }

  return {
    handleCoreMemoryChange,
    saveCoreMemory,
    clearAllMemories,
  };
}
