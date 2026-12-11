# 调研报告: 边失效内核 —— graphiti「失效不删除」与确定性取代 (inc-218)

日期: 2026-12-12 · 主线: 记忆能力对标融合(inc-209 图存储 → inc-214 图召回融合 → inc-216 抽取契约 v2 → inc-217 混合裁决 → inc-218 边失效)
主题: graphiti 33k★ 的头条能力是时序边失效(「old facts are invalidated — not deleted」), Mem0 70k★ 则以 ADD-only 转向佐证「不做破坏性 LLM 更新」。本项目 GraphRelation.validUntil 字段自 inc-209 就在场但从未被触发 —— 字段有体无魂。本轮补上确定性失效内核: 否定信号降级 + change 标记取代 + 失效在案不删除 + 再立闭环。

## 一、开源现状(GitHub 实取, 2026-12-12)

| 仓库 | 星 | 最近推送 | 定位 | 对本项目启示 |
| --- | --- | --- | --- | --- |
| getzep/graphiti | 33481 | 2026-12-11 | AI Agent 实时时序知识图谱 | README 原文: 「Facts have validity windows. When information changes, old facts are invalidated — not deleted. Query what's true now, or what was true at any point in time.」对比表: 显式双时间轴 + 自动事实失效 vs 基础时间戳; 矛盾处理「自动失效 + 时序历史保留」vs「LLM 驱动摘要判断」—— 本轮设计蓝本 |
| mem0ai/mem0 | 70359 | 2026-12-11 | Agent 记忆层 | 2026-04 新算法原文: 「Single-pass ADD-only extraction — one LLM call, no UPDATE/DELETE. Memories accumulate; nothing is overwritten.」(LoCoMo 92.5 / LongMemEval 94.4) —— 业界最大记忆玩家放弃破坏性 LLM 更新决策, 佐证确定性优先纪律 |
| MemTensor/MemOS | 12622 | 2026-12-11 | 自进化记忆 OS | 整合(consolidation)路线参照, 不在本批 |

搜索: 「agent memory knowledge graph contradiction update」与「temporal knowledge graph fact invalidation」两组 API 实取均 0 结果 —— 边失效能力全部内建于各大厂栈, 无现成独立件可搬。

## 二、学术实现(arXiv 全部实取核验, 2026-12-12)

| 编号 | 标题(略) | 对本项目启示 |
| --- | --- | --- |
| 2606.09900v1 | Less Context, More Accuracy: A Bi-Temporal Memory Engine for LLM Agents | 双时间轴记忆引擎: 精简检索上下文胜过全量历史回放 → 边层 validFrom/validUntil 设计佐证: 检索只呈「当前有效」边, 历史 as-of 可回放 |
| 2606.22030v2 | When Does Belief-Based Agent Memory Help? Reliability-Conditional Updating | 可靠性条件更新: 信念修订由明确信号驱动而非无条件覆盖 → 「只有 change 标记才触发取代, 多值谓词无标记不动」的保守纪律依据 |
| 2609.28575v1 | TWIST: A Benchmark for Intervention Quality in Conversational Memory | 干预质量 = 记忆系统在信念变更点是否行为正确 → 边失效度量的正是该性质; 未来评测接入参照 |
| 2604.11544v2 | Time is Not a Label(inc-216 已核验) | 覆盖或抹平丢时间线索 → golden v2 同句并存口径; 本内核「批内关系不互失效」与之对齐 |
| 2612.09244v1 | System One 优先(inc-217 已核验) | 确定性决策模型追平或超过 LLM 裁判 → 本内核零 LLM 的设计基线 |

## 三、现状盘点(字段有体无魂)

1. validUntil 零触发: GraphRelation.validUntil 自 inc-209 在场(双时间轴, 复用 inc-208 语义), 但 applyExtraction 恒写 null —— 消费端全部就位(neighborhood validOnly / detectCommunities 只连有效边 / MemoryGraphTool 渲染「已失效」状态并支持 includeInvalidated 查询), 生产端无人写失效。
2. 事实层信号闲置: inc-208 TemporalGraph 已有 matchStateMarker(改为/换成 等 change 标记 + 现在/目前 等 current 标记)与 planInvalidationForSource(来源级失效), 边层从未消费。
3. 静态并存实证: golden multi-session-merge mem_c3「构建已改为新账本」—— 契约 v2 抽出更新关系后, 旧态边与新态边静态并存(inc-216 诚实记录), 召回侧把两者都当当前边呈递。
4. 否定边污染: 契约 v2 要求否定不抽正向关系, 但 9b 模型违反而抽出「不再使用」(inc-216 AFTER 实录) —— 否定标签边被 GraphCommunity 当正向关联消费, 召回语义错误。

## 四、方案与实现

### 4.1 内核(electron/hermes/EntityGraph.ts, 纯函数层保持零依赖)

1. GRAPH_NEGATION_PREFIXES = [不再, 从不, 没有] + parseNegationLabel: 否定标签 → 正向标签(不再使用 → 使用); 空尾不成信号。
2. planEdgeInvalidations(纯计划器, 不变更入参):
   · 否定信号: incoming 否定标签 → 失效同 fromId + 同 toId 的既有有效「正向标签」边; 否定关系本身不入库(降级为信号)。
   · change 取代: incoming 关系来源事实命中 change 标记 → 失效同 fromId + 同 label 但不同 toId 的既有有效边。
   · 纪律: 只触既有批前边(同批新旧断言不互失效 —— golden v2 同句并存口径); 多值谓词(使用/成员/依赖/技术栈)无 change 标记永不取代; 一边只失效一次; 已失效边跳过; 无 LLM。

