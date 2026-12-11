/**
 * New World — 记忆写入冲突裁决(记忆与自进化 v2 · 冲突闸)
 * ═══════════════════════════════════════════════════════════════
 * 【要解决的问题】
 * mem0(arXiv:2504.19413,70k stars)的核心洞察: 记忆系统的难点不在
 * 「记住更多」,而在「正确处理矛盾」。本项目当前写入路径是纯追加 +
 * 幂等键(只挡同会话同字面文本),两类伤害:
 *   ① 矛盾并存: 「用户偏好深色主题」与后来的「用户不再偏好深色主题」
 *      都留在库里,召回时给模型互相矛盾的上下文;
 *   ② 换措辞重复: 同一偏好换个说法落成多条,互相稀释 —— evolve 阶段的
 *      语义归并是事后补救,写入时拦截的性价比更高(mem0 的取法)。
 *
 * 【本模块做什么】纯函数的「候选检测 + 裁决方案」:
 *   · 候选: 词面 containment ≥ 0.5(token 集)或同模型真实向量余弦
 *     ≥ 0.85 —— 矛盾常语义高度相似(「喜欢/讨厌」余弦很高),故语义
 *     阈值低于语义归并的 0.92;
 *   · 裁决四值,对齐 mem0 的 ADD/UPDATE/DELETE/NOOP:
 *       supersede  新记忆纠正旧的 → 删旧存新          ≈ DELETE+ADD
 *       reinforce  旧记忆仍成立,新的是重申/证据    → 不存新,旧记忆加分 ≈ UPDATE 合并
 *       keep-both  相关但描述不同事 → 正常存          ≈ ADD
 *       noop       纯重复噪音 → 不存                  ≈ NOOP
 *   · LLM 裁决本体在 MemoryDistiller.adjudicateConflict,本模块只做
 *     解析与执行方案;LLM 不可用/解析失败 → 调用方回退 keep-both
 *     (宁多记不误删,与 mem0 的失败默认一致)。
 *
 * 【与 evolve 语义归并的分工】
 * 本闸在写入时挡矛盾与近重复(在线,每次写入一次),evolve 在后台归并
 * 存量(离线,策展窗口)。两道闸口径独立: 本闸语义阈值 0.85 宽于归并
 * 0.92 —— 写入时宁可多候选交 LLM 裁决,不误放矛盾进门。
 *
 * 【诚实边界】与 MemoryConsolidation 同纪律: stub 伪向量余弦是噪声,
 * 向量候选路只在同模型真实 embedding 下生效 —— incoming 与 existing
 * 的 vector 字段都由调用方(HermesAdapter.conflictGate)预筛后携带,
 * 预筛纪律: 条目嵌入模型 === 当前 active 模型,且 contentHash === 正文
 * 指纹。本函数不重复校验,只做防御: 余弦非法(噪声/零范数/维度不齐)
 * 按 0 处理(cosineSimilarity 的既有口径)。词面路无噪声问题,恒可用。
 */

import { lexicalRelatedness } from './MemoryRetrieval'
import { cosineSimilarity } from './MemoryConsolidation'

/** 裁决四值(对齐 mem0 的 ADD/UPDATE/DELETE/NOOP,映射见文件头)。 */
export type ConflictVerdict = 'supersede' | 'reinforce' | 'keep-both' | 'noop'

/** 向量候选的余弦阈值。宽于语义归并(0.92): 写入时宁多候选不误放矛盾。 */
export const CONFLICT_VECTOR_MIN_SIMILARITY = 0.85
/** 词面候选的 containment 阈值。 */
export const CONFLICT_LEXICAL_MIN = 0.5
/** 交 LLM 裁决的候选上限(有界工作量)。 */
export const CONFLICT_MAX_CANDIDATES = 5
/** reinforce 时旧记忆的重要性加分(与语义归并的重复证据加分同口径)。 */
export const CONFLICT_REINFORCE_BOOST = 5
/** 太短的内容不参与冲突检测(短碎片没有可靠关联度,交给幂等键)。 */
export const CONFLICT_MIN_CONTENT_LEN = 8

/** 冲突候选(检测产物,交 LLM 裁决或日志)。 */
export interface ConflictCandidate {
  id: string
  content: string
  importance?: number
  /** 词面 containment ∈ [0,1] */
  lexical: number
  /** 向量余弦 ∈ [0,1](无有效向量时为 0) */
  semantic: number
}

/** 既有记忆输入(vector 由调用方预筛: 仅同模型 + 正文指纹一致的条目才带)。 */
export interface ConflictExistingInput {
  id: string
  content: string
  importance?: number
  vector?: readonly number[]
}

