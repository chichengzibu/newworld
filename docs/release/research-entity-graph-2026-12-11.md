# 实体关系图谱记忆调研报告(inc-209 · LLM 抽取 + 图谱召回加成)

- 日期: 2026-12-11
- 范围: 实体/关系抽取、图谱溯源、召回侧图融合三个能力面
- 动机: inc-208 调研报告 §五 点名的下一个大迭代候选 —— Graphiti 完整形态(LLM NER+RE 实体关系抽取); 记忆维度对标差距收敛路径的延续
- 方法: 开源项目数据经 GitHub REST API 实时抓取(2026-12-11T15:58Z), 论文元数据经 arXiv API 实时抓取; 机制描述以论文/官方 README 为准, 标注为「论文口径」的内容未经本地复现验证

## 一、开源与工业现状(GitHub API 实时数据, 2026-12-11)

| 项目 | Stars | 最近推送 | 定位 | 可取机制 |
|---|---|---|---|---|
| getzep/graphiti | 33474 | 2026-12-11 | Agent 实时知识图谱引擎(Zep 图引擎) | LLM NER+RE 抽取; 混合检索(semantic + keyword + graph traversal); episodes 溯源; 边带时间有效窗口 |
| mem0ai/mem0 | 70359 | 2026-12-11 | Agent 记忆层基础设施 | 仓库已重组(monorepo + mem0-ts); 旧 graph_memory 子路径 404 —— 图记忆能力并入主包, TS 生态一等公民 |
| topoteretes/cognee | 33956 | 2026-12-11 | Agent 记忆 SDK(图+向量) | 认知架构式记忆管线; inc-207 的 org 勘误已在 inc-208 报告更正, 本轮持续取数成功 |
| letta-ai/letta | 25717 | 2026-10-18 | 有状态 Agent 平台(MemGPT 系) | 记忆分层 + 上下文换页(本轮不取, 见 §五) |
| getzep/zep | 5043 | 2026-12-04 | Zep 平台示例仓 | 双时间轴 + 图引擎的落地范式 |

Graphiti README 机制原文(对照口径):

- "Query across time, meaning, and relationships with hybrid retrieval (semantic + keyword + graph traversal)" —— 本项目本轮补齐的正是 graph traversal 这一召回维度
- 边 = "Triplets (Entity → Relationship → Entity) with temporal validity windows" —— 与 inc-208 双时间轴语义同构, 本轮直接复用
- "Every entity and relationship traces back to the episodes (raw data) that produced it" —— 溯源纪律; 本项目以「提及式回填」落地(实体名出现在哪条事实 → 溯源该事实来源记忆)
- graphiti_core 源码中抽取 prompt 独立成目录(prompts/) —— 「抽取质量」是此类引擎的核心资产, 评测管线是后续批次(§五)

生态信号(同日 search 'graph memory agent' 按 stars, 实时快照):

| 项目 | Stars | 信号 |
|---|---|---|
| DeusData/codebase-memory-mcp | 49919 | 代码库记忆 MCP 服务 —— 记忆服务正在 MCP 化 |
| TencentCloud/TencentDB-Agent-Memory | 31456 | 云厂商入场 Agent 记忆 |
| memgraph/memgraph | 4698 | 图数据库作为 Agent 记忆通用底座 |
| doobidoo/mcp-memory-service | 2205 | MCP 记忆服务 |
| NirDiamant/Agent_Memory_Techniques | 1171 | Agent 记忆技术合集 —— 机制扩散的风向标 |

判断: 实体关系图谱记忆已不是 Zep 独家机制, 云厂商与 MCP 生态均已入场; 上一轮时序搜索出现的早期项目群(kektordb/yantrikdb/synapse/graphzep 等, 见 inc-208 报告)本轮已退出搜索头部 —— 生态集中度在上升. 对启示: 自研 TypeScript 原生实现 + 深度绑定自有记忆栈(而非依赖外部图引擎)是正确路线, 与 mem0-ts/graphzep 的 TS 化趋势同向.

## 二、学术实现(arXiv API 实时数据, 2026-12-11)

