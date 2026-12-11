/**
 * AgentDispatchCoordinator 聚焦单测（P1-10 agent 派发链拆分）
 *
 * 以 fake deps + 注入式事件中继驱动 dispatchToAgent 全链，覆盖：
 * no-agent / run-active 失败关闭、成功路径全契约（占位消息、thinkingTokens、
 * artifacts、CostTracker 分项记账、chat:usage 广播、指标收口、finally 清理）、
 * think 上下文组装（记忆/画像/suppressedSkills/provider 透传、召回失败降级）、
 * 确认门桥接与 onEvent 计数、tool_call/tool_result 聚合与产物收集、
 * run_aborted/run_error 分档、payload.failed/stub 留痕、异常回落契约、
 * checkpoint 恢复续跑与完成标记、指标启动失败不阻塞、记账失败 unpriced 降级、
 * 分项缺失按 total 兜底、销毁窗口过滤。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { AgentDispatchCoordinator } from '../../electron/chat/AgentDispatchCoordinator';

const windowsFake = vi.hoisted(() => ({ list: [] as any[] }));
const metricsFake = vi.hoisted(() => ({ start: vi.fn(() => ({ handle: 'h1' })), finish: vi.fn() }));
const costFake = vi.hoisted(() => ({ recordUsage: vi.fn(() => ({ costUsd: 0.01 })), hasPricing: vi.fn(() => true) }));
const adapterFake = vi.hoisted(() => ({ recall: vi.fn(async () => [] as any[]) }));
const profileFake = vi.hoisted(() => ({ section: vi.fn(() => '') }));

vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => windowsFake.list },
}));
vi.mock('../../electron/insight/AgentRunMetrics', () => ({
  AgentRunMetrics: { getInstance: () => metricsFake },
}));
vi.mock('../../electron/insight/CostTracker', () => ({
  CostTracker: { getInstance: () => costFake },
}));
vi.mock('../../electron/hermes/HermesAdapter', () => ({
  HermesAdapter: { getInstance: () => adapterFake },
  RECALL_CHAT_MIN_SCORE: 0.3,
}));
vi.mock('../../electron/hermes/UserProfile', () => ({
  currentUserProfileSection: profileFake.section,
}));

import { AgentDispatchCoordinator as Coordinator } from '../../electron/chat/AgentDispatchCoordinator';

function makeWin(destroyed = false) {
  return { isDestroyed: () => destroyed, webContents: { send: vi.fn() } };
}

function makeHarness(opts: { brain?: any; agent?: any } = {}) {
  const config = {
    getConversation: vi.fn((id: string) => ({ id, messages: [], providerId: 'prov1', modelId: 'model1' })),
    addMessage: vi.fn(),
    updateMessage: vi.fn((_c: string, m: string, u: any) => ({ id: m, role: 'assistant', timestamp: Date.now(), ...u })),
    getMessage: vi.fn(() => undefined),
  };
  const modelManager = {
    getProvider: vi.fn(() => ({
      id: 'prov1', type: 'openai', baseUrl: 'http://x.example', apiKey: 'k',
      models: [{ id: 'model1', contextWindow: 8192 }],
    })),
  };
  const log = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const recovery = {
    isRunLive: vi.fn(() => false),
    getCheckpointDir: vi.fn(() => null),
    getRestorableSnapshot: vi.fn(() => null),
    createCheckpointHook: vi.fn(() => ({ hook: true })),
    markCheckpointResumed: vi.fn(),
  };
  const agentAborts = new Map<string, Set<{ runId: string; abort: () => boolean }>>();
  const relayHandlers: Array<(ev: any) => void> = [];
  const relay = {
    bindRun: vi.fn(),
    subscribe: vi.fn((h: any) => {
      relayHandlers.push(h);
      return () => { const i = relayHandlers.indexOf(h); if (i >= 0) relayHandlers.splice(i, 1); };
    }),
    releaseRun: vi.fn(),
  };
  const broadcastMessage = vi.fn();
  const requestToolConfirmationForRun = vi.fn(async () => true);
  const rejectToolConfirmations = vi.fn();
  const brain = opts.brain ?? { think: vi.fn(async () => ({ payload: { text: 'ok', totalTokens: 0 } })) };
  const agent = 'agent' in opts ? opts.agent : brain;
  const coordinator = new Coordinator({
    log: log as any,
    getConfig: () => config as any,
    getModelManager: () => modelManager as any,
    getRegisteredAgent: () => agent,
    recovery: recovery as any,
    agentAborts,
    relay: relay as any,
    broadcastMessage,
    requestToolConfirmationForRun,
    rejectToolConfirmations,
  });
  return { coordinator, config, modelManager, log, recovery, agentAborts, relay, relayHandlers, broadcastMessage, requestToolConfirmationForRun, rejectToolConfirmations, brain };
}

const OK_PAYLOAD = {
  text: 'answer', totalTokens: 30, iterations: 2,
  toolCalls: [{ name: 'Bash', ok: true, durationMs: 5 }],
  appliedSkills: ['s1'], llmModel: 'real-model',
  promptTokens: 10, completionTokens: 20, reasoningTokens: 3,
};

beforeEach(() => {
  vi.clearAllMocks();
  windowsFake.list = [];
  adapterFake.recall.mockResolvedValue([]);
  profileFake.section.mockReturnValue('');
  metricsFake.start.mockReturnValue({ handle: 'h1' });
  costFake.recordUsage.mockReturnValue({ costUsd: 0.01 });
  costFake.hasPricing.mockReturnValue(true);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('AgentDispatchCoordinator 失败关闭', () => {
  it('未注册 agent → handled:false / no-agent，不落任何消息', async () => {
    const h = makeHarness({ agent: null });
    const r = await h.coordinator.dispatchToAgent('c1', 'hi', 'ui');
    expect(r.handled).toBe(false);
    expect(r.reason).toBe('no-agent');
    expect(h.config.addMessage).not.toHaveBeenCalled();
    expect(h.relay.bindRun).not.toHaveBeenCalled();
  });

  it('恢复活跃 run → 拒绝并 handled:false / run-active', async () => {
    const h = makeHarness();
    h.recovery.isRunLive.mockReturnValue(true);
    const r = await h.coordinator.dispatchToAgent('c1', 'hi', 'ui', [], 'run-1');
    expect(r.handled).toBe(false);
    expect(r.reason).toBe('run-active');
    expect(h.log.warn).toHaveBeenCalledWith(expect.stringContaining('run-1'));
  });
});

describe('AgentDispatchCoordinator 成功路径契约', () => {
  it('happy path：占位消息、分项记账、usage 广播、指标收口、finally 清理', async () => {
    const win = makeWin();
    windowsFake.list = [win, makeWin(true)];
    const h = makeHarness({ brain: { think: vi.fn(async () => ({ payload: OK_PAYLOAD })) } });

    const r = await h.coordinator.dispatchToAgent('c1', 'do it', 'ui');

    expect(r.handled).toBe(true);
    expect(r.content).toBe('answer');
    expect(r.messageId).toMatch(/^assistant_agent_/);
    expect(r.runId).toBeUndefined(); // payload 未带 runId
    expect(r.totalTokens).toBe(30);
    expect(r.iterations).toBe(2);
    expect(r.toolCalls).toHaveLength(1);
    expect(r.appliedSkills).toEqual(['s1']);

    // 占位消息 streaming + 最终收口
    expect(h.config.addMessage).toHaveBeenCalledTimes(1);
    expect(h.config.addMessage).toHaveBeenCalledWith('c1', expect.objectContaining({ status: 'streaming', role: 'assistant' }));
    expect(h.config.updateMessage).toHaveBeenCalledWith('c1', r.messageId, expect.objectContaining({
      content: 'answer', status: 'sent', thinkingTokens: 3,
    }));
    expect(h.broadcastMessage).toHaveBeenCalledTimes(2);

    // token 分项记账（真实模型名）
    expect(costFake.recordUsage).toHaveBeenCalledWith({ model: 'real-model', inputTokens: 10, outputTokens: 20, conversationId: 'c1' });

    // chat:usage 广播只进存活窗口
    expect(win.webContents.send).toHaveBeenCalledWith('chat:usage', {
      conversationId: 'c1',
      usage: expect.objectContaining({ promptTokens: 10, completionTokens: 20, totalTokens: 30, model: 'real-model', contextWindow: 8192 }),
    });
    expect(windowsFake.list[1].webContents.send).not.toHaveBeenCalled();

    // 指标收口
    expect(metricsFake.start).toHaveBeenCalledWith(expect.objectContaining({ source: 'ui', conversationId: 'c1', messageId: r.messageId, model: 'model1' }));
    expect(metricsFake.finish).toHaveBeenCalledTimes(1);
    const [handle, finishExtra] = metricsFake.finish.mock.calls[0];
    expect(handle).toEqual({ handle: 'h1' });
    expect(finishExtra).toMatchObject({ status: 'success', iterations: 2, totalTokens: 30, promptTokens: 10, completionTokens: 20, costUsd: 0.01, costStatus: 'known', appliedSkills: ['s1'], model: 'real-model' });

    // finally 清理：退订、释放 run、拒绝该 run 的待确认、中止句柄表清空
    expect(h.relay.releaseRun).toHaveBeenCalledWith(expect.stringMatching(/^run_/));
    expect(h.relayHandlers).toHaveLength(0);
    expect(h.rejectToolConfirmations).toHaveBeenCalledTimes(1);
    const predicate = h.rejectToolConfirmations.mock.calls[0][0];
    expect(predicate({ runId: 'r-x', conversationId: 'c1' })).toBe(false);
  });

  it('老 provider 分项缺失 → input 按 total 兜底，output 记 0', async () => {
    const h = makeHarness({ brain: { think: vi.fn(async () => ({ payload: { text: 'x', totalTokens: 50 } })) } });
    await h.coordinator.dispatchToAgent('c1', 'go', 'ui');
    expect(costFake.recordUsage).toHaveBeenCalledWith({ model: 'agent-loop', inputTokens: 50, outputTokens: 0, conversationId: 'c1' });
    const finishExtra = metricsFake.finish.mock.calls[0][1];
    expect(finishExtra.promptTokens).toBe(50);
    expect(finishExtra.completionTokens).toBe(0);
  });

  it('记账失败 → costStatus unavailable 且不阻塞', async () => {
    const h = makeHarness({ brain: { think: vi.fn(async () => ({ payload: OK_PAYLOAD })) } });
    costFake.recordUsage.mockImplementation(() => { throw new Error('ledger down'); });
    const r = await h.coordinator.dispatchToAgent('c1', 'go', 'ui');
    expect(r.handled).toBe(true);
    expect(h.log.warn).toHaveBeenCalledWith(expect.stringContaining('token 记账失败'), expect.any(Error));
    expect(metricsFake.finish.mock.calls[0][1].costStatus).toBe('unavailable');
  });

  it('指标启动失败 → 不阻塞任务且不再收口', async () => {
    const h = makeHarness({ brain: { think: vi.fn(async () => ({ payload: OK_PAYLOAD })) } });
    metricsFake.start.mockImplementation(() => { throw new Error('metrics down'); });
    const r = await h.coordinator.dispatchToAgent('c1', 'go', 'ui');
    expect(r.handled).toBe(true);
    expect(h.log.warn).toHaveBeenCalledWith(expect.stringContaining('指标启动失败'), expect.any(Error));
    expect(metricsFake.finish).not.toHaveBeenCalled();
  });
});

describe('AgentDispatchCoordinator think 上下文组装', () => {
  it('记忆/画像/suppressedSkills/provider 透传 + 中止句柄登记', async () => {
    adapterFake.recall.mockResolvedValue([{ content: 'memory-a' }, { content: 'memory-b' }]);
    profileFake.section.mockReturnValue('## profile');
    let captured: any = null;
    const h = makeHarness({
      brain: {
        abortRun: vi.fn(() => true),
        think: vi.fn(async (ctx: any) => {
          captured = ctx;
          // 派发中途句柄已登记
          expect(h.agentAborts.get('c1')?.size).toBe(1);
          return { payload: { text: 'ok' } };
        }),
      },
    });

    const r = await h.coordinator.dispatchToAgent('c1', 'hello', 'scheduler', ['sk-x']);

    expect(r.handled).toBe(true);
    expect(captured.memoryContext).toContain('memory-a');
    expect(captured.userProfileContext).toBe('## profile');
    expect(captured.suppressedSkills).toEqual(['sk-x']);
    expect(captured.contextKind).toBe('scheduler');
    expect(captured.model).toBe('model1');
    expect(captured.provider).toBeDefined();
    expect(captured.config).toBeDefined();
    expect(typeof captured.requestToolConfirmation).toBe('function');
    expect(captured.checkpoint).toBeUndefined();
    // 完成后句柄移除
    const handles = h.agentAborts.get('c1');
    expect(handles?.size ?? 0).toBe(0);
  });

  it('记忆召回失败 → 降级为空上下文不阻塞', async () => {
    adapterFake.recall.mockRejectedValue(new Error('embeddings down'));
    let captured: any = null;
    const h = makeHarness({ brain: { think: vi.fn(async (ctx: any) => { captured = ctx; return { payload: { text: 'ok' } }; }) } });
    const r = await h.coordinator.dispatchToAgent('c1', 'hi', 'ui');
    expect(r.handled).toBe(true);
    expect(captured.memoryContext).toBeUndefined();
    expect(h.log.warn).toHaveBeenCalledWith(expect.stringContaining('记忆召回失败'));
  });
});

describe('AgentDispatchCoordinator 确认门与事件聚合', () => {
  it('requestToolConfirmation 走 deps 桥且 onEvent 计数进指标', async () => {
    let captured: any = null;
    const h = makeHarness({
      brain: {
        think: vi.fn(async (ctx: any) => {
          captured = ctx;
          await ctx.requestToolConfirmation('WriteFile', 'write?');
          return { payload: { text: 'ok' } };
        }),
      },
    });
    h.requestToolConfirmationForRun.mockImplementation(async (_c, _r, _n, _p, _t, onEvent: any) => {
      onEvent?.('requested');
      onEvent?.('approved');
      return true;
    });

    await h.coordinator.dispatchToAgent('c1', 'write', 'ui');

    expect(h.requestToolConfirmationForRun).toHaveBeenCalledWith(
      'c1', expect.stringMatching(/^run_/), 'WriteFile', 'write?', 120_000, expect.any(Function),
    );
    const finishExtra = metricsFake.finish.mock.calls[0][1];
    expect(finishExtra.approvalRequested).toBe(1);
    expect(finishExtra.approvalApproved).toBe(1);
    expect(captured.requestToolConfirmation).toBeInstanceOf(Function);
  });

  it('tool_call/tool_result 聚合、artifacts 进消息、agent:onEvent 广播', async () => {
    const win = makeWin();
    windowsFake.list = [win];
    let captured: any = null;
    const h = makeHarness({
      brain: {
        think: vi.fn(async (ctx: any) => {
          captured = ctx;
          const runId = h.relay.bindRun.mock.calls[0][0];
          for (const handler of h.relayHandlers) {
            handler({ runId, conversationId: 'c1', type: 'tool_call', data: { name: 'Bash' } });
            handler({ runId, conversationId: 'c1', type: 'tool_result', data: { name: 'Bash', ok: false, artifacts: [{ kind: 'file', id: 'a1' }] } });
            handler({ runId, conversationId: 'other', type: 'tool_call', data: { name: 'Ignored' } });
          }
          return { payload: { text: 'done', totalTokens: 0 } };
        }),
      },
    });

    await h.coordinator.dispatchToAgent('c1', 'run tools', 'ui');

    expect(h.config.updateMessage).toHaveBeenCalledWith('c1', expect.any(String), expect.objectContaining({
      artifacts: [{ kind: 'file', id: 'a1' }],
    }));
    const finishExtra = metricsFake.finish.mock.calls[0][1];
    // provider 未回传 toolCalls → payload.toolCalls ?? [] 得空数组(truthy),事件聚合仅作兜底;
    // payload 有值时以 payload 为准(与原 ChatManager 口径一致),fan-out 兜底在异常路径用例中钉住
    expect(finishExtra.toolCalls).toEqual([]);
    // 本会话事件广播到 agent:onEvent；他会话事件被忽略
    const agentSends = win.webContents.send.mock.calls.filter(c => c[0] === 'agent:onEvent');
    expect(agentSends).toHaveLength(2);
    expect(agentSends.every(c => c[1].conversationId === 'c1')).toBe(true);
  });

  it('run_aborted → cancelled + agent_cancelled', async () => {
    const h = makeHarness({
      brain: {
        think: vi.fn(async () => {
          const runId = h.relay.bindRun.mock.calls[0][0];
          for (const handler of h.relayHandlers) handler({ runId, conversationId: 'c1', type: 'run_aborted', data: {} });
          return { payload: { text: 'partial' } };
        }),
      },
    });
    await h.coordinator.dispatchToAgent('c1', 'go', 'ui');
    const finishExtra = metricsFake.finish.mock.calls[0][1];
    expect(finishExtra.status).toBe('cancelled');
    expect(finishExtra.errorCode).toBe('agent_cancelled');
  });

  it('run_error → failed + agent_run_error', async () => {
    const h = makeHarness({
      brain: {
        think: vi.fn(async () => {
          const runId = h.relay.bindRun.mock.calls[0][0];
          for (const handler of h.relayHandlers) handler({ runId, conversationId: 'c1', type: 'run_error', data: {} });
          return { payload: { text: 'x' } };
        }),
      },
    });
    await h.coordinator.dispatchToAgent('c1', 'go', 'ui');
    expect(metricsFake.finish.mock.calls[0][1].errorCode).toBe('agent_run_error');
  });

  it('payload.failed → 消息 error 留痕 + errorCode 透传', async () => {
    const h = makeHarness({ brain: { think: vi.fn(async () => ({ payload: { text: 'partial', failed: true, errorCode: 'gate_blocked', iterations: 1 } })) } });
    const r = await h.coordinator.dispatchToAgent('c1', 'go', 'ui');
    expect(r.handled).toBe(true);
    expect(h.config.updateMessage).toHaveBeenCalledWith('c1', expect.any(String), expect.objectContaining({ status: 'error' }));
    const finishExtra = metricsFake.finish.mock.calls[0][1];
    expect(finishExtra.status).toBe('failed');
    expect(finishExtra.errorCode).toBe('gate_blocked');
  });

  it('payload.stub → 消息 stub 留痕 + agent_stub', async () => {
    const h = makeHarness({ brain: { think: vi.fn(async () => ({ payload: { text: 'placeholder', stub: true } })) } });
    await h.coordinator.dispatchToAgent('c1', 'go', 'ui');
    expect(h.config.updateMessage).toHaveBeenCalledWith('c1', expect.any(String), expect.objectContaining({ status: 'stub' }));
    const finishExtra = metricsFake.finish.mock.calls[0][1];
    expect(finishExtra.status).toBe('failed');
    expect(finishExtra.errorCode).toBe('agent_stub');
  });
});

describe('AgentDispatchCoordinator 异常回落与 checkpoint', () => {
  it('think 抛异常 → fallbackAllowed:false + error 留痕 + 完整清理', async () => {
    const h = makeHarness({ brain: { think: vi.fn(async () => {
      // 先投递 tool_call 事件:异常路径 extra 不带 toolCalls,事件聚合 eventTools 才会成为兜底口径
      const runId = h.relay.bindRun.mock.calls[0][0];
      for (const handler of h.relayHandlers) handler({ runId, conversationId: 'c1', type: 'tool_call', data: { name: 'Bash' } });
      throw new Error('boom');
    }) } });
    const r = await h.coordinator.dispatchToAgent('c1', 'go', 'ui');
    expect(r.handled).toBe(false);
    expect(r.fallbackAllowed).toBe(false);
    expect(r.content).toContain('agent 执行失败:boom');
    expect(r.reason).toBe('boom');
    expect(h.config.updateMessage).toHaveBeenCalledWith('c1', expect.any(String), expect.objectContaining({ status: 'error' }));
    expect(h.log.error).toHaveBeenCalledWith(expect.stringContaining('dispatchToAgent 失败'), expect.any(Error));
    expect(metricsFake.finish).toHaveBeenCalledWith({ handle: 'h1' }, expect.objectContaining({ status: 'failed', errorCode: 'agent_exception' }));
    const finishExtra = metricsFake.finish.mock.calls[0][1];
    // eventTools fan-out:1 次调用 0 次失败 → ok:true(ok: index >= failures)
    expect(finishExtra.toolCalls).toEqual([{ name: 'Bash', ok: true }]);
    expect(h.relay.releaseRun).toHaveBeenCalled();
    expect(h.relayHandlers).toHaveLength(0);
    expect(h.rejectToolConfirmations).toHaveBeenCalledTimes(1);
  });

  it('checkpoint 恢复：快照透传 + 完成标记写入', async () => {
    const snapshot = { messages: [{ role: 'user', content: 'prev' }], iteration: 3, pendingToolGroup: { tools: [] } };
    const h = makeHarness({ brain: { think: vi.fn(async () => ({ payload: { text: 'resumed', runId: 'run-real' } })) } });
    h.recovery.getCheckpointDir.mockReturnValue('/tmp/ck');
    h.recovery.getRestorableSnapshot.mockReturnValue(snapshot);

    let captured: any = null;
    (h.brain.think as any).mockImplementation(async (ctx: any) => { captured = ctx; return { payload: { text: 'resumed', runId: 'run-real' } }; });

    const r = await h.coordinator.dispatchToAgent('c1', 'continue', 'ui', [], 'restore-1');

    expect(r.handled).toBe(true);
    expect(h.recovery.createCheckpointHook).toHaveBeenCalledWith('/tmp/ck', expect.stringMatching(/^run_/));
    expect(captured.checkpoint).toEqual({ hook: true });
    expect(captured.restoreMessages).toEqual(snapshot.messages);
    expect(captured.restoreIteration).toBe(3);
    expect(captured.restorePendingToolGroup).toEqual({ tools: [] });
    expect(h.recovery.markCheckpointResumed).toHaveBeenCalledWith('/tmp/ck', 'c1', 'restore-1', 'run-real');
  });

  it('restoreRunId 无快照 → 告警并按新 run 处理', async () => {
    const h = makeHarness();
    h.recovery.getCheckpointDir.mockReturnValue('/tmp/ck');
    let captured: any = null;
    (h.brain.think as any).mockImplementation(async (ctx: any) => { captured = ctx; return { payload: { text: 'fresh' } }; });
    const r = await h.coordinator.dispatchToAgent('c1', 'go', 'ui', [], 'ghost-run');
    expect(r.handled).toBe(true);
    expect(h.log.warn).toHaveBeenCalledWith(expect.stringContaining('ghost-run'));
    expect(captured.restoreMessages).toBeUndefined();
    expect(h.recovery.markCheckpointResumed).not.toHaveBeenCalled();
  });
});
