/**
 * New World - 智能模型路由状态管理
 */

import { defineStore } from 'pinia';
import { computed, ref } from 'vue';
import { useModelsStore } from '@/stores/models';
import {
  classifyMessageIntent,
  isChatEligible,
  routeModel,
  EVIDENCE_DEMOTE_MIN_SAMPLES,
  EVIDENCE_DEMOTE_SUCCESS_RATE,
  type MessageIntent,
  type RoutingAttachment,
  type RoutingDecision,
  type RoutingEvidenceInput,
  type RoutingExclusion,
  type ModelRoutingObservation,
} from '@/utils/modelRouting';
import type { RoutingPricingEntry } from '@/utils/routingEstimate';

export interface ModelRule {
  id: string;
  name: string;
  description: string;
  condition: MessageIntent;
}

const DEFAULT_RULES: ModelRule[] = [
  {
    id: 'simple',
    name: '简单问答',
    description: '简单问候、日常对话',
    condition: 'simple'
  },
  {
    id: 'complex',
    name: '复杂推理',
    description: '深度思考、复杂问题',
    condition: 'complex'
  },
  {
    id: 'code',
    name: '代码生成',
    description: '写代码、代码审查',
    condition: 'code'
  },
  {
    id: 'multimodal',
    name: '多模态理解',
    description: '图片理解、文档解析',
    condition: 'multimodal'
  }
];

const AUTO_MODE_STORAGE_KEY = 'nw:model-auto-routing';
const FEEDBACK_STORAGE_KEY = 'nw:model-routing-feedback-v1';
const FEEDBACK_SCHEMA_VERSION = 1;
const MAX_FEEDBACK_ENTRIES = 100;
const STALE_FEEDBACK_MS = 30 * 24 * 60 * 60 * 1000;
const BASE_COOLDOWN_MS = 15_000;
const MAX_COOLDOWN_MS = 5 * 60 * 1000;
const HISTORY_STORAGE_KEY = 'nw:model-routing-history-v1';
const HISTORY_SCHEMA_VERSION = 1;
const MAX_HISTORY_ENTRIES = 50;

/* ===== 【inc-87】探索/利用 v1：探索模式状态（默认关、日预算、跨日清零） ===== */
const EXPLORATION_STORAGE_KEY = 'nw:model-routing-exploration-v1';
const EXPLORATION_SCHEMA_VERSION = 1;
/** 每日探索预算上限（条消息）：探索是「偶尔试次优候选」，不是抽样滥用，取小固定值。 */
const EXPLORATION_DAILY_BUDGET = 5;

interface StoredExplorationState {
  enabled: boolean;
  /** 本地日期（YYYY-MM-DD）；跨日时 used 归零 */
  date: string;
  used: number;
}

interface StoredExplorationEnvelope {
  schemaVersion: number;
  enabled: boolean;
  date: string;
  used: number;
}

