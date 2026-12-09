/**
 * New World - 会话管理动作 composable
 *
 * 自 Chat.vue 机械抽出(代码结构整理):新建对话(继承当前 provider/model 选择)/ 切换会话 /
 * 会话动作(置顶/取消置顶/重命名/归档/导出/删除)/ 单会话导出 / 批量删除与批量归档 /
 * 恢复归档。chatStore 经 useChatStore() 在 composable 内获取(与 Chat.vue 同一单例);
 * currentProviderId/currentModelId 由 Chat.vue 的 computed 注入(仅读取,用于新建对话时
 * 继承模型选择)—— 行为与文案口径不变;模板绑定名保持原样。
 */
import { ElMessage } from 'element-plus/es/components/message/index';
import { ElMessageBox } from 'element-plus/es/components/message-box/index';
import { useChatStore } from '@/stores/chat';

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
      ElMessage.success('新对话已创建');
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
        ElMessage.success('已置顶');
        break;
      case 'unpin':
        await chatStore.pinConversation(conv.id, false);
        ElMessage.success('已取消置顶');
        break;
      case 'rename':
        // 与 delete 同口径: 取消/弹窗异常静默, 不向调用方上抛
        try {
          const { value } = await ElMessageBox.prompt('输入新名称', '重命名', {
            confirmButtonText: '确定',
            cancelButtonText: '取消',
            inputValue: conv.title
          });
          if (value) {
            await chatStore.updateConversation(conv.id, { title: value });
            ElMessage.success('已重命名');
          }
        } catch {}
        break;
      case 'archive':
        await chatStore.archiveConversation(conv.id);
        ElMessage.success('已归档');
        break;
      case 'export':
        await handleExportSingle(conv, 'markdown');
        break;
      case 'delete':
        try {
          await ElMessageBox.confirm('确定要删除这个会话吗？', '删除确认', {
            confirmButtonText: '删除',
            cancelButtonText: '取消',
            type: 'warning'
          });
          await chatStore.deleteConversation(conv.id);
          ElMessage.success('已删除');
        } catch {}
        break;
    }
  }

  async function handleExportSingle(conv: any, format: string): Promise<void> {
    try {
      const result = await window.electronAPI?.conversation?.export(conv, format as any);
      if (result?.success) {
        ElMessage.success(`已导出到: ${result.data?.filePath}`);
      } else {
        ElMessage.error(result?.error || '导出失败');
      }
    } catch (err: any) {
      ElMessage.error(err.message || '导出失败');
    }
  }

  async function handleBatchDelete(): Promise<void> {
    try {
      await ElMessageBox.confirm(`确定要删除选中的 ${chatStore.selectedConversations.length} 个会话吗？`, '批量删除', {
        confirmButtonText: '删除',
        cancelButtonText: '取消',
        type: 'warning'
      });
      await chatStore.batchDeleteConversations(chatStore.selectedConversations);
      ElMessage.success('批量删除完成');
    } catch {}
  }

  async function handleBatchArchive(): Promise<void> {
    for (const id of chatStore.selectedConversations) {
      await chatStore.archiveConversation(id);
    }
    chatStore.clearConversationSelection();
    ElMessage.success('批量归档完成');
  }

  async function handleUnarchive(id: string): Promise<void> {
    await chatStore.unarchiveConversation(id);
    ElMessage.success('已恢复');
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