### 4.2 存储接入(EntityGraphStore + HermesAdapter)

1. GraphRelation 新增 invalidatedBy?(失效溯源: 触发失效的事实 id; graphiti「when superseded」同精神)。
2. ExtractionContext.factStateMarkerForIndex(可选; 缺省退化 = 仅否定信号) —— 存储层不解释事实文本, 标记由调用方注入(EntityGraph 保持零依赖)。
3. applyExtraction 3.5 步: 否定信号从入库剔除 + 失效动作应用(validUntil = now, invalidatedBy = 触发事实 id); 报告新增 invalidatedRelations/negationSignals。
4. dedupeRelations 再立路径清除 invalidatedBy —— 失效 → 重述 → 复活闭环(「构建改回 Webpack」时序回环确定性可达)。
5. HermesAdapter.buildEntityGraph 注入 matchStateMarker(batch[idx].value); GraphBuildReport 传播两计数。

### 4.3 设计取舍

- 失效不删除(graphiti 原文): 边保留在库, 查询面按 validUntil 过滤 —— 现有 neighborhood/detectCommunities/MemoryGraphTool 零改动即消费。
- 确定性信号优先(2612.09244/2606.22030): 文本状态标记 + 标签形态, 零 LLM; Mem0 ADD-only 转向佐证破坏性 LLM 更新决策已被业界放弃。
- 否定 = 信号不是关系: 契约 v2 的存储层兜底 —— 模型违反不污染召回, 否定事实仍在时序事实层(图是派生索引, 不断链承诺同口径)。
- 取代不看置信度: 信号优先(置信度阈值精化属 backlog); 取代只动同谓词槽, 跨谓词永不。

## 五、本轮不做(backlog 更新)

1. as-of 关系查询面: 事实层已有 factsValidAt, 边层缺「何时为真」查询 API + 工具面呈现。
2. 跨语言否定标签(no longer uses/replaced): 与 inc-213/216/217 跨语言对齐 backlog 同源。
3. 置信度阈值精化: 取代是否设 confidence 下限, 待真实数据攒点。
4. LLM 操作层(Mem0 原教旨 ADD/UPDATE/DELETE/NOOP): 不做; 若需要按「LLM 提案 + 确定性复核」形态评估(2612.11523 警示)。
5. 实体级失效/退役: mergeEntities 已在, 实体退休语义未做。
6. golden v3 时序标注: 新旧边有效性窗口的标注口径, 需产品决策。
7. TWIST 式干预质量评测(2609.28575): 信念变更点行为正确性接入评测链。

## 六、验证

- 内核单测 tests/unit/edge-invalidation.test.ts: 18 例(解析 4 + 否定信号 4 + change 取代 6 + 纪律 4)。
- 存储集成 tests/unit/entity-graph-store.test.ts 新增 4 例: 取代 + 溯源 + 落盘复现 / 否定降级不入库 / 再立复活清溯源 / 无标记退化。
- 既有断言同步: report 对象级断言补 invalidatedRelations/negationSignals 两字段(唯一对象级断言点)。
- 消费端零改动验证: neighborhood validOnly / detectCommunities / MemoryGraphTool 既有失效过滤在集成测试与全量套件下全绿。
- vue-tsc --noEmit(双 tsconfig): 0 错误。eslint(EntityGraph.ts / EntityGraphStore.ts / HermesAdapter.ts / edge-invalidation.test.ts / entity-graph-store.test.ts): 0 错误。
- 定向 vitest(edge-invalidation / entity-graph / entity-graph-store / entity-graph-wiring / community-wiring): 92 passed。
- 全量 vitest: 6117 passed / 0 failed / 36 skipped / 6153 例, 478 文件(476 passed + 2 skipped), 时长 478.8s; 较 inc-217(6095/0/36/6131, 477 文件)位移 +22 例单测 +1 文件。
- 无新工具面/无新 IPC/无 BUILTIN_TOOLS 变化(MemoryGraphTool 既有 includeInvalidated 查询面未扩展), 目录守卫不受影响仍 5/5。

## 参考

- GitHub: getzep/graphiti(33481★, 2026-12-11 推送)/mem0ai/mem0(70359★)/MemTensor/MemOS(12622★)仓库元信息 + graphiti/README.md 与 mem0/README.md 原文实取, 原始响应 .tmp-build-logs/inc218-research-raw.json; README 引文为设计蓝本直接证据。
- arXiv: 2606.09900v1 / 2606.22030v2 / 2609.28575v1 摘要实取核验(.tmp-build-logs/inc218-research-raw2.json); 2604.11544v2(inc-216)/2612.09244v1(inc-217)沿引。
- 库内: electron/hermes/TemporalGraph.ts matchStateMarker(inc-208), EntityGraphStore dedupeRelations 再立路径(inc-209), MemoryGraphTool 失效状态渲染(inc-209), docs/release/memory-quality-baseline-v4.json(inc-217 基线)。