/** 新记忆输入(vector 同样由调用方预筛携带)。 */
export interface ConflictIncomingInput {
  id?: string
  content: string
  vector?: readonly number[]
}

/**
 * 候选检测(纯函数,零存储零网络)。
 *
 * 返回按 (lexical + semantic) 降序、至多 maxCandidates 条;
 * 等值按 id 字典序 —— 输出确定性。
 */
export function findConflictCandidates(
  incoming: ConflictIncomingInput,
  existing: ReadonlyArray<ConflictExistingInput>,
  opts: { vectorMinSimilarity?: number; maxCandidates?: number } = {},
): ConflictCandidate[] {
  const vecMin = opts.vectorMinSimilarity ?? CONFLICT_VECTOR_MIN_SIMILARITY
  const maxCandidates = opts.maxCandidates ?? CONFLICT_MAX_CANDIDATES
  const incomingContent = (incoming?.content ?? '').trim()
  if (incomingContent.length < CONFLICT_MIN_CONTENT_LEN) return []
  if (!Array.isArray(existing) || existing.length === 0) return []

  const candidates: ConflictCandidate[] = []
  for (const e of existing) {
    if (!e || typeof e.id !== 'string' || !e.id) continue
    const content = (e.content ?? '').trim()
    if (content.length < CONFLICT_MIN_CONTENT_LEN) continue
    if (incoming.id && e.id === incoming.id) continue

    const lexical = lexicalRelatedness(incomingContent, content)
    let semantic = 0
    if (Array.isArray(incoming.vector) && Array.isArray(e.vector)) {
      // 调用方已预筛模型与指纹;这里只做防御: 非法余弦按 0(cosineSimilarity 口径)
      semantic = cosineSimilarity(incoming.vector as number[], e.vector as number[])
    }
    if (lexical < CONFLICT_LEXICAL_MIN && semantic < vecMin) continue
    candidates.push({ id: e.id, content, importance: e.importance, lexical, semantic })
  }

  candidates.sort((a, b) => (b.lexical + b.semantic) - (a.lexical + a.semantic) || a.id.localeCompare(b.id))
  return candidates.slice(0, maxCandidates)
}

/** LLM 裁决产物(解析自 MemoryDistiller 的 JSON 输出)。 */
export interface ConflictPlan {
  verdict: ConflictVerdict
  /** supersede/reinforce 的目标旧记忆 id(这两个裁决必填) */
  targetId?: string
  /** 一句话理由(日志/审计用) */
  reason: string
}

/**
 * 解析 LLM 裁决输出(纯函数)。容忍 markdown 围栏与前后杂字。
 *
 * 防御: supersede/reinforce 必须带 targetId 且 ∈ validIds(裁决对象必须是
 * 真实候选);verdict 非四值之一 → null。任何异常返回 null ——
 * 调用方回退 keep-both,宁多记不误删。
 */
export function parseConflictVerdict(raw: string, validIds: readonly string[]): ConflictPlan | null {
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
  const verdict = o?.verdict
  if (verdict !== 'supersede' && verdict !== 'reinforce' && verdict !== 'keep-both' && verdict !== 'noop') return null
  const targetId = typeof o?.targetId === 'string' && o.targetId ? o.targetId : undefined
  if (verdict === 'supersede' || verdict === 'reinforce') {
    if (!targetId || !validIds.includes(targetId)) return null
  }
  const reason = typeof o?.reason === 'string' ? o.reason.slice(0, 200) : ''
  return { verdict, ...(targetId ? { targetId } : {}), reason }
}

/** 裁决的执行方案(纯决策,落盘由 HermesAdapter 执行)。 */
export interface ConflictExecution {
  /** 要删除的旧记忆 id(supersede 才有) */
  deleteIds: string[]
  /** 是否照常存入新记忆 */
  storeIncoming: boolean
  /** reinforce 的目标与加分(封顶 100 由执行方按当前值计算) */
  boostTargetId?: string
  boostAmount: number
}

/** 把裁决转成执行方案。targetId 缺失时防御性降级: supersede 只存不删,reinforce 不存不涨。 */
export function applyConflictPlan(plan: ConflictPlan): ConflictExecution {
  switch (plan.verdict) {
    case 'supersede':
      return {
        deleteIds: plan.targetId ? [plan.targetId] : [],
        storeIncoming: true,
        boostAmount: 0,
      }
    case 'reinforce':
      return {
        deleteIds: [],
        storeIncoming: false,
        ...(plan.targetId ? { boostTargetId: plan.targetId } : {}),
        boostAmount: CONFLICT_REINFORCE_BOOST,
      }
    case 'noop':
      return { deleteIds: [], storeIncoming: false, boostAmount: 0 }
    default:
      return { deleteIds: [], storeIncoming: true, boostAmount: 0 }
  }
}
