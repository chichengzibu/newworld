# 深度记忆查询工具面调研报告(inc-211 · MemGPT 式可调用记忆面暴露)

- 日期: 2026-12-12
- 范围: 实体图谱查询、社区摘要查询、时序事实回放三个能力面暴露为模型可调用工具
- 动机: inc-209/210 调研报告 §五 点名的「工具面/UI 暴露」候选 —— inc-208/209/210 已分别落地时序事实层、实体图谱、社区摘要, 但三者都停留在召回侧隐式消费(时效乘性调整/召回加成/存储), 模型无法显式回答「谁和什么有什么关系」「这些实体分属哪些主题」「这条记忆以前是什么」类结构问题。MemGPT 的核心洞见: 记忆能力必须成为模型可主动调用的工具面, 而不是只靠检索碰运气
- 方法: 开源项目数据经 GitHub REST API 实时抓取(2026-12-11T16:26Z UTC, 即本地 12-12 00:26), 论文元数据经 arXiv API 实时抓取; 机制描述以论文/官方 README 为准, 标注为「论文口径」的内容未经本地复现验证

## 一、开源与工业现状(GitHub API 实时数据, 2026-12-12)

| 项目 | Stars | 最近推送 | 定位 | 可取机制 |
|---|---|---|---|---|
| letta-ai/letta | 25717 | 2026-10-18 | MemGPT 官方延续项目(有状态 agent 记忆框架) | core memory tools 形态: 记忆操作暴露为模型可调用工具 —— 本迭代三个工具同路线(论文口径, 见诚实披露) |
| mem0ai/mem0 | 70359 | 2026-12-11 | Agent 记忆层(抽取+检索) | 记忆操作全面 API/工具化, 检索与记忆工具平权 —— 「查询面应可调用」判断的工业佐证 |
| getzep/graphiti | 33477 | 2026-12-11 | Agent 实时知识图谱引擎 | as-of/时间有效语义是一等维度 —— 时序回放工具(memory_timeline)对齐此维度 |

诚实披露(抓取限制):

- Letta 现行 README 已重构为精简形态(仅定位陈述 + Letta Cloud 入口), 原 server 目录下的工具路径实时验证返回 404 —— 「core memory tools」形态以 MemGPT 论文(2310.08560)与历史文档为准, 本报告标注为「论文口径」;
- GitHub code-search API 因令牌 scope 返回空结果, 无法取 letta/mem0 现行源码中的工具命名证据;
- graphiti 星数 33474→33477(对比 inc-209 快照)、microsoft/graphrag 37004★(inc-210 快照)引为栈上下文。

判断: 记忆栈头部(letta/mem0 系)已把「模型可调用记忆工具」作为标配形态 —— 记忆不是只被检索喂给模型, 而是可被模型主动打理; 时间有效维度(graphiti/Zep 系)也在从排序因子走向可查询语义。本项目 inc-208/209/210 完成了存储与召回侧, 本迭代补上最后一块 —— 工具面。

## 二、学术实现(arXiv API 实时数据, 2026-12-12)

| 论文 | 发表 | 与本迭代的关系 |
|---|---|---|
| MemGPT: Towards LLMs as Operating Systems (2310.08560v2) | 2023-10-12 | 本迭代机制蓝本(实时验证标题与版本): 把记忆管理当作 OS 页面管理问题, 核心是模型经函数调用主动读写记忆; 本迭代三工具把派生索引(图谱/社区/时序)暴露为同一可调用面 |
| From Local to Global: A Graph RAG Approach to Query-Focused Summarization (2404.16130, 引自 inc-210) | 2024-04-24 | 社区层价值出处: 全局问题经社区摘要回答 —— memory_community 即该价值的工具面 |
| Zep: A Temporal Knowledge Graph Architecture for Agent Memory (2501.13956, 引自 inc-208) | 2025-01-20 | as-of 检索语义: 时间有效可查询而非仅排序因子 —— memory_timeline 对齐此口径 |

## 三、本项目现状盘点(代码实查)

迭代前已有(inc-207..210):

- 融合检索 + 冲突闸 + 反思合成(inc-207); 双时间轴事实层 + 失效回放 + 时效调整(inc-208)
- 实体关系图谱: 确定性实体 id + LLM 抽取 + 提及式溯源 + ×1.2 召回加成(inc-209)
- GraphRAG 式社区层: 确定性社区检测 + LLM 社区摘要 + 指纹增量(inc-210)

缺口(本迭代要补的):

1. 图谱/社区/时序事实都只有召回侧隐式消费 —— 模型没有显式查询面, 结构问题只能靠召回碰运气
2. 溯源链条断点: 召回命中记忆后模型无法主动展开「该实体还有什么关系」, 也无法顺藤摸瓜转读来源记忆
3. as-of 回放能力只影响排序(时效乘性调整), 无法回答「某时刻哪些事实成立」

## 四、本迭代方案(inc-211 范围)

### ① memory_graph(electron/agent/tools/MemoryGraphTool.ts)