| 论文 | 发表 | 与本迭代的关系 |
|---|---|---|
| Zep: A Temporal Knowledge Graph Architecture for Agent Memory (2501.13956) | 2025-01-20 | inc-208 已融合其双时间轴基础; 本轮在其事实层之上加实体/关系层 —— Zep 论文口径中图才是事实语义的载体 |
| From Local to Global: A Graph RAG Approach to Query-Focused Summarization (2404.16130) | 2024-04-24 | 社区检测 + 分层摘要是下一迭代候选(§五); 本轮先落地其实体/关系地基 |
| Memanto: Typed Semantic Memory with Information-Theoretic Retrieval for Long-Horizon Agents (2604.22085) | 2026-04 | 类型化语义记忆 + 信息论检索; 与本项目「结构化记忆优于全量注入」路线同向 |
| TechRAG: Evidence-Gated Multimodal Agentic RAG for Technical Literature Reasoning (2606.01613) | 2026-06-01 | 证据门控 RAG; 「每条知识可回溯到证据」的纪律与本轮 provenance 设计一致 |

## 三、本项目现状盘点(代码实查)

迭代前已有(inc-207/208 及更早):

- 双时间轴事实层: TemporalGraph 内核 + TemporalFactStore(500 容量, 失效而非删除, as-of 可回放)
- 融合检索: 指数半衰期 30d + 词面/重要度/新鲜度/语义四因子; 召回侧乘性时效调整(×1.15/×0.9)
- 写入冲突闸(mem0 对齐四值裁决) + 反思合成 + N1-N3 持久化纪律簇

缺口(本迭代要补的):

1. 事实仍是「原子文本」, 无实体/关系结构 —— 「谁负责什么」「A 和 B 什么关系」类问题只能靠词面碰运气
2. 跨记忆实体无同一性: 同一实体在多条记忆中出现没有统一身份, 溯源无法聚合
3. 召回缺图侧信号: Graphiti 混合检索三维度中, 本项目只有 semantic + keyword 两维

## 四、本迭代方案(inc-209 范围)

### ① 实体关系图谱纯函数内核(electron/hermes/EntityGraph.ts)

- 确定性实体 id: 'ent_' + FNV-1a(归一化名) —— 重启稳定, 关系引用不断链
- 名归一化(小写/去首尾/折叠内部空白)精确匹配合并; 本轮不做模糊消歧(§五)
- 关系键 = from|to|label; 双时间轴有效性(validFrom/validUntil, 复用 inc-208 语义); 溯源 factId 指向时序事实; 置信度钳制 [0,1]
- 去重合并: 仍有效 → 溯源更新至最新事实 + 置信度取高; 已失效 → 再立(重新激活)
- 查询匹配纪律: ASCII 名走词边界正则(防 'ai' 命中 'said' 类子串误报), CJK 名走包含匹配; 名长度 < 2 的实体不参与命中
- 容量常量: 实体溯源 sourceIds 每实体 10(保留最早); 实体总容量 300; 关系总容量 1000; 已审事实 2000

### ② 图谱存储(electron/hermes/EntityGraphStore.ts)

- N1-N3 纪律与 MemoryVectorStore/TemporalFactStore 同款: 写队列 + debounce 500ms + 原子 rename + 构造先载后写
- 路径 userData/hermes-memory/entity-graph.json(schema v1) —— 与 vector-cache/temporal-facts 同目录, 语义记忆簇三件套齐备
- 淘汰纪律: 实体按 mentionCount 升序 → lastSeenAt 升序淘汰(提及最少者先走); 关系按 validFrom 升序淘汰(最老先走); 已审 id 最旧先走(防重复审有界)
- 加载期完整性过滤: 坏条目跳过, 坏文件/版本不符按空图谱继续, 不毒化不崩溃
- 不断链承诺的诚实口径: 确定性 id 保证重启不断链; 容量淘汰是有界性行为, 被淘汰实体的关系引用由下次合并剪枝收尾 —— 图谱是派生索引, 完整事实历史在时序事实层(inc-208), 本层允许有损收敛

### ③ LLM 抽取管线(MemoryDistiller.extractGraphFacts + HermesAdapter.buildEntityGraph)

