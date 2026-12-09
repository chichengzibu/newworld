import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { useModelRouterStore } from '../../src/stores/modelRouter';
import { useModelsStore, type ModelInfo, type ProviderConfig } from '../../src/stores/models';
import {
  classifyMessageIntent,
  routeModel,
} from '../../src/utils/modelRouting';
import {
  estimateRoutingCost,
  estimateTextTokens,
  formatRoutingCostEstimate,
  normalizePricingKey,
  resolvePricingForModel,
} from '../../src/utils/routingEstimate';
import {
  isModelRoutingFailure,
  routingCooldownMs,
} from '../../src/stores/modelRouter';

function makeModel(overrides: Partial<ModelInfo> = {}): ModelInfo {
  return {
    id: 'model-a',
    name: 'Model A',
    provider: 'provider-a',
    capabilities: ['chat'],
    ...overrides,
  };
}

function makeProvider(overrides: Partial<ProviderConfig> = {}): ProviderConfig {
  return {
    id: 'provider-a',
    name: 'Provider A',
    type: 'openai',
    enabled: true,
    baseUrl: 'https://api.example.com/v1',
    apiKey: 'test-key',
    models: [makeModel()],
    defaultModel: 'model-a',
    timeout: 60_000,
    maxRetries: 3,
    ...overrides,
  };
}