- 参数: query(≤50 字)/ hops(1|2)/ includeInvalidated(默认 false)
- 链路: detectQueryEntities 检测查询实体 → neighborhood 展开邻域(默认只连仍有效关系) → 按实体输出关系行(有效状态/置信度/溯源 factId/溯源记忆 id)与跳邻居
- 上限: 实体命中 ≤5 / 关系行 ≤40 / 邻居名 ≤20 / 溯源 id ≤5(供模型转 memory_read 链式读取)
- 诚实错误: 空图谱如实报「图谱还是空的」; 查询零命中报「可能只是尚未构建」并指向 memory_read —— 每个死路都指向下一个工具

### ② memory_community(electron/agent/tools/MemoryCommunityTool.ts)

- 参数: entity(可选)/ limit(默认 3, 上限 5)
- 给实体名 → 成员反查其参与的社区摘要(按最近更新排序); 不给 → 列出最近更新的摘要(探索模式)
- 诚实错误: 实体未被任何社区摘要收录时指向 memory_graph; 存储为空如实报尚未生成

### ③ memory_timeline(electron/agent/tools/MemoryTimelineTool.ts)

- 参数: memoryId(必填)/ at(可选, ms 时间戳)
- 返回该来源记忆派生的全部时序事实(含已失效 —— as-of 回放的数据基础); 按 validFrom 升序, 上限 20
- 三态状态标签: 已废止(invalidatedAt)/ 已失效(被取代, validUntil)/ 当前有效; at 给定时逐条标记 [该时刻成立]/[该时刻不成立] —— 左闭右开区间代数与内核同口径(validFrom null 按 observedAt 处理)

### ④ 共同纪律(三工具)

- 全只读: requiresPermission:false + sideEffect:false + DEFAULT_PERMISSIONS 登记 auto —— 纯读派生索引, 与 memory_read 同威胁模型; 不登记 auto 会重现 load_skill 当年的坑(确认框把查询面废掉, headless 直接被拒)
- 不可信内容: 实体名/关系标签/社区标题与摘要/事实正文都属攻击者可写面(LLM 从用户内容抽取/归纳) —— 回显前一律 neutralizeUntrustedDelimiters 中和定界符(inc-190 同族, 只中和不套语义包装块)
- 上限设计与渐进披露同源: 不限的话一次查询灌满上下文, 与「全塞进 prompt」没有区别
- 注册面: BUILTIN_TOOLS 38→41; 攻击面盘点目录同批更新(工具面清单 1:1 / 表面 13 入口点/防御机制/测试证据)

### ⑤ 测试(tests/unit/memory-knowledge-tools.test.ts, 17 例)

- 元数据形状 ×3 / ToolGate 档位判定 auto ×3
- 图谱: 空图谱/命中/未命中/失效关系可见性/命中超上限截断/2 跳/定界符中和/缺参/超长
- 社区: 空存储/实体命中/列表降序/limit/未被收录
- 时序: 缺参/无事实/三态标签/at 标记

## 五、本轮不做(诚实记录)

- 召回侧融合(社区摘要进检索): 属召回语义变更, 须先有摘要质量评测 —— 与 inc-209/210 点名的抽取质量评测同批
- 抽取/摘要质量评测: 本轮只暴露查询面, 派生内容(图谱/社区/时序事实)的忠实度未评测
- 层次社区(RAPTOR/Leiden 层级): inc-210 §五 已列, 本轮不变
- UI 可视化(图谱面板等): 工具面先行, UI 暴露另批
- MemGPT 式换页: 与 inc-207/208/209/210 §五 同一判断

## 六、验证计划

- 新增单测一文件 17 例; 记忆簇与相关消费者 33 文件 417 例回归全绿, ToolGate 50 例与攻击面目录守卫 5 例另批全绿
- 既有门禁全量: 双 tsconfig vue-tsc, eslint 变更文件, 攻击面目录守卫(5/5 —— 工具面清单与 BUILTIN_TOOLS 1:1 恢复), 构建门禁, 全量 Vitest(基线 6000 passed / 0 failed / 472 文件 / 32 skip → 预期 6017)

## 参考(实时抓取元数据)

- GitHub API: repos/letta-ai/letta, repos/mem0ai/mem0, repos/getzep/graphiti; code-search API 因 scope 为空(如实记录)
- arXiv API: 2310.08560v2(实时验证标题 MemGPT: Towards LLMs as Operating Systems, 发表 2023-10-12)
- Letta README 实时摘录: "Build stateful agents with memory that can learn and improve over time."(重构后精简形态)+ Letta Cloud 入口
- 原始抓取快照: .tmp-build-logs/inc211-research-raw.json(gitignored, 本地留存, 含 lettaToolsDir 404 记录)
- 本地代码: electron/agent/tools/(MemoryGraphTool, MemoryCommunityTool, MemoryTimelineTool), electron/hermes/(EntityGraph, EntityGraphStore, GraphCommunity, CommunityStore, TemporalFactStore, TemporalGraph)
