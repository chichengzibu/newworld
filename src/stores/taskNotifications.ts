/**
 * New World - 任务完成通知 store (inc-472 · 全局壳层)
 *
 * 【定位】主进程 dispatchToAgent 完成后广播 chat:usage(与 CostTracker 记账同源)。
 * 本 store 独立订阅该通道(与 chat store 的 orb 遥测订阅互不干扰,preload 的
 * onXxx 每调一次注册一个 handler,多订阅安全),且**不按当前会话过滤** ——
 * 「每次任务完成」包含后台会话:前台时右下角浮层提醒,document.hidden 时改发
 * 系统 Notification(Windows 原生 toast 同样落在右下角),回到前台后入队补发浮层。
 *
 * 【时长口径】usage 事件不带耗时。渲染端以 onStreamUpdate 的首帧时间作每会话
 * 轮次起点;两帧间隔 >3s 视为新一轮(上一轮停止/取消未消费起点时不污染本轮)。
 * 无流帧(缓存命中等)则耗时为 null、速度不展示 —— 宁缺毋假。
 *
 * 【开关】chat.notify.taskDone 叶子键(与 schedule.notify.* 同口径:ConfigStore
 * 持久化,乐观翻转、写失败回滚)。关闭时浮层与系统通知都不发。默认开。
 *
 * 【跳转】浮层点击/系统通知点击 → 聚焦窗口 + hash 导航 #/chat?c=<会话id>,
 * 由 Chat.vue 的 ?c 深链消费(onMounted + watch route.query.c)选中对应会话,
 * 与 e2e KS10 钉住的是同一条路径。
 */
import { defineStore } from 'pinia';
import { ref } from 'vue';
import i18n from '@/locales';

export interface TaskDoneItem {
  /** 唯一 id(会话 + 时间戳 + 序号;浮层 key 与计时器句柄用) */
  id: string;
  conversationId: string;
  /** 会话标题;异步取回前先用通用词兜底,取到后原地更新 */
  title: string;
  /** 本轮消耗 tokens 总量 */
  tokens: number;
  /** tokens/s;无耗时数据时 null(速度行省略) */
  tokensPerSec: number | null;
  at: number;
}

/** 浮层堆叠上限:瞬时提醒不堆积,超出丢最旧 */
const MAX_STACK = 4;
const SETTINGS_KEY = 'chat.notify.taskDone';
/** 流帧间隔超过该值视为新一轮(见文件头【时长口径】) */
const ROUND_GAP_MS = 3000;

interface ConfigResponse {
  success?: boolean;
  data?: unknown;
}

interface ConfigApi {
  get?: (key: string) => Promise<ConfigResponse>;
  set?: (key: string, value: unknown) => Promise<ConfigResponse>;
}

interface UsagePayload {
  conversationId?: string;
  usage?: { totalTokens?: number };
}

function configApi(): ConfigApi | undefined {
  return (window as unknown as { electronAPI?: { config?: ConfigApi } }).electronAPI?.config;
}

function chatApi(): {
  onUsage?: (cb: (data: UsagePayload) => void) => (() => void) | undefined;
  onStreamUpdate?: (cb: (data: { conversationId?: string }) => void) => (() => void) | undefined;
} {
  // electron-api.d.ts 的 chat 命名空间类型较宽,这里按实际用到的两个通道取用
  return (window as unknown as {
    electronAPI?: {
      chat?: {
        onUsage?: (cb: (data: UsagePayload) => void) => (() => void) | undefined;
        onStreamUpdate?: (cb: (data: { conversationId?: string }) => void) => (() => void) | undefined;
      };
    };
  }).electronAPI?.chat ?? {};
}

