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
 *   · 本模块零依赖(LLM 调用由调用方编排 —— 与 MemoryPrompts/MemoryQuality 同模式)。
 */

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
