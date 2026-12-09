/**
 * inc-97 恢复入口协调器聚焦单测:ResumeCoordinator(P1-10 恢复入口簇拆分)。
 * 钉住恢复编排契约:会话不存在/在途 run 守卫;agent loop 不可用时回落旧管道
 * sendMessage('请继续');checkpoint 续跑的活跃校验/在途同步锁/用户消息字段/
 * restoreRunId 透传/学习登记/接受度登记(失败不阻塞)/会话更新广播;
 * 派发未接管时只 warn 不登记不广播;锁在 finally 释放(并发第二调用抛「正在恢复中」,
 * 完成后锁释放可再次恢复)。AcceptanceLog 以 vi.mock 隔离,纯 fake deps 驱动。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const { registerRun } = vi.hoisted(() => ({ registerRun: vi.fn() }));

vi.mock('../../electron/learning/AcceptanceLog', () => ({
  AcceptanceLog: { getInstance: () => ({ registerRun }) },
}));

import { ResumeCoordinator, type ResumeDeps } from '../../electron/chat/ResumeCoordinator';

type DispatchResult = { handled: boolean; reason?: string; messageId?: string; appliedSkills?: string[] };

function makeHarness(overrides: Partial<Record<string, unknown>> = {}) {
  const conv = { id: 'c1', providerId: 'p1', modelId: 'm-conv', messages: [] };
  const recoverable = { runId: 'run-1' };
  const config = { getConversation: vi.fn(() => conv), addMessage: vi.fn() };
  const agentAborts = new Map<string, Set<{ runId: string; abort: () => boolean }>>();
  const modeGate = { shouldUseAgentLoop: vi.fn(() => true) };
  const recovery = { findLatestRecoverable: vi.fn(() => recoverable), isRunLive: vi.fn(() => false) };
  const learning = { recordAgentOutcome: vi.fn(), normalizeTaskCategory: vi.fn(() => 'cat') };
  const dispatchToAgent = vi.fn(async (): Promise<DispatchResult> => ({ handled: true, messageId: 'msg-1', appliedSkills: ['s1'] }));
  const sendMessage = vi.fn(async () => ({ id: 'x' }));
  const broadcastMessage = vi.fn();
  const broadcastConversationUpdate = vi.fn();
  const log = { warn: vi.fn(), debug: vi.fn(), info: vi.fn(), error: vi.fn() };
  const deps = {
    getConfig: () => config,
    agentAborts,
    modeGate,
    recovery,
    learning,
    dispatchToAgent,
    sendMessage,
    broadcastMessage,
    broadcastConversationUpdate,
    log,
    ...overrides,
  } as unknown as ResumeDeps;
  const coordinator = new ResumeCoordinator(deps);
  return {
    coordinator, config, agentAborts, modeGate, recovery, learning,
    dispatchToAgent, sendMessage, broadcastMessage, broadcastConversationUpdate, log, conv, recoverable,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('ResumeCoordinator.continueGeneration 守卫', () => {
  it('会话不存在:抛错,不派发不回落', async () => {
    const h = makeHarness({ getConfig: () => ({ getConversation: vi.fn(() => undefined), addMessage: vi.fn() }) });
    await expect(h.coordinator.continueGeneration('c1')).rejects.toThrow('会话不存在');
    expect(h.dispatchToAgent).not.toHaveBeenCalled();
    expect(h.sendMessage).not.toHaveBeenCalled();
  });

  it('会话仍有在途 run:抛「当前会话仍在执行」,不触达 checkpoint 查找', async () => {
    const h = makeHarness();
    h.agentAborts.set('c1', new Set([{ runId: 'r', abort: () => true }]));
    await expect(h.coordinator.continueGeneration('c1')).rejects.toThrow('当前会话仍在执行，不能重复恢复');
    expect(h.recovery.findLatestRecoverable).not.toHaveBeenCalled();
  });

  it('agent loop 不可用:回落旧管道 sendMessage(请继续),不查 checkpoint', async () => {
    const h = makeHarness({ modeGate: { shouldUseAgentLoop: vi.fn(() => false) } });
    await h.coordinator.continueGeneration('c1');
    expect(h.recovery.findLatestRecoverable).not.toHaveBeenCalled();
    expect(h.sendMessage).toHaveBeenCalledWith('c1', '请继续', 'p1', 'm-conv');
    expect(h.dispatchToAgent).not.toHaveBeenCalled();
  });

  it('checkpoint 仍由活跃任务持有:抛错,不落用户消息', async () => {
    const h = makeHarness({ recovery: { findLatestRecoverable: vi.fn(() => ({ runId: 'run-1' })), isRunLive: vi.fn(() => true) } });
    await expect(h.coordinator.continueGeneration('c1')).rejects.toThrow('该 checkpoint 仍由活跃任务持有，不能重复恢复');
    expect(h.config.addMessage).not.toHaveBeenCalled();
  });
});

describe('ResumeCoordinator.continueGeneration checkpoint 续跑', () => {
  it('成功续跑:用户消息字段如实、restoreRunId 透传、学习/接受度登记、会话更新广播', async () => {
    const h = makeHarness();
    await h.coordinator.continueGeneration('c1');
    // 用户消息
    expect(h.config.addMessage).toHaveBeenCalledTimes(1);
    const userMsg = h.config.addMessage.mock.calls[0][1];
    expect(String(userMsg.id)).toMatch(/^user_resume_/);
    expect(userMsg.role).toBe('user');
    expect(userMsg.content).toBe('继续上次未完成的执行');
    expect(userMsg.status).toBe('sent');
    expect(userMsg.providerId).toBe('p1');
    expect(userMsg.modelId).toBe('m-conv');
    expect(h.broadcastMessage).toHaveBeenCalledWith('c1', userMsg);
    // 派发:带 restoreRunId
    expect(h.dispatchToAgent).toHaveBeenCalledWith('c1', '继续上次未完成的执行', 'ui', [], 'run-1');
    // 学习与接受度
    expect(h.learning.recordAgentOutcome).toHaveBeenCalledWith('c1', '继续上次未完成的执行', expect.objectContaining({ handled: true }));
    expect(h.learning.normalizeTaskCategory).toHaveBeenCalledWith('继续上次未完成的执行');
    expect(registerRun).toHaveBeenCalledWith(expect.objectContaining({
      conversationId: 'c1', messageId: 'msg-1', skills: ['s1'], category: 'cat',
    }));
    expect(h.broadcastConversationUpdate).toHaveBeenCalledWith('c1');
  });

  it('派发未接管:只 warn(带 reason),不登记学习/接受度,不广播会话更新', async () => {
    const h = makeHarness({ dispatchToAgent: vi.fn(async (): Promise<DispatchResult> => ({ handled: false, reason: 'agent 未就绪' })) });
    await h.coordinator.continueGeneration('c1');
    expect(h.log.warn).toHaveBeenCalledWith('[ChatManager] checkpoint run-1 续跑失败: agent 未就绪');
    expect(h.learning.recordAgentOutcome).not.toHaveBeenCalled();
    expect(registerRun).not.toHaveBeenCalled();
    expect(h.broadcastConversationUpdate).not.toHaveBeenCalled();
  });

  it('派发未接管且无 reason:warn 标注 unknown', async () => {
    const h = makeHarness({ dispatchToAgent: vi.fn(async (): Promise<DispatchResult> => ({ handled: false })) });
    await h.coordinator.continueGeneration('c1');
    expect(h.log.warn).toHaveBeenCalledWith('[ChatManager] checkpoint run-1 续跑失败: unknown');
  });

  it('接受度登记抛异常:捕获不阻塞,仍广播会话更新', async () => {
    registerRun.mockImplementationOnce(() => { throw new Error('acceptance down'); });
    const h = makeHarness();
    await h.coordinator.continueGeneration('c1');
    expect(h.log.warn).toHaveBeenCalledWith('[ChatManager] checkpoint 续跑接受度登记失败(不阻塞)', expect.any(Error));
    expect(h.broadcastConversationUpdate).toHaveBeenCalledWith('c1');
  });

  it('结果无 messageId:不登记接受度', async () => {
    const h = makeHarness({ dispatchToAgent: vi.fn(async (): Promise<DispatchResult> => ({ handled: true })) });
    await h.coordinator.continueGeneration('c1');
    expect(registerRun).not.toHaveBeenCalled();
    expect(h.learning.recordAgentOutcome).toHaveBeenCalled();
  });

  it('结果无 appliedSkills:接受度 skills 归一为空数组', async () => {
    const h = makeHarness({ dispatchToAgent: vi.fn(async (): Promise<DispatchResult> => ({ handled: true, messageId: 'msg-9' })) });
    await h.coordinator.continueGeneration('c1');
    expect(registerRun).toHaveBeenCalledWith(expect.objectContaining({ skills: [] }));
  });
});

describe('ResumeCoordinator 在途恢复锁', () => {
  it('并发恢复同一 checkpoint:第二个调用抛「正在恢复中」,完成后锁释放可再次恢复', async () => {
    let resolveDispatch: (v: DispatchResult) => void = () => {};
    const gate = new Promise<DispatchResult>(res => { resolveDispatch = res; });
    const h = makeHarness({ dispatchToAgent: vi.fn(() => gate) });
    const first = h.coordinator.continueGeneration('c1');
    // 第一个调用已在 await 前同步加锁;第二个调用同步触达锁检查
    await expect(h.coordinator.continueGeneration('c1')).rejects.toThrow('该 checkpoint 正在恢复中，不能重复恢复');
    resolveDispatch({ handled: false });
    await first;
    // 锁已在 finally 释放:同一协调器同一 runId 可再次恢复(不再抛「正在恢复中」)
    await expect(h.coordinator.continueGeneration('c1')).resolves.toBeUndefined();
  });
});