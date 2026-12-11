# 调研报告: 写侧元数据透传(importance × createdAt)(inc-226)

日期: 2026-12-12 · 调研时间: 2026-12-12 05:0x 本地 (GitHub REST 实取 + 既有存档复核, 存档 .tmp-build-logs/inc226-research-raw1-2.json)

## 一、现状与问题

本项目写入链路(实查):
- HermesAdapter.store(memory: Memory) —— Memory 契约含 score?/createdAt, 但文本层 addExperienceMemory 硬编码 timestamp: Date.now() / importance: 50, 调用方值仅被时序事实层(deriveTemporalFact validFrom)消费 —— 两层口径不一致(inc-224 测试纪律发现, backlog 记录)。
- 被丢弃信号的真实消费方: ChatManager LLM 提炼路径 store({ score: d.importance }) —— LLM 评估的 importance 在文本层被静默丢弃; HermesAdapter 导入路径 store({ score: ins.importance }) 同。
- inc-225 后 importance 已是排序乘数输入、createdAt 是 decay 年龄基准 —— 丢弃的信号从「数据不一致」升级为「排序质量损失」, 本轮落地透传。

## 二、竞品写侧口径(实取/存档复核)

### openclaw —— 写侧评分(关键事实)

- memory-search.md(inc224-raw5 实取): "Importance is scored once when an entry is written by a memory workflow that already has a model in the loop. Missing importance is neutral, so existing indexes keep their previous relevance signal."
- short-term-promotion-metadata.ts(inc226-raw1 源码实取): buildPromotionRecallAnnotations —— importance = Math.min(10, Math.max(3, Math.round(candidate.score × 10))), 晋升/写入时嵌入 `<!-- importance: N -->` 注解; clamp [3,10] 有界。
- manager-chunk-writer.ts(inc226-raw2 源码实取): 写侧条目 importance: number | null —— 可空字段缺位中性, 持久化入 memory_index_chunk_recall_metadata 表。
- 语义: importance 由含模型在环的工作流在写入时评分、写入期嵌入、排序侧消费(inc-225 已对标)。

### mem0 —— 写入期调用方时间戳/元数据(存档复核)

- main.py add()(inc222-raw3 复核): add(messages, *, metadata, timestamp, expiration_date, ...) —— 调用方写入期给定 timestamp/metadata。

### Generative Agents(arXiv:2304.03442)

- importance 由 LLM 写入时评分(经 openclaw memory-search.md 引用链)。

### 公共交集

调用方/工作流在写入期给定 importance 与时间戳, 缺位回落中性/默认, 排序侧消费 —— 本项目透传落地该交集; openclaw 的「写入期评分 + 缺位中性」与 mem0 的「调用方时间戳」在本项目合为一条 meta 通道。

## 三、方案与实现

1. **HermesMemory.addExperienceMemory 增可选 meta**: { timestamp?: number; importance?: number } —— 有限数优先, 缺位/非法回落默认(当前时刻 / 50); importance 夹 0-100 且四舍五入(与 updateMemory 同口径 —— 越界值会扭曲 inc-225 乘数)。幂等路径(既有 id 返回既有条目)不受影响。
2. **HermesAdapter.store 透传**: { timestamp: memory.createdAt, importance: memory.score } —— canonical 由 saved 构造, 向量层天然同值(结构保证, 无第二口径)。
3. **语义保持**: updateMemory 仍在任意 patch 时刷新 timestamp(主动修改 = 仍然有效, openclaw mtime/last-activity decay 口径等价); memory_write add 仍写当前时刻(工具层不暴露 createdAt —— 写侧时间归系统时钟, 防模型自操纵 decay 维度; importance 已经 updateMemory 暴露, 属既有设计)。
4. **测试**: 新 tests/unit/memory-write-passthrough.test.ts 8 例(meta 基座 5 + store 端到端 3)。端到端判别设计: 低分先种、高分后种 —— 无透传时两者同为默认 50, 稳定序低分在前(红); 透传后乘数 0.75/1.25 翻序(绿)。

## 四、本轮不做(backlog)

- memory_write 暴露 createdAt: 写侧时间归系统时钟(防自操纵 decay 维度); 历史记忆补录走导入路径(已受益透传)。
- openclaw 晋升 clamp [3,10] 口径: 本项目 importance 是 0-100 连续口径(updateMemory 已如此), 无需再夹 3-10; 乘数口径已在 inc-225 吸收量纲差。
- 独立「写侧评分提示词」工作流: ChatManager 提炼路径已提供 d.importance, 透传使其生效 —— 评估提示词优化另题(蒸馏器已在, 不新增)。
- store() 幂等路径 meta 更新: 既有 id 返回既有条目(幂等设计), meta 不随同覆盖 —— 与内容语义一致(幂等键 = 不重写)。

## 五、验证

- 定向: 12 文件 198 例(新增 8 例; memory-search-tool 26 / hermes-adapter / hermes-memory integration / hermes-evolve-semantic / temporal-wiring / temporal-graph / memory-knowledge-tools / 目录守卫 / agent-brain-poc / 渐进披露 / recall-ranking 22 全绿)。
- vue-tsc --noEmit 0 错 + tsc -p tsconfig.node.json --noEmit 0 错; eslint 3 改动文件 0 错(MODULE_TYPELESS_PACKAGE_JSON 警告为既有)。
- 全量 Vitest: 6222 passed, 0 failed, 481 文件(479 passed, 2 skipped), 36 skip, 491.7s(较 inc-225 的 6214/0/480/36 位移 +8 例即本批新增, 零回归)。
- flake 事件记录: 首次全量(493.9s)捕获 1 例无关偶发 —— tests/unit/llm/llm-request-timeout.test.ts 期望超时错误, 高负载下得到连接层 TypeError: fetch failed(测试起本地服务器只接连接不应答, 高负载下 fetch 在超时路径前失败); 单跑绿, 与本批改动(记忆写入链路)零交集; 复跑全量干净(上述数字)。

## 参考

- openclaw short-term-promotion-metadata.ts / manager-chunk-writer.ts(2026-12-12 实取, inc226-research-raw1/2.json)
- openclaw memory-search.md 写侧评分句(inc224-research-raw5.json 复核)
- mem0 main.py add(timestamp, metadata)(inc222-research-raw3.json 存档复核)
- arXiv 2304.03442 Generative Agents(importance LLM 写入时评分, 经 openclaw 引用链)
- 本项目: inc-225 importance 乘数 / decay 年龄口径 / inc-224 两层口径发现 / ChatManager 提炼路径
