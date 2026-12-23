/**
 * inc-93 目标模式协调器聚焦单测:GoalModeCoordinator(P1-10 runGoalMode 簇拆分)。
 * 钉住原 runGoalMode 行为口径:用户消息落盘与广播、safe 模式拦截(纯对话不推进
 * 目标、不调用 GoalRunner)、占位消息生命周期、GoalRunner 多批串联传参
 * (goal/history/conversationId/contextKind/model/内联 provider)、
 * 达成/未达成/失败三口径文案、批次进度预览与 slice(-6) 窗口、
 * provider 解析链(显式 providerId > 会话 providerId > 无配置不传)。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const runnerRun = vi.hoisted(() => vi.fn());
const historyFake = vi.hoisted(() => ({ buildHistory: vi.fn(() => 'HISTORY' as any) }));

vi.mock('../../electron/agent/LlmAgentBrain', () => ({
  LlmAgentBrain: { getInstance: () => ({}) },
}));
vi.mock('../../electron/agent/GoalRunner', () => ({
  GoalRunner: class {
    async run(opts: any) {
      return runnerRun(opts);
    }
  },
}));
vi.mock('../../electron/chat/HistoryAssembler', () => ({
  // inc-430: coordinator 现在先调 sliceForRewind 再 buildHistory; 本组用例无回退标记, 恒等即可
  HistoryAssembler: { buildHistory: historyFake.buildHistory, sliceForRewind: (msgs: any[]) => msgs },
}));

import { GoalModeCoordinator, type GoalModeDeps } from '../../electron/chat/GoalModeCoordinator';

function makeHarness(
  overrides: Partial<GoalModeDeps> = {},
  conv: any = { id: 'c1', providerId: undefined, messages: [] as any[] },
) {
  const store = new Map<string, any>();
  const config = {
    addMessage: vi.fn((cid: string, msg: any) => {
      store.set(cid + ':' + msg.id, msg);
      return msg;
    }),
    updateMessage: vi.fn((cid: string, id: string, patch: any) => {
      const key = cid + ':' + id;
      const existing = store.get(key);
      if (!existing) return undefined;
      const merged = { ...existing, ...patch };
      store.set(key, merged);
      return merged;
    }),
    getMessage: vi.fn((cid: string, id: string) => store.get(cid + ':' + id)),
    getConversation: vi.fn(() => conv),
  };
  const log = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const broadcastMessage = vi.fn();
  const broadcastConversationUpdate = vi.fn();
  const getExecutionMode = vi.fn(() => 'craft' as const);
  const getProvider = vi.fn(() => undefined as any);
  const getModelManager = vi.fn(() => ({ getProvider }) as any);
  const deps = {
    log,
    getConfig: () => config as any,
    getModelManager,
    getExecutionMode,
    broadcastMessage,
    broadcastConversationUpdate,
    ...overrides,
  } as unknown as GoalModeDeps;
  const coordinator = new GoalModeCoordinator(deps);
  return {
    coordinator, config, log,
    broadcastMessage, broadcastConversationUpdate,
    getExecutionMode, getProvider, store,
  };
}

const goalResult = (over: any = {}) => ({
  achieved: true,
  content: '最终产出',
  batches: 2,
  totalTokens: 1234,
  totalIterations: 5,
  batchSummaries: [],
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  runnerRun.mockResolvedValue(goalResult());
});

describe('GoalModeCoordinator', () => {
  it('safe 模式:不推进目标,返回纯对话回复,不调用 GoalRunner', async () => {
    const h = makeHarness();
    h.getExecutionMode.mockReturnValue('safe' as any);
    const reply = await h.coordinator.runGoalMode('c1', '整理报告');
    expect(runnerRun).not.toHaveBeenCalled();
    expect(reply.role).toBe('assistant');
    expect(reply.content).toContain('纯对话');
    expect(reply.status).toBe('sent');
    // 用户消息仍然落盘并广播(会话里保留"用户提出了这个目标"的事实)
    expect(h.config.addMessage).toHaveBeenCalledWith('c1', expect.objectContaining({ role: 'user', content: '/goal 整理报告' }));
    expect(h.broadcastConversationUpdate).toHaveBeenCalledWith('c1');
  });

  it('达成路径:最终消息文案与占位收口', async () => {
    const h = makeHarness();
    const final = await h.coordinator.runGoalMode('c1', '整理报告', undefined, 'm1');
    expect(final.content).toContain('✅ 目标已达成（2 批，1234 tokens）');
    expect(final.content).toContain('最终产出');
    expect(final.status).toBe('sent');
    expect(h.config.updateMessage).toHaveBeenCalledWith('c1', expect.stringMatching(/^assistant_goal_/), expect.objectContaining({ status: 'sent' }));
    expect(h.broadcastConversationUpdate).toHaveBeenCalledTimes(1);
  });

  it('未达成路径:文案与原因行', async () => {
    runnerRun.mockResolvedValue(goalResult({ achieved: false, batches: 5, totalTokens: 99, reason: '证据不足' }));
    const h = makeHarness();
    const final = await h.coordinator.runGoalMode('c1', 'x');
    expect(final.content).toContain('⚠️ 目标未确认完成（5 批，99 tokens）');
    expect(final.content).toContain('原因：证据不足');
  });

  it('失败路径:Error 文案、日志与收口', async () => {
    runnerRun.mockRejectedValue(new Error('boom'));
    const h = makeHarness();
    const final = await h.coordinator.runGoalMode('c1', 'x');
    expect(final.content).toBe('⚠️ 目标模式执行失败：boom');
    expect(final.status).toBe('sent');
    expect(h.log.error).toHaveBeenCalledWith('[ChatManager] runGoalMode 失败', expect.any(Error));
    expect(h.broadcastConversationUpdate).toHaveBeenCalledTimes(1);
  });

  it('失败路径:非 Error 拒绝按 String 转换', async () => {
    runnerRun.mockRejectedValue('字符串错误');
    const h = makeHarness();
    const final = await h.coordinator.runGoalMode('c1', 'x');
    expect(final.content).toBe('⚠️ 目标模式执行失败：字符串错误');
  });

  it('用户消息落盘与广播:id 前缀、内容与调用次序', async () => {
    const h = makeHarness();
    await h.coordinator.runGoalMode('c1', '整理报告');
    // user 消息 + 占位消息 = 2 次 addMessage
    expect(h.config.addMessage).toHaveBeenCalledTimes(2);
    const userCall = h.config.addMessage.mock.calls.find((c: any[]) => c[1].role === 'user');
    expect(String(userCall?.[1].id)).toMatch(/^user_/);
    expect(userCall?.[1].content).toBe('/goal 整理报告');
    expect(userCall?.[1].status).toBe('sent');
    // 用户消息先于占位消息落盘
    const firstAdd = h.config.addMessage.mock.calls[0];
    expect(firstAdd[1].role).toBe('user');
    expect(h.broadcastMessage).toHaveBeenCalledWith('c1', expect.objectContaining({ role: 'user' }));
  });

  it('GoalRunner 传参:goal/history/conversationId/contextKind/model', async () => {
    const conv = { id: 'c1', providerId: undefined, messages: [{ id: 'm0', role: 'user', content: 'hi' }] };
    const h = makeHarness({}, conv);
    await h.coordinator.runGoalMode('c1', '整理报告', undefined, 'm1');
    expect(historyFake.buildHistory).toHaveBeenCalledWith(conv.messages, expect.stringMatching(/^user_/));
    expect(runnerRun).toHaveBeenCalledTimes(1);
    const opts = runnerRun.mock.calls[0][0];
    expect(opts.goal).toBe('整理报告');
    expect(opts.conversationId).toBe('c1');
    expect(opts.contextKind).toBe('ui');
    expect(opts.model).toBe('m1');
    expect(opts.history).toBe('HISTORY');
  });

  it('provider 解析:显式 providerId 优先,内联 config 传入', async () => {
    const h = makeHarness();
    h.getProvider.mockReturnValue({ type: 'openai', apiKey: 'sk-x', baseUrl: 'https://api.example.com/v1', models: [{ id: 'm1' }] } as any);
    await h.coordinator.runGoalMode('c1', 'x', 'p-explicit', 'm1');
    expect(h.getProvider).toHaveBeenCalledWith('p-explicit');
    expect(runnerRun.mock.calls[0][0].config).toBeTruthy();
  });

  it('provider 解析:无显式 provider 时回落会话 providerId', async () => {
    const h = makeHarness({}, { id: 'c1', providerId: 'p-conv', messages: [] });
    h.getProvider.mockReturnValue({ type: 'openai', apiKey: 'k', baseUrl: 'http://b/v1', models: [] } as any);
    await h.coordinator.runGoalMode('c1', 'x');
    expect(h.getProvider).toHaveBeenCalledWith('p-conv');
    expect(runnerRun.mock.calls[0][0].config).toBeTruthy();
  });

  it('无 provider:不传 config,主流程不受影响', async () => {
    const h = makeHarness();
    const final = await h.coordinator.runGoalMode('c1', 'x');
    expect(h.getProvider).not.toHaveBeenCalled();
    expect(runnerRun.mock.calls[0][0].config).toBeUndefined();
    expect(final.content).toContain('✅ 目标已达成');
  });

  it('onEvent 批次进度预览:batch_start/verdict 写占位并广播', async () => {
    const h = makeHarness();
    runnerRun.mockImplementation(async (opts: any) => {
      opts.onEvent({ type: 'batch_start', batch: 1, maxBatches: 3 });
      opts.onEvent({ type: 'verdict', batch: 1, done: false, reason: '还需工作' });
      return goalResult();
    });
    await h.coordinator.runGoalMode('c1', 'x');
    const updateContents = h.config.updateMessage.mock.calls.map((c: any[]) => c[2].content);
    expect(updateContents.some((c: string) => c.includes('第 1/3 批：推进中…'))).toBe(true);
    expect(updateContents.some((c: string) => c.includes('判定：继续推进 — 还需工作'))).toBe(true);
    // done:false 不产生达成文案
    expect(updateContents.some((c: string) => c.includes('判定：✅ 目标达成'))).toBe(false);
    // 预览广播与落盘内容一致(streaming 状态)
    expect(h.config.updateMessage.mock.calls.some((c: any[]) => c[2].status === 'streaming')).toBe(true);
  });

  it('onEvent 进度窗口:仅保留最近 6 行', async () => {
    const h = makeHarness();
    runnerRun.mockImplementation(async (opts: any) => {
      for (let i = 1; i <= 7; i += 1) {
        opts.onEvent({ type: 'batch_start', batch: i, maxBatches: 9 });
      }
      return goalResult();
    });
    await h.coordinator.runGoalMode('c1', 'x');
    const streamingUpdates = h.config.updateMessage.mock.calls.filter((c: any[]) => c[2].status === 'streaming');
    const lastContent = streamingUpdates[streamingUpdates.length - 1][2].content;
    expect(lastContent).toContain('第 7/9 批：推进中…');
    expect(lastContent).not.toContain('第 1/9 批');
    expect(lastContent).toContain('（目标模式推进中，完成后显示最终结果）');
  });

  it('done 判定文案:✅ 目标达成 — 原因', async () => {
    const h = makeHarness();
    runnerRun.mockImplementation(async (opts: any) => {
      opts.onEvent({ type: 'verdict', batch: 2, done: true, reason: '全部完成' });
      return goalResult();
    });
    await h.coordinator.runGoalMode('c1', 'x');
    const updateContents = h.config.updateMessage.mock.calls.map((c: any[]) => c[2].content);
    expect(updateContents.some((c: string) => c.includes('判定：✅ 目标达成 — 全部完成'))).toBe(true);
  });

  it('空会话:历史为空数组,provider 解析安全回落', async () => {
    const h = makeHarness({}, undefined);
    await h.coordinator.runGoalMode('c1', 'x');
    expect(historyFake.buildHistory).toHaveBeenCalledWith([], expect.stringMatching(/^user_/));
    expect(h.getProvider).not.toHaveBeenCalled();
    expect(runnerRun).toHaveBeenCalledTimes(1);
  });
});
