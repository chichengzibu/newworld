/**
 * TaskPipelineCoordinator 聚焦单测（P1-10 任务管道簇拆分）
 *
 * 以 fake deps（config 存储 / log / 广播 / 计划确认）驱动 tryRunLegacyPipeline 全链，覆盖：
 * safe 门失败关闭、getExecutionMode 异常回落、未生成步骤（空数组/null）回落普通对话、
 * 执行异常回落、成功路径全契约（计划确认参数、task 参数、内容格式、taskResult 回写、广播计数）、
 * 计划确认取消（含取消落空 getMessage 为空的边缘）、M4-B 学习旁路（成败混合 + failure 分类 + 效果反馈）、
 * 学习异常红线（只记日志不改主流程结果）、历史排除与生成器参数、结果格式细节（预览截断/数字耗时/错误行）。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const genFake = vi.hoisted(() => ({ generateTaskSteps: vi.fn() }));
const execFake = vi.hoisted(() => ({ executeTask: vi.fn() }));
const selfFake = vi.hoisted(() => ({ observeExecution: vi.fn() }));
const trackerFake = vi.hoisted(() => ({ record: vi.fn() }));
const historyFake = vi.hoisted(() => ({ buildHistory: vi.fn(() => 'HISTORY') }));

vi.mock('../../electron/task/InstructionGenerator', () => ({
  InstructionGenerator: { getInstance: () => ({ generateTaskSteps: genFake.generateTaskSteps }) },
}));
vi.mock('../../electron/task/TaskExecutor', () => ({
  TaskExecutor: { getInstance: () => ({ executeTask: execFake.executeTask }) },
}));
vi.mock('../../electron/learning/SelfLearner', () => ({
  SelfLearner: { getInstance: () => ({ observeExecution: selfFake.observeExecution }) },
}));
vi.mock('../../electron/learning/SkillEffectivenessTracker', () => ({
  SkillEffectivenessTracker: { getInstance: () => ({ record: trackerFake.record }) },
}));
vi.mock('../../electron/chat/HistoryAssembler', () => ({
  // inc-430: coordinator 现在先调 sliceForRewind 再 buildHistory; 本组用例无回退标记, 恒等即可
  HistoryAssembler: { buildHistory: historyFake.buildHistory, sliceForRewind: (msgs: any[]) => msgs },
}));

import { TaskPipelineCoordinator, type TaskPipelineDeps } from '../../electron/chat/TaskPipelineCoordinator';

function makeHarness(overrides: Partial<TaskPipelineDeps> = {}) {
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
    getConversation: vi.fn(() => ({ id: 'c1', messages: [] as any[] })),
  };
  const log = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const broadcastMessage = vi.fn();
  const broadcastConversationUpdate = vi.fn();
  const getExecutionMode = vi.fn(() => 'craft' as const);
  const requestPlanConfirmation = vi.fn(async () => true);
  const deps = {
    log,
    getConfig: () => config as any,
    broadcastMessage,
    broadcastConversationUpdate,
    getExecutionMode,
    requestPlanConfirmation,
    ...overrides,
  } as unknown as TaskPipelineDeps;
  const coordinator = new TaskPipelineCoordinator(deps);
  return {
    coordinator, config, log,
    broadcastMessage, broadcastConversationUpdate,
    getExecutionMode, requestPlanConfirmation, store,
  };
}

const baseCtx = {
  conversationId: 'c1',
  content: '做点什么',
  providerId: 'p1',
  modelId: 'm1',
  userMessageId: 'user_cur',
  traceId: 'msg_test',
};

beforeEach(() => {
  vi.clearAllMocks();
  genFake.generateTaskSteps.mockResolvedValue([]);
  execFake.executeTask.mockResolvedValue({ success: true, duration: 1, summary: '', error: null, result: { steps: [] } });
  historyFake.buildHistory.mockReturnValue('HISTORY');
});

describe('TaskPipelineCoordinator', () => {
  it('safe 模式:拒绝执行并写纯对话回复(handled=true)', async () => {
    const h = makeHarness({ getExecutionMode: vi.fn(() => 'safe' as const) });
    const out = await h.coordinator.tryRunLegacyPipeline(baseCtx);
    expect(out.handled).toBe(true);
    expect(out.message?.content).toContain('纯对话');
    expect(out.message?.status).toBe('sent');
    expect(genFake.generateTaskSteps).not.toHaveBeenCalled();
    expect(execFake.executeTask).not.toHaveBeenCalled();
    expect(h.config.addMessage).toHaveBeenCalledTimes(1);
    expect(h.broadcastMessage).toHaveBeenCalledTimes(1);
    expect(h.broadcastConversationUpdate).toHaveBeenCalledTimes(1);
  });

  it('getExecutionMode 异常:回落普通对话(handled=false)并记日志', async () => {
    const h = makeHarness({ getExecutionMode: vi.fn(() => { throw new Error('config boom'); }) });
    const out = await h.coordinator.tryRunLegacyPipeline(baseCtx);
    expect(out.handled).toBe(false);
    expect(h.log.error).toHaveBeenCalledTimes(1);
    expect(h.log.error.mock.calls[0][1]).toBeInstanceOf(Error);
    expect(genFake.generateTaskSteps).not.toHaveBeenCalled();
  });

  it('未生成步骤(空数组或 null):handled=false,不写消息不执行', async () => {
    const h = makeHarness();
    genFake.generateTaskSteps.mockResolvedValueOnce([]);
    let out = await h.coordinator.tryRunLegacyPipeline(baseCtx);
    expect(out.handled).toBe(false);
    genFake.generateTaskSteps.mockResolvedValueOnce(null);
    out = await h.coordinator.tryRunLegacyPipeline(baseCtx);
    expect(out.handled).toBe(false);
    expect(h.config.addMessage).not.toHaveBeenCalled();
    expect(execFake.executeTask).not.toHaveBeenCalled();
  });

  it('执行异常:handled=false,记错误日志且不回写结果', async () => {
    const h = makeHarness();
    genFake.generateTaskSteps.mockResolvedValue([{ action: 'run_command', description: '跑一下', params: {} }]);
    execFake.executeTask.mockRejectedValue(new Error('executor boom'));
    const out = await h.coordinator.tryRunLegacyPipeline(baseCtx);
    expect(out.handled).toBe(false);
    expect(h.log.error).toHaveBeenCalledTimes(1);
    expect(h.config.addMessage).toHaveBeenCalledTimes(1);
    expect(h.broadcastMessage).toHaveBeenCalledTimes(1);
    expect(h.config.updateMessage).not.toHaveBeenCalled();
  });

  it('成功路径:计划确认、task 参数、内容格式、taskResult 回写与广播计数', async () => {
    const h = makeHarness();
    genFake.generateTaskSteps.mockResolvedValue([
      { action: 'write_file', description: '写配置文件', params: { filePath: 'C:/tmp/a.txt', content: 'hello' } },
    ]);
    execFake.executeTask.mockResolvedValue({
      success: true,
      duration: 42,
      summary: '全部完成',
      error: null,
      result: {
        steps: [{ status: 'success', description: '已写入', startTime: 1, endTime: 10, result: { duration: 9 } }],
      },
    });
    const out = await h.coordinator.tryRunLegacyPipeline(baseCtx);
    expect(out.handled).toBe(true);
    const msg = out.message as any;
    expect(msg.status).toBe('sent');
    expect(msg.content).toContain('✅ 任务执行成功');
    expect(msg.content).toContain('**步骤 1**：写配置文件');
    expect(msg.content).toContain('> 已写入');
    expect(msg.content).toContain('📁 路径：`C:/tmp/a.txt`');
    expect(msg.content).toContain('📝 内容预览：`hello`');
    expect(msg.content).toContain('⏱️ 耗时：9ms');
    expect(msg.content).toContain('⏱️ 总耗时：42ms');
    expect(msg.taskResult).toMatchObject({ success: true, status: 'completed', summary: '全部完成', duration: 42 });
    expect(msg.taskResult.steps[0]).toMatchObject({ order: 1, description: '已写入', status: 'success', duration: 9 });
    expect(h.requestPlanConfirmation).toHaveBeenCalledWith(
      'c1',
      '做点什么',
      [expect.objectContaining({ order: 1, description: '写配置文件', status: 'pending' })],
    );
    expect(execFake.executeTask).toHaveBeenCalledTimes(1);
    const taskArg = execFake.executeTask.mock.calls[0][0];
    expect(execFake.executeTask.mock.calls[0][1]).toBe('ui');
    expect(taskArg.instruction).toBe('做点什么');
    expect(taskArg.steps[0]).toMatchObject({
      id: 'step_0', order: 1, type: 'write_file',
      requiredPermission: 'filesystem', requiredAction: 'write', status: 'pending',
    });
    expect(h.config.addMessage).toHaveBeenCalledTimes(1);
    expect(h.broadcastMessage).toHaveBeenCalledTimes(2);
    expect(h.broadcastConversationUpdate).toHaveBeenCalledTimes(1);
    expect(h.config.updateMessage).toHaveBeenCalledTimes(1);
    expect(h.broadcastMessage.mock.calls[0][1]).toMatchObject({ status: 'streaming', content: '🔧 正在执行操作...' });
  });

  it('计划确认被拒:写取消消息,不执行任务', async () => {
    const h = makeHarness({ requestPlanConfirmation: vi.fn(async () => false) });
    genFake.generateTaskSteps.mockResolvedValue([{ action: 'run_command', description: '跑一下', params: {} }]);
    const out = await h.coordinator.tryRunLegacyPipeline(baseCtx);
    expect(out.handled).toBe(true);
    expect(out.message?.content).toBe('已取消执行。如果你不想这个计划,可以直接说明要调整的地方。');
    expect(out.message?.status).toBe('sent');
    expect(execFake.executeTask).not.toHaveBeenCalled();
    expect(h.broadcastMessage).toHaveBeenCalledTimes(2);
    expect(h.broadcastConversationUpdate).toHaveBeenCalledTimes(1);
  });

  it('取消落空:getMessage 返回空 —— handled=true 且 message 为 undefined(忠实原行为)', async () => {
    const h = makeHarness({ requestPlanConfirmation: vi.fn(async () => false) });
    h.config.getMessage.mockReturnValue(undefined);
    genFake.generateTaskSteps.mockResolvedValue([{ action: 'run_command', description: '跑一下', params: {} }]);
    const out = await h.coordinator.tryRunLegacyPipeline(baseCtx);
    expect(out.handled).toBe(true);
    expect(out.message).toBeUndefined();
  });

  it('M4-B 学习旁路:成败混合 —— 观察执行并分类失败,逐步记录效果反馈', async () => {
    const h = makeHarness();
    const genSteps = [
      { action: 'run_command', description: '跑命令', params: {} },
      { action: 'write_file', description: '写文件', params: { filePath: 'C:/tmp/b.txt' } },
    ];
    genFake.generateTaskSteps.mockResolvedValue(genSteps);
    const mixedResult = {
      success: false,
      duration: 30,
      summary: '',
      error: 'EACCES: permission denied',
      result: {
        steps: [
          { status: 'success', type: 'run_command', startTime: 1, endTime: 6 },
          { status: 'failed', type: 'write_file', error: 'EACCES: permission denied', startTime: 7, endTime: 12 },
        ],
      },
    };
    execFake.executeTask.mockResolvedValue(mixedResult);
    const out = await h.coordinator.tryRunLegacyPipeline(baseCtx);
    expect(out.handled).toBe(true);
    expect(out.message?.content).toContain('❌ 任务执行失败');
    expect(selfFake.observeExecution).toHaveBeenCalledWith(
      '做点什么',
      genSteps,
      mixedResult,
      {
        source: 'task_executor',
        toolsUsed: ['run_command', 'write_file'],
        failure: { stepIndex: 1, type: 'permission_denied', message: 'EACCES: permission denied' },
      },
    );
    expect(trackerFake.record).toHaveBeenCalledTimes(2);
    expect(trackerFake.record).toHaveBeenNthCalledWith(1, expect.objectContaining({
      unitType: 'tool', success: true, conversationId: 'c1', skillName: 'run_command', durationMs: 5,
    }));
    expect(trackerFake.record).toHaveBeenNthCalledWith(2, expect.objectContaining({
      unitType: 'tool', success: false, conversationId: 'c1', skillName: 'write_file', durationMs: 5,
    }));
  });

  it('学习旁路异常红线:observeExecution 抛错 —— 主流程结果不变,仅记 warn', async () => {
    const h = makeHarness();
    genFake.generateTaskSteps.mockResolvedValue([{ action: 'write_file', description: '写文件', params: {} }]);
    execFake.executeTask.mockResolvedValue({
      success: true, duration: 5, summary: 'ok', error: null,
      result: { steps: [{ status: 'success', startTime: 0, endTime: 5 }] },
    });
    selfFake.observeExecution.mockImplementation(() => { throw new TypeError('learner boom'); });
    const out = await h.coordinator.tryRunLegacyPipeline(baseCtx);
    expect(out.handled).toBe(true);
    expect(out.message?.content).toContain('✅ 任务执行成功');
    expect(h.log.warn).toHaveBeenCalledTimes(1);
    expect(String(h.log.warn.mock.calls[0][0])).toContain('M4-B 学习记录失败');
  });

  it('历史组装与生成器参数:排除当前用户消息,透传 provider/model/历史', async () => {
    const h = makeHarness();
    const messages = [{ role: 'user', content: '之前的话' }];
    h.config.getConversation.mockReturnValue({ id: 'c1', messages });
    const out = await h.coordinator.tryRunLegacyPipeline(baseCtx);
    expect(historyFake.buildHistory).toHaveBeenCalledWith(messages, 'user_cur');
    expect(genFake.generateTaskSteps).toHaveBeenCalledWith('做点什么', 'p1', 'm1', 'HISTORY');
    expect(out.handled).toBe(false);
  });

  it('结果格式细节:不同描述/预览截断/数字耗时/错误行', async () => {
    const h = makeHarness();
    const longContent = 'y'.repeat(150);
    genFake.generateTaskSteps.mockResolvedValue([
      { action: 'write_file', description: '写文件', params: { filePath: 'C:/tmp/a.txt', content: longContent } },
    ]);
    execFake.executeTask.mockResolvedValue({
      success: false,
      duration: 77,
      summary: '',
      error: '权限不足',
      result: {
        steps: [{ status: 'failed', description: '不同的描述', error: 'disk full', result: { duration: 2 } }],
      },
    });
    const out = await h.coordinator.tryRunLegacyPipeline(baseCtx);
    const msg = out.message as any;
    expect(msg.content).toContain('❌ **步骤 1**：写文件');
    expect(msg.content).toContain('> 不同的描述');
    expect(msg.content).toContain('📁 路径：`C:/tmp/a.txt`');
    expect(msg.content).toContain('📝 内容预览：`' + 'y'.repeat(100) + '...');
    expect(msg.content).toContain('⏱️ 耗时：2ms');
    expect(msg.content).toContain('❌ 错误：disk full');
    expect(msg.content).toContain('❌ 任务错误：权限不足');
    expect(msg.content).toContain('⏱️ 总耗时：77ms');
    expect(msg.taskResult).toMatchObject({ success: false, status: 'failed', error: '权限不足', duration: 77 });
    expect(msg.taskResult.steps[0]).toMatchObject({ order: 1, description: '不同的描述', status: 'failed', duration: 0, error: 'disk full' });
  });
});
