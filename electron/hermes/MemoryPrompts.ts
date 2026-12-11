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

/** 图谱抽取 system 提示词(inc-209 Graphiti 式 NER+RE 融合; inc-213 自 MemoryDistiller 逐字迁移; inc-216 契约 v2: 第一人称锚点/谓词规范/否定纪律/更新关系 —— golden v2 前后实测驱动)。 */
export const GRAPH_EXTRACT_SYSTEM_PROMPT = `
你是知识图谱抽取器。从编号事实记忆中抽取实体与关系。

只输出一个 JSON 对象, 不要任何其他文字:
{"entities":[{"name":"实体名","kind":"类别"}],"relations":[{"from":"实体A名","to":"实体B名","label":"关系","confidence":0.9,"factIndex":0}]}

规则:
- kind 只能是: person(人员)/tool(工具)/project(项目)/place(地点)/org(组织)/concept(概念)/other(其他)
- 实体名是短名词(≤ 12 字), 必须在事实文本中出现或明显指代, 不要虚构
- 第一人称: 「我/本人/me」一律解析为实体「用户」(kind person), 代词本身不作为实体名; 用户的事实照常记录(如 用户--使用-->工具)
- 关系是短动词短语(≤ 8 字), 谓词简洁规范(如 成员/负责/拥有/依赖/技术栈/构建/使用), 压缩句面形式(如「是…的所有者」→ 拥有,「正在用」→ 使用); 同一关系在本批内用同一标签
- 否定不抽: 句中出现 不再/没有/从不 时, 不为该对象抽正向关系(如「不再使用 X」不产生 X 的正向关系)
- 状态更新: 句中出现 改为/换成/迁移到 时, 抽新状态关系(X--关系-->新对象); 原状态若同句断言则一并抽出 —— 两者都是曾成立的事实, 不互相覆盖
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

/** 关系语义裁决 system 提示词(inc-215, LLM-as-judge 关系语义匹配; MT-Bench 2306.05685 一脉的裁决纪律: 明确规则 + 不许猜测)。 */
export const RELATION_JUDGE_SYSTEM_PROMPT = `
你是关系语义裁决器。下面给出两组关系: 集合 A = 模型从记忆中抽取的关系, 集合 B = golden 参考关系。
对集合 A 中的每条关系, 判断它是否与集合 B 中某条关系语义等价 —— 即两者是否记录了同一个事实。

只输出一个 JSON 对象, 不要任何其他文字:
{"matches":[{"extracted":0,"golden":1}]}

规则:
- extracted/golden 是下面两组关系的编号(各自从 0 开始)
- 语义等价: 两端指向同一实体, 方向一致, 且关系含义成立
- 标签措辞可以不同(如「使用」与「技术栈」可能描述同一事实), 但主语或宾语指向不同事物时不等价
- 一对一分配: 每条 golden 关系最多被匹配一次; 每条抽取关系最多出现一次
- 集合 A 中某条关系与集合 B 任何关系都不等价时, 不要把它放进 matches
- 没有任何等价关系时返回 {"matches":[]}
- 不要猜测: 只有明确记录同一事实时才输出匹配
`

/**
 * 关系语义裁决 user 载荷(inc-215)。
 * 集合 A = 模型抽取关系(0 起编号), 集合 B = golden 参考关系(0 起编号);
 * 关系行格式与社区摘要载荷同款(from --label--> to), 裁决模型看到一致的箭头记法。
 */
export function buildRelationJudgeUserPrompt(
  extracted: ReadonlyArray<{ from: string; to: string; label: string }>,
  golden: ReadonlyArray<{ from: string; to: string; label: string }>,
): string {
  const lines: string[] = ['## 集合 A: 抽取的关系']
  if (extracted.length === 0) lines.push('(无)')
  extracted.forEach((r, i) => lines.push(i + '. ' + r.from + ' --' + r.label + '--> ' + r.to))
  lines.push('## 集合 B: golden 关系')
  if (golden.length === 0) lines.push('(无)')
  golden.forEach((r, i) => lines.push(i + '. ' + r.from + ' --' + r.label + '--> ' + r.to))
  return lines.join('\n')
}
