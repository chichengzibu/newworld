# 时序知识图谱记忆调研报告(inc-208 · 双时间轴事实层)

- 日期: 2026-12-11
- 范围: 记忆时间语义、失效历史回放、检索时效融合三个能力面
- 动机: inc-207 调研报告 §五 点名的下一个大迭代候选 —— Zep/Graphiti 式双时间轴失效; 记忆维度自评 6.0(对标 Hermes 9.5)的差距收敛路径上, 本迭代补齐「时间」这一维
- 方法: 开源项目数据经 GitHub REST API 实时抓取(2026-12-11T15:21Z), 论文元数据经 arXiv API 实时抓取; 机制描述以论文/官方 README 为准, 标注为「论文口径」的内容未经本地复现验证

## 一、开源与工业现状(GitHub API 实时数据, 2026-12-11)

| 项目 | Stars | 最近推送 | 定位 | 可取机制 |
|---|---|---|---|---|
| getzep/graphiti | 33473 | 2026-12-11 | Agent 实时知识图谱引擎(Zep 图引擎) | 双时间轴模型: 边/事实带有效区间, 新事实推翻旧事实时失效(edge invalidation)而非删除; 支持按时刻 as-of 回放 |
| mem0ai/mem0 | 70356 | 2026-12-11 | Agent 记忆层基础设施 | 两阶段写入管线(inc-207 已融合冲突闸; 本轮增量 +18 star, 持续高位) |
| topoteretes/cognee | 33955 | 2026-12-11 | Agent 记忆 SDK(图+向量) | 认知架构式记忆管线; 勘误: inc-207 记录其 404 系仓库名误写(tophat/cognee), 本轮以正确 org 取数成功, 如实记录 |
| letta-ai/letta | 25716 | 2026-10-18 | 有状态 Agent 平台(MemGPT 系) | 记忆分层 + 上下文换页(本轮不取, 见 §五) |
| getzep/zep | 5043 | 2026-12-04 | Zep 平台示例仓 | 双时间轴模型的落地示例与集成范式 |

搜索「temporal knowledge graph agent memory」按 stars 排序的生态信号(均为 100 star 以下的早期项目, 但方向高度一致):

| 项目 | Stars | 信号 |
|---|---|---|
| sanonone/kektordb | 90 | 向量检索 + 时序知识图谱混合 |
| yantrikos/yantrikdb | 85 | 时序衰减 + 矛盾检测 + 自主固化 |
| Ardha-Eco-System/synapse | 80 | FalkorDB + Graphiti 自托管组合 |
| vbcherepanov/total-agent-memory | 79 | 面向编码 Agent(Claude Code/Codex CLI/Cursor)的本地时序记忆 |
| aexy-io/graphzep | 28 | Zep 论文的 TypeScript 实现 —— 非 Python 生态对此时序机制有真实需求 |

判断: 时序知识图谱记忆已从 Zep 独家机制扩散为生态共识; 本项目以 TypeScript 原生实现该机制(而非依赖 Python 图引擎), 与 graphzep 同向但深度绑定自有记忆栈。

## 二、学术实现(arXiv API 实时数据, 2026-12-11)

| 论文 | 发表 | 与本迭代的关系 |
|---|---|---|
| Zep: A Temporal Knowledge Graph Architecture for Agent Memory (2501.13956) | 2025-01-20 | 本迭代的机制蓝本: 双时间轴(知识时间轴 valid_at/invalid_at + 摄入时间轴 created_at/expired_at)、边失效、as-of 检索; 论文口径: 在 DMR 与 LongMemEval 上超过全上下文基线且延迟更低 |
| Less Context, More Accuracy: A Bi-Temporal Memory Engine for LLM Agents (2606.09900) | 2026-06-05 | 直接验证本迭代设计假设: 双时间轴 + 精简检索上下文优于全历史注入 —— 与本项目「事实层只做时效调整、不改召回主体」的克制路线同向 |
| Generative Agents (2304.03442) | 2023-04-07 | 检索三分(recency/importance/relevance)已在 inc-207 融合; 本轮的时效因子可视为 recency 维的「语义化升级」(从年龄衰减升级为有效性判定) |
| GroupChat-Bench (2406.13144) | 2024-06-19 | 长期对话理解基准, 作为未来迭代评测参考 |

## 三、本项目现状盘点(代码实查)

