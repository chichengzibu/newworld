/**
 * New World - 聊天侧栏宽度簇(自 Chat.vue 抽出)
 *
 * 侧栏宽度状态(默认 280,边界 200-400)/ 鼠标拖拽 resize(start 绑定 document 级
 * mousemove+mouseup,handle 仅在拖拽中且新宽度落在边界内时更新,stop 解绑并持久化)/
 * restoreSavedWidth 从 localStorage('chatSidebarWidth') 恢复(仅采纳边界内整数值,
 * 越界/损坏值静默丢弃)/ detachResizeListeners 供视图 onUnmounted 调用解除监听。
 * 行为与口径与抽出源完全一致;模板绑定名(chatSidebarWidth/startChatSidebarResize)
 * 保持原样;不在 composable 内注册生命周期钩子(与 useTaskPreview 约定一致,
 * 由 Chat.vue 的 onMounted/onUnmounted 显式调用 restoreSavedWidth/detachResizeListeners)。
 */
import { ref } from 'vue';

const CHAT_SIDEBAR_MIN_WIDTH = 200;
const CHAT_SIDEBAR_MAX_WIDTH = 400;
const CHAT_SIDEBAR_STORAGE_KEY = 'chatSidebarWidth';

export function useChatSidebarResize() {
  const chatSidebarWidth = ref(280);
  let isChatSidebarResizing = false;

  function handleChatSidebarResize(e: MouseEvent): void {
    if (!isChatSidebarResizing) return;

    const newWidth = e.clientX;
    if (newWidth >= CHAT_SIDEBAR_MIN_WIDTH && newWidth <= CHAT_SIDEBAR_MAX_WIDTH) {
      chatSidebarWidth.value = newWidth;
    }
  }

  function stopChatSidebarResize(): void {
    isChatSidebarResizing = false;
    document.body.style.userSelect = '';
    document.removeEventListener('mousemove', handleChatSidebarResize);
    document.removeEventListener('mouseup', stopChatSidebarResize);
    // 保存宽度到本地存储
    localStorage.setItem(CHAT_SIDEBAR_STORAGE_KEY, chatSidebarWidth.value.toString());
  }

  function startChatSidebarResize(_e: MouseEvent): void {
    isChatSidebarResizing = true;
    document.body.style.userSelect = 'none';
    document.addEventListener('mousemove', handleChatSidebarResize);
    document.addEventListener('mouseup', stopChatSidebarResize);
  }

  /** 从本地存储恢复侧栏宽度 —— 仅采纳边界内整数值(与抽出源一致,越界静默丢弃)。 */
  function restoreSavedWidth(): void {
    const savedChatSidebarWidth = localStorage.getItem(CHAT_SIDEBAR_STORAGE_KEY);
    if (savedChatSidebarWidth) {
      const parsedWidth = parseInt(savedChatSidebarWidth);
      if (parsedWidth >= CHAT_SIDEBAR_MIN_WIDTH && parsedWidth <= CHAT_SIDEBAR_MAX_WIDTH) {
        chatSidebarWidth.value = parsedWidth;
      }
    }
  }

  /** 解除 document 级拖拽监听(视图 onUnmounted 调用;不持久化宽度)。 */
  function detachResizeListeners(): void {
    document.removeEventListener('mousemove', handleChatSidebarResize);
    document.removeEventListener('mouseup', stopChatSidebarResize);
  }

  return {
    chatSidebarWidth,
    startChatSidebarResize,
    restoreSavedWidth,
    detachResizeListeners,
  };
}
