/**
 * New World - 定时任务管理器
 */

import { LogManager } from '../core/LogManager';
import { ScheduleNotifier } from './ScheduleNotifier';
import { TaskExecutor } from './TaskExecutor';
import { TaskLog } from './TaskLog';
import { PermissionManager } from '../permissions/PermissionManager';
import { ConfigStore } from '../core/ConfigStore';
import { ExecutionMode } from './TaskExecutionMode';
import {
  permissionForScheduledStep,
  planScheduledInstruction,
} from './ScheduledTaskPlanner';
import { calculateNextRun, validateSchedule } from './ScheduleTime';

export interface ScheduleTask {
  id: string;
  name: string;
  description?: string;
  instruction: string;
  scheduleType: 'once' | 'daily' | 'weekly' | 'monthly' | 'cron';
  scheduleValue: string;
  /** 【inc-91】IANA 时区；未提供/空 = 系统本地。仅 daily/weekly/monthly/cron 生效；once 为绝对时间不参与。 */
  timezone?: string;
  enabled: boolean;
  maxRetries: number;
  createdAt: number;
  updatedAt: number;
  /** 下一次计划执行时间；由主进程持久化，应用重启后继续生效。 */
  nextRunTime?: number;
  lastRunTime?: number;
  lastStatus?: TaskExecutionHistory['status'];
  /**
   * 【inc-429】有效期。缺省 / 旧数据无此字段 = 'never'(永久),向后兼容:
   * 旧 tasks 加载时该字段为 undefined,过期判定直接放行,行为与改动前一致。
   *   · never —— 永久,不做过期判定
   *   · date  —— at(毫秒时间戳)之后到期;now > at 即停用
   *   · runs  —— 执行满 maxRuns 次后到期;runCount >= maxRuns 即停用
   */
  expires?: {
    kind: 'never' | 'date' | 'runs';
    at?: number;
    maxRuns?: number;
  };
  /**
   * 【inc-429】已执行次数。每次 executeTask 触发 +1(成功/失败/取消都计 —— 计的是
   * 「被调度执行了几次」,而非「重试了几次」;重试是单次执行内部的循环,不重复计数)。
   * 供 expires.kind='runs' 的到期判定与渲染端「至 N 次」剩余比例条消费。
   */
  runCount?: number;
  /**
   * 【inc-429】到期通知一次性标记(持久化)。置位后重启不再重发 expire 通知;
   * 任务被 updateTask 改动 expires 配置时重置,使新有效期可再次提醒。
   */
  expireNotifiedAt?: number;
  /**
   * 【inc-438】任务级失败推送开关。缺省 / 旧数据无此字段 = true(向后兼容,行为与改动前一致);
   * false = 抑制该任务的 fail 通知意图(计数路不受影响,rail 角标与失败横幅仍可见,
   * 与全局开关 schedule.notify.fail 的「计数路照走」纪律同款)。
   */
  notifyOnFailure?: boolean;
}

export interface TaskExecutionHistory {
  id: string;
  taskId: string;
  taskName: string;
  instruction: string;
  status: 'pending' | 'running' | 'success' | 'failed' | 'cancelled';
  startTime?: number;
  endTime?: number;
  duration?: number;
  error?: string;
  retryCount: number;
}

export class ScheduleTaskManager {
  private static instance: ScheduleTaskManager;
  private log = LogManager.getInstance();
  private configStore = ConfigStore.getInstance();
  private taskExecutor = TaskExecutor.getInstance();
  private taskLog = TaskLog.getInstance();
  private permissionManager = PermissionManager.getInstance();
  /** 【inc-429】调度通知出口(四语义/开关/三路发射),替换原硬编码 showNotification。 */
  private notifier = ScheduleNotifier.getInstance();
  private tasks: ScheduleTask[] = [];
  private executionHistory: TaskExecutionHistory[] = [];
  private schedulerTimer: NodeJS.Timeout | null = null;
  private runningTasks = new Set<string>();

