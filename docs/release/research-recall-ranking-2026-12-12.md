# 调研报告: 召回排序管线对标融合 (inc-225)

日期: 2026-12-12 · 调研时间: 2026-12-12 04:5x 本地 (GitHub REST + arXiv API 实取, 存档 .tmp-build-logs/inc225-research-raw1-4.json)

## 一、openclaw 排序管线实现级实取(关键事实)

代码搜索实取(inc225-research-raw1.json: `repo:openclaw/openclaw recency decay in:file` + `MMR` + `importance score path:extensions/memory-core` 三查定位实现文件), 源码原文实取(inc225-research-raw2/3.json):

### hybrid.ts —— 合并与排序骨架

- contentScore = vectorWeight × vectorScore + textWeight × scaledKeywordScore。
- 关键词分数饱和反转缩放(createKeywordScoreScale): BM25 分数按 relevance/(1+relevance) 饱和, 反转 relevance = score/(1-score), 按查询最强命中归一, 每个命中至多拿最佳向量分; score=1(未排名的文件名字面匹配)按最强处理。
- 管线顺序: 合并 → applyRetrievalRanking(importance × project → eligibilityScore, 源码注释 "Eligibility keeps importance and project affinity, but never ages out") → applyTemporalDecay → MMR → 分层选择。
- minScore 过滤用 eligibilityScore(decay 前的分数)。

### temporal-decay.ts —— 衰减公式

- applyTemporalDecayToScore: score × exp(-(LN2/halfLifeDays) × ageInDays); 年龄夹取 ≥0; 非有限 → 不衰减。
- evergreen 判定: MEMORY.md/USER.md/无日期 memory/ 文件 → 无时间戳 → 不衰减; 日期型 YYYY-MM-DD*.md 与会话活动索引时间 → 衰减。
- nowMs 测试钩子(确定性时间依赖行为)。

### project-ranking.ts —— importance 与项目乘数

- importance 乘数: 0.75 + max(1, min(10, floor(importance))) × 0.05 → [0.80, 1.25]; 缺位 → 1(中性)。
- 项目乘数: 全部 key 命中活跃项目 → 1.15, 否则 → 0.9。

### mmr.ts —— 多样性重排

- Carbonell & Goldstein (1998): maximize λ × relevance − (1−λ) × maxSimilarity(源码注释原文引用)。
- relevance 在候选集内 min-max 归一(分数全等 → 全 1); 贪心选择; 平分 → 高分者优先, 再平 → 原序优先; 选中项对剩余候选 running-max 增量更新(O(k²)); λ=1 → 纯分数降序。

### tokenize.ts —— 相似度口径

- CJK bigram + unigram + 词 token; Jaccard; 双空集 → 1; 无 token 文本 → 字面相等比较(1/0)。

### memory-config.md —— 默认值口径(raw4 实取)

- minScore 默认 0.35: "Minimum relevance score **before recency decay**, including importance and project weighting"。
- 30 天半衰期; MMR 固定 λ=0.7("fixed lambda of 0.7"); evergreen 文件不衰减; "Nullable importance is neutral, so no migration or new tuning"(缺位重要性中性, 无需迁移或调参)。

## 二、学术实现

- Generative Agents(arXiv:2304.03442, 摘要实取核验): 记忆流 + 反思合成 + 动态检索三元组; openclaw memory-search.md 明确引用其 recency/importance/relevance 且注明「不增加查询时模型调用」(确定性规则)。
- MMR 原始文献: Carbonell & Goldstein (1998)(经典论文非 arXiv, openclaw mmr.ts 源码注释引用)。
- arXiv 泛查 `all:"memory" AND all:"maximal marginal relevance"`(raw4, 5 命中): 2503.09249v1 DL-MMR(长度多样性 MMR 变体, 检索增强摘要) —— MMR 变体仍活跃的佐证; 其余与记忆排序无关。窄查询学术空位(与 inc-221/224 同形态)。

## 三、本项目差距分析

既有 recall 管线(HermesAdapter.recall 实查): 候选池(inc-224 时间窗) → 关键词路(bigram 覆盖率) + 向量路(余弦, minScore 门) → RRF 融合(k=60) → 时效有效性乘性(inc-220/221/222) → 图谱乘性(inc-209 ×1.2) → 社区乘性(inc-214 ×1.1) → topK 切片。

差距(全在排序侧):
- importance 无消费: 字段存在(0-100, 经验默认 50/对话 30)但 RRF 秩基不消费。
- 无 recency decay: 旧记忆无排序权重递减, 与新鲜记忆同权。
- 无 MMR 多样性: 近重复记忆可占据整个 topK 窗口。
- 关键词分数饱和反转缩放: N/A —— 我方关键词路是覆盖率制非 BM25, 且融合是 RRF 秩基(无量纲错配可修), 此项是设计差异非差距。
- minScore decay 前语义: 结构性满足 —— 我方 minScore 是向量路语义门, 作用于融合之前, 天然等价 openclaw「eligibilityScore 用 decay 前分」。

## 四、方案与实现

