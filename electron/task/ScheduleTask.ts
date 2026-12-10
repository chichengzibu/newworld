/**
 * New World - 定时任务管理器
 */

import { Notification } from 'electron';
import { LogManager } from '../core/LogManager';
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
          this.showNotification(task.name, '已补执行错过的计划')
        } else {
          this.showNotification(task.name, '执行成功');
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
    task.lastStatus = cancelledByUser ? 'cancelled' : success ? 'success' : 'failed'
    task.updatedAt = task.lastRunTime

    if (task.scheduleType === 'once') {
      task.enabled = false
      task.nextRunTime = undefined
    } else if (task.enabled) {
      task.nextRunTime = calculateNextRun(task)?.getTime()
    }

    if (cancelledByUser) {
      this.showNotification(task.name, '已取消');
    } else if (!success) {
      this.showNotification(task.name, `执行失败: ${lastError}`);
    }

    this.saveTasks();
    } finally {
      this.runningTasks.delete(id)
    }
  }

  private showNotification(title: string, body: string): void {
    try {
      if (Notification.isSupported()) {
        new Notification({ title, body }).show();
      }
    } catch (e) {
      this.log.error('[ScheduleTaskManager] 通知发送失败:', e);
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
