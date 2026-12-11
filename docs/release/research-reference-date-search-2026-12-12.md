# 调研报告: reference_date 显式时刻搜索面 —— 三处「截至时刻」语义收口(Mem0 reference_date 的 OSS 等价实现)(inc-222)

日期: 2026-12-12 · 主线: 记忆能力对标融合(inc-208 双时间轴 → inc-219 as-of 查询面 → inc-220 意图条件化 → inc-221 显式时序锚 → inc-222 显式参考时刻搜索面)
主题: Mem0 平台搜索 API 的 reference_date 参数 —— 官方文档原文「Use reference_date to simulate searching at a specific date and time. Mem0 treats it as the current time for that search」(把参考时刻当作该次搜索的「现在」)。本轮把该语义引入本项目: ① 召回侧 AdapterRecallOptions.referenceDate 显式锚(specificity 链: 显式参数 > 文本锚 > 意图); ② 工具面 memory_timeline.at 升级(ISO-8601 支持 + 显式报错); ③ 三处「截至时刻」解析语义收口为内核单一实现 parseReferenceTime(memory_graph.asOf 重构镜像既有报错)。实取发现: mem0 OSS SDK 搜索签名已预留 reference_date/show_expired 参数但传入即抛 ValueError(能力 Platform-only)—— 参数面与能力分离, 本地确定性实现原生补全。

## 一、开源现状(GitHub 实取, 2026-12-12)

