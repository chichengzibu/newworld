/**
 * New World — MemoryJudge(关系语义裁决内核, inc-215)
 * ═══════════════════════════════════════════════════════════════
 * 【要解决的问题】
 * inc-213 真实模型基线: 关系抽取 F1 仅 0.139 —— 主因不是「模型抽错了关系」,
 * 而是**标签词表不匹配**: golden 标注用(技术栈/构建/负责), 模型按提示词示例
 * 抽(使用/负责/...)。inc-212 的严格三元组口径把标签变体计 missed+spurious ——
 * 这是诚实的保守口径, 但会系统性低估「模型其实记录了同一事实」的情况。
 *
 * 【与 MemoryQuality 的分工】
 *   MemoryQuality = 确定性地板(词汇口径, 可复现, 无模型依赖)
 *   MemoryJudge   = 语义天花板(LLM 裁决「是否记录同一事实」, 依赖模型)
 * 两者并列记录, 不混用: 语义分不替代严格分, 它回答「严格口径低估了多少」。
 * 学术出处: LLM-as-judge 裁决纪律(MT-Bench 2306.05685 一脉);
 * rubric 伪影警惕(2609.02942)落在提示词规则里 —— 明确等价判据 + 不许猜测。
 *
 * 【红线】
 *   · 裁决输出是严格 JSON 契约 —— parseRelationJudge 与 parseGraphExtraction 同款防御;
 *   · 一对一分配: 每条 golden 最多被匹配一次, 防裁决器「一条 golden 重复计分」;
 *   · 本模块仅依赖 EntityGraph 纯归一化函数(inc-217, 与严格地板同口径); LLM 调用由调用方编排 —— 与 MemoryPrompts/MemoryQuality 同模式。
 */

import { normalizeEntityName, normalizeRelationLabel } from './EntityGraph'

/** 关系语义裁决结果(parse 防御产出)。 */
export interface RelationJudgeResult {
  /** 一对一分配(越界/非法/重复分配已剔除, 先到先得) */
  matches: Array<{ extracted: number; golden: number }>
}

/** 语义关系评分 —— 数学口径与 MemoryQuality matchMetrics 完全一致(双空 1/1/1)。 */
export interface SemanticRelationScore {
  precision: number
  recall: number
  f1: number
  /** 一对一命中对(按裁决顺序) */
  matched: Array<{ extracted: number; golden: number }>
  /** 未命中的 golden 编号 */
  missedGolden: number[]
  /** 未命中的 extracted 编号 */
  spuriousExtracted: number[]
}

/**
 * 解析 LLM 关系裁决输出 —— 与 parseGraphExtraction/parseCommunitySummary 同款防御纪律:
 *   · 容忍 markdown 围栏与前后杂字;
 *   · matches 非数组 → 整体 null(调用方静默降级);
 *   · 单条非法(extracted/golden 非整数/负数/越界)→ 丢弃该条不拖垮整批;
 *   · 重复分配(同一 extracted 或同一 golden 出现两次)→ 保留首次, 丢弃后续(一对一);
 *   · 全部无效 → 合法空结果(不是错误)。
 *
 * @param extractedCount 集合 A(抽取关系)条数 —— 越界判定依据
 * @param goldenCount 集合 B(golden 关系)条数 —— 越界判定依据
 */
export function parseRelationJudge(
  raw: string,
  extractedCount: number,
  goldenCount: number,
): RelationJudgeResult | null {
  if (typeof raw !== 'string' || !raw.trim()) return null
  let text = raw.trim()
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/)
  if (fence) text = fence[1].trim()
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(text.slice(start, end + 1))
  } catch {
    return null
  }
  const o = (parsed ?? {}) as Record<string, unknown>
  if (!Array.isArray(o.matches)) return null

  const matches: RelationJudgeResult['matches'] = []
  const seenExtracted = new Set<number>()
  const seenGolden = new Set<number>()
  for (const item of o.matches) {
    if (!item || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    const e = rec.extracted
    const g = rec.golden
    if (!Number.isInteger(e) || !Number.isInteger(g)) continue
    const ei = e as number
    const gi = g as number
    if (ei < 0 || ei >= extractedCount || gi < 0 || gi >= goldenCount) continue
    if (seenExtracted.has(ei) || seenGolden.has(gi)) continue
    seenExtracted.add(ei)
    seenGolden.add(gi)
    matches.push({ extracted: ei, golden: gi })
  }
  return { matches }
}

/**
 * 语义关系评分 —— 纯函数, 确定性。
 *
 * 评分数学与 MemoryQuality matchMetrics 同口径: 双空 1/1/1; 抽取空 P=0;
 * golden 空 R=1; F1 = 2PR/(P+R), P+R=0 时 0 —— 两把尺子只在「命中怎么判」不同,
 * 计分数学一致, 防止严格分与语义分不可比。
 *
 * 防御再校验: matches 里的越界/重复/非法条目再剔一次(parse 已剔, 此处防
 * 调用方从其他来源传入 —— 评分器自身对输入完整性负责)。
 * matched/missedGolden/spuriousExtracted 都是编号(裁决契约即编号), 展示层负责映射回关系文本。
 */
