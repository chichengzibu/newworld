# 调研报告: 显式时序锚解析与锚点条件化召回 —— Mem0 Observation Date grounding 的确定性 OSS 等价 (inc-221)

日期: 2026-12-12 · 主线: 记忆能力对标融合(inc-208 双时间轴 → inc-214 图召回融合 → inc-218 边失效内核 → inc-219 as-of 查询面 → inc-220 时序意图条件化排序 → inc-221 显式时序锚)
主题: Mem0 的时序能力分两层 —— 写侧「Observation Date grounding」(把相对日期解析为绝对日期再入库)与读侧「date matching」(查询带日期时按日期匹配排序)。inc-220 补上了读侧的意图层(过去/未来/当前), 本轮补上更精确的锚点层: 「3天前住在哪」不再靠模糊的过去意图抬升, 而是把时效状态重定位到锚点时刻 —— 在锚点时刻成立的来源视为「当时当前」(×1.15), 不成立的折减(×0.9)。Mem0 官方口径是 LLM prompt 实现, 本项目给出确定性零 LLM 的等价内核, 并与 openclaw(本项目原始对标对象之一)的 recall-protocol 日期纪律同谱系。

## 一、开源现状(GitHub 实取, 2026-12-12)

| 仓库 | 实取文件 | 对本项目启示 |
| --- | --- | --- |
| mem0ai/mem0 | mem0/configs/prompts.py(66KB 实取) | 双锚点设计: 「Observation Date」(对话实际发生日)与「Current Date」(系统今日)分立; 原文「This is your ONLY temporal anchor for resolving time references」「Resolve ALL relative references against Observation Date: yesterday → day before Observation Date; last week → week preceding Observation Date」; 金句「CRITICAL: 'User went to Paris last week' is useless 6 months later. 'User went to Paris the week of May 15, 2023' is meaningful forever. Always ground relative references to specific dates.」; _resolve_dates() 辅助函数默认两锚同值 —— 证明「相对日期必须解析为绝对时刻」是其时序纪律核心, 但实现完全依赖 LLM 遵循 prompt, 无确定性解析器 |
| mem0ai/mem0(openclaw 集成) | integrations/openclaw/skills/memory-triage/recall-protocol.md(10.8KB 实取) | openclaw 是本项目原始对标对象之一; 其召回协议两条时序纪律: ① 「Check timestamps. Project and operational memories have temporal anchors ("As of ..."). If a memory looks outdated, verify before relying on it.」② 「Time references ("last week", "recently", "in January", "yesterday"): add created_at filter with gte/lte dates」—— 查询带时间引用时显式转日期过滤; 本项目把该纪律内化为召回排序层的锚点条件化, 无需 agent 侧显式过滤 |
| getzep/graphiti | graphiti_core/utils/datetime_utils.py(实取) | 仅时区纪律(utc_now/ensure_utc), 无相对日期解析器 —— 其时序在 LLM 抽取层(temporal_edge_utils 已在 inc-220 对标); 确定性锚点解析在 graphiti 亦无公开实现 |

## 二、学术实现(arXiv 全部实取核验, 2026-12-12)

| 编号 | 标题(略) | 对本项目启示 |
| --- | --- | --- |
| 2507.06450v1 | A Semantic Parsing Framework for End-to-End Time Normalization | 时间归一化 = 「converting natural language temporal expressions into machine-readable representations」; 并指出 ISO-TimeML schema 表达力受限 —— 支持「面向场景的确定性解析」而非穷尽 schema 的路线; 本项目的锚点解析即面向召回场景的最小充分集 |
| 2608.16224v1 | STAIR: Semantic-Temporal Automaton for Interpretable Reasoning in Temporal QA | 离散自动机决策 vs LLM 依赖的可解释性论证 —— 与本项目「确定性解析优先」同方向; 可解释的时序决策链路是验收友好的 |
| 1509.00963v1 | On TimeML-Compliant Temporal Expression Extraction in Turkish | 时间表达式抽取谱系(TimeML 时代即确立 TE 抽取为独立任务)—— 佐证本轮「先做显式 TE(锚点)再做隐含 TE(意图)」的分层次序 |