describe('model routing rules', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('classifies ordinary writing as simple rather than code', () => {
    expect(classifyMessageIntent('帮我写一封邮件，通知团队周五复盘')).toBe('simple');
  });

  it('classifies code prompts and image/document attachments explicitly', () => {
    expect(classifyMessageIntent('帮我写一个 TypeScript 函数并补单元测试')).toBe('code');
    expect(classifyMessageIntent('请分析这份材料', [{ type: 'document' }])).toBe('complex');
    expect(classifyMessageIntent('看看这张图', [{ type: 'image' }])).toBe('multimodal');
  });

  it('chooses the lowest input cost for a simple task', () => {
    const decision = routeModel([
      makeProvider({
        models: [makeModel({ id: 'expensive', inputCost: 12 })],
      }),
      makeProvider({
        id: 'provider-b',
        name: 'Provider B',
        models: [makeModel({ id: 'cheap', inputCost: 1 })],
      }),
    ], { content: '你好，今天怎么样？' });

    expect(decision.intent).toBe('simple');
    expect(decision.selected?.modelId).toBe('cheap');
    expect(decision.explanation).toContain('低成本');
  });

  it('chooses large context before cost for a complex task', () => {
    const decision = routeModel([
      makeProvider({
        models: [makeModel({ id: 'cheap-small', contextWindow: 16_000, inputCost: 0.1 })],
      }),
      makeProvider({
        id: 'provider-b',
        name: 'Provider B',
        models: [makeModel({ id: 'large', contextWindow: 200_000, inputCost: 8 })],
      }),
    ], { content: '请分析这个架构方案，比较几种取舍并给出分步骤计划' });

    expect(decision.intent).toBe('complex');
    expect(decision.selected?.modelId).toBe('large');
  });

  it('prefers tool capability for code tasks before context size', () => {
    const decision = routeModel([
      makeProvider({
        models: [makeModel({
          id: 'large-text-only',
          contextWindow: 256_000,
          capabilities: ['chat'],
        })],
      }),
      makeProvider({
        id: 'provider-b',
        name: 'Provider B',
        models: [makeModel({
          id: 'tool-model',
          contextWindow: 32_000,
          capabilities: ['chat', 'function'],
        })],
      }),
    ], { content: '请重构这个函数并补充测试' });

    expect(decision.intent).toBe('code');
    expect(decision.selected?.modelId).toBe('tool-model');
  });

  it('requires a vision-capable model and never silently degrades', () => {
    const decision = routeModel([
      makeProvider({
        models: [makeModel({ id: 'text-only', capabilities: ['chat'] })],
      }),
    ], {
      content: '解释这个页面',
      attachments: [{ type: 'image' }],
    });

    expect(decision.intent).toBe('multimodal');
    expect(decision.selected).toBeNull();
    expect(decision.requiredCapabilities).toEqual(['vision']);
    expect(decision.explanation).toContain('图片输入能力');
  });

  it('selects an explicitly vision-capable model for images', () => {
    const decision = routeModel([
      makeProvider({
        models: [makeModel({ id: 'text-only', capabilities: ['chat'] })],
      }),
      makeProvider({
        id: 'provider-b',
        name: 'Vision Provider',
        models: [makeModel({
          id: 'vision-model',
          capabilities: ['chat', 'vision', 'function'],
        })],
      }),
    ], {
      content: '按钮在哪里？',
      attachments: [{ type: 'image' }],
    });

    expect(decision.selected).toMatchObject({
      providerId: 'provider-b',
      modelId: 'vision-model',
      intent: 'multimodal',
    });
  });

  it('uses a deterministic provider/model tie-break', () => {
    const decision = routeModel([
      makeProvider({
        id: 'provider-b',
        name: 'Provider B',
        models: [makeModel({ id: 'same-model' })],
      }),
      makeProvider({
        id: 'provider-a',
        name: 'Provider A',
        models: [makeModel({ id: 'same-model' })],
      }),
    ], { content: '你好' });

    expect(decision.selected?.providerId).toBe('provider-a');
  });

  it('reports when no configured candidate exists', () => {
    const decision = routeModel([
      makeProvider({ enabled: false }),
      makeProvider({ id: 'provider-b', apiKey: '' }),
    ], { content: '你好' });

    expect(decision.selected).toBeNull();
    expect(decision.candidateCount).toBe(0);
    expect(decision.explanation).toContain('没有已启用');
  });

  it('allows a loopback OpenAI-compatible provider without an API key', () => {
    const decision = routeModel([
      makeProvider({
        type: 'custom',
        baseUrl: 'http://127.0.0.1:11434/v1',
        apiKey: '',
        models: [makeModel({ id: 'local-model' })],
      }),
    ], { content: '你好' });

    expect(decision.selected?.modelId).toBe('local-model');
  });

  it('rejects unauthenticated remote and native providers during routing', () => {
    const remote = routeModel([
      makeProvider({
        type: 'custom',
        baseUrl: 'https://models.example.com/v1',
        apiKey: '',
      }),
    ], { content: '你好' });
    const native = routeModel([
      makeProvider({
        type: 'openai',
        baseUrl: 'http://127.0.0.1:11434/v1',
        apiKey: '',
      }),
    ], { content: '你好' });

    expect(remote.selected).toBeNull();
    expect(native.selected).toBeNull();
  });

  it('avoids a cheap model that is cooling down after a provider failure', () => {
    const decision = routeModel([
      makeProvider({
        models: [makeModel({ id: 'cheap-unstable', inputCost: 1 })],
      }),
      makeProvider({
        id: 'provider-b',
        name: 'Provider B',
        models: [makeModel({ id: 'stable', inputCost: 3 })],
      }),
    ], {
      content: '你好',
      now: 10_000,
      observations: [{
        providerId: 'provider-a',
        modelId: 'cheap-unstable',
        failureCount: 1,
        consecutiveFailures: 1,
        cooldownUntil: 20_000,
      }],
    });

    expect(decision.selected?.modelId).toBe('stable');
    expect(decision.excludedCoolingDown).toBe(1);
    expect(decision.healthApplied).toBe(true);
    expect(decision.explanation).toContain('失败冷却期');
  });

  it('uses the earliest recovery when every candidate is cooling down', () => {
    const decision = routeModel([
      makeProvider({
        models: [makeModel({ id: 'slow-recovery', inputCost: 1 })],
      }),
      makeProvider({
        id: 'provider-b',
        name: 'Provider B',
        models: [makeModel({ id: 'fast-recovery', inputCost: 5 })],
      }),
    ], {
      content: '你好',
      now: 10_000,
      observations: [
        {
          providerId: 'provider-a',
          modelId: 'slow-recovery',
          consecutiveFailures: 1,
          cooldownUntil: 30_000,
        },
        {
          providerId: 'provider-b',
          modelId: 'fast-recovery',
          consecutiveFailures: 1,
          cooldownUntil: 15_000,
        },
      ],
    });

    expect(decision.selected?.modelId).toBe('fast-recovery');
    expect(decision.healthApplied).toBe(true);
    expect(decision.explanation).toContain('最早恢复');
  });

  it('prefers the lower observed latency when decision inputs are otherwise equal', () => {
    const decision = routeModel([
      makeProvider({
        models: [makeModel({ id: 'slow' })],
      }),
      makeProvider({
        id: 'provider-b',
        name: 'Provider B',
        models: [makeModel({ id: 'fast' })],
      }),
    ], {
      content: '你好',
      now: 10_000,
      observations: [
        {
          providerId: 'provider-a',
          modelId: 'slow',
          successCount: 2,
          latencyMs: 8_000,
        },
        {
          providerId: 'provider-b',
          modelId: 'fast',
          successCount: 2,
          latencyMs: 900,
        },
      ],
    });

    expect(decision.selected?.modelId).toBe('fast');
  });

  it('excludes a requested provider/model pair from routing', () => {
    const decision = routeModel([
      makeProvider({
        id: 'provider-cheap',
        name: 'Cheap Provider',
        models: [makeModel({ id: 'cheap', inputCost: 1 })],
      }),
      makeProvider({
        id: 'provider-solid',
        name: 'Solid Provider',
        models: [makeModel({ id: 'solid', inputCost: 9 })],
      }),
    ], {
      content: '你好',
      exclude: [{ providerId: 'provider-cheap', modelId: 'cheap' }],
    });

    expect(decision.selected?.providerId).toBe('provider-solid');
    expect(decision.excludedByRequest).toBe(1);
  });

  it('returns an honest null decision when every matched candidate is excluded', () => {
    const decision = routeModel([makeProvider()], {
      content: '你好',
      exclude: [{ providerId: 'provider-a', modelId: 'model-a' }],
    });

    expect(decision.selected).toBeNull();
    expect(decision.excludedByRequest).toBe(1);
    expect(decision.explanation).toContain('排除');
  });
});

