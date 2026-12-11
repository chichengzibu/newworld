# 图感知召回融合调研报告(inc-214 · 社区层召回侧融合)

- 日期: 2026-12-12
- 范围: 召回侧融合 phase 1 —— 社区层参与召回排序(GraphRAG 社区感知), 纯乘性调整, 不动召回契约
- 动机: inc-213 基线结论「实体层已够好(F1 0.933) → 召回侧融合质量前置条件具备」。代码实查发现召回侧已有四因子融合(词面/重要性/时效/语义) + 时序调整(inc-208, ×1.15/×0.9) + 实体命中加成(inc-209, ×1.2), 真正的缺口是社区层(inc-210)只被只读工具消费, 完全不参与召回排序
- 方法: 开源项目数据经 GitHub REST API 实时抓取(2026-12-12 本地凌晨), 论文元数据经 arXiv API 实时抓取并复核标题; 架构盘点以代码实查为准(MemoryRetrieval.ts / HermesAdapter.recall / CommunityStore / GraphCommunity)

## 一、开源与工业现状(GitHub API 实时数据, 2026-12-12)

| 项目 | Stars | 最近推送 | 定位 | 可取机制 |
|---|---|---|---|---|
| MemTensor/MemOS | 12622 | 2026-12-11 | Agent 记忆操作系统(分层记忆调度) | 本次搜索最高星记忆项目 —— 记忆调度与生命周期管理的对标对象; 其记忆分层(即时/长期/参数)与本项目文本层+图谱层+时序层的派生索引分层可对照, 列入后续观察 |
| caura-ai/caura | 579 | 2026-12-11 | 图记忆 agent(inc-213 搜索同现) | 图结构参与 agent 记忆的产品化样本 |
| bibinprathap/VeritasGraph | 327 | 2026-12-08 | 图验证/图检索方向 | 图检索质量验证思路 —— 与本项目「乘性调整 + fail-open」的稳健路线互补, 列入后续观察 |
| quarqlabs/argus | 294 | 2026-06-09 | 混合检索(词面+向量+图) | 三路混合检索的工程样本 —— 本项目 RRF(词面+向量) + 图乘性调整是其简化形态 |
| Uranid/mnem | 264 | 2026-08-03 | agent 记忆 | 记忆产品生态持续性样本 |
| NVIDIA/context-aware-rag | 95 | 2026-10-20 | 上下文感知 RAG(NVIDIA 官方) | 检索上下文工程 —— 内容侧融合(摘要注入 prompt) phase 2 的参考系 |
| sqliteai/sqlite-memory | 134 | 2026-11-01 | SQLite 记忆 | 本地优先记忆栈 —— 与本项目本地优先路线同向 |

搜索 'knowledge graph retrieval agent' / 'GraphRAG community summary' / 'hybrid retrieval memory agent'(stars 降序)三连抓的关键信号: 'GraphRAG community summary' 精确搜索返回的仓库星数全部 ≤7(最高 turbograph 7★, 其余 0-1★) —— 社区摘要检索没有独立产品品类, 与 inc-212/213 的「评测内建于记忆栈」「管线级评测是空白」结论同构: 社区层召回融合是头部记忆栈(mem0/graphiti/cognee 均 2026-12-11 活跃推送)内部能力而非独立服务, 本项目走同路线。

## 二、学术实现(arXiv API 实时数据, 2026-12-12)

| 论文 | 发表 | 与本迭代的关系 |
|---|---|---|
| HippoRAG: Neurobiologically Inspired Long-Term Memory for LLMs (2405.14831v3) | 2024-05 | 实时验证(标题复核): 知识图谱上的个性化 PageRank 做单步多跳检索 —— 其邻接扩展依赖关系质量; 本基线关系 F1 0.139(标签词表不匹配 + 主语漂移, 9b 对 5 条 golden 关系抽出 12 条仅 1 命中)正是「关系邻接扩展暂不可行」的实证 —— 社区聚类只依赖实体层(F1 0.933), 在当前关系质量下稳健, 故本迭代选社区邻接而非关系邻接 |
| From Local to Global: A Graph RAG Approach to Query-Focused Summarization (GraphRAG, 2404.16130v2) | 2024-04 | 实时验证(标题复核): 社区摘要回答全局性问题 —— 本项目社区层(确定性标签传播, 与 GraphRAG 社区层级同构)本步让社区结构参与召回排序; 内容侧(摘要文本注入召回输出)属 phase 2 |
| EngramRAG: Dynamic Usage-Weighted Topology and Synaptic Consolidation for Multi-Hop Agentic Memory (2609.32049v1) | 2026-09 | 摘要实时抓取(补试成功): 动态使用加权拓扑 + 突触巩固的多跳 agent 记忆 —— 图感知检索同域; 其「使用加权」与本项目召回反馈留痕(recordRecall → 策展 importance 修正)可对照, 列入后续观察 |
| The Right Fact, the Wrong Decision: SciValidityBench for Scientific Agent Memory (2610.34767v1) | 2026-10 | 摘要实时抓取(补试成功): 科学 agent 记忆的事实有效性 —— 「对的事实, 错的决策」与本项目 golden 集 + 质量评分路线同题, 列入后续观察 |

诚实披露: 第三组 arXiv 搜索('graph retrieval' + 'agent memory' 最新提交)首次抓取命中限流(HTTP 429), 单次补试成功 —— EngramRAG/SciValidityBench 两篇已入表; 全部论文均经实时抓取, 锚论文另复核标题, 无猜测 id 入报(继承 inc-210/212/213 勘误纪律)。