| 仓库 | 实取 | 对本项目启示 |
| --- | --- | --- |
| mem0ai/mem0 | mem0/memory/main.py(170KB 实取) + mem0/client/types.py + docs/platform/features/temporal-reasoning.mdx(inc-220 存档) | ① OSS SDK search() 签名含 reference_date: Optional[Any] 与 show_expired: bool = False(8 处出现); ② 但 docstring 明示「reference_date (Any, optional): Platform-only temporal parameter. Not supported in OSS.」且传入即抛 ValueError(get_temporal_feature_error_message('sync'/'async', 'search', 'reference_date')) —— 参数面预留 OSS、能力 Platform-only; ③ 官方语义原文「treats it as the current time for that search」= 参考时刻替代「现在」; ④ show_expired 默认隐藏过期记忆 —— 与本项目「折减而非剔除」纪律互为镜像(我们默认含历史, 折减 ×0.9) |
| getzep/graphiti | 代码搜索 valid_at 99 命中(nodes.py/edges.py/graph_queries.py 等) | valid_at/invalid_at 是边一等属性且查询层有专门文件 —— 「知识时间轴成员判定」是图引擎的查询契约(graphiti README「what's true now, or what was true at any point in time」, inc-219 已引); graph_queries.py 原文件已迁移(抓取 404), 代码搜索命中清单即查询层存在性的证据 |
| letta-ai/letta | 代码搜索 as_of 0 命中 | 头部 agent 记忆框架无 as-of 搜索面 —— 该能力在 OSS agent 框架中是空位 |
| mem0 openclaw 集成 | recall-protocol.md(inc-221 存档) | 「Check timestamps... temporal anchors ("As of ...")」纪律在 agent 侧 —— 平台内化显式时刻参数可省去 agent 侧纪律成本 |

## 二、学术实现(arXiv 全部实取核验, 2026-12-12)

| 编号 | 标题(略) | 对本项目启示 |
| --- | --- | --- |
| 2610.23598v1 | RL-Guided Temporal Localization for Dual-Channel Retrieval in Long-Horizon Agent Memory (TIDER) | 摘要原文指出「existing methods focus on lexical or semantic similarity, leading to target memories being crowded out by temporally mismatched yet semantically similar candidates... overlooking temporal constraints at the retrieval stage, where candidate selection occurs - the root cause of the displacement」—— 候选检索阶段注入时间约束的学术论证; TIDER 用 RL 引导时间定位, 本项目用确定性锚/参考时刻 —— 方向相同(检索阶段时间约束), 实现路线不同(确定性 vs 学习), 诚实区分 |
| 2501.13956v1 | Zep: a Temporal Knowledge Graph Architecture for Agent Memory(inc-208 起存档) | as-of 检索的图引擎学术形态 —— 本项目 inc-219 工具面 + 本轮召回面是其记忆召回侧延伸 |
| 2608.21418v1 | Composable Trust Infrastructure for Manufacturing Knowledge Graphs(双时间轴跨系统溯源) | 双时间轴在工业知识图谱的扩散证据 —— 边缘参考 |
| (检索空位记录) | all:"temporal question answering" AND all:"reference time" 0 命中; all:"bi-temporal" AND KG AND query 仅 1 命中; all:"temporal retrieval" AND agent memory 2 命中 | 「指定参考时刻的记忆搜索」在学术上无专门工作 —— Mem0 reference_date 是工业首创口径, OSS 等价是差异化空位(存档 inc222-research-raw1/2/4.json) |

## 三、现状盘点(三处语义各自为政)

1. inc-219 memory_graph.asOf: 工具内联防御解析(number/数字串/Date.parse + ±8.64e15 范围守卫), 报错消息被测试钉住 —— 但实现仅此一处。
2. inc-211 memory_timeline.at: 仅接受正数毫秒时间戳, 非法值静默忽略(at=null)—— 显式失败缺位, 调用方(模型)不知道自己传错了。
3. inc-221 召回锚点: 只从查询文本派生(「3天前」), 无显式参数入口 —— Mem0 reference_date「把参考时刻当作该次搜索的现在」的语义无处安放; 测试/回放/指定时刻搜索场景缺失。
4. 三处「截至时刻」判定语义(区间代数一致)但解析实现三份、错误口径两份(报错 vs 静默)—— 收口为单一实现是融合迭代的标准动作。

## 四、方案与实现

### 4.1 内核(electron/hermes/TemporalGraph.ts, 纯函数层)

1. parseReferenceTime(raw) → { ok, value } | { ok: false, reason: type|unparseable|range }: 防御式解析单一实现 —— number 有限采用/非有限归 type(镜像既有 asOf 对 NaN/Infinity 的行为); string 纯数字按毫秒时间戳(超范围归 range, 镜像既有行为)/否则 Date.parse; 其他类型归 type。范围 ±8.64e15(REFERENCE_TIME_MAX_ABS 常量导出)。
2. 错误口径分层(记录在案): 工具面明确报错(调用方是模型, 需要知道参数错误); 召回面防御式按缺位回退(召回主链绝不因参数错误失败 —— inc-208 红线延伸)。

### 4.2 三面接线

1. memory_graph.asOf: 内联解析替换为 parseReferenceTime, 三条报错消息逐字镜像(「asOf 无法解析为时间」/「asOf 参数类型不支持」/「asOf 超出可表示的时间范围(±1e8 天)」)—— 既有 5 例 asOf 测试钉住行为零变化, 重构安全性由测试证明。
2. memory_timeline.at: 从「仅正数毫秒 + 静默忽略」升级为 parseReferenceTime(number/数字串/ISO-8601)+ 非法值明确报错; 描述文本同步(与 memory_graph asOf 统一解析口径); 0/负值从「静默忽略」变为合法(历史回放语义, epoch 前时刻有意义)。
3. HermesAdapter.recall: AdapterRecallOptions.referenceDate?: number | string —— specificity 链(强 → 弱): 显式 referenceDate > 查询文本锚(inc-221) > 意图条件化(inc-220)。显式值 → 时效状态索引锚定该时刻(validityBySourceAt)+ 意图退化 current 口径; 无法解析 → 按缺位处理(回落文本锚, 行为零变化)。

### 4.3 测试设计与一个被捕获的陷阱

1. 内核 5 例: 时间戳(0/负值合法)/数字串与 ISO/无法解析/类型不符(NaN/Infinity 归 type)/范围边界(8.64e15 恰界合法, 数字串溢出归 range)。
2. 集成 3 例(specificity 链行为级证明): 「3天前住在公寓哪」+ referenceDate=NOW-1d → 文本锚本使 A 首位(inc-221 已钉), 显式参考时刻把锚移出 A 区间 → B 首位(B validFrom=NOW-1d 左闭边界成立, 顺带钉住区间代数); 「住在公寓哪」(无锚)+ referenceDate=NOW-3d → A 首位(显式对无锚查询生效); 非法参数 → 回落文本锚(A 首位, 行为零变化)。
3. 工具面 2 例: timeline at 接受 ISO-8601 / 非法 at 明确报错。
4. 【陷阱记录】集成测试首跑 3 例失败: 文本层跨用例累积(HermesAdapter 单例, beforeEach 只清事实库)使「公寓」词面候选池达 6 条, topK: 5 把被测对截出窗口(inc-220/221 只断言相对序故侥幸不受影响)。修正 topK: 20 并在测试注释钉住理由 —— 候选池规模是测试设计的隐性前提, 记录在案防复发。

## 五、本轮不做(backlog 更新)

1. 会话层/brain 暴露 referenceDate(UI「指定时刻搜索」入口): 平台能力已备, 产品入口需设计(搜索框时间选择器或工具面 memory_search)。
2. memory_search 工具面(独立搜索工具, openclaw recall-protocol 同款): 当前召回是会话层自动派生, 模型无主动搜索工具 —— 与 referenceDate 组合是自然的下一迭代。
3. 日历运算(月/年 30/365 近似): inc-221 起在 backlog, 与 reference_date 面的「指定具体日期」场景相关度上升, 优先级上调候选。
4. 写侧 Observation Date grounding(事件日期绝对化): 与未来生效事实写侧同列。
5. show_expired 语义(默认隐藏历史): 本项目纪律是折减而非剔除(历史事实仍可召回), 不做默认隐藏 —— 记录为已评估不做。

## 六、验证

1. 新增 10 例: 内核 parseReferenceTime 5 + 集成 specificity 链 3 + 工具面 timeline 2; 既有 asOf 5 例证明 memory_graph 重构行为零变化。
2. 定向套件: 6 文件 132 例全绿(temporal-graph 57 / temporal-fact-store 16 / temporal-wiring 13 / memory-knowledge-tools 24 / memory-retrieval-fusion / hermes-adapter)。
3. 全量 Vitest: 6166 passed, 0 failed, 478 文件, 36 skip(较 inc-221 的 6156/0/478/36 位移 +10 例), 时长 486.5s。
4. vue-tsc 双 tsconfig 0 错; eslint 7 改动文件 0 错。
5. 首跑捕获 topK 截断陷阱(见 4.3-4), 修正后全绿 —— 测试设计缺陷与实现缺陷同样被门禁暴露, 门禁有效性再次证明。

## 参考

1. mem0ai/mem0 mem0/memory/main.py(OSS SDK search 签名 reference_date/show_expired + ValueError 抛出, 实取存档 inc222-research-raw3.json)。
2. mem0ai/mem0 docs/platform/features/temporal-reasoning.mdx(「treats it as the current time for that search」, inc-220 存档)。
3. getzep/graphiti 代码搜索 valid_at 99 命中清单(inc222-research-raw1.json); letta as_of 0 命中(同上)。
4. TIDER: RL-Guided Temporal Localization for Dual-Channel Retrieval in Long-Horizon Agent Memory. arXiv:2610.23598v1(实取核验)。
5. Zep: a Temporal Knowledge Graph Architecture for Agent Memory. arXiv:2501.13956v1(inc-208 存档, 再引)。
6. 本项目: research-temporal-anchor-2026-12-12.md(inc-221), research-temporal-intent-ranking-2026-12-12.md(inc-220), research-temporal-query-2026-12-12.md(inc-219)。
