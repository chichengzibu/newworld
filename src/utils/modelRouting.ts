import type { ModelInfo, ProviderConfig } from '@/stores/models';
import i18n from '@/locales';
import { listSeparator } from '@/utils/localeFormat';
import {
  estimateRoutingCost,
  formatRoutingCostEstimate,
  type RoutingCostEstimate,
  type RoutingPricingEntry,
} from './routingEstimate';

export type MessageIntent = 'simple' | 'complex' | 'code' | 'multimodal';

export interface RoutingAttachment {
  type: 'image' | 'document';
  name?: string;
  mimeType?: string;
}

export interface RoutingModel {
  providerId: string;
  providerName: string;
  modelId: string;
  modelName: string;
  intent: MessageIntent;
  explanation: string;
  requiredCapabilities: string[];
  contextWindow: number | null;
  inputCost: number | null;
  outputCost: number | null;
  recentLatencyMs: number | null;
}

export interface RoutingDecision {
  intent: MessageIntent;
  selected: RoutingModel | null;
  explanation: string;
  requiredCapabilities: string[];
  candidateCount: number;
  matchedCount: number;
  /** 符合任务要求但被调用方显式排除的候选数（如跨 provider 故障转移已试过的端点） */
  excludedByRequest: number;
  excludedCoolingDown: number;
  healthApplied: boolean;
  /** 单条消息成本预估（v1 仅展示，不参与选型）；未提供定价表或未选中模型时为 null */
  estimate?: RoutingCostEstimate | null;
  /** 【inc-87】探索/利用 v1 结果；无候选的早退路径不带此字段。 */
  exploration?: RoutingExplorationOutcome;
  /** 【inc-89】证据加权结果；无候选的早退路径不带此字段。 */
  evidence?: RoutingEvidenceOutcome;
}

/** 路由排除项：调用方显式指定本次路由不再考虑某个 provider/model。 */
export interface RoutingExclusion {
  providerId: string;
  modelId: string;
}

/**
 * 【inc-87】探索/利用 v1 —— 探索策略。
 * 探索只在自动路由模式且用户显式开启（默认关）时发生；选择本身仍是
 * 确定性规则路由，探索只是「按确定性轮换偶尔尝试次优候选」，为路由
 * 积累真实证据。结果（成功/失败/延迟）经既有 recordOutcome 闭环回流，
 * 不新增任何证据通道，也不构成自适应智能路由。
 */
export interface RoutingExplorationPolicy {
  /** 用户已显式开启探索模式；false 时永远利用（exploit） */
  enabled: boolean;
  /** 今日已消耗的探索消息数 */
  budgetUsed: number;
  /** 每日探索预算上限（条消息） */
  dailyBudget: number;
}

/** 探索结果：attempted=false 时 reason 给出拦截原因（测试与未来 UI 下钻用，不进正文避免噪音）。 */
export interface RoutingExplorationOutcome {
  attempted: boolean;
  reason: 'disabled' | 'failover' | 'health-fallback' | 'no-alternative' | 'budget-exhausted' | null;
  providerId: string | null;
  modelId: string | null;
}

/**
 * 【inc-89】证据加权 v1 —— 账本证据输入（与 insight/RoutingEvidence 的
 * RoutingEvidenceEntryView 同构，按 provider 配置 id 一条）。成功率是窗口内
 * 相关性证据，不是未来表现承诺；加权只「降位」不「剔除」。
 */
export interface RoutingEvidenceInput {
  providerId: string;
  samples: number;
  successRate: number;
}

/** 【inc-89】证据加权策略：用户显式开启（默认关）时才参与选型。 */
export interface RoutingEvidencePolicy {
  enabled: boolean;
  entries: RoutingEvidenceInput[];
  /** 样本量达到该值才参与降位判断（样本不足 = 置信不足，不动） */
  minSamples: number;
  /** 成功率严格低于该值才降位（等于不降位） */
  successRateBelow: number;
}

/** 【inc-89】证据加权结果：applied=true 表示本次发生降位；demotedProviderIds 按降位顺序。 */
export interface RoutingEvidenceOutcome {
  applied: boolean;
  demotedProviderIds: string[];
}

