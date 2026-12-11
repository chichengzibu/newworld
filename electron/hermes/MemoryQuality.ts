/**
 * New World - 记忆质量评测纯函数内核(inc-212)
 * ═══════════════════════════════════════════════════════════════
 * 【为什么需要这个文件】
 * inc-209 的图谱抽取与 inc-210 的社区摘要都由 LLM 驱动 —— 接线正确性可以被
 * 单测钉住, 但「抽取得好不好/摘要得忠不忠实」一直没有可度量的标尺。
 * inc-209/210/211 调研报告的 §五 诚实边界都指向同一批: 抽取/摘要质量评测
 * (忠实度/覆盖率标注集+回归)是召回侧融合(社区摘要进检索)的前置条件。
 * 本内核把那一批落地: 给派生索引的 LLM 产物一把确定性的尺子。
 *
 * 【学术锚点 —— 2026-12-12 实时验证, 详见调研报告】
 * · LoCoMo(arXiv:2402.17753): 超长程记忆评测必须以标注集为基准 ——
 *   评测不靠评测者印象, 靠 golden annotations;
 * · LongMemEval(arXiv:2410.10813v2, 勘误: 2410.10810 系解码论文非本文):
 *   长期记忆拆成信息抽取/跨会话推理/时序推理等能力维度 ——
 *   本内核对齐其中「信息抽取质量」与「摘要覆盖」两个可用确定性口径度量的维度;
 * · GraphRAG(arXiv:2404.16130): 社区摘要的价值在全局问题 ——
 *   coverage 度量「摘要是否真的讲到了这个社区的成员」。
 *
 * 【口径 —— 诚实披露】
 * · 实体/关系匹配 = 归一化后精确匹配(实体名 normalizeEntityName,
 *   关系三元组 normalizeRelationLabel); 语义级别名匹配(同一实体不同写法)不做,
 *   模糊消歧属 Graphiti 的 LLM 裁决域, 列入后续迭代;
 * · 摘要 coverage = golden 成员名在标题+摘要中的命中率(归一化子串匹配);
 * · 摘要 grounding = 摘要内容 token 可回溯到语料的比例(词汇启发式:
 *   拉丁词 ≥2 字符 + CJK 字符二元组) —— 它不是语义忠实度,
 *   只能排除「凭空编造」; 语义忠实度需 LLM judge, 列入后续迭代;
 * · 空集口径(单测钉住): 双空 → 1(空真完美); 有 golden 无抽取 → P/R/F1 = 0;
 *   有抽取无 golden → P = 0 / R = 1 / F1 = 0 —— 任何空集路径都不奖励「什么都不抽」。
 *
 * 【设计红线】
 *   · 纯函数零 IO; golden 标注集在 benchmarks/memory-quality/v1/annotations.json
 *   · 归一化复用 EntityGraph 同一函数 —— 评测口径与构建口径不许分叉
 */
import { normalizeEntityName, normalizeRelationLabel } from './EntityGraph'

// ── 类型 ──────────────────────────────────────────────────────────────

/** 单维度匹配结果(精确率/召回率/F1 + 三分清单)。清单按字典序, 输出确定性。 */
export interface QualityMatchResult {
  /** matched / 抽取侧去重后条数(空集口径见文件头) */
  precision: number
  /** matched / golden 条数(空集口径见文件头) */
  recall: number
  /** 2PR/(P+R); 双空口径记 1, P+R = 0 记 0 */
  f1: number
  /** 命中的键(实体 = 归一化名; 关系 = 归一化三元组可读形态) */
  matched: string[]
  /** golden 有而抽取没有的键 */
  missed: string[]
  /** 抽取有而 golden 没有的键 */
  spurious: string[]
}

/** 实体评分: 在匹配结果之上附类别一致率。 */
export interface EntityScoreResult extends QualityMatchResult {
  /** 命中实体中 kind 一致的比例; 无命中或双方缺 kind 信息时 null */
  kindAccuracy: number | null
}

