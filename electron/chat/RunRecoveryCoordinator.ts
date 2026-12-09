/**
 * New World - run checkpoint 恢复协调器
 *
 * 自 ChatManager 拆出（P1-10 代码结构拆分）：收拢 run checkpoint 恢复的读写边界 ——
 * checkpoint 目录解析、活跃 run 判定、可恢复候选查询、可恢复快照与 resumed/abandoned
 * 状态写入。依赖只有日志与已注册 agent brain（注册发生在 ChatManager 构造之后，
 * 经 getter 读取）。公共 API 形态与日志口径保持不变；ChatManager 的
 * listRecoverableRuns / abandonRecoverableRun 保留为薄委托。
 */
import { app } from 'electron';
import type { LogManager } from '../core/LogManager';
import type { AgentBrain } from '../contracts/types';
import {
  appendEvent,
  collectForRestore,
  lazyCheckpoint,
  listRecoverableRuns,
  latestRecoverableRun,
  readEvents,
  resolveCheckpointDir,
  type RecoverableRun,
} from '../agent/RunCheckpointManager';
import type { RunCheckpointEvent, RunSnapshotPayload } from '../agent/LlmAgentBrain';

export interface RunRecoveryDeps {
  log: LogManager;
  /** 已注册 agent brain 后置注册（ChatManager.registerAgent），须按 getter 读取。 */
  getRegisteredAgent: () => AgentBrain | null;
}

export class RunRecoveryCoordinator {
  private readonly log: LogManager;
  private readonly getRegisteredAgent: () => AgentBrain | null;

  constructor(deps: RunRecoveryDeps) {
    this.log = deps.log;
    this.getRegisteredAgent = deps.getRegisteredAgent;
  }

  getCheckpointDir(): string | null {
    try {
      const userData = app?.getPath?.('userData');
      return userData ? resolveCheckpointDir(userData) : null;
    } catch (e) {
      this.log.warn('[ChatManager] checkpoint 目录不可用，本次运行不落盘', e);
      return null;
    }
  }

  private getLiveRunIds(runId: string): string[] {
    return Array.from(new Set([runId, ...this.getRegisteredActiveRunIds()]));
  }

  private getRegisteredActiveRunIds(): string[] {
    const agent = this.getRegisteredAgent();
    const listActiveRuns = (agent as {
      listActiveRuns?: () => string[];
    } | null)?.listActiveRuns;
    try {
      return typeof listActiveRuns === 'function'
        ? listActiveRuns.call(agent)
        : [];
    } catch {
      return [];
    }
  }

  isRunLive(runId: string): boolean {
    return this.getRegisteredActiveRunIds().includes(runId);
  }

  createCheckpointHook(
    dir: string,
    runId: string,
  ): (ev: RunCheckpointEvent) => void {
    let initialized = false;
    return (ev) => {
      if (!initialized) {
        lazyCheckpoint(dir, ev, runId, this.getLiveRunIds(runId));
        initialized = true;
        return;
      }
      appendEvent(dir, ev);
    };
  }

  listRecoverableRuns(conversationId?: string): RecoverableRun[] {
    const dir = this.getCheckpointDir();
    if (!dir) return [];
    const live = new Set(this.getRegisteredActiveRunIds());
    return listRecoverableRuns(readEvents(dir).events, conversationId)
      .filter((run) => !live.has(run.runId));
  }

  findLatestRecoverable(conversationId: string): RecoverableRun | null {
    const dir = this.getCheckpointDir();
    if (!dir) return null;
    return latestRecoverableRun(readEvents(dir).events, conversationId);
  }

  getRestorableSnapshot(
    conversationId: string,
    runId: string,
  ): RunSnapshotPayload | null {
    const dir = this.getCheckpointDir();
    if (!dir) return null;
    const restored = collectForRestore(dir, runId);
    if (!restored) return null;
    if (restored.snapshot.conversationId !== conversationId) return null;
    if (restored.status === 'finalized') return null;
    if (this.isRunLive(runId)) return null;
    return restored.snapshot;
  }

  markCheckpointResumed(
    dir: string,
    conversationId: string,
    runId: string,
    resumedBy: string,
  ): void {
    appendEvent(dir, {
      type: 'run.status',
      runId,
      conversationId,
      status: 'finalized',
      reason: `resumed-by:${resumedBy}`,
    });
  }

  /**
   * Permanently dismiss an interrupted run without replaying it.
   *
   * This is the safe exit for checkpoints whose side-effecting tool entered
   * `started` but never recorded a terminal result. The user must inspect the
   * external effect first; acknowledgement then removes the run from recovery
   * candidates instead of repeatedly attempting an uncertain replay.
   */
  abandonRecoverableRun(conversationId: string, runId: string): boolean {
    if (this.isRunLive(runId)) return false;
    const dir = this.getCheckpointDir();
    if (!dir) return false;
    const restored = collectForRestore(dir, runId);
    if (!restored || restored.snapshot.conversationId !== conversationId) return false;
    if (restored.status === 'finalized' || restored.status === 'abandoned') return false;
    appendEvent(dir, {
      type: 'run.status',
      runId,
      conversationId,
      status: 'abandoned',
      reason: 'acknowledged-by-user',
    });
    return true;
  }
}