/**
 * New World - 聊天滚动簇(自 Chat.vue 抽出)
 *
 * 虚拟滚动与智能跟随:virtualizer 配置(options 作为响应式源)/ 行测量收窄 /
 * 虚拟行映射 / 底部检测(50px 阈值)/ 滚动到底部(智能判断)/ 滚动事件处理 /
 * 三个跟随 watch(会话切换即时到底、消息数量变化跟随、流式内容增长节流跟随)。
 * messagesContainer 为 Chat.vue 模板 ref 经 options 注入(挂载前为 null);
 * chatStore 经 useChatStore() 在 composable 内获取(与 Chat.vue 同一单例);
 * 行为与口径与抽出源完全一致,模板绑定名保持原样。
 * virtualizer 一并透出:模板 messages-virtual-inner 消费 getTotalSize(),
 * 顶层 ref 自动解包口径与抽出源一致。
 */
import { computed, nextTick, ref, watch } from 'vue';
import { useVirtualizer } from '@tanstack/vue-virtual';
import { useChatStore } from '@/stores/chat';

export interface UseChatScrollOptions {
  /** Chat.vue messages-container 模板 ref(挂载前为 null)。 */
  container: { value: HTMLElement | null };
}

export function useChatScroll(options: UseChatScrollOptions) {
  const chatStore = useChatStore();

  // ============ 虚拟滚动 (大厂 Chat 体感优化) ============
  // 长对话只渲染可视区 + overscan 缓冲,避免全量 DOM 导致滚动卡顿。
  const messages = computed(() => chatStore.currentConversation?.messages ?? []);

  // 【M4-K 修复 —— 这是个藏了 36 天的 P0】
  // `useVirtualizer` 返回的是 **Ref<Virtualizer>**,不是 Virtualizer 实例。
  //   · 模板里写 `virtualizer.getTotalSize()` **没事** —— Vue 模板会自动解包顶层 ref
  //   · 脚本里写 `virtualizer.getVirtualItems()` **必炸** —— 脚本不解包
  // 实测症状:打开任何**有消息的会话** → `getVirtualItems is not a function` →
  // paintFatalError 盖一层全屏红框 → **整个聊天界面不可用**(2026-10-09 引入,
  // 一直带在 master 上;之前没人发现,是因为实跑只覆盖了首屏空状态)。
  //
  // 为什么 typecheck 一直是绿的:上一版用 `as unknown as Virtualizer<...>`
  // 断言把类型错误一并吞了。**断言能骗过 tsc,骗不过运行期** —— 现已删掉断言,
  // 让类型系统继续守着这条线。
  //
  // 【顺手修掉原注释里的已知限制】count 之前是**初始长度快照**
  // (options 是普通对象 → vue-virtual 只监听 options 的**对象引用**,不追踪 count 字段)
  // → 会话消息动态增减时 count 不重算 → 新消息可能不渲染。
  // vue-virtual 的正确用法是**把整个 options 作为响应式源**:
  //   useVirtualizer(computed(() => ({...})))
  // 它的 watch(() => unref(options)) 会在 options 变化时 setOptions → count 跟上。
  const virtualizer = useVirtualizer(computed(() => ({
    count: messages.value.length,
    getScrollElement: () => options.container.value,
    estimateSize: () => 140,
    overscan: 8,
    getItemKey: (index) => messages.value[index]?.id ?? index,
  })));

  // 模板 ref 回调的 el 类型偏宽 (Element | ComponentPublicInstance | null),
  // measureElement 只要 Element | null —— 收窄包装 (el 为 null 时返回 null, 组件实例丢弃)
  const measureRow = (el: unknown): void => {
    const node = (el instanceof Element ? el : null) as Element | null;
    virtualizer.value.measureElement(node);
  };

  // 把每条消息对象挂到虚拟行上,模板用 row.message 访问
  const virtualRows = computed(() =>
    virtualizer.value.getVirtualItems().map((vi) => ({
      ...vi,
      message: messages.value[vi.index],
    }))
  );

  // (P1-4: expandedThinking 移除 — ThinkingBlock 内部管理展开状态)
  const isAtBottom = ref(true); // 用户是否在聊天底部

  /**
   * 检测用户是否在聊天底部（50px 阈值）
   */
  function checkIsAtBottom(): boolean {
    if (!options.container.value) return true;
    const container = options.container.value;
    const threshold = 50; // 距离底部 50px 以内认为是在底部
    return container.scrollHeight - container.scrollTop - container.clientHeight < threshold;
  }

  /**
   * 滚动到底部（智能判断）
   */
  function scrollToBottom(force = false, instant = false): void {
    nextTick(() => {
      const len = messages.value.length;
      if (len === 0) return;
      // 智能判断：如果用户向上滚动超过 50px，且不是强制滚动，则不滚动
      if (!force && !checkIsAtBottom()) {
        return;
      }
      // 虚拟滚动:滚动到最后一条(对齐底部),流式输出时持续跟随
      virtualizer.value.scrollToIndex(len - 1, {
        align: 'end',
        behavior: instant ? 'auto' : 'smooth',
      });
      isAtBottom.value = true;
    });
  }

  /**
   * 处理滚动事件，更新isAtBottom状态
   */
  function handleScroll(): void {
    isAtBottom.value = checkIsAtBottom();
  }

  // 监听对话切换:切换对话时即时滚动到底部
  watch(() => chatStore.currentConversationId, () => {
    nextTick(() => {
      scrollToBottom(true, true);
    });
  });

  // 监听消息数量变化:消息数量变化时，滚动到底部（只有在用户原本在底部时才滚动）
  watch(() => chatStore.currentConversation?.messages.length, () => {
    scrollToBottom(false);
  });

  // 监听每条消息的内容变化（针对流式输出）
  watch(() => {
    const conv = chatStore.currentConversation;
    if (!conv || conv.messages.length === 0) return null;
    // 只检查最后一条助手消息的长度变化
    const lastMsg = conv.messages[conv.messages.length - 1];
    if (lastMsg.role === 'assistant') {
      return lastMsg.content?.length || 0;
    }
    return null;
  }, (newLength, oldLength) => {
    // 只有在内容增加且用户在底部时才滚动
    if (newLength && oldLength && newLength > oldLength && isAtBottom.value) {
      // 节流：只有内容增长一定长度才滚动
      if (newLength - oldLength > 5) {
        scrollToBottom(false);
      }
    }
  }, { deep: true });

  return { virtualizer, virtualRows, measureRow, handleScroll, scrollToBottom };
}