describe('model router store', () => {
  beforeEach(() => {
    localStorage.clear();
    setActivePinia(createPinia());
  });

  it('persists auto mode across store recreation', () => {
    const router = useModelRouterStore();
    expect(router.isAutoMode).toBe(false);

    router.setAutoMode(true);
    expect(localStorage.getItem('nw:model-auto-routing')).toBe('true');

    setActivePinia(createPinia());
    expect(useModelRouterStore().isAutoMode).toBe(true);
  });

  it('stores the last explainable decision for the UI', () => {
    const models = useModelsStore();
    models.providers = [
      makeProvider({
        models: [makeModel({
          id: 'cheap',
          inputCost: 1,
          contextWindow: 32_000,
        })],
      }),
    ];
    const router = useModelRouterStore();

    const decision = router.routeMessage('你好', []);

    expect(decision.selected?.modelId).toBe('cheap');
    expect(router.lastDecision).toEqual(decision);
  });

  it('persists success latency and resets a failure cooldown', () => {
    const models = useModelsStore();
    models.providers = [makeProvider()];
    const router = useModelRouterStore();
    const now = Date.now();

    expect(router.recordOutcome(
      'provider-a',
      'model-a',
      false,
      500,
      'HTTP 429 rate limit',
      now,
    )).toBe(true);
    let observation = router.getFeedback()[0];
    expect(observation.cooldownUntil).toBeGreaterThan(now);

    expect(router.recordOutcome(
      'provider-a',
      'model-a',
      true,
      900,
      undefined,
      now + 1_000,
    )).toBe(true);
    observation = router.getFeedback()[0];
    expect(observation.cooldownUntil).toBeNull();
    expect(observation.consecutiveFailures).toBe(0);
    expect(observation.latencyMs).toBe(900);

    setActivePinia(createPinia());
    const restored = useModelRouterStore();
    expect(restored.getFeedback()[0]).toMatchObject({
      providerId: 'provider-a',
      modelId: 'model-a',
      successCount: 1,
      failureCount: 1,
      latencyMs: 900,
    });
  });

  it('does not cool down a model for tool, permission or cancellation failures', () => {
    const router = useModelRouterStore();
    expect(router.recordOutcome('p', 'm', false, 10, 'Permission denied by sandbox')).toBe(false);
    expect(router.recordOutcome('p', 'm', false, 10, 'user cancelled')).toBe(false);
    expect(router.getFeedback()).toEqual([]);
    expect(isModelRoutingFailure('HTTP 503 overloaded')).toBe(true);
    expect(routingCooldownMs(1)).toBe(15_000);
    expect(routingCooldownMs(10)).toBe(300_000);
  });

  it('records a persisted routing history with selection outcomes', () => {
    const models = useModelsStore();
    models.providers = [makeProvider()];
    const router = useModelRouterStore();

    router.routeMessage('你好', []);
    expect(router.routingHistory.length).toBe(1);
    expect(router.routingHistory[0]).toMatchObject({
      intent: 'simple',
      providerId: 'provider-a',
      modelId: 'model-a',
      candidateCount: 1,
    });

    setActivePinia(createPinia());
    expect(useModelRouterStore().routingHistory.length).toBe(1);

    const fresh = useModelRouterStore();
    fresh.clearRoutingHistory();
    expect(fresh.routingHistory).toEqual([]);
    expect(localStorage.getItem('nw:model-routing-history-v1')).toContain('"entries":[]');
  });

  it('caps routing history at the newest 50 entries', () => {
    const models = useModelsStore();
    models.providers = [makeProvider()];
    const router = useModelRouterStore();

    for (let i = 0; i < 60; i += 1) {
      router.routeMessage('你好', []);
    }
    expect(router.routingHistory.length).toBe(50);
  });

  it('folds a successful model probe into routing health', () => {
    const models = useModelsStore();
    models.providers = [makeProvider()];
    const router = useModelRouterStore();
    const now = Date.now();

    expect(router.recordOutcome('provider-a', 'model-a', false, 500, 'HTTP 429 rate limit', now)).toBe(true);
    expect(router.getFeedback()[0].cooldownUntil).toBeGreaterThan(now);

    expect(router.recordProbeOutcome('provider-a', 'model-a', { success: true, latency: 320 }, now + 1_000)).toBe(1);
    expect(router.getFeedback()[0].cooldownUntil).toBeNull();
    expect(router.getFeedback()[0].latencyMs).toBe(320);
  });

  it('cools a model for a failed probe even when the send classifier would not match', () => {
    const models = useModelsStore();
    models.providers = [makeProvider()];
    const router = useModelRouterStore();
    expect(isModelRoutingFailure('Invalid API key')).toBe(false);

    expect(router.recordProbeOutcome('provider-a', 'model-a', { success: false, error: 'Invalid API key' })).toBe(1);
    expect(router.getFeedback()[0].cooldownUntil).toBeGreaterThan(Date.now());
  });

  it('fans a provider-level probe failure out to every chat-eligible model', () => {
    const models = useModelsStore();
    models.providers = [
      makeProvider({
        models: [
          makeModel({ id: 'chat-1' }),
          makeModel({ id: 'chat-2' }),
          makeModel({ id: 'embed-only', capabilities: ['embedding'] }),
        ],
      }),
    ];
    const router = useModelRouterStore();

    const updated = router.recordProbeOutcome(
      'provider-a',
      null,
      { success: false, error: 'Connection refused, please check if service is running' },
    );
    expect(updated).toBe(2);
    expect(router.getFeedback().map((entry) => entry.modelId).sort()).toEqual(['chat-1', 'chat-2']);
    for (const entry of router.getFeedback()) {
      expect(entry.cooldownUntil).toBeGreaterThan(Date.now());
    }
  });

  it('ignores provider-level probe success and config-error probes', () => {
    const models = useModelsStore();
    models.providers = [makeProvider()];
    const router = useModelRouterStore();

    expect(router.recordProbeOutcome('provider-a', null, { success: true, latency: 100 })).toBe(0);
    expect(router.recordProbeOutcome('provider-a', null, { success: false, error: 'Provider is disabled' })).toBe(0);
    expect(router.getFeedback()).toEqual([]);
  });

  it('passes exclude options through routeMessage', () => {
    const models = useModelsStore();
    models.providers = [
      makeProvider({
        models: [
          makeModel({ id: 'cheap', inputCost: 1 }),
          makeModel({ id: 'solid', inputCost: 9 }),
        ],
      }),
    ];
    const router = useModelRouterStore();

    const decision = router.routeMessage('你好', [], {
      exclude: [{ providerId: 'provider-a', modelId: 'cheap' }],
    });

    expect(decision.selected?.modelId).toBe('solid');
    expect(decision.excludedByRequest).toBe(1);
  });
});

