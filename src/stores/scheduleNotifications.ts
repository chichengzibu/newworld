/**
 * New World - 调度通知意图 store（渲染端 · inc-429「调度产品化三件套」之三）
 *
 * 【定位】主进程 ScheduleNotifier 发射的数据经两条路到达这里:
 *   · 实时:壳层(AppLayout)订阅 preload 的 schedule.onNotification / onFailCount
 *   · 回放:挂载时经 schedule.notificationsList 拉意图环形缓冲 + failCount24h → seed
 * 两路数据分工明确(inc-429 保真修正):
 *   · 意图环形缓冲 → 只驱动失败浮面与 e2e/下钻(受推送开关约束,e2e 钉「开关关时不发意图」)
 *   · failCount24h 持久失败计数 → 主进程专用持久失败日志(schedule.failLog)派生
 *     (与开关解耦、重启后仍在、免疫历史 100 条截断),
 *     是角标(SideNav)与顶部横幅(Schedule)的唯一计数源 —— 对齐已批准效果图
 *     「推送关闭后仅 rail 角标与失败横幅可见」。
 *
 * 【为什么是 pinia 而非散件 ref】仓库现状即 pinia(stores/*.ts 全部 defineStore),
 * 角标(SideNav)与横幅(Schedule.vue)与浮面(toast 组件)跨组件共享同一份计数,
 * 单例 store 保证「同源」——三处读到的失败计数永远一致。
 *
 * 【fail 唯一必达】只有 fail 意图驱动右下角浮面(带查看详情/立即重试双按钮);
 * expire/success/cancel 只入环形缓冲供 e2e 与审计回放,不弹浮面;失败计数另源自专用持久失败日志(见【定位】)。
 */
import { defineStore } from 'pinia';
import { ref } from 'vue';

/** 与主进程 ScheduleNotifier 的四语义对齐(渲染端镜像类型,避免跨进程 import)。 */
export type ScheduleNotificationKind = 'fail' | 'expire' | 'success' | 'cancel';

/** 主进程 ScheduleNotificationIntent 的渲染端镜像(title/text 已格式化好,直接显示)。 */
export interface ScheduleNotificationIntent {
  id: string;
  kind: ScheduleNotificationKind;
  taskId: string;
  taskName: string;
  title: string;
  text: string;
  params: Record<string, unknown>;
  at: number;
}

/** 与主进程环形缓冲同上限(50),渲染端不无限增长。 */
const MAX_INTENTS = 50;

export const useScheduleNotificationsStore = defineStore('scheduleNotifications', () => {
  /** 环形缓冲镜像(新→旧),ipc/广播两路汇入。 */
  const intents = ref<ScheduleNotificationIntent[]>([]);
  /** 当前驱动浮面的 fail 意图(null = 不显示);用户操作或关闭后清空。 */
  const toastIntent = ref<ScheduleNotificationIntent | null>(null);
  /**
   * 【inc-429】历史下钻请求标记。两个触发源共用:
   *   · 浮面「查看详情」→ { taskId } 定位到某任务
   *   · 顶部横幅「查看失败详情」→ { status: 'failed' } 过滤到失败运行
   * nonce 保证同参数重复请求也能触发面板 watch;TaskHistoryPanel 消费后清除。
   */
  const drillRequest = ref<{ taskId?: string; status?: string; nonce: number } | null>(null);

  /** 汇入一条实时意图(广播路);fail 意图同时置浮面。去重按 id。 */
  function ingest(intent: ScheduleNotificationIntent | null | undefined): void {
    if (!intent || typeof intent.id !== 'string' || !intent.kind) return;
    intents.value = [intent, ...intents.value.filter((i) => i.id !== intent.id)].slice(0, MAX_INTENTS);
    if (intent.kind === 'fail') {
      toastIntent.value = intent;
    }
  }

  /**
   * 回放环形缓冲 + 失败计数快照(启动 seed)。只补缓冲不触发浮面,避免应用重启时
   * 弹一堆历史失败。failCount24h 快照先写再去重:intents 为空时计数也必须落位
   * (推送关时环形缓冲恒空,计数仍要从持久历史恢复)。
   */
  function seed(
    list: ScheduleNotificationIntent[] | null | undefined,
    failCount?: number,
  ): void {
    if (typeof failCount === 'number') setFailCount(failCount);
    if (!Array.isArray(list)) return;
    const seen = new Set(intents.value.map((i) => i.id));
    const fresh = list.filter((i) => i && typeof i.id === 'string' && !seen.has(i.id));
    if (fresh.length === 0) return;
    intents.value = [...intents.value, ...fresh]
      .sort((a, b) => (b.at ?? 0) - (a.at ?? 0))
      .slice(0, MAX_INTENTS);
  }

  /**
   * 「近 24h 失败」计数 —— 角标与横幅同源。源自主进程专用持久失败日志派生
   * (notificationsList.seed 启动快照 + schedule:fail-count 广播增量),独立于推送开关:
   * 推送关时无 fail 意图,计数仍随失败增长。不取自意图环形缓冲(缓冲受开关约束,
   * 取自它会让开关关时角标/横幅归零,与已批准效果图相悖),也不取自按 100 条截断的
   * 运行历史(24h 内 >100 次运行会少计)。
   */
  const failCount24h = ref(0);

  /** 写入计数(广播/seed 两路);非法值落 0,fail-closed 不显示错数。 */
  function setFailCount(count: unknown): void {
    failCount24h.value = typeof count === 'number' && Number.isFinite(count) && count >= 0 ? Math.floor(count) : 0;
  }

  function dismissToast(): void {
    toastIntent.value = null;
  }

  /** 发起下钻请求(taskId 与/或 status);调用方随后路由跳 /schedule 或由面板就地消费。 */
  function requestDrill(opts: { taskId?: string; status?: string }): void {
    drillRequest.value = { taskId: opts.taskId, status: opts.status, nonce: Date.now() };
  }

  /** 消费下钻请求(读后清除,保证只定位一次);无请求时返回 null。 */
  function consumeDrill(): { taskId?: string; status?: string; nonce: number } | null {
    const request = drillRequest.value;
    drillRequest.value = null;
    return request;
  }

  return {
    intents,
    toastIntent,
    drillRequest,
    failCount24h,
    setFailCount,
    ingest,
    seed,
    dismissToast,
    requestDrill,
    consumeDrill,
  };
});