  private constructor() {
    this.loadTasks();
    void this.startAllEnabledTasks();
  }

  public static getInstance(): ScheduleTaskManager {
    if (!ScheduleTaskManager.instance) {
      ScheduleTaskManager.instance = new ScheduleTaskManager();
    }
    return ScheduleTaskManager.instance;
  }

  private loadTasks(): void {
    try {
      const saved = this.configStore.get('schedule.tasks') as ScheduleTask[];
      const savedHistory = this.configStore.get('schedule.history') as TaskExecutionHistory[];
      if (saved) this.tasks = saved;
      if (savedHistory) this.executionHistory = savedHistory;
      this.log.info('[ScheduleTaskManager] 任务加载成功', { count: this.tasks.length });
    } catch (error) {
      this.log.error('[ScheduleTaskManager] 任务加载失败', error);
    }
  }

  private saveTasks(): void {
    try {
      this.configStore.set('schedule.tasks', this.tasks);
      this.configStore.set('schedule.history', this.executionHistory.slice(-100));
    } catch (error) {
      this.log.error('[ScheduleTaskManager] 任务保存失败', error);
    }
  }

  public createTask(task: Omit<ScheduleTask, 'id' | 'createdAt' | 'updatedAt'>): ScheduleTask {
    const validationError = validateSchedule(task)
    if (validationError) throw new Error(`定时规则无效: ${validationError}`)
    if (task.scheduleType === 'once' && new Date(task.scheduleValue).getTime() <= Date.now()) {
      throw new Error('单次任务的执行时间必须晚于当前时间')
    }

    const newTask: ScheduleTask = {
      ...task,
      id: `task_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    newTask.nextRunTime = newTask.enabled ? calculateNextRun(newTask)?.getTime() : undefined
    this.tasks.push(newTask);
    this.saveTasks();
    if (newTask.enabled) {
      this.startScheduler();
    }
    this.log.info('[ScheduleTaskManager] 任务创建成功', newTask);
    return newTask;
  }

  public updateTask(id: string, updates: Partial<Omit<ScheduleTask, 'id' | 'createdAt'>>): ScheduleTask | null {
    const index = this.tasks.findIndex(t => t.id === id);
    if (index === -1) return null;

    const candidate = {
      ...this.tasks[index],
      ...updates,
      updatedAt: Date.now(),
    }
    // 【inc-429】有效期配置变更时重置一次性到期通知标记 —— 新有效期(如把到期日推后、
    // 把次数上限调高)应可再次提醒;未携带 expires 的更新(改名/改指令等)不动标记。
    if (updates.expires !== undefined) {
      const previous = this.tasks[index].expires
      if (JSON.stringify(previous ?? null) !== JSON.stringify(updates.expires ?? null)) {
        candidate.expireNotifiedAt = undefined
      }
    }
    const validationError = validateSchedule(candidate)
    if (validationError) throw new Error(`定时规则无效: ${validationError}`)
    if (candidate.scheduleType === 'once' && new Date(candidate.scheduleValue).getTime() <= Date.now()) {
      throw new Error('单次任务的执行时间必须晚于当前时间')
    }

    candidate.nextRunTime = candidate.enabled
      ? calculateNextRun(candidate)?.getTime()
      : undefined
    this.tasks[index] = candidate
    this.saveTasks();
    if (candidate.enabled) this.startScheduler()
    this.log.info('[ScheduleTaskManager] 任务更新成功', candidate);
    return candidate;
  }

  public deleteTask(id: string): boolean {
    const index = this.tasks.findIndex(t => t.id === id);
    if (index === -1) return false;

    this.runningTasks.delete(id);
    this.tasks.splice(index, 1);
    this.saveTasks();
    this.log.info('[ScheduleTaskManager] 任务删除成功', { id });
    return true;
  }

  public toggleTask(id: string): boolean {
    const task = this.tasks.find(t => t.id === id);
    if (!task) return false;

    task.enabled = !task.enabled;
    task.updatedAt = Date.now();

    task.nextRunTime = task.enabled ? calculateNextRun(task)?.getTime() : undefined
    if (task.enabled) this.startScheduler()

    this.saveTasks();
    return true;
  }

  public listTasks(): ScheduleTask[] {
    return [...this.tasks];
  }

  /**
   * 【inc-429】有效期是否已达成。缺省/never 恒 false;date 型 now > at;
   * runs 型 runCount >= maxRuns。非法/缺失的 at/maxRuns 一律不放行(fail-closed 到
   * 「不过期」,即维持现状,避免坏配置误停任务)。
   */
  private isExpired(task: ScheduleTask, now: number): boolean {
    const exp = task.expires;
    if (!exp || exp.kind === 'never') return false;
    if (exp.kind === 'date') {
      return typeof exp.at === 'number' && Number.isFinite(exp.at) && now > exp.at;
    }
    if (exp.kind === 'runs') {
      const maxRuns = exp.maxRuns;
      if (typeof maxRuns !== 'number' || !Number.isFinite(maxRuns) || maxRuns <= 0) return false;
      return (task.runCount ?? 0) >= maxRuns;
    }
    return false;
  }

  /**
   * 【inc-429】对单个任务做到期判定与停用。只对「启用中」的任务生效(已停用的无需
   * 再处理);命中则 enabled=false、nextRunTime=undefined,并经通知器发一次 expire
   * (expireNotifiedAt 持久化标记保证每任务一次性、重启不重发)。返回是否发生了停用。
   */
  private applyExpiry(task: ScheduleTask, now: number): boolean {
    if (!task.enabled) return false;
    if (!this.isExpired(task, now)) return false;
    task.enabled = false;
    task.nextRunTime = undefined;
    task.updatedAt = now;
    if (!task.expireNotifiedAt) {
      task.expireNotifiedAt = now;
      this.notifier.notify('expire', task);
    }
    this.log.info('[ScheduleTaskManager] 任务到期停用', {
      id: task.id,
      name: task.name,
      expires: task.expires,
      runCount: task.runCount ?? 0,
    });
    return true;
  }

  public getHistory(taskId?: string): TaskExecutionHistory[] {
    if (taskId) {
      return this.executionHistory.filter(h => h.taskId === taskId);
    }
    return [...this.executionHistory];
  }

  private async startAllEnabledTasks(): Promise<void> {
    const now = Date.now()
    let changed = false

    for (const task of this.tasks.filter(t => t.enabled)) {
      // 【inc-429】到期任务先停用,不参与错过补跑 —— 否则已到期(date 已过 / runs 已满)
      // 的任务会在启动时被「补跑」一次,违背有效期语义。
      if (this.applyExpiry(task, now)) {
        changed = true
        continue
      }
      const validationError = validateSchedule(task)
      if (validationError) {
        task.enabled = false
        task.nextRunTime = undefined
        task.updatedAt = now
        changed = true
        this.log.error('[ScheduleTaskManager] 任务规则无效，已停用', {
          id: task.id,
          name: task.name,
          error: validationError,
        })
        continue
      }

      if (task.nextRunTime == null) {
        const next = calculateNextRun(task, new Date(now))
        if (task.scheduleType === 'once' && !next) {
          // 老版本没有持久化 nextRunTime；一次性任务已到期时补跑一次。
          this.log.info('[ScheduleTaskManager] 发现错过的单次任务，启动后补跑', { id: task.id })
          await this.executeTask(task.id, true)
          continue
        }
        task.nextRunTime = next?.getTime()
        changed = true
      }
    }

    if (changed) this.saveTasks()
    this.startScheduler()

    for (const task of this.tasks) {
      if (task.enabled && task.nextRunTime != null && task.nextRunTime <= now) {
        this.log.info('[ScheduleTaskManager] 补跑休眠期间错过的任务', {
          id: task.id,
          name: task.name,
          scheduledAt: new Date(task.nextRunTime).toISOString(),
        })
        await this.executeTask(task.id, true)
      }
    }
  }

  private startScheduler(): void {
    if (this.schedulerTimer) return
    this.schedulerTimer = setInterval(() => {
      const now = Date.now()
      // 【inc-429】每 tick 先做到期判定(date 型随时间推移到期;runs 型在最后一次
      // 执行后由 executeTask 末尾判定,此处兜底)。停用即落盘,避免重启后重复处理。
      let expiredChanged = false
      for (const task of this.tasks) {
        if (this.applyExpiry(task, now)) expiredChanged = true
      }
      if (expiredChanged) this.saveTasks()
      for (const task of this.tasks) {
        if (
          task.enabled &&
          task.nextRunTime != null &&
          task.nextRunTime <= now &&
          !this.runningTasks.has(task.id)
        ) {
          void this.executeTask(task.id)
        }
      }
    }, 1000)
  }

  private async executeTask(id: string, missed = false): Promise<void> {
    const task = this.tasks.find(t => t.id === id);
    if (!task || !task.enabled) return;
    if (this.runningTasks.has(id)) {
      this.log.warn('[ScheduleTaskManager] 同一任务仍在执行，跳过重复触发', { id, name: task.name })
      return
    }
    this.runningTasks.add(id)

    try {

    const history: TaskExecutionHistory = {
      id: `hist_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      taskId: task.id,
      taskName: task.name,
      instruction: task.instruction,
      status: 'pending',
      retryCount: 0
    };
    this.executionHistory.push(history);
    if (this.executionHistory.length > 100) {
      this.executionHistory = this.executionHistory.slice(-100)
    }

    let success = false;
    let cancelledByUser = false;
    let lastError: string | undefined;

    // 创建任务日志条目
    const logId = this.taskLog.startTask({
      id: `schedule_${task.id}_${Date.now()}`,
      conversationId: 'system_schedule',
      instruction: task.instruction,
      mode: ExecutionMode.SAFE, // 定时任务默认使用安全模式
      steps: []
    });

    const maxRetries = Number.isFinite(task.maxRetries) ? Math.max(0, task.maxRetries) : 0
    for (let i = 0; i <= maxRetries && !success; i++) {
      try {
        history.status = 'running';
        history.startTime = Date.now();
        history.retryCount = i;

        // 1. 由生产规划器把自然语言转成 TaskExecutor 可消费的结构
        const plannedSteps = await planScheduledInstruction(task.instruction);
        if (!plannedSteps?.length) {
          throw new Error('无法解析指令为可执行步骤');
        }

        // 更新日志中的步骤
        const logSteps = plannedSteps.map((s) => ({
          order: s.order,
          operation: s.type,
          description: s.description,
          params: s.params,
          status: 'pending' as const
        }));

        // 重新设置日志步骤（因为 startTask 时可能还没解析出步骤）
        const entry = (this.taskLog as any).logs?.get(logId);
        if (entry) {
          entry.steps = logSteps;
        }

        // 2. 全量权限校验
        for (const step of plannedSteps) {
          this.taskLog.updateStep(logId, step.order, { status: 'running' });
          const { category, action, resource } = permissionForScheduledStep(step);

          const permCheck = this.permissionManager.checkPermission({
            category,
            action,
            resource
          });

          if (!permCheck.allowed) {
            const errorMsg = `权限不足: [${category}:${action}] ${permCheck.reason || ''}`;
            this.taskLog.updateStep(logId, step.order, {
              status: 'blocked',
              error: errorMsg,
              permissionCheck: {
                category,
                action,
                resource,
                allowed: false,
                reason: permCheck.reason
              }
            });
            throw new Error(errorMsg);
          }

          this.taskLog.updateStep(logId, step.order, {
            permissionCheck: {
              category,
              action,
              resource,
              allowed: true
            }
          });
        }

        // 3. 执行任务（复用 TaskExecutor）
        // commit A 堵 #13: source 由入口硬编码派生 — 定时任务 = 'scheduler'
        const execution = await this.taskExecutor.executeTask({
          id: logId,
          conversationId: 'system_schedule',
          messageId: `msg_${Date.now()}`,
          instruction: task.instruction,
          steps: plannedSteps.map((s) => ({
            id: s.id,
            order: s.order,
            type: s.type as any,
            description: s.description,
            params: s.params,
            status: 'pending' as any
          })),
          status: 'pending' as any,
          createdAt: Date.now()
        } as any, 'scheduler');

        // inc-181 真实取消管线:用户取消经 task:cancel 中止执行器(步骤间退出),
        // 此处落 CANCELLED 并退出——取消是用户意志,不计失败、不再重试。
        if (execution.cancelled) {
          cancelledByUser = true;
          history.status = 'cancelled';
          history.endTime = Date.now();
          history.duration = history.startTime ? history.endTime - history.startTime : 0;
          this.taskLog.cancelTask(logId, '用户取消');
          this.log.info('[ScheduleTaskManager] 任务已取消:', { logId, taskId: task.id });
          break;
        }

        if (!execution.success) {
          const firstError = execution.result?.steps?.find((s) => s.status !== 'success')?.error;
          throw new Error(firstError || execution.error || execution.summary || '定时任务步骤执行失败');
        }

        history.status = 'success';
        history.endTime = Date.now();
        history.duration = history.endTime - history.startTime;
        success = true;

        this.taskLog.completeTask(logId, {
          success: true,
          summary: '定时任务执行成功',
          duration: history.duration
        });

        if (missed) {
          // 【inc-429】补执行归 success 语义的文案变体(missed 标记),走通知器统一出口。
          this.notifier.notify('success', task, { missed: true })
        } else {
          this.notifier.notify('success', task)
        }

      } catch (error: any) {
        lastError = error.message;
        history.status = 'failed';
        history.error = lastError;
        history.endTime = Date.now();
        history.duration = history.startTime ? history.endTime - history.startTime : 0;

        this.taskLog.completeTask(logId, {
          success: false,
          summary: '定时任务执行失败',
          error: lastError,
          duration: history.duration
        });

        this.log.error(`[ScheduleTaskManager] 任务执行失败 (第 ${i + 1} 次尝试):`, error);
      }
    }

    task.lastRunTime = Date.now()
    // 【inc-429】每次执行触发 +1(成功/失败/取消都计);供 runs 型有效期判定与剩余比例条。
    task.runCount = (task.runCount ?? 0) + 1
    task.lastStatus = cancelledByUser ? 'cancelled' : success ? 'success' : 'failed'
    task.updatedAt = task.lastRunTime

    if (task.scheduleType === 'once') {
      task.enabled = false
      task.nextRunTime = undefined
    } else if (task.enabled) {
      task.nextRunTime = calculateNextRun(task)?.getTime()
    }

    if (cancelledByUser) {
      // 【inc-429】取消归 cancel 语义(灰,最低优先级,仅确认用户意志)。
      this.notifier.notify('cancel', task);
    } else if (!success) {
      // 【inc-429】失败归 fail 语义(红,唯一必达);reason 交通知器人话化;
      // logId 带本次运行的 TaskLog 条目 id,供渲染端「立即重试」走既有 task:log:retry 通道。
      this.notifier.notify('fail', task, { reason: lastError, logId });
    }

    // 【inc-429】执行结束后做到期判定:runs 型可能在本次执行后满额而停用。
    this.applyExpiry(task, Date.now());

    this.saveTasks();
    } finally {
      this.runningTasks.delete(id)
    }
  }

  public destroy(): void {
    if (this.schedulerTimer) {
      clearInterval(this.schedulerTimer)
      this.schedulerTimer = null
    }
    this.runningTasks.clear()
  }
}