describe('routing cost estimation', () => {
  it('estimates text tokens with the shared CJK heuristic', () => {
    expect(estimateTextTokens('')).toBe(0);
    expect(estimateTextTokens('abcd')).toBe(1);
    expect(estimateTextTokens('你好世界')).toBe(4);
    expect(estimateTextTokens('你好abc')).toBe(3);
  });

  it('normalizes pricing keys with the main-process cost tracker rules', () => {
    expect(normalizePricingKey('gpt-4o-2024-11-20')).toBe('gpt-4o');
    expect(normalizePricingKey('ollama/qwen3.5:9b')).toBe('qwen3.5');
    expect(normalizePricingKey('Qwen3.8-latest')).toBe('qwen3.8');
  });

  it('resolves pricing through exact, normalized and prefix matching', () => {
    const pricing = [
      { model: 'gpt-4o', inputPer1kUsd: 0.005, outputPer1kUsd: 0.015 },
      { model: 'ollama-qwen3.5', inputPer1kUsd: 0, outputPer1kUsd: 0 },
    ];
    expect(resolvePricingForModel('gpt-4o', pricing).known).toBe(true);
    expect(resolvePricingForModel('gpt-4o-2024-11-20', pricing).known).toBe(true);
    expect(resolvePricingForModel('qwen3.5:9b', pricing).known).toBe(true);
    expect(resolvePricingForModel('mystery-model', pricing).known).toBe(false);
  });

  it('estimates tokens and dollar cost for a priced model', () => {
    const estimate = estimateRoutingCost({
      content: '你好世界',
      intent: 'simple',
      pricing: [{ model: 'gpt-4o-2024-11-20', inputPer1kUsd: 0.005, outputPer1kUsd: 0.015 }],
      modelId: 'gpt-4o-2024-11-20',
    });
    expect(estimate.inputTokens).toBe(4);
    expect(estimate.outputTokens).toBe(200);
    expect(estimate.pricingKnown).toBe(true);
    expect(estimate.costUsd).toBeCloseTo((4 / 1000) * 0.005 + (200 / 1000) * 0.015, 10);
  });

  it('counts image attachments and degrades without pricing', () => {
    const estimate = estimateRoutingCost({
      content: '看图',
      attachments: [{ type: 'image' }],
      intent: 'multimodal',
      pricing: [],
      modelId: 'some-model',
    });
    expect(estimate.inputTokens).toBe(estimateTextTokens('看图') + 1200);
    expect(estimate.costUsd).toBeNull();
    expect(formatRoutingCostEstimate(estimate)).toContain('未配置定价');
  });

  it('marks zero-priced local models as API-free', () => {
    const estimate = estimateRoutingCost({
      content: '本地总结',
      intent: 'simple',
      pricing: [{ model: 'ollama-qwen3.5:9b', inputPer1kUsd: 0, outputPer1kUsd: 0 }],
      modelId: 'ollama-qwen3.5:9b',
    });
    expect(estimate.costUsd).toBe(0);
    expect(formatRoutingCostEstimate(estimate)).toContain('无 API 费用');
  });

  it('formats a dollar estimate when pricing is known and non-zero', () => {
    const estimate = estimateRoutingCost({
      content: 'hello world',
      intent: 'code',
      pricing: [{ model: 'gpt-4o', inputPer1kUsd: 0.005, outputPer1kUsd: 0.015 }],
      modelId: 'gpt-4o',
    });
    expect(formatRoutingCostEstimate(estimate)).toContain('成本约 $');
  });
});