/** 【inc-89】降位门槛默认值：样本 >= 10 且成功率 < 50%（与 RoutingEvidence 置信分档对齐：低置信样本不参与）。 */
export const EVIDENCE_DEMOTE_MIN_SAMPLES = 10;
export const EVIDENCE_DEMOTE_SUCCESS_RATE = 0.5;

export interface ModelRoutingRequest {
  content: string;
  attachments?: RoutingAttachment[];
  observations?: ModelRoutingObservation[];
  /** 显式排除的 provider/model 对；用于故障转移时避免重试同一失败端点。 */
  exclude?: RoutingExclusion[];
  /** 定价表（insight:getPricing）；提供时决策附带成本预估。 */
  pricing?: RoutingPricingEntry[];
  now?: number;
  /** 【inc-87】探索策略；调用方（modelRouter store）只在自动路由模式下注入。未提供时永远利用（现行为，零回归）。 */
  exploration?: RoutingExplorationPolicy;
  /** 【inc-89】证据加权策略；调用方只在自动路由模式且开关开启时注入。未提供时现行为（零回归）。 */
  evidence?: RoutingEvidencePolicy;
}

/**
 * Recent routing feedback. The shape intentionally contains only evidence
 * needed to avoid a failing endpoint and prefer a responsive healthy one.
 */
export interface ModelRoutingObservation {
  providerId: string;
  modelId: string;
  successCount?: number;
  failureCount?: number;
  consecutiveFailures?: number;
  latencyMs?: number | null;
  cooldownUntil?: number | null;
  lastSuccessAt?: number | null;
  lastFailureAt?: number | null;
}

interface RoutingCandidate {
  providerId: string;
  providerName: string;
  model: ModelInfo;
  supportsTools: boolean;
  supportsVision: boolean;
  observation: ModelRoutingObservation | null;
}

