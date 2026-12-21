/**
 * New World - 消息操作簇(自 Chat.vue 抽出)
 *
 * 单条消息的用户操作:时间格式化 / 复制(拼接思考过程,成功与失败提示)/
 * 重新生成(先上报最强负面接受度信号,再按上一条 user 消息重发)/
 * 继续生成(待核对恢复门拒绝自动重放)/ 放弃恢复(核对确认门后关闭 checkpoint)。
 * chatStore / gatewayStore 经各自 useXStore() 在 composable 内获取(与 Chat.vue 同一单例);
 * 文案走语言包键(inc-427 收口);接受度信号 reason 为持久化数据,保留原文。
 */
import { ElMessage } from "element-plus/es/components/message/index"
import { ElMessageBox } from "element-plus/es/components/message-box/index";
import { useChatStore } from '@/stores/chat';
import { useGatewayStore } from '@/stores/gateway';
import i18n from '@/locales';

export function useMessageActions() {
  const chatStore = useChatStore();
  const gatewayStore = useGatewayStore();

  function formatTime(timestamp: number): string {
    const date = new Date(timestamp);
    return date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
  }

  async function handleCopy(message: any): Promise<void> {
    try {
      let text = '';

      // 如果有思考过程，添加到复制内容中
      if (message.thinking) {
        text += i18n.global.t('chat.copyThinkingMarker') + '\n' + message.thinking + '\n\n';
      }

      // 添加正文
      text += message.content;

      await navigator.clipboard.writeText(text);
      ElMessage.success(i18n.global.t('common.copied'));
    } catch {
      ElMessage.error(i18n.global.t('common.copyFailed'));
    }
  }

  async function handleRegenerate(messageId: string): Promise<void> {
    const conv = chatStore.currentConversation;
    if (!conv) return;

    /**
     * 【M4-F】用户点「重新生成」= 明确不要上一条答复。
     * 这是可采集的**最强负面信号**(比任何关键词判断都硬)——
     * 用户主动花了一次 token 来换答案,就是不满意。
     */
    try {
      void (window as any).electronAPI?.learning?.recordAcceptance?.({
        conversationId: conv.id,
        messageId,
        verdict: 'rejected',
        reason: '用户点击了「重新生成」',
      });
    } catch (e) {
      console.warn('[Chat] 上报接受度信号失败', e);
    }

    // 执行前校验并启动网关
    await gatewayStore.ensureRunning();

    const msgIndex = conv.messages.findIndex(m => m.id === messageId);
    if (msgIndex > 0) {
      const userMsg = conv.messages[msgIndex - 1];
      if (userMsg.role === 'user') {
        await chatStore.sendMessage(userMsg.content, userMsg.providerId!, userMsg.modelId!);
      }
    }
  }

  async function handleContinue(): Promise<void> {
    if (chatStore.currentRecoverableRun?.requiresReconciliation) {
      ElMessage.warning(i18n.global.t('chat.toolResultUnverified'));
      return;
    }
    // 执行前校验并启动网关
    await gatewayStore.ensureRunning();
    await chatStore.continueGeneration();
  }

  async function handleAbandonRecovery(): Promise<void> {
    const run = chatStore.currentRecoverableRun;
    if (!run?.requiresReconciliation) return;

    try {
      await ElMessageBox.confirm(
        i18n.global.t('recovery.abandonRecoverConfirm'),
        i18n.global.t('recovery.abandonRecoverTitle'),
        {
          confirmButtonText: i18n.global.t('recovery.abandonRecoverConfirmBtn'),
          cancelButtonText: i18n.global.t('common.back'),
          type: 'warning',
        },
      );
    } catch {
      return;
    }

    const abandoned = await chatStore.abandonRecoverableRun(run.runId);
    if (abandoned) ElMessage.success(i18n.global.t('recovery.abandonRecoverDone'));
  }

  return {
    formatTime,
    handleCopy,
    handleRegenerate,
    handleContinue,
    handleAbandonRecovery,
  };
}