describe('routing decision cost estimate', () => {
  it('attaches an estimate and appends it to the explanation when pricing exists', () => {
    const decision = routeModel([makeProvider()], {
      content: '写一段代码',
      pricing: [{ model: 'model-a', inputPer1kUsd: 0.005, outputPer1kUsd: 0.015 }],
      now: 1000,
    });
    expect(decision.selected?.modelId).toBe('model-a');
    expect(decision.estimate).not.toBeNull();
    expect(decision.estimate?.pricingKnown).toBe(true);
    expect(decision.explanation).toContain('预计输入');
    expect(decision.explanation).toContain('成本约');
  });

  it('keeps the estimate null and the explanation clean without pricing', () => {
    const decision = routeModel([makeProvider()], { content: '写一段代码', now: 1000 });
    expect(decision.estimate).toBeNull();
    expect(decision.explanation).not.toContain('预计输入');
  });
});

describe('model router store pricing cache', () => {
  beforeEach(() => {
    localStorage.clear();
    setActivePinia(createPinia());
  });

  afterEach(() => {
    delete (window as any).electronAPI;
  });

  it('loads pricing from the main process and decorates routing decisions', async () => {
    (window as any).electronAPI = {
      insight: {
        getPricing: async () => ({
          success: true,
          data: [{ model: 'model-a', inputPer1kUsd: 0.005, outputPer1kUsd: 0.015 }],
        }),
      },
    };
    const models = useModelsStore();
    models.providers = [makeProvider()];
    const store = useModelRouterStore();
    await new Promise((resolve) => setTimeout(resolve, 0));

    const decision = store.routeMessage('写一段代码');
    expect(decision.estimate).not.toBeNull();
    expect(decision.explanation).toContain('预计输入');
  });

  it('drops malformed pricing entries and still routes normally', async () => {
    (window as any).electronAPI = {
      insight: {
        getPricing: async () => ({
          success: true,
          data: [
            { model: 'model-a', inputPer1kUsd: 'bad', outputPer1kUsd: 0.015 },
            null,
          ],
        }),
      },
    };
    const models = useModelsStore();
    models.providers = [makeProvider()];
    const store = useModelRouterStore();
    await new Promise((resolve) => setTimeout(resolve, 0));

    const decision = store.routeMessage('写一段代码');
    expect(decision.estimate).toBeNull();
    expect(decision.selected?.modelId).toBe('model-a');
  });
});

