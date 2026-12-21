/**
 * 路由成本预估 v1（仅展示，不参与模型选型）。
 *
 * 【口径对齐】本文件跨构建边界复刻了主进程的两处实现，修改时必须同步：
 * - token 估算：electron/agent/ContextEngine.ts estimateTokens
 * - 定价归一与匹配：electron/insight/CostTracker.ts resolvePricing
 */

import type { MessageIntent, RoutingAttachment } from './modelRouting';
import i18n from '@/locales';

/** 单条模型定价，与主进程 insight:getPricing 返回结构对齐。 */
export interface RoutingPricingEntry {
  model: string;
  inputPer1kUsd: number;
  outputPer1kUsd: number;
}

/** 定价解析结果；known=false 表示未配置定价，成本不可估算。 */
export interface ResolvedPricing {
  inputPer1kUsd: number;
  outputPer1kUsd: number;
  known: boolean;
}

/** 单条消息成本预估；costUsd=null 表示定价未知，只给 token 量。 */
export interface RoutingCostEstimate {
  inputTokens: number;
  outputTokens: number;
  costUsd: number | null;
  pricingKnown: boolean;
}

/** 各意图的输出 token 预算（粗略量级，用于成本展示）。 */
export const OUTPUT_TOKENS_BY_INTENT: Record<MessageIntent, number> = {
  simple: 200,
  multimodal: 300,
  code: 600,
  complex: 800,
};

/** 图片附件 token 估算；文档附件无尺寸信息，不计入。 */
export const IMAGE_ATTACHMENT_TOKENS = 1200;

/** 与 ContextEngine.estimateTokens 同口径：纯 ASCII 按 4 字符/token，CJK 按 1 字符/token。 */
export function estimateTextTokens(text: string): number {
  if (!text) return 0;
  // 快捷路径：纯 ASCII 直接按 1/4 估，跳过逐字符扫描。
  // eslint-disable-next-line no-control-regex
  if (!/[^\x00-\x7F]/.test(text)) return Math.ceil(text.length / 4);
  let cjk = 0;
  for (const ch of text) {
    const c = ch.codePointAt(0) ?? 0;
    if (c >= 0x2e80 && c <= 0x9fff) cjk++; // CJK 统一表意
    else if (c >= 0xf900 && c <= 0xfaff) cjk++; // CJK 兼容
    else if (c >= 0xff00 && c <= 0xff60) cjk++; // 全角
  }
  const other = text.length - cjk;
  return Math.ceil(cjk * 1.0 + other / 4);
}

/** 与 CostTracker.resolvePricing 同口径：去掉 provider 前缀、标签与日期版本。 */
export function normalizePricingKey(name: string): string {
  return name
    .toLowerCase()
    .replace(/^(ollama|openai|anthropic|zhipu|deepseek)[-/]/, '')
    .replace(/[:@].*$/, '')
    .replace(/-latest$/, '')
    .replace(/-\d{4}-\d{2}-\d{2}$/, '')
    .trim();
}

/** 与 CostTracker.resolvePricing 同口径：精确 → 归一 → 前缀；未命中返回未知定价。 */
export function resolvePricingForModel(
  modelId: string,
  pricing: RoutingPricingEntry[],
): ResolvedPricing {
  const exact = pricing.find((entry) => entry.model === modelId);
  if (exact) {
    return {
      inputPer1kUsd: exact.inputPer1kUsd,
      outputPer1kUsd: exact.outputPer1kUsd,
      known: true,
    };
  }
  const target = normalizePricingKey(modelId);
  for (const entry of pricing) {
    if (normalizePricingKey(entry.model) === target) {
      return {
        inputPer1kUsd: entry.inputPer1kUsd,
        outputPer1kUsd: entry.outputPer1kUsd,
        known: true,
      };
    }
  }
  // 前缀命中（'qwen3.5' 命中 'qwen3.5-9b' 之类）
  for (const entry of pricing) {
    const normalizedKey = normalizePricingKey(entry.model);
    if (normalizedKey && target.startsWith(normalizedKey)) {
      return {
        inputPer1kUsd: entry.inputPer1kUsd,
        outputPer1kUsd: entry.outputPer1kUsd,
        known: true,
      };
    }
  }
  return { inputPer1kUsd: 0, outputPer1kUsd: 0, known: false };
}

/** 估算单条消息的输入/输出 token 与美元成本；定价未知时 costUsd 为 null。 */
export function estimateRoutingCost(options: {
  content: string;
  attachments?: RoutingAttachment[];
  intent: MessageIntent;
  pricing: RoutingPricingEntry[];
  modelId: string;
}): RoutingCostEstimate {
  const { content, attachments, intent, pricing, modelId } = options;
  let inputTokens = estimateTextTokens(content);
  const hasImage = Array.isArray(attachments)
    && attachments.some((attachment) => attachment.type === 'image');
  if (hasImage) inputTokens += IMAGE_ATTACHMENT_TOKENS;
  const outputTokens = OUTPUT_TOKENS_BY_INTENT[intent];
  const resolved = resolvePricingForModel(modelId, pricing);
  const costUsd = resolved.known
    ? (inputTokens / 1000) * resolved.inputPer1kUsd
      + (outputTokens / 1000) * resolved.outputPer1kUsd
    : null;
  return { inputTokens, outputTokens, costUsd, pricingKnown: resolved.known };
}

/** 把预估格式化为追加在路由说明后面的提示(文案走语言包键, inc-427)。 */
export function formatRoutingCostEstimate(estimate: RoutingCostEstimate): string {
  const inputLabel = estimate.inputTokens >= 1000
    ? `~${(estimate.inputTokens / 1000).toFixed(1)}k`
    : `~${estimate.inputTokens}`;
  if (!estimate.pricingKnown) {
    return i18n.global.t('routingEstimate.noPricing', { input: inputLabel });
  }
  const costUsd = estimate.costUsd ?? 0;
  if (costUsd === 0) {
    return i18n.global.t('routingEstimate.freePricing', { input: inputLabel });
  }
  const costLabel = costUsd >= 0.0001
    ? `$${costUsd.toFixed(4)}`
    : `$${costUsd.toExponential(1)}`;
  return i18n.global.t('routingEstimate.estimated', { input: inputLabel, cost: costLabel });
}