(arXiv 检索式 all:"temporal expression" AND all:"normalization" AND all:"question answering" 与 all:"relative time" AND all:"retrieval" AND all:"agent memory" 实取存档; 后者 0 命中 —— 「检索层相对时间锚」学术上仍是空位, OSS 等价是差异化。)

## 三、现状盘点(锚点缺位)

1. inc-219 已有 as-of 查询面(EntityGraph relationValidAt / relationsValidAt)与事实层 factsValidAt —— 「截至某时刻」的判定能力齐备, 但召回侧未接: recall 只认「此刻」的时效状态。
2. inc-220 的意图条件化只分 past/future/current 三个模糊方向 —— 「3天前住在哪」与「以前住在哪」同权处理; 但显式锚信息量严格更大: 它给出可验证的时刻, 能把「当时成立/当时不成立」算清楚。
3. Mem0 的对应能力(Observation Date grounding + date matching)依赖 LLM prompt 遵循度, 无确定性保证; Temporal Reasoning 更明示 Platform-only —— 确定性锚点内核是 OSS 空位。
4. openclaw recall-protocol 把日期纪律交给 agent 侧(created_at filter)—— 平台内化锚点条件化可省去 agent 侧纪律成本。

## 四、方案与实现

### 4.1 内核(electron/hermes/TemporalGraph.ts, 纯函数层)

1. parseTemporalAnchor(query, now) → 锚点时刻(ms)或 null:
   - 中文 N-单位: (数词)(单位)(之前|以前|前) —— 数词支持阿拉伯数字与中文 ≤99(十/十五/二十三/两), 单位交替顺序保证「个月」先于「月」; 单位→天: 小时=1/24(特判避免浮点)/星期=7/个月=30/日=天=1/周=7/月=30/年=365;
   - 中文词面: 昨天/昨日=1d, 前天=2d, 上周/上星期/上个星期=7d, 上个月/上月=30d, 去年=365d;
   - 英文: yesterday/last week/last month/last year + 数字+单位+ago(词边界大小写不敏感, Chicago⊃ago 类子串误报天然免疫);
   - 多锚 → 查询中最早位置胜(语篇顺序, 与 inc-220 意图检测同纪律); 数值上限 36500(超限跳过该表达式, 不阻塞后续锚);
   - 未来表达(明天/下周/tomorrow)刻意不做锚 —— 写侧尚无未来生效事实, 锚定只会制造「时间精确」的错觉(测试钉住);
   - 记录在案的取舍: 月/年 = 30/365 天固定近似(非日历运算); 「半」/「百」中文数字不支持(数字形式 100天前 可用); 无锚 → null(模糊过去/未来是 detectTemporalIntent 的领域, 零互相干扰)。
2. temporalStateAt(facts, at) —— 与 temporalStateOf 同构, 但「当前」重定义为「知识时间轴在 at 时刻成立」(isFactValidAt 口径, [validFrom, validUntil) 左闭右开): 被 supersede 关闭区间的事实在锚点早于关闭时刻时仍 hasCurrent; validFrom 未到达的事实不算当前。
3. 系数零新增: 复用 TEMPORAL_VALID_BOOST=1.15 / TEMPORAL_STALE_FACTOR=0.9(锚点路径意图退化为 current 口径, 走 temporalAdjustmentForIntent 既有分支)。

### 4.2 存储层(electron/hermes/TemporalFactStore.ts)

validityBySourceAt(at) —— 与 validityBySource 同构的锚点时刻索引; 共享私有 buildValidityIndex(stateOf) 分组 + 汇总(两索引只差汇总口径), N1-N3 持久化纪律不变(hasLoaded 守卫一致)。

### 4.3 召回接线(electron/hermes/HermesAdapter.ts)

```
const anchor = parseTemporalAnchor(query, Date.now())
const validity = anchor === null ? validityBySource() : validityBySourceAt(anchor)
const intent = anchor === null ? detectTemporalIntent(query) : 'current'
```