export function scoreRelationExtractionSemantic(
  matches: ReadonlyArray<{ extracted: number; golden: number }>,
  extractedCount: number,
  goldenCount: number,
): SemanticRelationScore {
  const matched: Array<{ extracted: number; golden: number }> = []
  const seenE = new Set<number>()
  const seenG = new Set<number>()
  for (const m of matches ?? []) {
    const e = m?.extracted
    const g = m?.golden
    if (!Number.isInteger(e) || !Number.isInteger(g)) continue
    const ei = e as number
    const gi = g as number
    if (ei < 0 || ei >= extractedCount || gi < 0 || gi >= goldenCount) continue
    if (seenE.has(ei) || seenG.has(gi)) continue
    seenE.add(ei)
    seenG.add(gi)
    matched.push({ extracted: ei, golden: gi })
  }
  if (extractedCount === 0 && goldenCount === 0) {
    return { precision: 1, recall: 1, f1: 1, matched: [], missedGolden: [], spuriousExtracted: [] }
  }
  const matchedCount = matched.length
  const precision = extractedCount === 0 ? 0 : matchedCount / extractedCount
  const recall = goldenCount === 0 ? 1 : matchedCount / goldenCount
  const f1 = precision + recall === 0 ? 0 : (2 * precision * recall) / (precision + recall)
  const missedGolden: number[] = []
  for (let i = 0; i < goldenCount; i++) if (!seenG.has(i)) missedGolden.push(i)
  const spuriousExtracted: number[] = []
  for (let i = 0; i < extractedCount; i++) if (!seenE.has(i)) spuriousExtracted.push(i)
  return { precision, recall, f1, matched, missedGolden, spuriousExtracted }
}

// ── 混合裁决(inc-217): 确定性精确匹配先行 + 逐对 LLM 校验 ─────────────────────
//
// 【为什么混合】inc-215/216 实证: 单次分配裁决不稳定 —— 完美匹配对从分配中丢失,
// 出现 golden:null 非法条目, 裁决随 golden 上下文不一致。2612.09244(System One
// 决策模型在 rubric 评分匹敌/超越 LLM judge)支持: 完美匹配由确定性代码判定
// (与 MemoryQuality 同归一化口径), LLM 只校验剩余转述对 —— 把「分配」组合任务
// 分解为逐对独立 yes/no。2612.11523(评审团可能不如单裁决)告诫: 不盲目集成,
// 先测稳定性(置换探针在评测链路)。

/** 混合裁决自动匹配结果: 确定性精确匹配对 + 两侧未匹配关系索引。 */
export interface RelationAutoMatchResult {
  matches: Array<{ extracted: number; golden: number }>
  unmatchedExtracted: number[]
  unmatchedGolden: number[]
}

/**
 * 确定性精确匹配自动对 —— 与 MemoryQuality.scoreRelationExtraction 同口径:
 * normalizeEntityName(from) + normalizeRelationLabel(label) + normalizeEntityName(to)
 * 三元组键, 一对一先到先得。抽取侧重复键只匹配首个; golden 侧重复键只有首个可被匹配。
 */
export function autoMatchRelations(
  extracted: ReadonlyArray<{ from: string; to: string; label: string }>,
  golden: ReadonlyArray<{ from: string; to: string; label: string }>,
): RelationAutoMatchResult {
  const key = (r: { from: string; to: string; label: string }): string =>
    [normalizeEntityName(r?.from ?? ''), normalizeRelationLabel(r?.label ?? ''), normalizeEntityName(r?.to ?? '')].join('\u0000')
  const goldenFirst = new Map<string, number>()
  for (let g = 0; g < (golden ?? []).length; g++) {
    const k = key(golden[g])
    if (!goldenFirst.has(k)) goldenFirst.set(k, g)
  }
  const matches: Array<{ extracted: number; golden: number }> = []
  const usedGolden = new Set<number>()
  const unmatchedExtracted: number[] = []
  for (let e = 0; e < (extracted ?? []).length; e++) {
    const g = goldenFirst.get(key(extracted[e]))
    if (g !== undefined && !usedGolden.has(g)) {
      matches.push({ extracted: e, golden: g })
      usedGolden.add(g)
    } else {
      unmatchedExtracted.push(e)
    }
  }
  const unmatchedGolden: number[] = []
  for (let g = 0; g < (golden ?? []).length; g++) if (!usedGolden.has(g)) unmatchedGolden.push(g)
  return { matches, unmatchedExtracted, unmatchedGolden }
}

