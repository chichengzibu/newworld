# 调研报告: 时序意图条件化召回排序 —— Mem0 Temporal Reasoning 的 OSS 等价口径 (inc-220)

日期: 2026-12-12 · 主线: 记忆能力对标融合(inc-208 双时间轴 → inc-214 图召回融合 → inc-218 边失效内核 → inc-219 as-of 查询面 → inc-220 时序意图条件化排序)
主题: Mem0 70k★ 的头条能力之一 Temporal Reasoning —— README 原文「time-aware retrieval that ranks the right dated instance for queries about current state, past events, and upcoming plans」。官方文档明示该能力 Platform v3 专属且「not available in the OSS SDK」—— 本项目以确定性零 LLM 口径补上 OSS 等价形态, 并让召回从「时效盲」升级为「意图感知」。

## 一、开源现状(GitHub 实取, 2026-12-12)

| 仓库 | 星 | 最近推送 | 对本项目启示 |
| --- | --- | --- | --- |
| mem0ai/mem0 | 70359 | 2026-12-11 | docs/platform/features/temporal-reasoning.mdx 实取: 「Boost memories whose dates match the time in a search」; 查询表达式(yesterday/last week/tomorrow/currently/as of March 2025)与记忆内日期及日期区间比对; 三会议记忆示例中「last week」查询把东京记忆抬至首位; reference_date 模拟指定时刻搜索; 「It is not available in the OSS SDK」—— OSS 等价是差异化空位 |
| getzep/graphiti | 33483 | 2026-12-11 | 代码搜索 temporal 25 命中; graphiti_core/utils/maintenance/temporal_edge_utils.py 实取: _FUTURE_ASSERTION_RE(will/shall/going to/plans to/intends to/expects to/promises to/scheduled to/set to/aims to/committed to/'ll)对将来时断言做确定性归一 —— valid_at 取断言参考时刻(钳制), 软截止(by/deadline)不作失效时刻(_DEADLINE_RE 与 _ONGOING_STATE_END_RE 分立); 验证确定性正则口径可行并提供英文将来线索表 |
| letta-ai/letta / langchain-ai/langmem | 25717 / 1820 | 2026-10-18 / 2026-12-10 | 元信息实取存档; 本轮对标对象为 mem0/graphiti, 两家未见专用时序排序公开实现 |

## 二、学术实现(arXiv 全部实取核验, 2026-12-12)

| 编号 | 标题(略) | 对本项目启示 |
| --- | --- | --- |
| 2504.19413v1 | Mem0: Building Production-Ready AI Agents with Scalable Long-Term Memory | 抽取/整合/检索三段架构; 时序排序是其检索层工程延伸 —— 本项目把该延伸做成确定性内核 |
| 2305.10250v3 | MemoryBank: Enhancing Large Language Models with Long-Term Memory | 长期记忆机制 + 艾宾浩斯遗忘曲线 —— 本项目指数衰减 recency(30 天半衰期)同谱系; 本轮在年龄维之外补「意图」维 |
| 2604.20300v2 | FSFM: A Biologically-Inspired Framework for Selective Forgetting of Agent Memory | 选择性遗忘与保留同等重要 —— 佐证「乘性折减而非剔除」纪律(历史事实仍可召回) |
| 2604.04514v1 | SuperLocalMemory V3.3: The Living Brain | 零 LLM 本地记忆 + 多通道检索 —— 与本轮零 LLM 意图检测同精神 |

## 三、现状盘点(意图盲排序)

1. inc-208 已有召回时效调整: validityBySource → temporalAdjustmentOf(hasCurrent ×1.15 / staleOnly ×0.9)—— 但意图盲: 无论查询「他现在住哪」还是「他以前住哪」, stale-only 来源一律 ×0.9。
2. 后果: 过去意图查询的正确答案恰是被降权者 —— 「张三以前在哪供职」的正确记忆(旧状态)被乘性压低, 与 Mem0「rank the right dated instance」背道而驰。
3. recency 维(30 天半衰期指数衰减)已在 MemoryRetrieval 就位, 但只看记忆年龄, 不看查询时序框架。
4. Mem0 官方文档承认 Platform-only, OSS SDK 无此能力 —— OSS 等价是差异化机会; graphiti 的将来时正则归一证明确定性线索口径在工业级代码库可行。

## 四、方案与实现

### 4.1 内核(electron/hermes/TemporalGraph.ts, 纯函数层)

1. TemporalQueryIntent = current | past | future; detectTemporalIntent 确定性检测: 中文子串线索(过去 15 / 未来 12), 英文词边界正则(过去 8 / 未来 22, 将来表对齐 graphiti _FUTURE_ASSERTION_RE 口径); 无线索 → current(缺省行为不变); 两类线索并存 → 最早位置胜(语篇顺序); 同位冲突 → current(确定性兜底, 理论不可达)。
2. 已记录取舍: 「曾」兼姓氏(曾先生 → past)、「原来」兼语篇标记、「以后」在过去叙事有边缘 —— 意图只影响乘性因子, 误判成本低; 测试钉住现状(不假装完美)。
3. TEMPORAL_PAST_BOOST = 1.15 —— 量级纪律同 TEMPORAL_VALID_BOOST(乘性而非加性, 对 RRF 量纲安全)。
4. temporalAdjustmentForIntent(state, intent): current = 旧口径(委托 temporalAdjustmentOf, 防漂移一致性测试); past: staleOnly → ×1.15(过去的 right dated instance), hasCurrent → ×1(中性不降 —— 记忆可能兼含当前与过去信息, 降权伤召回广度); future: 全 ×1(写侧暂不记录未来生效计划, 无信号不造假 —— 对齐 graphiti future-assertion 归一: valid_at = 断言参考时刻, 未来日期留在文本); null → ×1(零侵入不变)。

### 4.2 召回接线(electron/hermes/HermesAdapter.ts)

时效调整块内一次性 detectTemporalIntent(query), 逐项乘法改 temporalAdjustmentForIntent(state, intent); 异常回退原排序(inc-208 红线不变); 词边界/子串纪律与 detectQueryEntities 同源。

### 4.3 集成测试设计(对称词面)

stale-only 来源 A 与 current 来源 B 共享唯一词「公寓」, 关键词路评分 = 命中数/查询词数(与内容长度无关)→ 两候选词面同分, 次序只由时序因子决定; 「以前住在公寓哪」→ A 首位, 「目前住在公寓哪」→ B 首位 —— 同一对记忆随查询意图换位, 行为级证明意图条件化生效。

## 五、本轮不做(backlog 更新)

1. 显式时间锚解析(Mem0 式日期匹配: yesterday/last week/3 days ago → 锚 = now - 偏移, 按事实窗口覆盖排序)—— 意图检测是其前置件; 下一迭代候选。
2. reference_date 搜索面(Mem0 指定时刻搜索): 事实层已有 factsValidAt, 召回侧未接; 与 inc-219 as-of 工具面有重叠, 需统一设计。
3. 未来生效事实的写侧(计划类事实 validFrom = 未来时刻): 需 LLM 抽取或更强状态标记, 涉写侧精度纪律。
4. 文本层 rankMemories 时序接线(现不触事实层, 跨层耦合需设计)。
5. 跨语言否定标签/对齐(inc-218 起在 backlog)。

## 六、验证

1. 新增单测 12 例: detectTemporalIntent 6(无线索/中文过去/中文未来/英文词边界 Chicago⊃ago 不误报/最早位置胜/曾姓氏取舍钉住) + temporalAdjustmentForIntent 4(null 零侵入/current 与旧口径一致/past 抬升/future 中性) + 常量冻结 TEMPORAL_PAST_BOOST; 集成 2 例(对称词面换位)。
2. 定向套件: 7 文件 134 例全绿(temporal-graph 39 / temporal-wiring 8 / temporal-fact-store / memory-knowledge-tools / memory-retrieval-fusion / memory-quality / hermes-memory)。
3. 全量 Vitest: 6138 passed, 0 failed, 478 文件, 36 skip(较 inc-219 的 6126/0/478/36 位移 +12 例单测), 时长 478.3s。。
4. vue-tsc 双 tsconfig 0 错; eslint 4 改动文件 0 错。

## 参考

1. Mem0 Temporal Reasoning 官方文档(docs/platform/features/temporal-reasoning.mdx, 实取存档 inc220-research-raw2.json)。
2. graphiti temporal_edge_utils.py(实取存档同上)。
3. Mem0: Building Production-Ready AI Agents with Scalable Long-Term Memory. arXiv:2504.19413v1(实取核验)。
4. MemoryBank: Enhancing Large Language Models with Long-Term Memory. arXiv:2305.10250v3(实取核验)。
5. FSFM: A Biologically-Inspired Framework for Selective Forgetting of Agent Memory. arXiv:2604.20300v2(实取核验)。
6. SuperLocalMemory V3.3: The Living Brain. arXiv:2604.04514v1(实取核验)。
7. 本项目: research-temporal-query-2026-12-12.md(inc-219), research-edge-invalidation-2026-12-12.md(inc-218), mem0/graphiti README 实取(inc218-research-raw.json)。