describe('探索/利用 v1 (inc-87)', () => {
  beforeEach(() => {
    localStorage.clear();
    delete (window as any).electronAPI;
    setActivePinia(createPinia());
  });

  function triProviders(): ProviderConfig[] {
    return [
      makeProvider({
        id: 'p-cheap',
        name: 'Cheap',
        models: [makeModel({ id: 'm-cheap', name: 'Cheap Model', inputCost: 1, contextWindow: 32_000 })],
      }),
      makeProvider({
        id: 'p-mid',
        name: 'Mid',
        models: [makeModel({ id: 'm-mid', name: 'Mid Model', inputCost: 2, contextWindow: 32_000 })],
      }),
      makeProvider({
        id: 'p-rich',
        name: 'Rich',
        models: [makeModel({ id: 'm-rich', name: 'Rich Model', inputCost: 3, contextWindow: 64_000 })],
      }),
    ];
  }

  it('未提供探索策略时永远利用 —— 现行为零回归', () => {
    const decision = routeModel(triProviders(), { content: '你好' });
    expect(decision.selected?.modelId).toBe('m-cheap');
    expect(decision.exploration).toEqual({
      attempted: false,
      reason: 'disabled',
      providerId: null,
      modelId: null,
    });
  });

  it('开启后确定性轮换尝试次优候选并如实标注解释', () => {
    const policy = { enabled: true, budgetUsed: 0, dailyBudget: 5 };
    const first = routeModel(triProviders(), { content: '你好', exploration: policy });
    expect(first.selected?.modelId).toBe('m-mid');
    expect(first.exploration).toMatchObject({ attempted: true, reason: null, modelId: 'm-mid' });
    expect(first.explanation).toContain('探索运行');

    const second = routeModel(triProviders(), { content: '你好', exploration: { ...policy, budgetUsed: 1 } });
    expect(second.selected?.modelId).toBe('m-rich');

    const wrapped = routeModel(triProviders(), { content: '你好', exploration: { ...policy, budgetUsed: 2 } });
    expect(wrapped.selected?.modelId).toBe('m-mid');
  });

  it('预算耗尽回落利用并给出原因', () => {
    const decision = routeModel(triProviders(), {
      content: '你好',
      exploration: { enabled: true, budgetUsed: 5, dailyBudget: 5 },
    });
    expect(decision.selected?.modelId).toBe('m-cheap');
    expect(decision.exploration?.reason).toBe('budget-exhausted');
  });

  it('故障转移重试与全员冷却兜底不探索', () => {
    const failover = routeModel(triProviders(), {
      content: '你好',
      exclude: [{ providerId: 'p-cheap', modelId: 'm-cheap' }],
      exploration: { enabled: true, budgetUsed: 0, dailyBudget: 5 },
    });
    expect(failover.exploration?.reason).toBe('failover');
    expect(failover.selected?.modelId).toBe('m-mid');

    const now = Date.now();
    const cooling = routeModel(triProviders(), {
      content: '你好',
      now,
      observations: triProviders().flatMap((p) =>
        p.models.map((m) => ({
          providerId: p.id,
          modelId: m.id,
          cooldownUntil: now + 60_000,
        })),
      ),
      exploration: { enabled: true, budgetUsed: 0, dailyBudget: 5 },
    });
    expect(cooling.exploration?.reason).toBe('health-fallback');
    expect(cooling.selected).not.toBeNull();
  });

  it('候选不足两个不探索；冷却中的模型永远不会成为探索对象', () => {
    const single = routeModel(triProviders().slice(0, 1), {
      content: '你好',
      exploration: { enabled: true, budgetUsed: 0, dailyBudget: 5 },
    });
    expect(single.exploration?.reason).toBe('no-alternative');

    const now = Date.now();
    const partial = routeModel(triProviders(), {
      content: '你好',
      now,
      observations: [{ providerId: 'p-cheap', modelId: 'm-cheap', cooldownUntil: now + 60_000 }],
      exploration: { enabled: true, budgetUsed: 0, dailyBudget: 5 },
    });
    expect(partial.excludedCoolingDown).toBe(1);
    // 探索只在健康候选池内轮换: m-cheap 冷却中被排除, 次优是 m-rich
    expect(partial.selected?.modelId).toBe('m-rich');
  });

  it('探索开关默认关且持久化; 自动模式下 routeMessage 消费预算并轮换', () => {
    const models = useModelsStore();
    models.providers = triProviders();
    const router = useModelRouterStore();
    expect(router.explorationEnabled).toBe(false);
    expect(router.explorationDailyBudget).toBe(5);

    router.toggleExploration();
    expect(router.explorationEnabled).toBe(true);
    expect(JSON.parse(localStorage.getItem('nw:model-routing-exploration-v1') ?? '{}')).toMatchObject({
      schemaVersion: 1,
      enabled: true,
      used: 0,
    });

    router.setAutoMode(true);
    const first = router.routeMessage('你好', []);
    expect(first.selected?.modelId).toBe('m-mid');
    expect(router.explorationUsedToday).toBe(1);

    const second = router.routeMessage('你好', []);
    expect(second.selected?.modelId).toBe('m-rich');
    expect(router.explorationUsedToday).toBe(2);
  });

  it('手动模式与故障转移不消耗探索预算', () => {
    const models = useModelsStore();
    models.providers = triProviders();
    const router = useModelRouterStore();
    router.toggleExploration();

    const manual = router.routeMessage('你好', []);
    expect(manual.exploration?.reason).toBe('disabled');
    expect(router.explorationUsedToday).toBe(0);

    router.setAutoMode(true);
    const failover = router.routeMessage('你好', [], {
      exclude: [{ providerId: 'p-cheap', modelId: 'm-cheap' }],
    });
    expect(failover.exploration?.reason).toBe('failover');
    expect(router.explorationUsedToday).toBe(0);
  });

  it('跨日探索计数归零', () => {
    const yesterday = new Date(Date.now() - 86_400_000);
    const key = `${yesterday.getFullYear()}-${String(yesterday.getMonth() + 1).padStart(2, '0')}-${String(yesterday.getDate()).padStart(2, '0')}`;
    localStorage.setItem(
      'nw:model-routing-exploration-v1',
      JSON.stringify({ schemaVersion: 1, enabled: true, date: key, used: 5 }),
    );
    const models = useModelsStore();
    models.providers = triProviders();
    const router = useModelRouterStore();
    router.setAutoMode(true);

    const decision = router.routeMessage('你好', []);
    expect(decision.selected?.modelId).toBe('m-mid');
    expect(router.explorationUsedToday).toBe(1);
  });
});

