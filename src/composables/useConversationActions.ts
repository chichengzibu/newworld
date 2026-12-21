/**
 * New World - 会话管理动作 composable
 *
 * 自 Chat.vue 机械抽出(代码结构整理):新建对话(继承当前 provider/model 选择)/ 切换会话 /
 * 会话动作(置顶/取消置顶/重命名/归档/导出/删除)/ 单会话导出 / 批量删除与批量归档 /
 * 恢复归档。chatStore 经 useChatStore() 在 composable 内获取(与 Chat.vue 同一单例);
 * currentProviderId/currentModelId 由 Chat.vue 的 computed 注入(仅读取,用于新建对话时
 * 继承模型选择)—— 文案走语言包键(inc-427 收口);模板绑定名保持原样。
 */
import { ElMessage } from 'element-plus/es/components/message/index';
import { ElMessageBox } from 'element-plus/es/components/message-box/index';
import { useChatStore } from '@/stores/chat';
import i18n from '@/locales';

export interface UseConversationActionsOptions {
  /** 当前会话 providerId(Chat.vue computed,仅读取)。 */
  currentProviderId: { readonly value: string | null | undefined };
  /** 当前会话 modelId(Chat.vue computed,仅读取)。 */
  currentModelId: { readonly value: string | null | undefined };
}

export function useConversationActions(options: UseConversationActionsOptions) {
  const { currentProviderId, currentModelId } = options;
  const chatStore = useChatStore();

  async function handleNewChat(): Promise<void> {
    // 新建对话时，会自动继承上一个对话的模型（在 store 中处理）
    const conv = await chatStore.createConversation({
      providerId: currentProviderId.value || undefined,
      modelId: currentModelId.value || undefined
    });
    if (conv) {
      ElMessage.success(i18n.global.t('chat.newConvCreated'));
    }
  }

  function handleSelectConversation(id: string): void {
    // 切换会话时，模型选择器会自动通过 computed 属性更新
    // 不需要手动同步
    chatStore.selectConversation(id);
  }

  async function handleConversationAction(command: string, conv: any): Promise<void> {
    switch (command) {
      case 'pin':
        await chatStore.pinConversation(conv.id, true);
        ElMessage.success(i18n.global.t('chat.pinSuccess'));
        break;
      case 'unpin':
        await chatStore.pinConversation(conv.id, false);
        ElMessage.success(i18n.global.t('chat.unpinned'));
        break;
      case 'rename':
        // 与 delete 同口径: 取消/弹窗异常静默, 不向调用方上抛
        try {
          const { value } = await ElMessageBox.prompt(i18n.global.t('chat.renamePrompt'), i18n.global.t('chat.rename'), {
            confirmButtonText: i18n.global.t('common.ok'),
            cancelButtonText: i18n.global.t('common.cancel'),
            inputValue: conv.title
          });
          if (value) {
            await chatStore.updateConversation(conv.id, { title: value });
            ElMessage.success(i18n.global.t('chat.renamed'));
          }
        } catch {}
        break;
      case 'archive':
        await chatStore.archiveConversation(conv.id);
        ElMessage.success(i18n.global.t('chat.archived'));
        break;
      case 'export':
        await handleExportSingle(conv, 'markdown');
        break;
      case 'delete':
        try {
          await ElMessageBox.confirm(i18n.global.t('chat.deleteConvConfirm'), i18n.global.t('common.deleteConfirm'), {
            confirmButtonText: i18n.global.t('common.delete'),
            cancelButtonText: i18n.global.t('common.cancel'),
            type: 'warning'
          });
          await chatStore.deleteConversation(conv.id);
          ElMessage.success(i18n.global.t('chat.deleted'));
        } catch {}
        break;
    }
  }

  async function handleExportSingle(conv: any, format: string): Promise<void> {
    try {
      const result = await window.electronAPI?.conversation?.export(conv, format as any);
      if (result?.success) {
        ElMessage.success(i18n.global.t('chat.exported', { path: result.data?.filePath }));
      } else {
        ElMessage.error(result?.error || i18n.global.t('chat.exportFailed'));
      }
    } catch (err: any) {
      ElMessage.error(err.message || i18n.global.t('chat.exportFailed'));
    }
  }

  async function handleBatchDelete(): Promise<void> {
    try {
      await ElMessageBox.confirm(i18n.global.t('chat.batchDeleteConfirm', { count: chatStore.selectedConversations.length }), i18n.global.t('chat.batchDelete'), {
        confirmButtonText: i18n.global.t('common.delete'),
        cancelButtonText: i18n.global.t('common.cancel'),
        type: 'warning'
      });
      await chatStore.batchDeleteConversations(chatStore.selectedConversations);
      ElMessage.success(i18n.global.t('chat.batchDeleteDone'));
    } catch {}
  }

  async function handleBatchArchive(): Promise<void> {
    for (const id of chatStore.selectedConversations) {
      await chatStore.archiveConversation(id);
    }
    chatStore.clearConversationSelection();
    ElMessage.success(i18n.global.t('chat.batchArchiveDone'));
  }

  async function handleUnarchive(id: string): Promise<void> {
    await chatStore.unarchiveConversation(id);
    ElMessage.success(i18n.global.t('chat.restored'));
  }

  return {
    handleNewChat,
    handleSelectConversation,
    handleConversationAction,
    handleExportSingle,
    handleBatchDelete,
    handleBatchArchive,
    handleUnarchive,
  };
}
