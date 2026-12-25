/**
 * inc-472: 任务完成通知 store 契约
 * 覆盖: 开关持久化(乐观翻转/写失败回滚) / usage→浮层(耗时与速度口径) /
 * 开关关不发 / 隐藏期入队+回前台补发 / 堆叠帽与新在上 / 深链 hash / id 唯一性
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { setActivePinia, createPinia } from 'pinia';

vi.mock('@/stores/chat', () => ({
  useChatStore: () => ({
    conversations: [{ id: 'conv-1', title: '翻译任务' }],
  }),
}));

const { api } = vi.hoisted(() => {
  const api: {
    usageCallbacks: Array<(data: unknown) => void>;
    streamCallbacks: Array<(data: unknown) => void>;
    configGet: ReturnType<typeof vi.fn>;
    configSet: ReturnType<typeof vi.fn>;
    onUsage: ReturnType<typeof vi.fn>;
    onStreamUpdate: ReturnType<typeof vi.fn>;
  } = {
    usageCallbacks: [],
    streamCallbacks: [],
    configGet: vi.fn(),
    configSet: vi.fn(),
    onUsage: vi.fn(),
    onStreamUpdate: vi.fn(),
  };
  return { api };
});

import { useTaskNotificationsStore } from '../../../src/stores/taskNotifications';

function usage(conversationId: string, totalTokens: number) {
  return { conversationId, usage: { totalTokens } };
}

function setHidden(value: boolean): void {
  Object.defineProperty(document, 'hidden', { configurable: true, value });
}

describe('taskNotifications store (inc-472)', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    api.usageCallbacks = [];
    api.streamCallbacks = [];
    api.configGet.mockReset();
    api.configSet.mockReset();
    api.onUsage.mockReset();
    api.onStreamUpdate.mockReset();
    api.configGet.mockResolvedValue({ success: true, data: true });
    api.configSet.mockResolvedValue({ success: true });
    api.onUsage.mockImplementation((cb: (data: unknown) => void) => {
      api.usageCallbacks.push(cb);
      return () => {};
    });
    api.onStreamUpdate.mockImplementation((cb: (data: unknown) => void) => {
      api.streamCallbacks.push(cb);
      return () => {};
    });
    (window as unknown as { electronAPI: unknown }).electronAPI = {
      config: { get: api.configGet, set: api.configSet },
      chat: { onUsage: api.onUsage, onStreamUpdate: api.onStreamUpdate },
    };
    setHidden(false);
  });

  it('默认开;load 以 ConfigStore 持久值为准', async () => {
    const store = useTaskNotificationsStore();
    expect(store.enabled).toBe(true);
    api.configGet.mockResolvedValue({ success: true, data: false });
    await store.load();
    expect(store.enabled).toBe(false);
    expect(api.configGet).toHaveBeenCalledWith('chat.notify.taskDone');
  });

  it('setEnabled 乐观翻转并写叶子键;写失败回滚', async () => {
    const store = useTaskNotificationsStore();
    await store.setEnabled(false);
    expect(store.enabled).toBe(false);
    expect(api.configSet).toHaveBeenCalledWith('chat.notify.taskDone', false);
    api.configSet.mockResolvedValue({ success: false });
    await store.setEnabled(true);
    expect(store.enabled).toBe(false);
  });

  it('wire 订阅双通道;流帧起点 + usage 到达 → 浮层带 tokens 与速度', async () => {
    const store = useTaskNotificationsStore();
    store.wire();
    expect(api.onUsage).toHaveBeenCalledTimes(1);
    expect(api.onStreamUpdate).toHaveBeenCalledTimes(1);
    api.streamCallbacks[0]?.({ conversationId: 'conv-1' });
    api.usageCallbacks[0]?.(usage('conv-1', 123));
    expect(store.items).toHaveLength(1);
    expect(store.items[0]?.tokens).toBe(123);
    expect(store.items[0]?.tokensPerSec).toBe(123);
    // 会话标题异步取回(chat store 桩),微任务刷新后落位
    await vi.waitFor(() => {
      expect(store.items[0]?.title).toBe('翻译任务');
    });
  });

  it('开关关闭时 usage 不发浮层', () => {
    const store = useTaskNotificationsStore();
    store.enabled = false;
    store.wire();
    api.usageCallbacks[0]?.(usage('conv-1', 100));
    expect(store.items).toHaveLength(0);
  });

  it('无流帧起点时速度为 null(宁缺毋假)', () => {
    const store = useTaskNotificationsStore();
    store.wire();
    api.usageCallbacks[0]?.(usage('conv-2', 50));
    expect(store.items[0]?.tokensPerSec).toBeNull();
  });

  it('document.hidden 期间入隐藏队+系统通知路径;回前台补发浮层', async () => {
    const store = useTaskNotificationsStore();
    store.wire();
    setHidden(true);
    api.usageCallbacks[0]?.(usage('conv-1', 80));
    expect(store.items).toHaveLength(0);
    expect(store.hiddenQueue).toHaveLength(1);
    setHidden(false);
    document.dispatchEvent(new Event('visibilitychange'));
    expect(store.hiddenQueue).toHaveLength(0);
    expect(store.items).toHaveLength(1);
  });

  it('堆叠帽 4 且新在上;同会话同毫秒 id 不碰撞', () => {
    const store = useTaskNotificationsStore();
    store.wire();
    for (let i = 0; i < 5; i++) {
      api.usageCallbacks[0]?.(usage('conv-1', 10 + i));
    }
    expect(store.items).toHaveLength(4);
    expect(store.items[0]?.tokens).toBe(14);
    const ids = new Set(store.items.map((i) => i.id));
    expect(ids.size).toBe(4);
  });

  it('dismiss 移除指定条目;jumpTo 走 #/chat?c= 深链', () => {
    const store = useTaskNotificationsStore();
    store.wire();
    api.usageCallbacks[0]?.(usage('conv-1', 10));
    const id = store.items[0]!.id;
    store.dismiss(id);
    expect(store.items).toHaveLength(0);
    store.jumpTo('conv-1');
    expect(window.location.hash).toContain('#/chat?c=conv-1');
  });
});