/** 摘要质量: 覆盖率 + 词汇接地 + 加权综合分。 */
export interface SummaryQualityResult {
  /** golden 成员名在标题+摘要中的命中率 */
  coverage: number
  /** 摘要内容 token 可回溯到语料的比例(词汇启发式, 非语义忠实度) */
  grounding: number
  /** SUMMARY_COVERAGE_WEIGHT * coverage + SUMMARY_GROUNDING_WEIGHT * grounding */
  score: number
}

/** 单条摘要评分输入。 */
export interface SummaryQualityInput {
  title: string
  summary: string
  /** golden 成员实体名(归一化后比较) */
  memberNames: readonly string[]
  /** 摘要应当据以归纳的语料(成员记忆正文等) */
  corpus: readonly string[]
}

/** 管线质量报告(实体 + 关系 + 摘要综合)。 */
export interface PipelineQualityReport {
  entities: EntityScoreResult
  relations: QualityMatchResult
  summaries: SummaryQualityResult[]
  /** 口径提示(随报告进文本输出, 防止结果被过度解读) */
  notes: string[]
}

// ── 常量 ──────────────────────────────────────────────────────────────

/** 综合分权重: 覆盖率 0.6 —— 摘要的本职是讲到社区成员(GraphRAG 全局问题)。 */
export const SUMMARY_COVERAGE_WEIGHT = 0.6
/** 综合分权重: 词汇接地 0.4 —— 防编造下限。权重随报告输出, 不藏。 */
export const SUMMARY_GROUNDING_WEIGHT = 0.4

/** 报告口径提示(诚实边界随结果走, 不进则退)。 */
export const QUALITY_NOTES: readonly string[] = [
  '实体/关系匹配为归一化后精确匹配, 语义级别名不匹配(模糊消歧未做)',
  '摘要 grounding 为词汇启发式(拉丁词 + CJK 二元组), 非语义忠实度, 仅能排除凭空编造',
  '摘要综合分权重: coverage 0.6 / grounding 0.4',
]

// ── 空集口径与指标计算 ────────────────────────────────────────────────

/**
 * P/R/F1 计算, 空集口径(单测钉住):
 *   双空 → P = R = F1 = 1(空真完美);
 *   golden 空 + 抽取非空 → P = 0 / R = 1 / F1 = 0(无中生有不奖励);
 *   golden 非空 + 抽取空 → P = 0(0/0 约定) / R = 0 / F1 = 0(什么都不抽不奖励)。
 */
function matchMetrics(matched: number, gotCount: number, goldenCount: number): { precision: number; recall: number; f1: number } {
  if (gotCount === 0 && goldenCount === 0) return { precision: 1, recall: 1, f1: 1 }
  const precision = gotCount === 0 ? 0 : matched / gotCount
  const recall = goldenCount === 0 ? 1 : matched / goldenCount
  const f1 = precision + recall === 0 ? 0 : (2 * precision * recall) / (precision + recall)
  return { precision, recall, f1 }
}

// ── 实体评分 ──────────────────────────────────────────────────────────

/**
 * 实体抽取评分: 归一化名精确匹配, 抽取侧重复名去重(同一实体重复提及只计一次)。
 * kind 一致率只在双方都给了 kind 且存在命中时计算, 否则 null(不装懂)。
 */