1. **新模块 electron/hermes/RecallRanking.ts**(纯函数、零 LLM、零 IO, 防御口径一律回落中性):
   - importanceMultiplier: 0.75 + clamp(importance,0,100)/100 × 0.5 ∈ [0.75,1.25] —— openclaw 1-10 整数口径 → 本项目 0-100 口径归一化适配; 默认 50 恰映射中性 1.0, 缺位/非法中性(openclaw "nullable importance is neutral" 纪律等价)。
   - recencyDecayFactor: exp(-(ln2/30) × ageDays) 源码等价; evergreen(type core, openclaw MEMORY.md/USER.md 等价)不衰减; 非有限 createdAt/nowMs/半衰期 → 1; 负年龄夹 0 → 1。
   - jaccardTokenSimilarity: openclaw tokenize.ts jaccardSimilarity 等价; token 由调用方注入 —— 本项目复用 KeywordRetriever.tokenize(CJK bigram + 词, 与关键词路同源, 不另立分词标准; openclaw 另有 unigram, 我方 bigram-only 口径偏差记录)。
   - applyMMRToScored: min-max relevance + 贪心 + 平分高分优先/原序优先 + running-max O(k²) + λ=1 退化 —— 源码逐行等价。
2. **HermesAdapter.recall 集成**(社区 pass 后、topK 切片前, 各自 try/catch 回退前一步排序):
   - importance × decay 乘性 pass: 年龄取文本层 timestamp(孤儿向量回落向量库 ts); type core evergreen。
   - MMR pass: 无条件运行(偏差: openclaw 仅 hybrid 路跑 MMR, FTS-only/vector-only 回退路不跑; 我方零配置路按设计即 keyword-only 且是未配置 embedding 用户的主体验面 —— 门控会让多数用户没有多样性, 故无条件运行, 超越 openclaw 同口径, 偏差记录); 相似度复用 KeywordRetriever 分词 + 空 token 字面相等口径(openclaw preparedTextSimilarity 等价)。
3. **测试**: 新增 tests/unit/recall-ranking.test.ts 22 例(纯函数 18 + recall 集成 4)。测试纪律发现两处(首跑捕获):
   - 探针词面必须 bigram 完全不相交 —— 「专属词面」这类共享后缀产生共享 bigram 导致跨用例误匹配(inc-222 单例累积教训升级);
   - MMR 集成判别须用彼此异质的命中组 —— 同文异质组相互 Jaccard=1 同样被惩罚(这是 MMR 正确行为非缺陷), 小集合 + RRF 秩差分下中段近重复不会被越过, 判别点取「异质命中越过第二条近重复」(模拟裕度充足, 对相似度误差稳健)。

## 五、本轮不做(backlog)

- 关键词分数饱和反转缩放: N/A(RRF 秩融合无 BM25 量纲问题); 若未来改加权融合再评估。
- 项目亲和乘数(1.15/0.9): 无用户面项目维度, 等数据模型演进。
- minScore 暴露到工具层: 关键词路无分数门, 等排序口径统一(inc-224 backlog 延续)。
- MMR unigram 补充: bigram 口径多轮稳定, 保持内部一致。
- openclaw exact-path 分层(exactPathSpecificity): 文件路径语义在记忆条目模型无对应物。
- store() createdAt/importance 透传(inc-224 backlog 延续): 本轮集成测试依赖 legacy 层直接构造排序维度, 透传落地后工具层可端到端控制。

## 六、验证

- 定向: 11 文件 190 例(recall-ranking 新增 22 例; memory-search-tool 26 / hermes-adapter smoke / hermes-memory integration / hermes-evolve-semantic / temporal-wiring / temporal-graph / memory-knowledge-tools / 目录守卫 / agent-brain-poc / 渐进披露全绿)。
- vue-tsc --noEmit 0 错 + tsc -p tsconfig.node.json --noEmit 0 错; eslint 3 改动文件 0 错(MODULE_TYPELESS_PACKAGE_JSON 警告为既有)。
- 全量 Vitest: 6214 passed, 0 failed, 480 文件(478 passed, 2 skipped), 36 skip, 488.7s(较 inc-224 的 6192/0/479/36 位移 +22 例即本批新增, 零回归)。

## 参考

- openclaw/openclaw 实现实取(2026-12-12, inc225-research-raw1/2/3.json): extensions/memory-core/src/memory/hybrid.ts / mmr.ts / temporal-decay.ts / project-ranking.ts / tokenize.ts
- openclaw docs/reference/memory-config.md(raw4): minScore 0.35 decay 前 / 30 天半衰期 / MMR λ 0.7 / importance 中性纪律
- arXiv(2026-12-12 实取, raw4): 2304.03442 Generative Agents 摘要核验; 2503.09249v1 DL-MMR
- Carbonell & Goldstein (1998) MMR(openclaw mmr.ts 源码注释引用)
- 本项目: inc-224 memory_search 时间窗 / inc-223 memory_search 工具面 / inc-208 RRF 融合 / inc-209/214 图谱社区乘性 / inc-220/221/222 时序召回 / KeywordRetriever bigram 口径
