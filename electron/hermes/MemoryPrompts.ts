/**
 * New World — MemoryPrompts(Hermes 记忆管线提示词契约,单一来源)
 * ═══════════════════════════════════════════════════════════════
 * 【为什么有这个模块(inc-213)】
 * inc-213 之前, 图谱抽取 / 社区摘要的 system prompt 与 user 载荷构建
 * 内嵌在 MemoryDistiller 里 —— 生产链路与质量评测基线只能「手抄」提示词,
 * 任何漂移都会让评测结论悄悄失效。现在提示词契约(system prompt +
 * user 载荷构建器)集中到这里:
 *   · MemoryDistiller(生产策展)与 memory-quality-live(真实模型评测基线)共用同一份;
 *   · 零依赖(不 import electron/LLM 模块)—— 任何运行时与测试上下文可直接引用;
 *   · 构建器为 MemoryDistiller 既有构建逻辑的逐字迁移, 行为逐字节一致。
 *
 * 【红线】
 *   · 提示词即严格 JSON 契约 —— 解析侧 parseGraphExtraction / parseCommunitySummary 同款防御;
 *   · 改提示词 = 改契约: 必须重跑 golden 集评测(benchmarks/memory-quality/v1)再合入。
 */

/** 图谱抽取 system 提示词(inc-209, Graphiti 式 NER+RE 融合取舍; inc-213 自 MemoryDistiller 逐字迁移)。 */
export const GRAPH_EXTRACT_SYSTEM_PROMPT = `
你是知识图谱抽取器。从编号事实记忆中抽取实体与关系。

只输出一个 JSON 对象, 不要任何其他文字:
{"entities":[{"name":"实体名","kind":"类别"}],"relations":[{"from":"实体A名","to":"实体B名","label":"关系","confidence":0.9,"factIndex":0}]}

规则:
- kind 只能是: person(人员)/tool(工具)/project(项目)/place(地点)/org(组织)/concept(概念)/other(其他)
- 实体名是短名词(≤ 12 字), 必须在事实文本中出现或明显指代, 不要虚构
- 关系是短动词短语(≤ 8 字), 如: 使用/位于/负责/拥有/偏爱/属于
- from/to 必须是本次 entities 中出现的名字(字面一致)
- factIndex = 该关系溯源的事实编号(从 0 开始)
- confidence ∈ [0,1], 不确定时给 0.5
- 只抽取稳定信息: 一次性任务的临时细节不抽
- 没有可抽实体或关系时返回 {"entities":[],"relations":[]}
`

/** 社区摘要 system 提示词(inc-210, GraphRAG 式 community reports; inc-213 自 MemoryDistiller 逐字迁移)。 */
export const COMMUNITY_SUMMARY_SYSTEM_PROMPT = `
你是社区摘要器。下面是一组知识图谱实体及其内部关系, 这些实体属于同一个社区。
请为这个社区写一段摘要 —— 回答「这些实体是谁, 这一簇在讲什么」。

只输出一个 JSON 对象, 不要任何其他文字:
{"title":"社区名","summary":"一段摘要"}

规则:
- title 是短名词短语(≤ 12 字), 概括社区主题
- summary 是 2-4 句话(≤ 150 字), 描述社区里的主要实体、角色与关系
- 只归纳实体与关系中出现的信息, 不要虚构
- 信息太稀疏无法归纳时返回 {"title":"","summary":""}
`

/**
 * 图谱抽取 user 载荷(inc-213, 自 MemoryDistiller.extractGraphFacts 原构建逻辑逐字迁移)。
 * 事实从 0 开始编号(与 system 提示词 factIndex 语义一致), 每条 trim 后截断 200 字。
 */
export function buildGraphExtractUserPrompt(facts: ReadonlyArray<{ value: string }>): string {
  const lines = facts.map((f, i) => i + '. ' + (f.value ?? '').trim().slice(0, 200))
  return lines.join('\n')
}

/**
 * 社区摘要 user 载荷(inc-213, 自 MemoryDistiller.summarizeCommunity 原构建逻辑逐字迁移)。
 * 成员上限 30 / 关系上限 40(防提示词膨胀); 关系为空时显式标注 (无)。
 */
export function buildCommunityUserPrompt(
  members: ReadonlyArray<{ name: string; kind: string }>,
  relations: ReadonlyArray<{ from: string; to: string; label: string }>,
): string {
  const lines: string[] = ['## 实体']
  members.slice(0, 30).forEach((m, i) => lines.push((i + 1) + '. ' + m.name + ' (' + m.kind + ')'))
  lines.push('## 关系')
  const rels = relations.slice(0, 40)
  if (rels.length === 0) lines.push('(无)')
  for (const r of rels) lines.push(r.from + ' --' + r.label + '--> ' + r.to)
  return lines.join('\n')
}