export function scoreEntityExtraction(
  extracted: ReadonlyArray<{ name: string; kind?: string }>,
  golden: ReadonlyArray<{ name: string; kind?: string }>,
): EntityScoreResult {
  const gotMap = new Map<string, { name: string; kind?: string }>()
  for (const e of extracted ?? []) {
    const key = normalizeEntityName(e?.name ?? '')
    if (key && !gotMap.has(key)) gotMap.set(key, e)
  }
  const goldenMap = new Map<string, { name: string; kind?: string }>()
  for (const e of golden ?? []) {
    const key = normalizeEntityName(e?.name ?? '')
    if (key && !goldenMap.has(key)) goldenMap.set(key, e)
  }
  const matched: string[] = []
  let kindAgree = 0
  let kindComparable = 0
  for (const [key, got] of gotMap) {
    const gold = goldenMap.get(key)
    if (!gold) continue
    matched.push(key)
    if (got.kind && gold.kind) {
      kindComparable += 1
      if (normalizeEntityName(got.kind) === normalizeEntityName(gold.kind)) kindAgree += 1
    }
  }
  const missed = [...goldenMap.keys()].filter((k) => !gotMap.has(k)).sort()
  const spurious = [...gotMap.keys()].filter((k) => !goldenMap.has(k)).sort()
  const metrics = matchMetrics(matched.length, gotMap.size, goldenMap.size)
  return {
    ...metrics,
    matched: matched.sort(),
    missed,
    spurious,
    kindAccuracy: kindComparable === 0 ? null : kindAgree / kindComparable,
  }
}

// ── 关系评分 ──────────────────────────────────────────────────────────

/** 关系匹配键: 归一化 (from, label, to) 三元组 —— 方向与标签都是语义的一部分。 */
function relationKey(r: { from: string; to: string; label: string }): string {
  return [normalizeEntityName(r?.from ?? ''), normalizeRelationLabel(r?.label ?? ''), normalizeEntityName(r?.to ?? '')].join('\u0000')
}

/** 关系展示形态(报告可读性用): 归一化名 + 归一化标签。 */
function relationDisplay(key: string): string {
  const [from, label, to] = key.split('\u0000')
  return from + ' --' + label + '--> ' + to
}

/**
 * 关系抽取评分: 归一化三元组精确匹配。标签变体(「负责」vs「formerly 负责」)
 * 计 missed + spurious —— 严格口径不装语义匹配, 放宽属后续 LLM 裁决域。
 */
export function scoreRelationExtraction(
  extracted: ReadonlyArray<{ from: string; to: string; label: string }>,
  golden: ReadonlyArray<{ from: string; to: string; label: string }>,
): QualityMatchResult {
  const gotMap = new Map<string, true>()
  for (const r of extracted ?? []) {
    const key = relationKey(r)
    if (key.split('\u0000').join('')) gotMap.set(key, true)
  }
  const goldenMap = new Map<string, true>()
  for (const r of golden ?? []) {
    goldenMap.set(relationKey(r), true)
  }
  const matched: string[] = []
  for (const key of gotMap.keys()) if (goldenMap.has(key)) matched.push(key)
  const missed = [...goldenMap.keys()].filter((k) => !gotMap.has(k)).sort()
  const spurious = [...gotMap.keys()].filter((k) => !goldenMap.has(k)).sort()
  const metrics = matchMetrics(matched.length, gotMap.size, goldenMap.size)
  return {
    ...metrics,
    matched: matched.map(relationDisplay).sort(),
    missed: missed.map(relationDisplay),
    spurious: spurious.map(relationDisplay),
  }
}

// ── 摘要评分 ──────────────────────────────────────────────────────────

const CJK_RUN_RE = /[\u3400-\u4DBF\u4E00-\u9FFF]+/g
const LATIN_TOKEN_RE = /[a-z0-9]{2,}/g

/**
 * 内容 token: 拉丁词(≥2 字符, 小写) + CJK 字符二元组(连续 CJK 段内滑动,
 * 单字段不参与)。grounding 的词汇口径 —— 忠实摘要会复用源文片段,
 * 二元组子串命中率因此是「是否复用源文」的启发式代理。
 */
export function contentTokens(text: string): string[] {
  const lower = (text ?? '').toLowerCase()
  const tokens: string[] = []
  for (const t of lower.match(LATIN_TOKEN_RE) ?? []) tokens.push(t)
  for (const run of lower.match(CJK_RUN_RE) ?? []) {
    for (let i = 0; i + 1 < run.length; i++) tokens.push(run.slice(i, i + 2))
  }
  return tokens
}