describe('证据加权 v1 (inc-89)', () => {
  beforeEach(() => {
    localStorage.clear();
    delete (window as any).electronAPI;
    setActivePinia(createPinia());
  });

  function triProviders(): ProviderConfig[] {
    return [
      makeProvider({
        id: 'p-cheap',
        name: 'Cheap',
        models: [makeModel({ id: 'm-cheap', name: 'Cheap Model', inputCost: 1, contextWindow: 32_000 })],
      }),
      makeProvider({
        id: 'p-mid',
        name: 'Mid',
        models: [makeModel({ id: 'm-mid', name: 'Mid Model', inputCost: 2, contextWindow: 32_000 })],
      }),
      makeProvider({
        id: 'p-rich',
        name: 'Rich',
        models: [makeModel({ id: 'm-rich', name: 'Rich Model', inputCost: 3, contextWindow: 64_000 })],
      }),
    ];
  }

  it('未提供证据策略时零回归 —— 选择与决策字段不变', () => {
    const decision = routeModel(triProviders(), { content: '你好' });
    expect(decision.selected?.modelId).toBe('m-cheap');
    expect(decision.evidence).toEqual({ applied: false, demotedProviderIds: [] });
  });

  it('样本充分且成功率低的 provider 被降位，解释如实标注', () => {
    const decision = routeModel(triProviders(), {
      content: '你好',
      evidence: { enabled: true, entries: [{ providerId: 'p-cheap', samples: 12, successRate: 0.2 }], minSamples: 10, successRateBelow: 0.5 },
    });
    expect(decision.selected?.modelId).toBe('m-mid');
    expect(decision.evidence).toEqual({ applied: true, demotedProviderIds: ['p-cheap'] });
    expect(decision.explanation).toContain('证据加权');
    expect(decision.explanation).toContain('Cheap');
  });

  it('样本不足、成功率达标或无证据条目的 provider 一律不降位（无证据 ≠ 差）', () => {
    const decision = routeModel(triProviders(), {
      content: '你好',
      evidence: {
        enabled: true,
        entries: [
          { providerId: 'p-cheap', samples: 9, successRate: 0.1 }, // 样本不足
          { providerId: 'p-mid', samples: 20, successRate: 0.5 }, // 等于阈值不降位（严格小于）
          { providerId: 'p-unknown', samples: 30, successRate: 0.0 }, // 不在候选池
        ],
        minSamples: 10,
        successRateBelow: 0.5,
      },
    });
    expect(decision.selected?.modelId).toBe('m-cheap');
    expect(decision.evidence).toEqual({ applied: false, demotedProviderIds: [] });
  });

  it('fail-open：全员被降位时选择结果与未加权一致（降位从不剔除候选）', () => {
    const decision = routeModel(triProviders(), {
      content: '你好',
      evidence: {
        enabled: true,
        entries: [
          { providerId: 'p-cheap', samples: 20, successRate: 0.1 },
          { providerId: 'p-mid', samples: 20, successRate: 0.1 },
          { providerId: 'p-rich', samples: 20, successRate: 0.1 },
        ],
        minSamples: 10,
        successRateBelow: 0.5,
      },
    });
    expect(decision.selected?.modelId).toBe('m-cheap');
    expect(decision.evidence).toEqual({ applied: true, demotedProviderIds: ['p-cheap', 'p-mid', 'p-rich'] });
  });

  it('畸形证据条目被忽略不崩溃（空 id 跳过、NaN 样本视为不足）', () => {
    const decision = routeModel(triProviders(), {
      content: '你好',
      evidence: {
        enabled: true,
        entries: [
          { providerId: '', samples: 99, successRate: 0 },
          { providerId: 'p-cheap', samples: Number.NaN, successRate: 0.1 },
        ],
        minSamples: 10,
        successRateBelow: 0.5,
      },
    });
    expect(decision.selected?.modelId).toBe('m-cheap');
    expect(decision.evidence?.applied).toBe(false);
  });

  it('与探索共存：探索候选取自证据调整后的池，两条标注同时如实出现', () => {
    const decision = routeModel(triProviders(), {
      content: '你好',
      exploration: { enabled: true, budgetUsed: 0, dailyBudget: 5 },
      evidence: { enabled: true, entries: [{ providerId: 'p-cheap', samples: 12, successRate: 0.2 }], minSamples: 10, successRateBelow: 0.5 },
    });
    // 调整后池：[mid, rich, cheap]；探索轮换 alternatives=[rich, cheap]，used=0 → rich
    expect(decision.selected?.modelId).toBe('m-rich');
    expect(decision.exploration).toMatchObject({ attempted: true, modelId: 'm-rich' });
    expect(decision.evidence).toEqual({ applied: true, demotedProviderIds: ['p-cheap'] });
    expect(decision.explanation).toContain('探索运行');
    expect(decision.explanation).toContain('证据加权');
  });

  it('开关默认关且持久化（schemaVersion 校验，只认严格 true）', () => {
    const models = useModelsStore();
    models.providers = triProviders();
    const router = useModelRouterStore();
    expect(router.evidenceWeightingEnabled).toBe(false);
    router.toggleEvidenceWeighting();
    expect(router.evidenceWeightingEnabled).toBe(true);
    expect(JSON.parse(localStorage.getItem('nw:model-routing-evidence-weighting-v1') ?? '{}')).toEqual({
      schemaVersion: 1,
      enabled: true,
    });
    router.toggleEvidenceWeighting();
    expect(router.evidenceWeightingEnabled).toBe(false);
    expect(JSON.parse(localStorage.getItem('nw:model-routing-evidence-weighting-v1') ?? '{}')).toEqual({
      schemaVersion: 1,
      enabled: false,
    });
    localStorage.setItem('nw:model-routing-evidence-weighting-v1', JSON.stringify({ schemaVersion: 99, enabled: true }));
    setActivePinia(createPinia());
    expect(useModelRouterStore().evidenceWeightingEnabled).toBe(false);
  });

  it('自动模式开启后消费账本证据缓存并降位（解释如实标注）', async () => {
    (window as any).electronAPI = {
      insight: {
        getPricing: async () => ({ success: true, data: [] }),
        agentRunsRoutingEvidence: async () => ({
          success: true,
          data: {
            days: 14,
            entries: [{ providerId: 'p-cheap', samples: 12, successes: 2, failures: 10, successRate: 0.1667 }],
            attributedRuns: 12,
            excludedRuns: 0,
            unattributedRuns: 0,
            minSamples: 5,
            limitations: [],
          },
        }),
      },
    };
    const models = useModelsStore();
    models.providers = triProviders();
    const router = useModelRouterStore();
    router.setAutoMode(true);
    router.toggleEvidenceWeighting();
    await router.refreshRoutingEvidence();
    const decision = router.routeMessage('你好', []);
    expect(decision.selected?.modelId).toBe('m-mid');
    expect(decision.evidence).toEqual({ applied: true, demotedProviderIds: ['p-cheap'] });
    expect(decision.explanation).toContain('证据加权');
  });

  it('证据 API 缺失时 fail-open：路由照常且不加权', () => {
    const models = useModelsStore();
    models.providers = triProviders();
    const router = useModelRouterStore();
    router.setAutoMode(true);
    router.toggleEvidenceWeighting();
    const decision = router.routeMessage('你好', []);
    expect(decision.selected?.modelId).toBe('m-cheap');
    expect(decision.evidence?.applied).toBe(false);
  });

  it('手动模式不注入证据策略（开关状态保留但不参与选型）', async () => {
    (window as any).electronAPI = {
      insight: {
        getPricing: async () => ({ success: true, data: [] }),
        agentRunsRoutingEvidence: async () => ({
          success: true,
          data: { entries: [{ providerId: 'p-cheap', samples: 12, successRate: 0.1 }] },
        }),
      },
    };
    const models = useModelsStore();
    models.providers = triProviders();
    const router = useModelRouterStore();
    router.setAutoMode(false);
    router.toggleEvidenceWeighting();
    await router.refreshRoutingEvidence();
    expect(router.evidenceWeightingEnabled).toBe(true);
    const decision = router.routeMessage('你好', []);
    expect(decision.selected?.modelId).toBe('m-cheap');
    expect(decision.evidence?.applied).toBe(false);
  });
});