specificity principle: 显式锚优先于模糊意图 —— 锚点已给出可验证时刻, 模糊线索退位; 无锚 → 如旧 inc-220 意图条件化(零回归)。异常回退原排序(inc-208 红线不变); 锚点解析纯函数零 LLM 零 IO。

### 4.4 集成测试设计(对称词面 + 锚点换位)

沿用 inc-220 对称词面: A(手工登记事实区间 [NOW-5d, NOW-2d))与 B(自动派生当前事实, NOW-1d 起)共享唯一词「公寓」。「3天前住在公寓哪」→ 锚点 NOW-3d 落在 A 区间内 → A ×1.15 首位, B 不覆盖 → ×0.9; 对照「住在公寓哪」(无锚无线索)→ A staleOnly ×0.9, B ×1.15 → B 首位 —— 同一对记忆随「锚点有无」换位, 行为级证明锚点通路生效且对无锚查询零侵入。

## 五、本轮不做(backlog 更新)

1. 写侧 Observation Date grounding(Mem0 金句「meaningful forever」): 事件日期绝对化需要事件日期抽取(「上周去了巴黎」→ 绝对区间), 涉 LLM 抽取精度纪律 —— 与未来生效事实写侧同列。
2. 日历运算(月/年按真实日历而非 30/365 近似): 当前近似对召回排序足够(量级差), 精确日历留待 reference_date 搜索面统一设计。
3. reference_date 搜索面(Mem0 指定时刻搜索): 与 inc-219 as-of 工具面 + 本轮锚点通路有重叠, 需统一设计(三处「截至时刻」语义收口)。
4. 锚点 × 意图并存时的更细粒度(如「3天前以前」): 当前锚点一律覆盖意图, 理论边角未钉。
5. 文本层 rankMemories 时序接线(inc-220 起在 backlog)。
6. 中文数字「百」/「半」与千位以上数词: 当前不支持(数字形式可用), 真实查询频率低。

## 六、验证

1. 新增单测 16 例: parseTemporalAnchor 9(无锚 null/未来刻意不做锚钉住/中文 N-单位/中文数字 ≤99/中文词面/英文词边界/多锚最早位置胜+超限不阻塞/数值上限/半百取舍钉住) + temporalStateAt 4(零侵入/锚点成立与区间关闭/validFrom 未到达/与 temporalStateOf 口径防漂移); 存储层 3 例(validityBySourceAt 锚点换位/未到达/零侵入); 集成 2 例(对称词面锚点换位)。
2. 内核正则一处修正: 数词字符类单字符 → {1,3}(「十五天前」曾误配为 5 天, 首跑定向即捕获, 修复后全绿)。
3. 定向套件: 6 文件 122 例全绿(temporal-graph 52 / temporal-fact-store 16 / temporal-wiring 10 / memory-knowledge-tools / memory-retrieval-fusion / hermes-adapter)。
4. 全量 Vitest: 6156 passed, 0 failed, 478 文件, 36 skip(较 inc-220 的 6138/0/478/36 位移 +18 例), 时长 489.4s。
5. vue-tsc 双 tsconfig 0 错; eslint 6 改动文件 0 错。

## 参考

1. mem0ai/mem0 mem0/configs/prompts.py(Observation Date / Current Date 双锚 + _resolve_dates, 实取存档 inc221-research-raw2.json)。
2. mem0ai/mem0 integrations/openclaw/skills/memory-triage/recall-protocol.md(时间引用 → created_at 过滤纪律, 实取存档同上)。
3. getzep/graphiti graphiti_core/utils/datetime_utils.py(实取存档 inc221-research-raw.json)。
4. A Semantic Parsing Framework for End-to-End Time Normalization. arXiv:2507.06450v1(实取核验)。
5. STAIR: Semantic-Temporal Automaton for Interpretable Reasoning in Temporal Question Answering. arXiv:2608.16224v1(实取核验)。
6. On TimeML-Compliant Temporal Expression Extraction in Turkish. arXiv:1509.00963v1(实取核验)。
7. 本项目: research-temporal-intent-ranking-2026-12-12.md(inc-220), research-temporal-query-2026-12-12.md(inc-219), research-edge-invalidation-2026-12-12.md(inc-218)。