/**
 * 社区摘要评分(确定性口径):
 *   coverage  = golden 成员名(归一化)在标题+摘要(归一化)中的子串命中率;
 *               成员名单为空时记 1(空真完美 —— golden 标注集保证成员非空);
 *   grounding = 摘要内容 token 在语料(归一化拼接)中的子串命中率;
 *               摘要无内容 token(空摘要)记 0 —— 空摘要不算接地;
 *   score     = 0.6 * coverage + 0.4 * grounding。
 * 诚实边界: 子串匹配含少量误命中(如拉丁短词落在更长词内部), 属启发式噪声,
 * 不追求精度; 语义忠实度(同义改写算不算忠实)需 LLM judge, 列入后续迭代。
 */
export function scoreCommunitySummary(input: SummaryQualityInput): SummaryQualityResult {
  const title = input?.title ?? ''
  const summary = input?.summary ?? ''
  const text = normalizeEntityName(title + ' ' + summary)
  // coverage: 成员名去重后逐一子串命中
  const memberKeys: string[] = []
  for (const m of input?.memberNames ?? []) {
    const key = normalizeEntityName(m)
    if (key && !memberKeys.includes(key)) memberKeys.push(key)
  }
  const covered = memberKeys.filter((name) => text.includes(name)).length
  const coverage = memberKeys.length === 0 ? 1 : covered / memberKeys.length
  // grounding: 内容 token 逐一在语料中找子串
  const corpusText = (input?.corpus ?? []).map((c) => normalizeEntityName(c ?? '')).join(' ')
  const tokens = contentTokens(title + ' ' + summary)
  const grounded = tokens.filter((t) => corpusText.includes(t)).length
  const grounding = tokens.length === 0 ? 0 : grounded / tokens.length
  const score = SUMMARY_COVERAGE_WEIGHT * coverage + SUMMARY_GROUNDING_WEIGHT * grounding
  return { coverage, grounding, score }
}

// ── 综合报告 ──────────────────────────────────────────────────────────

/** 组装管线质量报告(口径提示随报告走)。 */
export function buildPipelineQualityReport(
  entities: EntityScoreResult,
  relations: QualityMatchResult,
  summaries: SummaryQualityResult[],
): PipelineQualityReport {
  return { entities, relations, summaries, notes: [...QUALITY_NOTES] }
}

const pct = (x: number): string => (x * 100).toFixed(1) + '%'

/**
 * 报告文本化 —— 未来观测面(设置页/评测脚本)与评测日志的同款渲染。
 * 关键数字 + 三分清单 + 口径提示全部在场, 防止报告被断章解读。
 */
export function formatPipelineQualityReport(report: PipelineQualityReport): string {
  const lines: string[] = []
  const e = report.entities
  lines.push(
    '实体抽取: P ' + pct(e.precision) + ' / R ' + pct(e.recall) + ' / F1 ' + pct(e.f1) +
      (e.kindAccuracy === null ? '' : ' / 类别一致率 ' + pct(e.kindAccuracy)),
  )
  if (e.missed.length > 0) lines.push('  漏抽实体: ' + e.missed.join(', '))
  if (e.spurious.length > 0) lines.push('  伪实体: ' + e.spurious.join(', '))
  const r = report.relations
  lines.push('关系抽取: P ' + pct(r.precision) + ' / R ' + pct(r.recall) + ' / F1 ' + pct(r.f1))
  if (r.missed.length > 0) lines.push('  漏抽关系: ' + r.missed.join(', '))
  if (r.spurious.length > 0) lines.push('  伪关系: ' + r.spurious.join(', '))
  report.summaries.forEach((s, i) => {
    lines.push('摘要 #' + (i + 1) + ': coverage ' + pct(s.coverage) + ' / grounding ' + pct(s.grounding) + ' / 综合 ' + s.score.toFixed(3))
  })
  for (const note of report.notes) lines.push('口径提示: ' + note)
  return lines.join('\n')
}