function localDateKey(now: number): string {
  const d = new Date(now);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function loadExploration(now = Date.now()): StoredExplorationState {
  const today = localDateKey(now);
  try {
    if (typeof localStorage === 'undefined') return { enabled: false, date: today, used: 0 };
    const raw = localStorage.getItem(EXPLORATION_STORAGE_KEY);
    if (!raw) return { enabled: false, date: today, used: 0 };
    const parsed = JSON.parse(raw) as Partial<StoredExplorationEnvelope>;
    if (parsed.schemaVersion !== EXPLORATION_SCHEMA_VERSION) return { enabled: false, date: today, used: 0 };
    const enabled = parsed.enabled === true;
    const used = parsed.date === today
      && typeof parsed.used === 'number'
      && Number.isFinite(parsed.used)
      && parsed.used > 0
      ? Math.min(Math.trunc(parsed.used), EXPLORATION_DAILY_BUDGET)
      : 0;
    return { enabled, date: today, used };
  } catch {
    return { enabled: false, date: today, used: 0 };
  }
}

function persistExploration(state: StoredExplorationState): void {
  try {
    if (typeof localStorage === 'undefined') return;
    const envelope: StoredExplorationEnvelope = { schemaVersion: EXPLORATION_SCHEMA_VERSION, ...state };
    localStorage.setItem(EXPLORATION_STORAGE_KEY, JSON.stringify(envelope));
  } catch {
    // localStorage can be unavailable in embedded or restricted environments.
  }
}

/* ===== 【inc-89】证据加权 v1：开关持久化 + 账本证据缓存（默认关、fail-open） ===== */
const EVIDENCE_WEIGHTING_STORAGE_KEY = 'nw:model-routing-evidence-weighting-v1';
const EVIDENCE_WEIGHTING_SCHEMA_VERSION = 1;
/** 证据缓存 TTL：账本聚合不是高频数据，30 分钟足够，避免每条消息一次 IPC。 */
const EVIDENCE_CACHE_TTL_MS = 30 * 60 * 1000;
/** 账本证据查询窗口（天）：与观测看板「路由证据」段同口径。 */
const EVIDENCE_WINDOW_DAYS = 14;

interface StoredEvidenceWeightingEnvelope {
  schemaVersion: number;
  enabled: boolean;
}

function loadEvidenceWeighting(): boolean {
  try {
    if (typeof localStorage === 'undefined') return false;
    const raw = localStorage.getItem(EVIDENCE_WEIGHTING_STORAGE_KEY);
    if (!raw) return false;
    const parsed = JSON.parse(raw) as Partial<StoredEvidenceWeightingEnvelope>;
    return parsed.schemaVersion === EVIDENCE_WEIGHTING_SCHEMA_VERSION && parsed.enabled === true;
  } catch {
    return false;
  }
}

function persistEvidenceWeighting(enabled: boolean): void {
  try {
    if (typeof localStorage === 'undefined') return;
    const envelope: StoredEvidenceWeightingEnvelope = { schemaVersion: EVIDENCE_WEIGHTING_SCHEMA_VERSION, enabled };
    localStorage.setItem(EVIDENCE_WEIGHTING_STORAGE_KEY, JSON.stringify(envelope));
  } catch {
    // localStorage can be unavailable in embedded or restricted environments.
  }
}

interface StoredRoutingFeedback extends ModelRoutingObservation {
  updatedAt: number;
}

interface StoredFeedbackEnvelope {
  schemaVersion: number;
  entries: StoredRoutingFeedback[];
}

export interface RoutingHistoryEntry {
  at: number;
  intent: MessageIntent;
  providerId: string | null;
  modelId: string | null;
  candidateCount: number;
  explanation: string;
}

function loadAutoMode(): boolean {
  try {
    return typeof localStorage !== 'undefined'
      && localStorage.getItem(AUTO_MODE_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

function persistAutoMode(enabled: boolean): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(AUTO_MODE_STORAGE_KEY, String(enabled));
    }
  } catch {
    // localStorage can be unavailable in embedded or restricted environments.
  }
}

function feedbackKey(providerId: string, modelId: string): string {
  return `${providerId}\u0000${modelId}`;
}

function finiteNonNegative(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? value
    : null;
}

function loadFeedback(now = Date.now()): StoredRoutingFeedback[] {
  try {
    if (typeof localStorage === 'undefined') return [];
    const raw = localStorage.getItem(FEEDBACK_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as Partial<StoredFeedbackEnvelope>;
    if (
      parsed.schemaVersion !== FEEDBACK_SCHEMA_VERSION
      || !Array.isArray(parsed.entries)
    ) {
      return [];
    }
    return parsed.entries
      .filter((entry): entry is StoredRoutingFeedback =>
        !!entry
        && typeof entry.providerId === 'string'
        && typeof entry.modelId === 'string'
        && typeof entry.updatedAt === 'number'
        && now - entry.updatedAt <= STALE_FEEDBACK_MS,
      )
      .slice(-MAX_FEEDBACK_ENTRIES);
  } catch {
    return [];
  }
}

function persistFeedback(entries: StoredRoutingFeedback[]): void {
  try {
    if (typeof localStorage === 'undefined') return;
    const envelope: StoredFeedbackEnvelope = {
      schemaVersion: FEEDBACK_SCHEMA_VERSION,
      entries: entries.slice(-MAX_FEEDBACK_ENTRIES),
    };
    localStorage.setItem(FEEDBACK_STORAGE_KEY, JSON.stringify(envelope));
  } catch {
    // Routing feedback is advisory; unavailable storage must not block chat.
  }
}

function loadHistory(): RoutingHistoryEntry[] {
  try {
    if (typeof localStorage === 'undefined') return [];
    const raw = localStorage.getItem(HISTORY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as Partial<{
      schemaVersion: number;
      entries: RoutingHistoryEntry[];
    }>;
    if (
      parsed.schemaVersion !== HISTORY_SCHEMA_VERSION
      || !Array.isArray(parsed.entries)
    ) {
      return [];
    }
    return parsed.entries
      .filter((entry): entry is RoutingHistoryEntry =>
        !!entry
        && typeof entry === 'object'
        && typeof entry.at === 'number'
        && typeof entry.intent === 'string',
      )
      .slice(-MAX_HISTORY_ENTRIES);
  } catch {
    return [];
  }
}

function persistHistory(entries: RoutingHistoryEntry[]): void {
  try {
    if (typeof localStorage === 'undefined') return;
    const envelope = {
      schemaVersion: HISTORY_SCHEMA_VERSION,
      entries: entries.slice(-MAX_HISTORY_ENTRIES),
    };
    localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(envelope));
  } catch {
    // Routing history is advisory; unavailable storage must not block chat.
  }
}

/**
 * Only provider/path failures may cool a model down. Tool permission errors,
 * sandbox denials and user cancellations say nothing about endpoint health.
 */
export function isModelRoutingFailure(error: unknown): boolean {
  const message = typeof error === 'string'
    ? error
    : error instanceof Error
      ? error.message
      : '';
  if (!message.trim()) return false;
  if (/\b(?:aborted|cancelled|canceled|permission denied|permission_denied|sandbox|path escape|tool execution failed)\b/i.test(message)) {
    return false;
  }
  return /(?:HTTP\s*(?:401|403|408|409|425|429|5\d\d)|ECONN|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|timeout|timed out|network|fetch failed|authentication|unauthorized|rate limit|quota|no LLM provider|provider .*not (?:enabled|configured)|model .*not (?:found|available)|overloaded|capacity)/i.test(message);
}

export function routingCooldownMs(consecutiveFailures: number): number {
  const failures = Math.max(1, Math.trunc(consecutiveFailures));
  return Math.min(MAX_COOLDOWN_MS, BASE_COOLDOWN_MS * 2 ** Math.min(failures - 1, 5));
}

export const useModelRouterStore = defineStore('modelRouter', () => {
  const isAutoMode = ref(loadAutoMode());
  const explorationState = ref(loadExploration());
  const rules = ref<ModelRule[]>(DEFAULT_RULES);
  const lastDecision = ref<RoutingDecision | null>(null);
  const feedback = ref<StoredRoutingFeedback[]>(loadFeedback());
  const routingHistory = ref<RoutingHistoryEntry[]>(loadHistory());

  /* ===== 【inc-87】探索模式对外状态（ChatInput 开关与 tooltip 消费） ===== */
  const explorationEnabled = computed(() => explorationState.value.enabled);
  const explorationUsedToday = computed(() => explorationState.value.used);

  /* ===== 【inc-89】证据加权对外状态与账本证据缓存（ChatInput 开关与 tooltip 消费） ===== */
  const evidenceWeightingEnabled = ref(loadEvidenceWeighting());
  const evidenceEntries = ref<RoutingEvidenceInput[] | null>(null);
  const evidenceLoadedAt = ref(0);
  let evidenceFetching: Promise<void> | null = null;

  const modelsStore = useModelsStore();

  const pricing = ref<RoutingPricingEntry[]>([]);

  /** 从主进程拉取定价表（insight:getPricing）；失败或条目异常时静默降级，定价只影响成本预估展示。 */
  async function refreshPricing(): Promise<void> {
    if (typeof window === 'undefined' || !window.electronAPI) return;
    try {
      const response = await window.electronAPI.insight.getPricing();
      if (!response?.success || !Array.isArray(response.data)) return;
      const valid: RoutingPricingEntry[] = [];
      for (const entry of response.data) {
        if (!entry || typeof entry !== 'object') continue;
        const model = entry.model;
        const inputPer1kUsd = entry.inputPer1kUsd;
        const outputPer1kUsd = entry.outputPer1kUsd;
        if (
          typeof model === 'string'
          && model.trim() !== ''
          && typeof inputPer1kUsd === 'number'
          && typeof outputPer1kUsd === 'number'
          && Number.isFinite(inputPer1kUsd)
          && Number.isFinite(outputPer1kUsd)
          && inputPer1kUsd >= 0
          && outputPer1kUsd >= 0
        ) {
          valid.push({ model, inputPer1kUsd, outputPer1kUsd });
        }
      }
      pricing.value = valid;
    } catch {
      // 定价拉取失败非致命：成本预估不展示即可。
    }
  }

  void refreshPricing();

  function toggleAutoMode(): void {
    setAutoMode(!isAutoMode.value);
  }

  /** 【inc-87】切换探索模式（默认关）。只在自动路由开启时有意义；开关状态持久化。 */
  function toggleExploration(): void {
    explorationState.value = { ...explorationState.value, enabled: !explorationState.value.enabled };
    persistExploration(explorationState.value);
  }

  /** 【inc-89】切换证据加权（默认关）；开关状态持久化，开启时主动拉取一次账本证据。 */
  function toggleEvidenceWeighting(): void {
    evidenceWeightingEnabled.value = !evidenceWeightingEnabled.value;
    persistEvidenceWeighting(evidenceWeightingEnabled.value);
    if (evidenceWeightingEnabled.value) void refreshRoutingEvidence(true);
  }

  /**
   * 【inc-89】拉取账本路由证据（insight:agent-runs:routing-evidence，近 14 天）。
   * fail-open：拉取失败或 API 缺失时保留旧缓存/空缓存，路由照常在没有证据的情况下进行；
   * force 为 true 时忽略缓存 TTL，否则 TTL 内复用缓存，避免每条消息一次 IPC。
   */
  async function refreshRoutingEvidence(force = false): Promise<void> {
    if (evidenceFetching) return evidenceFetching;
    if (!force && evidenceEntries.value !== null && Date.now() - evidenceLoadedAt.value < EVIDENCE_CACHE_TTL_MS) {
      return;
    }
    if (typeof window === 'undefined' || !window.electronAPI?.insight?.agentRunsRoutingEvidence) return;
    evidenceFetching = (async () => {
      try {
        const response = await window.electronAPI.insight.agentRunsRoutingEvidence({ days: EVIDENCE_WINDOW_DAYS });
        if (!response?.success || !Array.isArray(response.data?.entries)) return;
        const entries: RoutingEvidenceInput[] = [];
        for (const entry of response.data.entries) {
          if (!entry || typeof entry.providerId !== 'string' || !entry.providerId) continue;
          entries.push({
            providerId: entry.providerId,
            samples: Number(entry.samples),
            successRate: Number(entry.successRate),
          });
        }
        evidenceEntries.value = entries;
        evidenceLoadedAt.value = Date.now();
      } catch {
        // 证据拉取失败非致命：fail-open，路由照常在无证据加权下进行。
      } finally {
        evidenceFetching = null;
      }
    })();
    return evidenceFetching;
  }

  function setAutoMode(enabled: boolean): void {
    isAutoMode.value = enabled;
    persistAutoMode(enabled);
  }

  function updateRule(ruleId: string, updates: Partial<ModelRule>): void {
    const index = rules.value.findIndex(r => r.id === ruleId);
    if (index !== -1) {
      rules.value[index] = { ...rules.value[index], ...updates };
    }
  }

  function normalizeAttachments(
    attachments: RoutingAttachment[] | boolean,
  ): RoutingAttachment[] {
    return typeof attachments === 'boolean'
      ? attachments ? [{ type: 'document' }] : []
      : attachments;
  }

  function analyzeMessageComplexity(
    content: string,
    attachments: RoutingAttachment[] | boolean = [],
  ): MessageIntent {
    return classifyMessageIntent(content, normalizeAttachments(attachments));
  }

  function routeMessage(
    content: string,
    attachments: RoutingAttachment[] | boolean = [],
    options: { exclude?: RoutingExclusion[] } = {},
  ): RoutingDecision {
    const now = Date.now();
    void refreshPricing();
    feedback.value = feedback.value.filter(
      (entry) => now - entry.updatedAt <= STALE_FEEDBACK_MS,
    );
    // 【inc-87】跨日滚动 + 探索策略：只有自动路由模式才注入策略；
    // 探索预算按「路由到次优候选的消息数」计，决策尝试后立即 +1 并持久化。
    explorationState.value = loadExploration(now);
    // 【inc-89】证据加权：只在自动路由且开关开启时注入策略；缓存缺失/过期时
    // 触发后台刷新，本轮路由照常在无证据下进行（fail-open，不阻塞异步）。
    if (isAutoMode.value && evidenceWeightingEnabled.value
      && (evidenceEntries.value === null || now - evidenceLoadedAt.value >= EVIDENCE_CACHE_TTL_MS)) {
      void refreshRoutingEvidence();
    }
    const decision = routeModel(modelsStore.enabledProviders, {
      content,
      attachments: normalizeAttachments(attachments),
      observations: feedback.value,
      exclude: options.exclude,
      pricing: pricing.value,
      now,
      exploration: isAutoMode.value
        ? {
            enabled: explorationState.value.enabled,
            budgetUsed: explorationState.value.used,
            dailyBudget: EXPLORATION_DAILY_BUDGET,
          }
        : undefined,
      evidence: isAutoMode.value && evidenceWeightingEnabled.value
        ? {
            enabled: true,
            entries: evidenceEntries.value ?? [],
            minSamples: EVIDENCE_DEMOTE_MIN_SAMPLES,
            successRateBelow: EVIDENCE_DEMOTE_SUCCESS_RATE,
          }
        : undefined,
    });
    if (decision.exploration?.attempted) {
      explorationState.value = {
        ...explorationState.value,
        used: Math.min(explorationState.value.used + 1, EXPLORATION_DAILY_BUDGET),
      };
      persistExploration(explorationState.value);
    }
    lastDecision.value = decision;
    routingHistory.value = [
      ...routingHistory.value,
      {
        at: now,
        intent: decision.intent,
        providerId: decision.selected?.providerId ?? null,
        modelId: decision.selected?.modelId ?? null,
        candidateCount: decision.candidateCount,
        explanation: decision.explanation,
      },
    ].slice(-MAX_HISTORY_ENTRIES);
    persistHistory(routingHistory.value);
    return decision;
  }

  function findFeedbackIndex(providerId: string, modelId: string): number {
    const key = feedbackKey(providerId, modelId);
    return feedback.value.findIndex(
      (entry) => feedbackKey(entry.providerId, entry.modelId) === key,
    );
  }

  function baseFeedbackEntry(
    providerId: string,
    modelId: string,
    now: number,
  ): StoredRoutingFeedback {
    return {
      providerId,
      modelId,
      successCount: 0,
      failureCount: 0,
      consecutiveFailures: 0,
      latencyMs: null,
      cooldownUntil: null,
      lastSuccessAt: null,
      lastFailureAt: null,
      updatedAt: now,
    };
  }

  function commitFeedback(entry: StoredRoutingFeedback): void {
    const index = findFeedbackIndex(entry.providerId, entry.modelId);
    if (index >= 0) feedback.value[index] = entry;
    else feedback.value.push(entry);
    feedback.value = feedback.value.slice(-MAX_FEEDBACK_ENTRIES);
    persistFeedback(feedback.value);
  }

  /**
   * 记一次端点失败并计算冷却。发送失败与连接测试失败共用同一套账目，
   * 差别只在进入这里之前是否经过 isModelRoutingFailure 分类。
   */
  function noteEndpointFailure(providerId: string, modelId: string, now: number): void {
    const index = findFeedbackIndex(providerId, modelId);
    const existing = index >= 0
      ? feedback.value[index]
      : baseFeedbackEntry(providerId, modelId, now);
    existing.failureCount = (existing.failureCount ?? 0) + 1;
    const consecutive = (existing.consecutiveFailures ?? 0) + 1;
    existing.consecutiveFailures = consecutive;
    existing.cooldownUntil = now + routingCooldownMs(consecutive);
    existing.lastFailureAt = now;
    existing.updatedAt = now;
    commitFeedback(existing);
  }

  function recordOutcome(
    providerId: string,
    modelId: string,
    success: boolean,
    latencyMs: number,
    error?: unknown,
    now = Date.now(),
  ): boolean {
    if (!providerId || !modelId) return false;
    if (!success && !isModelRoutingFailure(error)) return false;

    const index = findFeedbackIndex(providerId, modelId);
    const existing = index >= 0
      ? feedback.value[index]
      : baseFeedbackEntry(providerId, modelId, now);

    if (success) {
      const measuredLatency = finiteNonNegative(latencyMs);
      existing.successCount = (existing.successCount ?? 0) + 1;
      existing.consecutiveFailures = 0;
      existing.cooldownUntil = null;
      existing.lastSuccessAt = now;
      if (measuredLatency !== null) {
        existing.latencyMs = existing.latencyMs === null || existing.latencyMs === undefined
          ? measuredLatency
          : Math.round(existing.latencyMs * 0.7 + measuredLatency * 0.3);
      }
      existing.updatedAt = now;
      commitFeedback(existing);
    } else {
      noteEndpointFailure(providerId, modelId, now);
    }
    return true;
  }

  /** 某 provider 下全部可路由聊天模型（探测扇出与路由候选同一口径）。 */
  function providerChatModelIds(providerId: string): string[] {
    const provider = modelsStore.enabledProviders.find((item) => item.id === providerId);
    if (!provider) return [];
    return provider.models
      .filter((model) => !model.disabled && model.connected !== false && isChatEligible(model))
      .map((model) => model.id);
  }

  /**
   * 把模型管理「测试连接」的结果回流进路由健康。
   * - 成功且带 modelId：清除该模型冷却并刷新延迟（主动验证优于干等冷却到期）。
   * - 成功但只有 provider 级探测：不写入，端点可达不证明单个模型健康。
   * - 失败：直接的端点健康信号，不经过发送路径分类器；provider 级探测扇出到
   *   该 provider 全部可聊天模型，让路由一次性避开整个 provider。
   * 返回本次更新了健康状态（含冷却）的模型数。
   */
  function recordProbeOutcome(
    providerId: string,
    modelId: string | null | undefined,
    result: { success: boolean; latency?: number; error?: string },
    now = Date.now(),
  ): number {
    if (!providerId) return 0;
    const error = typeof result.error === 'string' ? result.error.trim() : '';
    if (!result.success) {
      // 配置类错误不反映端点健康，不进入冷却账目。
      if (/^provider (?:not found|is disabled)$/i.test(error)) return 0;
      const targets = modelId
        ? [{ providerId, modelId }]
        : providerChatModelIds(providerId).map((id) => ({ providerId, modelId: id }));
      for (const target of targets) {
        noteEndpointFailure(target.providerId, target.modelId, now);
      }
      return targets.length;
    }
    if (!modelId) return 0;
    return recordOutcome(
      providerId,
      modelId,
      true,
      finiteNonNegative(result.latency) ?? 0,
      undefined,
      now,
    ) ? 1 : 0;
  }

  function getFeedback(): ModelRoutingObservation[] {
    return feedback.value.map((entry) => ({ ...entry }));
  }

  function clearRoutingHistory(): void {
    routingHistory.value = [];
    persistHistory(routingHistory.value);
  }

  function getModelForMessage(
    content: string,
    attachments: RoutingAttachment[] | boolean = [],
  ): { providerId: string; modelId: string } | null {
    const selected = routeMessage(content, attachments).selected;
    return selected
      ? { providerId: selected.providerId, modelId: selected.modelId }
      : null;
  }

  return {
    isAutoMode,
    rules,
    lastDecision,
    feedback,
    routingHistory,
    toggleAutoMode,
    setAutoMode,
    explorationEnabled,
    explorationUsedToday,
    explorationDailyBudget: EXPLORATION_DAILY_BUDGET,
    toggleExploration,
    evidenceWeightingEnabled,
    evidenceDemoteMinSamples: EVIDENCE_DEMOTE_MIN_SAMPLES,
    evidenceDemoteSuccessRate: EVIDENCE_DEMOTE_SUCCESS_RATE,
    toggleEvidenceWeighting,
    refreshRoutingEvidence,
    updateRule,
    analyzeMessageComplexity,
    routeMessage,
    getModelForMessage,
    recordOutcome,
    recordProbeOutcome,
    getFeedback,
    clearRoutingHistory,
    pricing,
    refreshPricing,
  };
});