const CODE_PATTERNS = [
  /```/,
  /\b(?:function|class|interface|const|let|var|async|await|return|import|export)\b/i,
  /\b(?:python|java|javascript|typescript|node(?:\.js)?|react|vue|sql|rust|golang|c\+\+|c#|html|css)\b/i,
  /(?:代码|函数|接口|组件|脚本|调试|报错|堆栈|单元测试|重构|爬虫|正则|算法|数据库)/,
];

const COMPLEX_PATTERNS = [
  /(?:分析|推理|为什么|如何设计|方案|计划|架构|比较|权衡|分步骤|规划|长文档|深度思考)/,
  /(?:step[- ]by[- ]step|trade[- ]?off|architecture|root cause|multi[- ]step)/i,
];

const VISION_CAPABILITIES = new Set([
  'vision',
  'image',
  'images',
  'image-input',
  'multimodal',
  'multimodal-input',
  'vision-language',
]);

const TOOL_CAPABILITIES = new Set([
  'function',
  'functions',
  'function-calling',
  'tool',
  'tools',
  'tool-calling',
  'tool-use',
]);

const NON_CHAT_CAPABILITIES = new Set([
  'embedding',
  'embeddings',
  'rerank',
  'reranker',
  'moderation',
  'tts',
  'speech',
  'transcription',
]);

const OPENAI_COMPATIBLE_PROVIDER_TYPES = new Set<ProviderConfig['type']>([
  'ollama',
  'deepseek',
  'azure',
  'custom',
  'openrouter',
  'volc_ark',
]);

const LOOPBACK_HOSTNAMES = new Set([
  'localhost',
  '127.0.0.1',
  '[::1]',
  '::1',
]);

function normalizedCapabilities(model: ModelInfo): Set<string> {
  return new Set(
    (model.capabilities ?? [])
      .map((capability) => capability.trim().toLowerCase().replace(/[_\s]+/g, '-'))
      .filter(Boolean),
  );
}

function hasAnyCapability(capabilities: Set<string>, aliases: Set<string>): boolean {
  return [...capabilities].some((capability) => aliases.has(capability));
}

export function modelSupportsCapability(model: ModelInfo, capability: 'vision' | 'tools'): boolean {
  const capabilities = normalizedCapabilities(model);
  return capability === 'vision'
    ? hasAnyCapability(capabilities, VISION_CAPABILITIES)
    : hasAnyCapability(capabilities, TOOL_CAPABILITIES);
}

export function isChatEligible(model: ModelInfo): boolean {
  const capabilities = normalizedCapabilities(model);
  if (capabilities.size === 0) return true;
  if (hasAnyCapability(capabilities, VISION_CAPABILITIES) || hasAnyCapability(capabilities, TOOL_CAPABILITIES)) {
    return true;
  }
  return ![...capabilities].every((capability) => NON_CHAT_CAPABILITIES.has(capability));
}

function providerHasCredentials(provider: ProviderConfig): boolean {
  if (provider.apiKey?.trim()) return true;
  if (!OPENAI_COMPATIBLE_PROVIDER_TYPES.has(provider.type)) return false;
  try {
    const url = new URL(provider.baseUrl?.trim() || 'http://127.0.0.1:11434/v1');
    return (url.protocol === 'http:' || url.protocol === 'https:')
      && LOOPBACK_HOSTNAMES.has(url.hostname.toLowerCase());
  } catch {
    return false;
  }
}

export function classifyMessageIntent(
  content: string,
  attachments: RoutingAttachment[] = [],
): MessageIntent {
  if (attachments.some((attachment) => attachment.type === 'image')) {
    return 'multimodal';
  }
  if (attachments.some((attachment) => attachment.type === 'document')) {
    return 'complex';
  }

  const normalized = content.trim();
  if (CODE_PATTERNS.some((pattern) => pattern.test(normalized))) {
    return 'code';
  }
  if (
    normalized.length > 1200
    || COMPLEX_PATTERNS.some((pattern) => pattern.test(normalized))
    || normalized.split(/\r?\n/).filter((line) => line.trim()).length > 18
  ) {
    return 'complex';
  }
  return 'simple';
}

function finiteNumber(value: number | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

function compareAscending(a: number | null, b: number | null): number {
  return (a ?? Number.POSITIVE_INFINITY) - (b ?? Number.POSITIVE_INFINITY);
}

function compareDescending(a: number | null, b: number | null): number {
  return (b ?? 0) - (a ?? 0);
}

function compareId(a: RoutingCandidate, b: RoutingCandidate): number {
  const left = `${a.providerId}\u0000${a.model.id}`;
  const right = `${b.providerId}\u0000${b.model.id}`;
  return left < right ? -1 : left > right ? 1 : 0;
}

function compareOptionalLatency(a: RoutingCandidate, b: RoutingCandidate): number {
  const aLatency = finiteNumber(a.observation?.latencyMs ?? undefined);
  const bLatency = finiteNumber(b.observation?.latencyMs ?? undefined);
  if (aLatency === null || bLatency === null) return 0;
  return compareAscending(aLatency, bLatency);
}

function compareStability(a: RoutingCandidate, b: RoutingCandidate): number {
  const aFailures = finiteNumber(a.observation?.consecutiveFailures ?? undefined) ?? 0;
  const bFailures = finiteNumber(b.observation?.consecutiveFailures ?? undefined) ?? 0;
  const compared = aFailures - bFailures;
  if (compared !== 0) return compared;

  const aTotal = (finiteNumber(a.observation?.successCount ?? undefined) ?? 0)
    + (finiteNumber(a.observation?.failureCount ?? undefined) ?? 0);
  const bTotal = (finiteNumber(b.observation?.successCount ?? undefined) ?? 0)
    + (finiteNumber(b.observation?.failureCount ?? undefined) ?? 0);
  if (aTotal === 0 || bTotal === 0) return 0;

  const aRate = (finiteNumber(a.observation?.failureCount ?? undefined) ?? 0) / aTotal;
  const bRate = (finiteNumber(b.observation?.failureCount ?? undefined) ?? 0) / bTotal;
  return aRate - bRate;
}

function compareCandidates(
  a: RoutingCandidate,
  b: RoutingCandidate,
  intent: MessageIntent,
): number {
  const aContext = finiteNumber(a.model.contextWindow);
  const bContext = finiteNumber(b.model.contextWindow);
  const aCost = finiteNumber(a.model.inputCost) ?? finiteNumber(a.model.outputCost);
  const bCost = finiteNumber(b.model.inputCost) ?? finiteNumber(b.model.outputCost);

  let compared = 0;
  if (intent === 'simple') {
    compared = compareAscending(aCost, bCost)
      || compareStability(a, b)
      || compareOptionalLatency(a, b)
      || compareDescending(aContext, bContext)
      || Number(b.supportsTools) - Number(a.supportsTools);
  } else if (intent === 'code') {
    compared = Number(b.supportsTools) - Number(a.supportsTools)
      || compareStability(a, b)
      || compareOptionalLatency(a, b)
      || compareDescending(aContext, bContext)
      || compareAscending(aCost, bCost);
  } else {
    compared = compareDescending(aContext, bContext)
      || compareStability(a, b)
      || compareOptionalLatency(a, b)
      || Number(b.supportsTools) - Number(a.supportsTools)
      || compareAscending(aCost, bCost);
  }

  return compared || compareId(a, b);
}

function observationKey(providerId: string, modelId: string): string {
  return `${providerId}\u0000${modelId}`;
}

function buildObservations(
  observations: ModelRoutingObservation[],
): Map<string, ModelRoutingObservation> {
  const indexed = new Map<string, ModelRoutingObservation>();
  for (const observation of observations) {
    if (!observation.providerId || !observation.modelId) continue;
    indexed.set(
      observationKey(observation.providerId, observation.modelId),
      observation,
    );
  }
  return indexed;
}

function buildCandidates(
  providers: ProviderConfig[],
  observations: Map<string, ModelRoutingObservation>,
): RoutingCandidate[] {
  return providers
    .filter((provider) => provider.enabled && providerHasCredentials(provider))
    .flatMap((provider) =>
      provider.models
        .filter((model) => !model.disabled && model.connected !== false && isChatEligible(model))
        .map((model) => ({
          providerId: provider.id,
          providerName: provider.name,
          model,
          supportsTools: modelSupportsCapability(model, 'tools'),
          supportsVision: modelSupportsCapability(model, 'vision'),
          observation: observations.get(observationKey(provider.id, model.id)) ?? null,
        })),
    );
}

function explanationFor(
  candidate: RoutingCandidate,
  intent: MessageIntent,
  excludedCoolingDown: number,
  healthFallback: boolean,
): string {
  const label = `${candidate.providerName} / ${candidate.model.name}`;
  let explanation: string;
  if (intent === 'multimodal') {
    explanation = i18n.global.t('modelRouting.explainVision', { label });
  } else if (intent === 'code') {
    explanation = i18n.global.t('modelRouting.explainCode', { label });
  } else if (intent === 'complex') {
    explanation = i18n.global.t('modelRouting.explainComplex', { label });
  } else {
    explanation = i18n.global.t('modelRouting.explainSimple', { label });
  }
  if (excludedCoolingDown > 0) {
    explanation += ' ' + i18n.global.t('modelRouting.explainAvoided', { n: excludedCoolingDown });
  } else if (healthFallback) {
    explanation += ' ' + i18n.global.t('modelRouting.explainHealthFallback');
  } else if (finiteNumber(candidate.observation?.latencyMs ?? undefined) !== null) {
    explanation += ' ' + i18n.global.t('modelRouting.explainFeedback');
  }
  return explanation;
}

/**
 * 【inc-87】探索候选解析 —— 纯函数、确定性。
 * 守卫顺序：用户未开启 → 故障转移重试（目标是恢复，不是试验）→ 全部候选
 * 冷却（只选最早恢复者，没有探索空间）→ 候选不足两个 → 预算耗尽。
 * 探索候选取自与利用相同的排序候选池尾部（冷却中的模型永远不会被选去
 * 探索），按 budgetUsed 轮换，保证多次探索不会反复砸中同一个次优。
 */
function resolveExploration(
  sorted: RoutingCandidate[],
  policy: RoutingExplorationPolicy | undefined,
  isFailover: boolean,
  healthFallback: boolean,
): { attempted: boolean; reason: RoutingExplorationOutcome['reason']; candidate: RoutingCandidate | null } {
  if (!policy?.enabled) return { attempted: false, reason: 'disabled', candidate: null };
  if (isFailover) return { attempted: false, reason: 'failover', candidate: null };
  if (healthFallback) return { attempted: false, reason: 'health-fallback', candidate: null };
  if (sorted.length < 2) return { attempted: false, reason: 'no-alternative', candidate: null };
  const used = Number.isFinite(policy.budgetUsed) && policy.budgetUsed > 0 ? Math.trunc(policy.budgetUsed) : 0;
  const budget = Number.isFinite(policy.dailyBudget) && policy.dailyBudget > 0 ? Math.trunc(policy.dailyBudget) : 0;
  if (used >= budget) return { attempted: false, reason: 'budget-exhausted', candidate: null };
  const alternatives = sorted.slice(1);
  return { attempted: true, reason: null, candidate: alternatives[used % alternatives.length] };
}

/**
 * 【inc-89】证据加权 —— 纯函数、确定性。
 * 只把「证据充分（samples >= minSamples）且成功率低（successRate < successRateBelow）」
 * 的 provider 降位到排序池尾部，保持相对顺序；没有证据条目的 provider 原样
 * 保留（无证据 ≠ 差，旧账本与新 provider 不受罚）；降位从不剔除候选——
 * 全员成功率都低时选择结果与未加权完全一致（fail-open）。
 */
function applyEvidenceAdjustment(
  sorted: RoutingCandidate[],
  policy: RoutingEvidencePolicy | undefined,
): { sorted: RoutingCandidate[]; demoted: RoutingCandidate[] } {
  if (!policy?.enabled || !Array.isArray(policy.entries) || policy.entries.length === 0) {
    return { sorted, demoted: [] };
  }
  const minSamples = Number.isFinite(policy.minSamples) && policy.minSamples > 0
    ? policy.minSamples
    : EVIDENCE_DEMOTE_MIN_SAMPLES;
  const rateBelow = Number.isFinite(policy.successRateBelow) && policy.successRateBelow > 0
    ? policy.successRateBelow
    : EVIDENCE_DEMOTE_SUCCESS_RATE;
  const demoteIds = new Set<string>();
  for (const entry of policy.entries) {
    if (!entry || typeof entry.providerId !== 'string' || !entry.providerId) continue;
    const samples = Number.isFinite(entry.samples) ? entry.samples : 0;
    const rate = Number.isFinite(entry.successRate) ? entry.successRate : 1;
    if (samples >= minSamples && rate < rateBelow) demoteIds.add(entry.providerId);
  }
  if (demoteIds.size === 0) return { sorted, demoted: [] };
  const kept: RoutingCandidate[] = [];
  const demoted: RoutingCandidate[] = [];
  for (const candidate of sorted) {
    if (demoteIds.has(candidate.providerId)) demoted.push(candidate);
    else kept.push(candidate);
  }
  if (demoted.length === 0) return { sorted, demoted: [] };
  return { sorted: [...kept, ...demoted], demoted };
}

export function routeModel(
  providers: ProviderConfig[],
  request: ModelRoutingRequest,
): RoutingDecision {
  const attachments = request.attachments ?? [];
  const now = request.now ?? Date.now();
  const intent = classifyMessageIntent(request.content, attachments);
  const requiredCapabilities = intent === 'multimodal' ? ['vision'] : [];
  const candidates = buildCandidates(
    providers,
    buildObservations(request.observations ?? []),
  );
  const capabilityMatched = intent === 'multimodal'
    ? candidates.filter((candidate) => candidate.supportsVision)
    : candidates;
  const exclusions = new Set(
    (request.exclude ?? []).map((item) => observationKey(item.providerId, item.modelId)),
  );
  const matched = exclusions.size === 0
    ? capabilityMatched
    : capabilityMatched.filter(
        (candidate) => !exclusions.has(observationKey(candidate.providerId, candidate.model.id)),
      );
  const excludedByRequest = capabilityMatched.length - matched.length;

  if (matched.length === 0) {
    let explanation: string;
    if (capabilityMatched.length > 0) {
      explanation = i18n.global.t('modelRouting.explainAllExcluded', { count: capabilityMatched.length });
    } else if (candidates.length === 0) {
      explanation = i18n.global.t('modelRouting.explainNoModels');
    } else {
      explanation = i18n.global.t('modelRouting.explainNoVision');
    }
    return {
      intent,
      selected: null,
      explanation,
      requiredCapabilities,
      candidateCount: candidates.length,
      matchedCount: 0,
      excludedByRequest,
      excludedCoolingDown: 0,
      healthApplied: false,
      estimate: null,
    };
  }

  const healthy = matched.filter((candidate) => {
    const cooldownUntil = finiteNumber(candidate.observation?.cooldownUntil ?? undefined);
    return cooldownUntil === null || cooldownUntil <= now;
  });
  const healthFallback = healthy.length === 0;
  const pool = healthFallback ? matched : healthy;
  const excludedCoolingDown = healthFallback ? 0 : matched.length - healthy.length;
  const ruleSorted = [...pool].sort((a, b) => {
    if (healthFallback) {
      const aCooldown = finiteNumber(a.observation?.cooldownUntil ?? undefined) ?? 0;
      const bCooldown = finiteNumber(b.observation?.cooldownUntil ?? undefined) ?? 0;
      const byRecovery = aCooldown - bCooldown;
      if (byRecovery !== 0) return byRecovery;
    }
    return compareCandidates(a, b, intent);
  });
  // 【inc-89】证据加权：账本成功率低的 provider 降位到池尾；fail-open，绝不缩小候选池。
  const evidenceAdjustment = applyEvidenceAdjustment(ruleSorted, request.evidence);
  const sorted = evidenceAdjustment.sorted;
  // 【inc-87】探索/利用：故障转移重试（exclude 非空）与全员冷却兜底不探索。
  const exploration = resolveExploration(
    sorted,
    request.exploration,
    (request.exclude ?? []).length > 0,
    healthFallback,
  );
  const selected = exploration.attempted && exploration.candidate
    ? exploration.candidate
    : sorted[0];
  const estimate = request.pricing && request.pricing.length > 0
    ? estimateRoutingCost({
        content: request.content,
        attachments,
        intent,
        pricing: request.pricing,
        modelId: selected.model.id,
      })
    : null;
  let explanation = explanationFor(
    selected,
    intent,
    excludedCoolingDown,
    healthFallback,
  );
  if (exploration.attempted && request.exploration) {
    explanation += ' ' + i18n.global.t('modelRouting.explainExploration', { used: request.exploration.budgetUsed + 1, budget: request.exploration.dailyBudget });
  }
  if (evidenceAdjustment.demoted.length > 0) {
    const demotedNames = [...new Set(evidenceAdjustment.demoted.map((candidate) => candidate.providerName))];
    explanation += ' ' + i18n.global.t('modelRouting.explainEvidence', { names: demotedNames.join(listSeparator()) });
  }
  if (estimate) {
    explanation += ` ${formatRoutingCostEstimate(estimate)}`;
  }
  return {
    intent,
    selected: {
      providerId: selected.providerId,
      providerName: selected.providerName,
      modelId: selected.model.id,
      modelName: selected.model.name,
      intent,
      explanation,
      requiredCapabilities,
      contextWindow: finiteNumber(selected.model.contextWindow),
      inputCost: finiteNumber(selected.model.inputCost),
      outputCost: finiteNumber(selected.model.outputCost),
      recentLatencyMs: finiteNumber(selected.observation?.latencyMs ?? undefined),
    },
    explanation,
    requiredCapabilities,
    candidateCount: candidates.length,
    matchedCount: matched.length,
    excludedByRequest,
    excludedCoolingDown,
    healthApplied: excludedCoolingDown > 0 || healthFallback,
    exploration: {
      attempted: exploration.attempted,
      reason: exploration.reason,
      providerId: exploration.candidate?.providerId ?? null,
      modelId: exploration.candidate ? exploration.candidate.model.id : null,
    },
    evidence: {
      applied: evidenceAdjustment.demoted.length > 0,
      demotedProviderIds: [...new Set(evidenceAdjustment.demoted.map((candidate) => candidate.providerId))],
    },
    estimate,
  };
}
