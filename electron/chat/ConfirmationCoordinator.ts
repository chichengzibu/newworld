/**
 * New World - 确认门协调器
 *
 * 自 ChatManager 拆出（P1-10 代码结构拆分）：收拢两类用户确认门的确认边界 ——
 * 工具级确认(confirm 级工具, 默认 120s 超时)与执行计划确认(plan 模式, 默认 60s 超时),
 * 及相关渲染层广播(执行计划 / 任务单步)。fail-safe 口径不变:
 * 无可见窗口、超时、run 结束或用户拒绝均为拒绝;返回值只代表本次确认,
 * 不做全局放行,也不缓存成后续运行的授权。
 * broadcastTaskStep 当前无调用方接线(随簇原样迁入,任务单步可视化接线时启用)。
 * 公共 API 形态与日志口径保持不变;ChatManager 的 requestToolConfirmationForRun /
 * resolveToolConfirmation / rejectToolConfirmations / requestPlanConfirmation /
 * resolveTaskConfirmation 保留为薄委托。
 */
import { BrowserWindow } from 'electron';
import type { LogManager } from '../core/LogManager';

/** 确认事件类型(自 ChatManager 原样迁入,口径不变) */
export type ToolConfirmationEvent = 'requested' | 'approved' | 'denied' | 'timeout';

export interface ConfirmationDeps {
  log: LogManager;
}

export class ConfirmationCoordinator {
  private readonly log: LogManager;

  /** 【M1-D】等待用户确认的计划表 planId → resolve(true=确认,false=拒绝) */
  private readonly confirmHandlers = new Map<string, (confirmed: boolean) => void>();

  /** 【P0】工具级确认 requestId → 等待中的用户决定 */
  private readonly toolConfirmHandlers = new Map<string, {
    resolve: (confirmed: boolean) => void
    timer: NodeJS.Timeout
    runId: string
    conversationId: string
  }>();

  constructor(deps: ConfirmationDeps) {
    this.log = deps.log;
  }