## 三、现状盘点(代码实查)

**召回管线全景**: ChatManager(聊天注入, 阈值 0.7) / AgentDispatchCoordinator / LlmAgentBrain(经 HermesAdapter.recall 渲染字符串) → HermesAdapter.recall 单一入口 → 关键词路(KeywordRetriever 中文 bigram, stub 伪向量下强制开) + 向量路(真 embedding, contentHash 自校验缓存) → RRF 融合(k=60, 只看排名不看分数) → inc-208 时序调整(仍有效事实来源 ×1.15 / 仅剩失效 ×0.9) → inc-209 实体命中加成(查询命中实体名 → 记忆溯源含该实体 → ×1.2) → topK 截断 → 召回反馈留痕(参与策展 importance 修正)。

**缺口定位**: 社区层(CommunityStore, inc-210: 确定性社区 + 指纹驱动增量摘要)只被 memory_community 只读工具消费 —— 召回排序完全不感知社区结构。图谱邻接扩展(查询实体的关系邻居 → 对应记忆)同样缺位。

**为什么是社区邻接而不是关系邻接**(基线实数驱动): 实体层 F1 0.933(中英混合/纯英文双满分, 跨会话场景仅 2 个伪实体)—— 实体溯源可信; 关系层 F1 0.139 —— 关系对与标签都不稳(9b 把「New World --技术栈--> Electron」抽成「我 --使用--> Electron」)。关系邻接扩展会放大这层噪声; 社区聚类只依赖实体成员关系, 不依赖关系标签, 是当前质量下唯一稳健的图扩展路径。

**为什么是排序侧而不是内容侧**: 内容侧(社区摘要文本注入召回输出/prompt)改变召回契约与 prompt 注入链路, 且摘要质量(grounding 0.359)尚未到可注入水平; 排序侧是纯乘性调整, 与 inc-208/209 同构(独立 try/catch, fail-open), 零契约变更。

## 四、本迭代方案(inc-214 范围)

### ① 内核: 社区层召回证据集(electron/hermes/GraphCommunity.ts)
- `communityCoMemberBoosts(communities, queryEntityIds, memoryIndex)` —— 纯函数, 确定性, 不变更输入;
- 正交信号口径: 记忆进入证据集当且仅当「来源实体之一与某查询命中实体同属一个社区, 且自身来源实体均不是查询直接命中实体」—— 直接命中已由 ×1.2 加成, 邻接只补直接证据未覆盖的部分, 同一信号不叠加两次;
- `COMMUNITY_QUERY_BOOST = 1.1` —— 阻尼排序: 直接实体命中 1.2 > 社区邻接 1.1 > 无图证据;
- 空社区/无命中/空索引 → 空集(零成本穿速)。

### ② 接线: HermesAdapter.recall 社区层调整步骤
- inc-209 实体加成块之后新增独立 try/catch 步骤(同 inc-208/209 模式: 异常回退前一步排序, 绝不阻塞召回主链);
- 证据集内记忆 ×1.1 后重排序; 无证据零成本。

### ③ 测试(6 例)
- 内核单测 5 例(graph-community.test.ts): 基础邻接+直接命中排除 / 多社区多命中去重 / 空输入与无命中穿速 / 不可变纪律 / 常数阻尼区间;
- 接线 1 例(community-wiring.test.ts): 种子接线(3 记忆 + 3 实体 + 1 社区, 绕开 LLM)效果级断言 —— 证据集恰为 {cw-rc-3}(直接命中 cw-rc-1/cw-rc-2 不重复计分) + 召回主链不被乘性调整破坏。

### ④ 门禁影响面
无新工具面 / 无新 IPC / 无 BUILTIN_TOOLS 变化, 目录守卫不受影响; 召回契约(Memory[] 返回)零变更; 全量计数位移 +6 例(无新文件)。

## 五、本轮不做(诚实记录)

- 关系邻接扩展(1-hop / PageRank 式 HippoRAG 路线): 关系 F1 0.139 未达标, 待语义别名匹配或关系抽取改进后重启;
- 内容侧融合(社区摘要文本注入召回输出/prompt): phase 2, 契约变更需单独设计 + 摘要 grounding 质量达标(当前 0.359);
- 社区摘要质量闸(按摘要 quality score 决定是否参与): 待自动门禁阈值积累(需 2-3 个基线点);
- 召回侧 A/B 实测(在线召回提升证据): 需任务级评测设施(MemoryAgentBench/DC-Bench 口径), 远期;
- 质量自动门禁阈值 / 产品决策待办 / 签名: 延续 backlog。

## 六、验证计划

- 内核单测 5 例 + 接线 1 例先行绿; vue-tsc 双配置 0 错; eslint 4 改动文件 0 错;
- 全量 Vitest 回归, 计数位移 +6 例(预期 6058 passed / 0 failed / 476 文件 / 36 skip), 以实际运行输出为准入报台账。

## 参考(实时抓取元数据)

- GitHub: .tmp-build-logs/inc214-research-raw.json(3 组搜索, stars 降序)
- arXiv: .tmp-build-logs/inc214-arxiv-raw.json(HippoRAG 2405.14831v3 / GraphRAG 2404.16130v2 实时验证 + 补试 EngramRAG 2609.32049v1 / SciValidityBench 2610.34767v1)
- 基线依据: docs/release/memory-quality-baseline-v1.json(inc-213 真实模型基线)
- 前序: research-live-memory-baseline-2026-12-12.md(inc-213)/ research-memory-quality-2026-12-12.md(inc-212)
