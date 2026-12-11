# 调研报告: as-of 时序查询面 —— graphiti「精确历史查询」的边层闭环 (inc-219)

日期: 2026-12-12 · 主线: 记忆能力对标融合(inc-209 图存储 → inc-214 图召回融合 → inc-216 抽取契约 v2 → inc-217 混合裁决 → inc-218 边失效内核 → inc-219 as-of 时序查询)
主题: graphiti 33k★ 的头条能力是时序 —— README 原文「tracking what's true now and what was true before」与「precise historical queries」。inc-218 补齐了写侧(失效不删除), 本轮补齐读侧(as-of 时点查询), 时序查询契约两侧闭环。

## 一、开源现状(GitHub 实取, 2026-12-11/12 存档)

| 仓库 | 星 | 定位 | 对本项目启示 |
| --- | --- | --- | --- |
| getzep/graphiti | 33481 | AI Agent 实时时序知识图谱 | README 原文: 「Build temporal knowledge graphs that evolve with every interaction — tracking what's true now and what was true before」「precise historical queries」「Facts have validity windows」「invalidated — not deleted」—— 写侧 inc-218 已闭环, 读侧本轮补齐 |
| mem0ai/mem0 | 70359 | Agent 记忆层 | README 原文: 「Temporal Reasoning — time-aware retrieval that ranks the right dated instance for queries about current state, past events, and upcoming plans」—— 时序感知召回排序属检索管线, 列 backlog |
| Zep 架构论文 | arXiv 2501.13956v1 | graphiti 的架构论文 | 查询契约「what's true now, or what was true at any point in time」—— 工具面目标形态 |

## 二、学术实现(arXiv 全部实取核验, 2026-12-12)

| 编号 | 标题(略) | 对本项目启示 |
| --- | --- | --- |
| 2501.13956v1 | Zep: A Temporal Knowledge Graph Architecture for Agent Memory | 双时间轴 + 边有效窗口架构, DMR 超 MemGPT —— 有效窗口是查询面的地基; 没有 as-of 查询, 窗口只是写侧装饰 |
| 2610.38450v1 | CoSTA: Co-Evolving Self-Play Timeline Agents for Complex TKGQA | 「一条事实的时间戳或有效区间可以约束对另一条事实的搜索」—— 有效区间是参与检索的约束; as-of 过滤是该约束的确定性形态 |
| 2408.05861v4 | Temporal Knowledge-Graph Memory in a Partially Observable Environment | 部分可观测环境中 agent 自身记忆是图状且随时间演化 —— 图必须能回答「当时什么为真」, 否则 agent 无法审计自己的记忆状态 |
| 2603.01853v2 | Let the Agent Search: Autonomous Exploration Beats Rigid Workflows in Temporal QA | 自主探索胜过刚性工作流 —— 工具面提供 as-of 原语由模型自由组合, 而非系统预判历史意图 |

## 三、现状盘点(写侧就绪, 读侧缺席)

1. 事实层早有 as-of: inc-208 的 isFactValidAt/factsValidAt + memory_timeline 的 at 回放参数(inc-211 测试「at 回放标记: 知识时间轴左闭右开」已守)。
2. 边层窗口只有半边消费: GraphRelation.validFrom/validUntil 自 inc-209 在场, 但本轮前查询面只有「validUntil === null」二值判断(当前有效/已失效), 无时点查询 —— 历史边只能靠 includeInvalidated「全看」, 无法回答「当时是什么样」。
3. graphiti 契约是两面的: 写侧「invalidated — not deleted」inc-218 已完成; 读侧「what was true at any point in time」缺席 —— 没有 as-of 查询, 失效边只是墓碑不是历史。
4. 工具面是模型唯一的显式图查询通道(召回侧 ×1.2 加成是隐式的, 模型不可见) —— 工具面没有 as-of, 模型就无法主动回答「张三去年在哪供职」类时序问题。

## 四、方案与实现

### 4.1 内核(electron/hermes/EntityGraph.ts, 纯函数层保持零依赖)

