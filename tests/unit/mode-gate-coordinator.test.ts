/**
 * inc-96 执行模式门控协调器聚焦单测:ModeGateCoordinator(P1-10 模式门控簇拆分)。
 * 钉住判定链:未注册 agent 直接回落且不触达模式/Provider;safe 模式拦截;
 * Provider 就绪判定(启用 + apiKey,或 openai-compatible 回环端点免 Key);
 * 无就绪 Provider 回落旧管道并打 debug;getAllProviders 异常整体回落 false;
 * 模式读取异常按 craft 继续判定(子类钉住防御分支);执行模式取值收敛
 * (safe/craft,plan 与非法值归一 craft,存储异常回落 craft)。
 * ConfigStore 以 vi.mock 隔离,纯 fake deps 驱动。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const { getInstance } = vi.hoisted(() => ({ getInstance: vi.fn() }));

vi.mock('../../electron/core/ConfigStore', () => ({
  ConfigStore: { getInstance },
}));

import { ModeGateCoordinator, type ModeGateDeps } from '../../electron/chat/ModeGateCoordinator';
import type { ProviderConfig } from '../../electron/models/ModelProvider';

function makeProvider(overrides: Partial<ProviderConfig> = {}): ProviderConfig {
  return {
    id: 'p1',
    name: 'P1',
    type: 'openai',
    enabled: true,
    apiKey: 'sk-test',
    models: [],
    createdAt: 0,
    updatedAt: 0,
    ...overrides,
  };
}

interface HarnessOpts {
  agent?: object | null;
  providers?: ProviderConfig[];
  getAllProviders?: () => ProviderConfig[];
}

function makeHarness(opts: HarnessOpts = {}) {
  const log = { warn: vi.fn(), debug: vi.fn(), info: vi.fn(), error: vi.fn() };
  const modelManager = {
    getAllProviders: opts.getAllProviders ?? (() => opts.providers ?? []),
  };
  const deps = {
    getRegisteredAgent: () => opts.agent ?? null,
    getModelManager: () => modelManager,
    log,
  } as unknown as ModeGateDeps;
  const coordinator = new ModeGateCoordinator(deps);
  return { coordinator, log, modelManager };
}

function setMode(raw: string | undefined) {
  getInstance.mockImplementation(() => ({ get: () => raw }));
}

function setModeThrowing() {
  getInstance.mockImplementation(() => ({ get: () => { throw new Error('store down'); } }));
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('ModeGateCoordinator.shouldUseAgentLoop', () => {
  it('未注册 agent:直接回落旧管道,不触达模式读取与 Provider 判定', () => {
    const h = makeHarness();
    expect(h.coordinator.shouldUseAgentLoop()).toBe(false);
    expect(getInstance).not.toHaveBeenCalled();
  });

  it('safe 模式:回落旧管道,不打 warn', () => {
    setMode('safe');
    const h = makeHarness({ agent: {}, providers: [makeProvider()] });
    expect(h.coordinator.shouldUseAgentLoop()).toBe(false);
    expect(h.log.warn).not.toHaveBeenCalled();
  });

  it('craft 模式 + 就绪 Provider(启用 + apiKey):走 agent loop', () => {
    setMode('craft');
    const h = makeHarness({ agent: {}, providers: [makeProvider()] });
    expect(h.coordinator.shouldUseAgentLoop()).toBe(true);
  });

  it('未启用 Provider 不算就绪:回落旧管道并打 debug', () => {
    setMode('craft');
    const h = makeHarness({ agent: {}, providers: [makeProvider({ enabled: false })] });
    expect(h.coordinator.shouldUseAgentLoop()).toBe(false);
    expect(h.log.debug).toHaveBeenCalledWith('[ChatManager] shouldUseAgentLoop: 无可用 LLM provider,回落旧管道');
  });

  it('openai-compatible 回环端点免 Key 视为就绪', () => {
    setMode('craft');
    const h = makeHarness({
      agent: {},
      providers: [makeProvider({ type: 'custom', apiKey: '', baseUrl: 'http://127.0.0.1:11434' })],
    });
    expect(h.coordinator.shouldUseAgentLoop()).toBe(true);
  });

  it('非回环 openai-compatible 无 Key 不算就绪', () => {
    setMode('craft');
    const h = makeHarness({
      agent: {},
      providers: [makeProvider({ type: 'custom', apiKey: '', baseUrl: 'https://api.example.com' })],
    });
    expect(h.coordinator.shouldUseAgentLoop()).toBe(false);
  });

  it('store.get 抛异常:模式按 craft 处理,判定继续不中断', () => {
    setModeThrowing();
    const h = makeHarness({ agent: {}, providers: [makeProvider()] });
    expect(h.coordinator.shouldUseAgentLoop()).toBe(true);
    expect(h.log.warn).not.toHaveBeenCalled();
  });

  it('模式读取自身抛异常(防御分支):按 craft 处理并打 warn,判定继续', () => {
    class ThrowingGate extends ModeGateCoordinator {
      public getExecutionMode(): 'safe' | 'craft' {
        throw new Error('mode down');
      }
    }
    const log = { warn: vi.fn(), debug: vi.fn() };
    const deps = {
      getRegisteredAgent: () => ({}),
      getModelManager: () => ({ getAllProviders: () => [makeProvider()] }),
      log,
    } as unknown as ModeGateDeps;
    const coordinator = new ThrowingGate(deps);
    expect(coordinator.shouldUseAgentLoop()).toBe(true);
    expect(log.warn).toHaveBeenCalledWith('[ChatManager] shouldUseAgentLoop: 执行模式读取失败,按 craft 处理');
  });

  it('getAllProviders 抛异常:整体回落 false', () => {
    setMode('craft');
    const h = makeHarness({
      agent: {},
      getAllProviders: () => { throw new Error('mm down'); },
    });
    expect(h.coordinator.shouldUseAgentLoop()).toBe(false);
  });

  it('getAllProviders 缺失(?.() 防御):视为无就绪 Provider', () => {
    setMode('craft');
    const log = { warn: vi.fn(), debug: vi.fn() };
    const deps = {
      getRegisteredAgent: () => ({}),
      getModelManager: () => ({}),
      log,
    } as unknown as ModeGateDeps;
    const coordinator = new ModeGateCoordinator(deps);
    expect(coordinator.shouldUseAgentLoop()).toBe(false);
    expect(log.debug).toHaveBeenCalled();
  });
});

describe('ModeGateCoordinator.getExecutionMode', () => {
  it('safe 原样返回', () => {
    setMode('safe');
    const h = makeHarness();
    expect(h.coordinator.getExecutionMode()).toBe('safe');
  });

  it('craft 原样返回', () => {
    setMode('craft');
    const h = makeHarness();
    expect(h.coordinator.getExecutionMode()).toBe('craft');
  });

  it('历史 plan 归一 craft', () => {
    setMode('plan');
    const h = makeHarness();
    expect(h.coordinator.getExecutionMode()).toBe('craft');
  });

  it('非法值回落 craft', () => {
    setMode('yolo');
    const h = makeHarness();
    expect(h.coordinator.getExecutionMode()).toBe('craft');
  });

  it('未配置回落 craft', () => {
    setMode(undefined);
    const h = makeHarness();
    expect(h.coordinator.getExecutionMode()).toBe('craft');
  });

  it('store.get 抛异常回落 craft', () => {
    setModeThrowing();
    const h = makeHarness();
    expect(h.coordinator.getExecutionMode()).toBe('craft');
  });

  it('getInstance 抛异常回落 craft', () => {
    getInstance.mockImplementation(() => { throw new Error('no store'); });
    const h = makeHarness();
    expect(h.coordinator.getExecutionMode()).toBe('craft');
  });
});