  /**
   * 请求用户确认一次 confirm 级工具执行。
   *
   * fail-safe：没有可见窗口、请求超时、run 结束或用户拒绝，均返回 false。
   * 返回值只代表本次确认，不做全局放行，也不缓存成后续运行的授权。
   */
  requestToolConfirmationForRun(
    conversationId: string,
    runId: string,
    toolName: string,
    prompt: string,
    timeoutMs = 120_000,
    onEvent?: (event: ToolConfirmationEvent) => void,
  ): Promise<boolean> {
    const notify = (event: ToolConfirmationEvent): void => {
      try {
        onEvent?.(event)
      } catch {
        // Metrics observers must never interfere with the approval decision.
      }
    }
    const windows = BrowserWindow.getAllWindows().filter(w => !w.isDestroyed());
    if (windows.length === 0) {
      this.log.warn(`[ChatManager] 工具 ${toolName} 需要确认但无可见窗口，拒绝`);
      notify('requested')
      notify('denied')
      return Promise.resolve(false);
    }

    const requestId = `tool_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const payload = {
      requestId,
      conversationId,
      runId,
      toolName,
      prompt,
      createdAt: Date.now(),
      timeoutMs,
    };
    windows.forEach(w => w.webContents.send('chat:onToolConfirm', payload));
    notify('requested')

    return new Promise<boolean>((resolve) => {
      let settled = false;
      const finish = (
        confirmed: boolean,
        reason: 'user' | 'timeout' = 'user',
      ): void => {
        if (settled) return;
        settled = true;
        const pending = this.toolConfirmHandlers.get(requestId);
        if (pending) clearTimeout(pending.timer);
        this.toolConfirmHandlers.delete(requestId);
        if (reason === 'timeout') notify('timeout')
        else notify(confirmed ? 'approved' : 'denied')
        resolve(confirmed);
      };
      const timer = setTimeout(() => {
        this.log.warn(`[ChatManager] 工具确认 ${requestId} 超时，按拒绝处理`);
        finish(false, 'timeout');
      }, timeoutMs);
      this.toolConfirmHandlers.set(requestId, {
        resolve: (confirmed) => finish(confirmed),
        timer,
        runId,
        conversationId,
      });
    });
  }

  /** 渲染层确认回传入口；未知 requestId 一律拒绝。 */
  resolveToolConfirmation(requestId: string, confirmed: boolean): boolean {
    const pending = this.toolConfirmHandlers.get(requestId);
    if (!pending) {
      this.log.warn(`[ChatManager] 未知工具确认 ${requestId}，拒绝`);
      return false;
    }
    pending.resolve(!!confirmed);
    return true;
  }

  rejectToolConfirmations(predicate: (pending: {
    runId: string
    conversationId: string
  }) => boolean): void {
    for (const pending of Array.from(this.toolConfirmHandlers.values())) {
      if (predicate(pending)) pending.resolve(false);
    }
  }

  /** 广播任务单步状态(让执行过程实时可见) */
  broadcastTaskStep(conversationId: string, payload: { planId: string; order: number; status: string; description?: string; error?: string }): void {
    const windows = BrowserWindow.getAllWindows();
    windows.forEach(w => {
      if (!w.isDestroyed()) {
        w.webContents.send('chat:onTaskStep', { conversationId, ...payload });
      }
    });
  }

  /** 广播执行计划(渲染层据此弹确认框) */
  broadcastTaskPlan(conversationId: string, plan: unknown): void {
    const windows = BrowserWindow.getAllWindows();
    windows.forEach(w => {
      if (!w.isDestroyed()) {
        w.webContents.send('chat:onTaskPlan', plan);
      }
    });
  }

  /**
   * 请求用户确认执行计划。
   *
   * fail-safe 设计:
   *   - 无任何渲染窗口(定时任务/IM 入口) → 拒绝(不盲执行)
   *   - 用户 60s 未响应 → 拒绝(不是默认同意)
   *   - 执行模式非 plan → 立即放行(调用方已判定)
   *
   * 拒绝默认值必须是 false:安全边界上,"不知道"不等于"可以"。
   */
  async requestPlanConfirmation(
    conversationId: string,
    instruction: string,
    steps: Array<{ order: number; description: string; status: string; params: Record<string, unknown> }>,
    timeoutMs = 60_000,
  ): Promise<boolean> {
    const windows = BrowserWindow.getAllWindows().filter(w => !w.isDestroyed());
    if (windows.length === 0) {
      this.log.warn('[ChatManager] 无渲染窗口,拒绝执行(plan 模式 fail-safe)');
      return false;
    }

    const planId = `plan_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    this.broadcastTaskPlan(conversationId, {
      conversationId,
      planId,
      instruction,
      steps,
      riskLevel: steps.length > 5 ? 'high' : steps.length > 2 ? 'medium' : 'low',
      createdAt: Date.now(),
    });

    return new Promise<boolean>((resolve) => {
      let settled = false;
      const finish = (ok: boolean): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.confirmHandlers.delete(planId);
        resolve(ok);
      };
      const timer = setTimeout(() => {
        this.log.warn(`[ChatManager] 计划 ${planId} 等待确认超时,拒绝执行`);
        finish(false);
      }, timeoutMs);
      this.confirmHandlers.set(planId, finish);
    });
  }

  /**
   * 渲染层确认回调入口(IpcServer 转发 chat:task:confirm)。
   * 未知 planId 一律拒绝 —— 不给"误确认"留口子。
   */
  resolveTaskConfirmation(planId: string, confirmed: boolean): boolean {
    const handler = this.confirmHandlers.get(planId);
    if (!handler) {
      // 渲染层复用同一条回传通道；工具确认和计划确认各自维护 pending 表。
      return this.resolveToolConfirmation(planId, confirmed);
    }
    handler(confirmed);
    return true;
  }
}