1. relationValidAt(rel, at): 左闭右开 [validFrom, validUntil), null = ±∞ —— 区间代数与事实层 isFactValidAt 同形, 两层时序语义同构(未来融合查询的纪律)。
2. relationsValidAt(relations, at): 过滤当时有效子集(纯函数, 空图谱零成本)。
3. 诚实边界注释: 图是派生索引 —— dedupeRelations 按 (from|to|label) 合并行, 被取代再断言的边会折叠为一行(窗口被覆写), as-of 是「当前行 + 有效窗口」的近似; 完整版本历史在时序事实层。内核注释明示该近似, 不假装完整历史。

### 4.2 存储委托(EntityGraphStore)

relationsValidAt(at) 方法: hasLoaded 守卫 + 委托内核纯函数 —— 与 queryEntityIds/memoryIndex 同形, 存储层不解释时序语义。

### 4.3 工具面(MemoryGraphTool asOf 参数)

1. 参数契约: asOf 字符串(ISO-8601 或毫秒时间戳); 防御式解析(运行时 number 亦合法; 纯数字串 → 毫秒; 否则 Date.parse; 无法解析/超范围 ±1e8 天 → 明确报错)。
2. 可见性纪律: as-of 模式默认只呈现当时有效的边(左闭右开); includeInvalidated + asOf 呈现全部边并逐条标注「有效@当时/失效@当时」。
3. 呈现增强: as-of 头行(查询时刻 + 模式声明); 关系行追加生效窗口段「生效 validFrom → validUntil|至今」; 失效边标注「失效由 <触发事实 id>」—— inc-218 的 invalidatedBy 在此亮相, 写→读闭环。
4. 邻域一致性: as-of 模式邻居先按当时有效性过滤再遍历(历史邻域不与当前混流); includeInvalidated 模式全图遍历。
5. 零 LLM: as-of 过滤是确定性区间代数(与 inc-218 同承 2612.09244 System One 优先)。

## 五、本轮不做(backlog 更新)

1. 时序感知召回排序(Mem0「time-aware retrieval that ranks the right dated instance」): 召回侧时间衰减/时点加权 —— 涉检索管线重构, 独立迭代。
2. 边时序血缘 API: 被取代边的完整版本链(from|to|label 折叠的跨行历史) —— 事实层已承载完整历史, 边层血缘属投机设计。
3. 跨记忆 as-of 融合回放: 事实层 at 只覆盖单记忆; 跨记忆「当时什么为真」需融合查询, 属时序召回融合迭代。
4. golden v3 时序标注: golden 集时间维标注(产品决策, 待拍板)。
5. asOf 调用率观测: 当前靠参数描述自解释; 若模型调用率低, 再在 prompt 层加示例。

## 六、验证

1. 新增单测: edge-invalidation.test.ts +4(区间代数: 左闭右开边界/null=+∞ 与未来 validFrom/死边只在失效前有效/子集过滤保持原序); memory-knowledge-tools.test.ts +5(as-of 历史时刻只呈当时边/成立时刻 + 窗口段/includeInvalidated 全呈现标注/非法参数报错 + 纯数字串可用/缺省路径回归)。
2. 定向套件: 10 文件 212 例全绿(edge-invalidation 22 例, memory-knowledge-tools 22 例)。
3. 全量 Vitest: 6126 passed, 0 failed, 478 文件, 36 skip(较 inc-218 的 6117/0/478/36 位移 +9 例单测), 时长 477.5s。
4. 类型检查: vue-tsc 双 tsconfig 0 错(另做注入错误自检确认门有效); eslint 5 改动文件 0 错。
5. 无新工具/无新 IPC/BUILTIN_TOOLS 仍 41 —— memory_graph 仅增参数, 目录守卫不受影响。

## 参考

1. Zep: A Temporal Knowledge Graph Architecture for Agent Memory. arXiv:2501.13956v1(实取核验)。
2. CoSTA: Co-Evolving Self-Play Timeline Agents for Complex Temporal Knowledge Graph Question Answering. arXiv:2610.38450v1(实取核验)。
3. Temporal Knowledge-Graph Memory in a Partially Observable Environment. arXiv:2408.05861v4(实取核验)。
4. Let the Agent Search: Autonomous Exploration Beats Rigid Workflows in Temporal Question Answering. arXiv:2603.01853v2(实取核验)。
5. getzep/graphiti README(inc218-research-raw.json 实取存档)。
6. mem0ai/mem0 README(同上)。
7. 本项目: research-edge-invalidation-2026-12-12.md(inc-218 写侧), research-graph-recall-fusion-2026-12-12.md(inc-214 召回融合)。
