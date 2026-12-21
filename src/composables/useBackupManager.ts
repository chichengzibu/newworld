/**
 * New World - 本地备份管理 composable
 *
 * 自 Settings.vue 机械抽出(代码结构整理):备份列表刷新 / 创建 / 恢复(含确认门)/
 * 导入(zip 选择) / 导出(另存为 + copy) / 打开备份目录 / 打开文件所在目录,
 * 以及时间/大小格式化。状态(ref)由 composable 内部持有并整体返回,
 * 消息文案经 t 注入 —— 行为与 i18n 口径不变; 模板绑定名保持原样。
 */
import { ref } from 'vue';
import { ElMessage } from 'element-plus/es/components/message/index';
import { ElMessageBox } from 'element-plus/es/components/message-box/index';
import type { BackupInfo } from '@/types/electron-api';

export interface UseBackupManagerOptions {
  /** i18n 翻译函数(与 Settings.vue 同一 t 实例)。 */
  t: (key: string, named?: Record<string, unknown>) => string;
}

export function useBackupManager(options: UseBackupManagerOptions) {
  const { t } = options;

  // 状态由 composable 持有(原 Settings.vue 局部 ref, 模板绑定名不变)
  const backupList = ref<BackupInfo[]>([]);
  const backupIncludeKeys = ref(false);
  const backupBusy = ref(false);

  function formatBackupTime(ts: number): string {
    try { return new Date(ts).toLocaleString() } catch { return String(ts) }
  }

  function formatBackupSize(n: number): string {
    if (!Number.isFinite(n) || n <= 0) return '0 B'
    if (n < 1024) return `${n} B`
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
    return `${(n / (1024 * 1024)).toFixed(1)} MB`
  }

  function backupErrText(e: unknown): string {
    return e instanceof Error ? e.message : String(e)
  }

  async function refreshBackupList(): Promise<void> {
    try {
      const r = await window.electronAPI.backup.list();
      backupList.value = r?.success && Array.isArray(r.data) ? r.data : [];
    } catch {
      backupList.value = [];
    }
  }

  async function handleBackupCreate(): Promise<void> {
    backupBusy.value = true;
    try {
      const r = await window.electronAPI.backup.create({ includeApiKeys: backupIncludeKeys.value });
      if (!r?.success) throw new Error(r?.error || 'create failed');
      await refreshBackupList();
      ElMessage.success(t('settings.backupCreateOk'));
    } catch (e) {
      ElMessage.error(t('settings.backupCreateFail', { error: backupErrText(e) }));
    } finally {
      backupBusy.value = false;
    }
  }

  async function doRestore(filePath: string): Promise<void> {
    try {
      await ElMessageBox.confirm(t('settings.backupRestoreConfirm'), t('settings.backupRestore'), { type: 'warning' });
    } catch {
      return; // 用户取消
    }
    backupBusy.value = true;
    try {
      const r = await window.electronAPI.backup.restore(filePath);
      if (!r?.success) throw new Error(r?.error || 'restore failed');
      await refreshBackupList();
      ElMessage.success(t('settings.backupRestoreOk'));
    } catch (e) {
      ElMessage.error(t('settings.backupRestoreFail', { error: backupErrText(e) }));
    } finally {
      backupBusy.value = false;
    }
  }

  function handleBackupRestore(filePath: string): Promise<void> {
    return doRestore(filePath);
  }

  async function handleBackupImport(): Promise<void> {
    try {
      const picked = await window.electronAPI.dialog.openFile({
        title: t('settings.backupImportSelect'),
        properties: ['openFile'],
        filters: [{ name: t('settings.backupFileFilter'), extensions: ['zip'] }],
      }) as { filePaths?: string[]; path?: string } | undefined;
      const filePath = picked?.filePaths?.[0] ?? picked?.path;
      if (filePath) await doRestore(filePath);
    } catch {
      // 用户取消选文件
    }
  }

  async function handleBackupExport(filePath: string): Promise<void> {
    try {
      const saved = await window.electronAPI.dialog.saveFile({
        title: t('settings.backupExport'),
        defaultPath: filePath.split(/[\\/]/).pop(),
        filters: [{ name: t('settings.backupFileFilter'), extensions: ['zip'] }],
      });
      if (saved?.canceled || !saved.filePath) return;
      const r = await window.electronAPI.backup.copy(filePath, saved.filePath);
      if (!r?.success) throw new Error(r?.error || 'copy failed');
      ElMessage.success(saved.filePath);
    } catch (e) {
      ElMessage.error(backupErrText(e));
    }
  }

  async function handleBackupShow(filePath: string): Promise<void> {
    try {
      const r = await window.electronAPI.file.showInFolder(filePath);
      if (!r?.success) ElMessage.error(r?.error || 'open folder failed');
    } catch (e) {
      ElMessage.error(backupErrText(e));
    }
  }

  async function handleBackupOpenFolder(): Promise<void> {
    try {
      const r = await window.electronAPI.backup.openFolder();
      if (!r?.success) ElMessage.error(r?.error || 'open folder failed');
    } catch (e) {
      ElMessage.error(backupErrText(e));
    }
  }

  return {
    backupList,
    backupIncludeKeys,
    backupBusy,
    formatBackupTime,
    formatBackupSize,
    refreshBackupList,
    handleBackupCreate,
    handleBackupRestore,
    handleBackupImport,
    handleBackupExport,
    handleBackupShow,
    handleBackupOpenFolder,
  };
}