/** 关系校验 system 提示词(inc-217): 逐对 yes/no —— 单次分配任务分解为独立对判定。 */
export const RELATION_VERIFY_SYSTEM_PROMPT = `
你是关系等价校验器。对下面列出的每个候选关系对, 判断两者是否记录了同一个事实。

只输出一个 JSON 对象, 不要任何其他文字:
{"verdicts":[{"pair":0,"equivalent":true}]}

规则:
- pair 是候选对编号(从 0 开始), 每对必须给出恰好一次裁决
- pair 编号必须是候选清单范围内的整数, 不允许 null 或越界
- equivalent 成立: 两端指向同一实体, 方向一致, 且关系含义成立
- 第一人称「我/本人/me」与「用户」视为同一实体; 标签措辞可以不同(如「使用」与「技术栈」可能描述同一事实)
- 主语或宾语指向不同事物时不等价(如「我--负责-->X」与「Alice--负责-->X」不等价)
- 不要猜测: 只有明确记录同一事实时才判 equivalent=true; 不确定时判 false
`

/** 关系校验结果(parse 防御产出)。 */
export interface RelationVerifyResult {
  verdicts: Array<{ pair: number; equivalent: boolean }>
}

/**
 * 校验结果防御解析 —— 与 parseRelationJudge 同款纪律:
 * fence 剥离 → 花括号截取 → JSON.parse; verdicts 非数组 → null(契约违反);
 * pair 非整数/负数/越界 → 丢弃该条不拖垮整批; 重复 pair → 保留首次;
 * equivalent 只认布尔 true(字符串 "true" 按 false —— 保守, 与「不要猜测」一致);
 * 全部无效 → 合法空结果(非错误)。
 */
export function parseRelationVerify(raw: string, candidateCount: number): RelationVerifyResult | null {
  if (typeof raw !== 'string' || !raw.trim()) return null
  let text = raw.trim()
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/)
  if (fence) text = fence[1].trim()
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(text.slice(start, end + 1))
  } catch {
    return null
  }
  const o = (parsed ?? {}) as Record<string, unknown>
  if (!Array.isArray(o.verdicts)) return null

  const verdicts: RelationVerifyResult['verdicts'] = []
  const seen = new Set<number>()
  for (const item of o.verdicts) {
    if (!item || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    if (!Number.isInteger(rec.pair)) continue
    const pi = rec.pair as number
    if (pi < 0 || pi >= candidateCount) continue
    if (seen.has(pi)) continue
    seen.add(pi)
    verdicts.push({ pair: pi, equivalent: rec.equivalent === true })
  }
  return { verdicts }
}

/** 关系校验 user 载荷(inc-217): 候选对逐条列出, A#/B# 索引可溯源。 */
export function buildRelationVerifyUserPrompt(
  candidates: ReadonlyArray<{
    extractedIndex: number
    goldenIndex: number
    extracted: { from: string; to: string; label: string }
    golden: { from: string; to: string; label: string }
  }>,
): string {
  const lines = ['## 候选关系对(逐对判断是否记录同一事实)']
  if ((candidates ?? []).length === 0) return lines[0] + '\n(无)'
  candidates.forEach((c, i) => {
    lines.push(
      i + '. A#' + c.extractedIndex + ' ' + c.extracted.from + ' --' + c.extracted.label + '--> ' + c.extracted.to
        + '  <=>  B#' + c.goldenIndex + ' ' + c.golden.from + ' --' + c.golden.label + '--> ' + c.golden.to,
    )
  })
  return lines.join('\n')
}

/**
 * 混合匹配合并: auto(确定性) + 校验等价对(LLM), 一对一再校验。
 * 校验对与 auto 对冲突(同 extracted 或同 golden)丢弃 —— 评分器对输入完整性负责。
 * candidates 与 user 载荷 pair 编号同序; verified.pair 经 candidates 映射回索引。
 */
export function combineHybridMatches(
  auto: RelationAutoMatchResult,
  verified: RelationVerifyResult | null,
  candidates: ReadonlyArray<{ extractedIndex: number; goldenIndex: number }>,
): Array<{ extracted: number; golden: number }> {
  const matches: Array<{ extracted: number; golden: number }> = [...(auto?.matches ?? [])]
  const usedE = new Set(matches.map((m) => m.extracted))
  const usedG = new Set(matches.map((m) => m.golden))
  for (const v of verified?.verdicts ?? []) {
    if (!v.equivalent) continue
    const c = candidates?.[v.pair]
    if (!c) continue
    if (usedE.has(c.extractedIndex) || usedG.has(c.goldenIndex)) continue
    usedE.add(c.extractedIndex)
    usedG.add(c.goldenIndex)
    matches.push({ extracted: c.extractedIndex, golden: c.goldenIndex })
  }
  return matches
}