迭代前已有(inc-207 及更早):
- 融合检索评分: 指数半衰期 30d + 词面/重要度/新鲜度/语义四因子(MemoryRetrieval.ts)
- 写入冲突闸: mem0 对齐的四值裁决, supersede 执行 = 删除旧记忆(MemoryConflict.ts + HermesAdapter.conflictGate)
- 反思综合: 记忆簇归纳为高阶洞察(MemoryReflection.ts)
- 文本真源 HermesMemory + 向量层 MemoryVectorStore(N1-N3 持久化纪律)

缺口(本迭代要补的):
1. supersede 删除旧记忆后历史不可回放 —— 「用户以前用什么」无法回答
2. 检索无法区分「仍成立的事实」与「已被取代的旧事实」, 只靠年龄衰减
3. 无任何按时刻(as-of)回放能力

## 四、本迭代方案(inc-208 范围)

### ① 双时间轴纯函数内核(electron/hermes/TemporalGraph.ts)
- TemporalFact: 知识时间轴 [validFrom, validUntil) + 系统时间轴 observedAt/invalidatedAt
- 区间代数: 左闭右开成员判定, null 端点取 -∞/+∞
- 状态标记检测: 高精度正则守门(change/current 两类, 中英双语), 宁漏不误
- 失效计划: planInvalidationForSource 按来源关闭区间, 不可变返回, 幂等
- as-of 查询: factsValidAt(知识)/factsKnownAt(系统)/currentFacts
- 检索调整: 乘性因子 —— 当前有效 ×1.15, 仅剩已失效 ×0.9, 无事实不动(乘性对 RRF 量纲安全)

### ② 事实存储(electron/hermes/TemporalFactStore.ts)
- 沿用 #006 N1-N3 纪律: 写队列 + debounce + 原子 rename + 先载后写
- 路径 userData/hermes-memory/temporal-facts.json(语义记忆簇)
- 容量 500, 淘汰纪律: 先淘汰最久失效的, 有效事实在失效事实用尽前永不淘汰

### ③ 接线(electron/hermes/HermesAdapter.ts)
- 写入派生: 命中强状态标记的记忆登记为当前有效事实, 事实 id = tf_<来源记忆 id>(幂等键), validFrom 取调用方声明的 createdAt(世界时间)而非文本层插入时刻(系统时间) —— 双时间轴语义的忠实落地
- supersede 时序侧: 冲突闸删除旧记忆时同步关闭其事实区间(失效而非删除), as-of 历史保全
- 召回: RRF 融合后施加乘性时效因子并重排, 异常回退原排序

### ④ 测试(tests/unit/temporal-*.test.ts 三文件)
- 纯函数 29 例(区间代数/标记精度/失效不变量/Zep 住址变迁回放场景)
- 存储 13 例(持久化往返/坏文件防御/淘汰不变量)
- 接线 6 例(派生/幂等/supersede 失效/keep-both 不失效/召回通路)

## 五、本轮不做(诚实记录)

- 实体/关系图谱与社区检测: Graphiti 的 NER+RE 依赖 LLM 抽取, 需要新的抽取管线与评测, 是下一迭代候选
- LLM 式事实派生: 本轮事实来源为「强标记正则 + 冲突闸裁决」两条确定性路径, 召回受模式覆盖限制; LLM 抽取(Graphiti 完整形态)留下一轮
- MemGPT 式上下文换页: 依赖上下文预算重构, 与 inc-207 §五 同一判断
- as-of 查询的工具面/UI 暴露: 新增内置工具属新攻击面, 须同批更新攻击面盘点目录, 单独批次处理
- 团队级记忆共享: 商业化/社区面, 按策略排除

## 六、验证计划

- 新增单测三文件共 48 例, 既有记忆簇 9 文件 118 例回归
- 既有门禁全量: vue-tsc, eslint 变更文件, 攻击面目录守卫, 构建门禁, 全量 Vitest(基线 5833 passed)

## 参考(实时抓取元数据)

- GitHub API: repos/getzep/graphiti, repos/getzep/zep, repos/mem0ai/mem0, repos/letta-ai/letta, repos/topoteretes/cognee, search/repositories?q=temporal+knowledge+graph+agent+memory
- arXiv API: 2501.13956, 2304.03442, 2606.09900, 2610.38450, 2602.02934, 2406.13144
- 原始抓取快照: .tmp-build-logs/inc208-research-raw.json(gitignored, 本地留存)
- 本地代码: electron/hermes/(TemporalGraph, TemporalFactStore, HermesAdapter, MemoryConflict, MemoryRetrieval)