export const useTaskNotificationsStore = defineStore('taskNotifications', () => {
  /** 通知开关(持久化键 chat.notify.taskDone;默认开) */
  const enabled = ref(true);
  /** 前台浮层队列(新在上) */
  const items = ref<TaskDoneItem[]>([]);
  /** 隐藏期队列:document.hidden 期间先走系统通知,回到前台后补发浮层 */
  const hiddenQueue = ref<TaskDoneItem[]>([]);

  /** 每会话轮次起点(首帧时间)/ 最近一帧时间(轮次间隔判定用) */
  const streamStartAt = new Map<string, number>();
  const streamLastAt = new Map<string, number>();

  let unsubscribeUsage: (() => void) | null = null;
  let unsubscribeStream: (() => void) | null = null;
  let detachVisibility: (() => void) | null = null;
  let wired = false;
  let seq = 0;

  async function load(): Promise<void> {
    const api = configApi();
    if (!api || typeof api.get !== 'function') return;
    try {
      const result = await api.get(SETTINGS_KEY);
      if (result?.success === false) return;
      if (typeof result?.data === 'boolean') enabled.value = result.data;
    } catch (error) {
      console.error('task notify settings load failed:', error);
    }
  }

  /** 乐观翻转;写失败回滚到原值(开关状态不谎报)。 */
  async function setEnabled(value: boolean): Promise<void> {
    const previous = enabled.value;
    enabled.value = value;
    const api = configApi();
    if (!api || typeof api.set !== 'function') return;
    try {
      const result = await api.set(SETTINGS_KEY, value);
      if (result?.success === false) throw new Error('config set reported failure');
    } catch (error) {
      console.error('task notify settings save failed:', error);
      enabled.value = previous;
    }
  }

  function pushVisible(item: TaskDoneItem): void {
    items.value = [item, ...items.value].slice(0, MAX_STACK);
  }

  /** 回到前台:隐藏期队列按「新在上」并入浮层,总量仍受 MAX_STACK 帽约束。 */
  function flushHidden(): void {
    if (hiddenQueue.value.length === 0) return;
    const flushed = hiddenQueue.value.slice().reverse();
    hiddenQueue.value = [];
    items.value = [...items.value, ...flushed].slice(0, MAX_STACK);
  }

  function fireOsNotification(item: TaskDoneItem): void {
    if (typeof Notification === 'undefined') return;
    try {
      const n = new Notification(i18n.global.t('taskNotify.title'), {
        body: i18n.global.t('taskNotify.osBody', { title: item.title }),
      });
      n.onclick = () => {
        try {
          window.focus();
        } catch {
          /* 聚焦失败不阻断跳转 */
        }
        jumpTo(item.conversationId);
      };
    } catch {
      /* 系统通知不可用(权限/环境)—— 静默,前台浮层路径兜底 */
    }
  }

  function handleUsage(data: UsagePayload | null | undefined): void {
    if (!enabled.value) return;
    if (!data?.conversationId || !data?.usage) return;
    const conversationId = data.conversationId;
    const now = Date.now();
    const start = streamStartAt.get(conversationId);
    streamStartAt.delete(conversationId);
    const seconds = start ? Math.max(1, Math.round((now - start) / 1000)) : null;
    const tokens = Number(data.usage.totalTokens) || 0;
    const item: TaskDoneItem = {
      id: `${conversationId}-${now}-${++seq}`,
      conversationId,
      title: i18n.global.t('taskNotify.conversation'),
      tokens,
      tokensPerSec: seconds !== null && tokens > 0 ? Math.round((tokens / seconds) * 10) / 10 : null,
      at: now,
    };
    // 会话标题异步取回(chat store 的会话清单),取到前用通用词兜底
    void import('@/stores/chat')
      .then((m) => {
        const conv = m.useChatStore().conversations.find((c) => c.id === conversationId);
        if (conv?.title) item.title = conv.title;
      })
      .catch(() => {
        /* chat store 不可用(早期启动/测试环境)—— 通用词兜底即可 */
      });
    if (typeof document !== 'undefined' && document.hidden) {
      hiddenQueue.value = [...hiddenQueue.value, item].slice(-MAX_STACK);
      fireOsNotification(item);
    } else {
      pushVisible(item);
    }
  }

  function handleStream(data: { conversationId?: string } | null | undefined): void {
    if (!data?.conversationId) return;
    const id = data.conversationId;
    const now = Date.now();
    const last = streamLastAt.get(id);
    // 间隔 >3s 视为新一轮:上一轮停止/取消未消费起点时,不污染本轮时长
    if (last === undefined || now - last > ROUND_GAP_MS) {
      streamStartAt.set(id, now);
    }
    streamLastAt.set(id, now);
  }

  /** 接线(幂等):壳层挂载时调用。非 Electron 环境静默保留默认值。 */
  function wire(): void {
    if (wired) return;
    wired = true;
    void load();
    const api = chatApi();
    unsubscribeUsage = api.onUsage?.((data) => handleUsage(data)) ?? null;
    unsubscribeStream = api.onStreamUpdate?.((data) => handleStream(data)) ?? null;
    if (typeof document !== 'undefined') {
      const onVisible = (): void => {
        if (!document.hidden) flushHidden();
      };
      document.addEventListener('visibilitychange', onVisible);
      detachVisibility = () => document.removeEventListener('visibilitychange', onVisible);
    }
  }

  function unwire(): void {
    if (!wired) return;
    wired = false;
    unsubscribeUsage?.();
    unsubscribeUsage = null;
    unsubscribeStream?.();
    unsubscribeStream = null;
    detachVisibility?.();
    detachVisibility = null;
  }

  function dismiss(id: string): void {
    items.value = items.value.filter((i) => i.id !== id);
  }

  /** 跳转对应会话:hash 导航由路由与 Chat.vue 深链消费承接(通知点击路径无路由实例可用)。 */
  function jumpTo(conversationId: string): void {
    window.location.hash = `#/chat?c=${encodeURIComponent(conversationId)}`;
  }

  return {
    enabled,
    items,
    hiddenQueue,
    load,
    setEnabled,
    wire,
    unwire,
    flushHidden,
    dismiss,
    jumpTo,
  };
});