- 空闲窗驱动(调度器 reflect 阶段之后), 不在写入热路径 —— LLM 时延/失败不进写入链
- 材料 = 时序事实层中尚未审过的当前有效事实; 批次数 < 3 → noRun; 单批 ≤ 20(GRAPH_BATCH_CAP)
- 严格 JSON 提示词(中英) + 防御解析(parseGraphExtraction): 非法 JSON/缺字段/越界下标全部安全降级
- 无 LLM / 抽取失败 → 静默降级且不标已审(下次可重审); 抽取成功但为空 → 仍标已审(防重审有界)
- 提及式溯源回填: 抽取实体名出现在批次事实文本中 → 链接该事实的来源记忆(首个命中即止, 溯源有界) —— Graphiti episodes/provenance 同精神
- 召回侧: 查询命中实体名 → 记忆溯源(sourceIds)含该实体 → ×1.2 乘性加成(在 inc-208 时效调整之后重排); 空图谱/无命中零成本穿速; 异常回退前一步排序

### ④ 调度器接线(electron/hermes/MemoryCuratorScheduler.ts)

- 图谱阶段为增量阶段(与 evolve/reflect 同款): 失败只记日志, 不计入策展退避, 不改变本轮 ran
- CuratorRunReport.graph 仅在本轮 ran 且图谱 ran 时上报 {entities, relations}

### ⑤ 测试(tests/unit/entity-graph-*.test.ts 三文件)

- 内核 36 例: 解析防御 12 例/合并去重剪枝/邻域遍历(跳数/环/仅有效)/查询边界('ai' vs 'said')/溯源封顶
- 存储 13 例: 持久化往返/悬空引用防御/幂等收敛(重应用不重复)/已审标记容量/坏文件三态防御/容量淘汰确定性
- 接线 10 例: 新事实不足闸/抽取失败不标已审/异常 fail-open/提及式溯源/批量上限/召回 smoke/调度器增量阶段四态
- 测试抓出两个真实实现 bug: 实体/关系容量淘汰的排序方向与文档承诺相反(实现保留了最该淘汰的对象) —— 本轮一并修正

## 五、本轮不做(诚实记录)

- 社区检测与分层摘要(GraphRAG): 实体簇需先积累到规模, 摘要依赖 LLM 批量且需质量评测 —— 下一迭代候选
- LLM 抽取质量评测: 本轮只验证接线正确性, 未评测抽取的精确率/召回率; Graphiti 将抽取 prompt 视为核心资产, 评测管线(标注集 + 回归)是后续批次
- 模糊消歧(别名/同名归并): 精确匹配是保守起点, 别名表与嵌入相似度消歧是后续迭代
- 工具面/UI 暴露(图谱查询作为内置工具): 新增攻击面, 须同批更新攻击面盘点目录 —— 与 inc-208 as-of 工具面同一纪律
- MemGPT 式上下文换页: 与 inc-207/208 §五 同一判断(依赖上下文预算重构)
- 团队级记忆共享: 商业化/社区面, 按策略排除

## 六、验证计划

- 新增单测三文件共 59 例(内核 36 + 存储 13 + 接线 10); 记忆簇 25 文件 312 例回归全绿
- 既有门禁全量: 双 tsconfig vue-tsc, eslint 变更文件, 攻击面目录守卫(5/5 —— 本轮无新工具面), 构建门禁, 全量 Vitest(基线 5898 passed / 0 failed / 466 files / 32 skip)

## 参考(实时抓取元数据)

- GitHub API: repos/getzep/graphiti, repos/getzep/zep, repos/mem0ai/mem0, repos/topoteretes/cognee, repos/letta-ai/letta, search/repositories?q=graph+memory+agent
- arXiv API: 2501.13956, 2404.16130, 2604.22085, 2606.01613
- 原始抓取快照: .tmp-build-logs/inc209-research-raw.json + inc209-research-refetch.json(gitignored, 本地留存)
- 本地代码: electron/hermes/(EntityGraph, EntityGraphStore, MemoryDistiller, HermesAdapter, MemoryCuratorScheduler)
