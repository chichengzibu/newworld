# 调研报告: 混合裁决 —— 确定性精确匹配 + 逐对 LLM 校验 + 置换探针 (inc-217)

日期: 2026-12-12 · 主线: 记忆质量评测链(inc-212 尺子 → inc-213 严格基线 → inc-215 语义裁决 → inc-216 量尺修正 + 抽取契约 v2 → inc-217 裁决加固)
主题: inc-215/216 实证 9b 单次分配裁决不可靠(完美匹配对丢失/golden:null 非法条目/跨上下文不一致)。本轮按「确定性优先」学术路线重构裁决: 确定性精确匹配兜底 + 未匹配残余逐对 yes/no 校验 + 置换探针度量裁决稳定性, 产出 v4 产物。

## 一、开源现状(GitHub 实取, 2026-12-12)

| 仓库 | 星 | 定位 | 对本项目启示 |
| --- | --- | --- | --- |
| aliabbas-muhammadi/judgelab | 3 | LLM 裁判机会修正一致性(Cohen's kappa, Krippendorff's alpha) + bootstrap CI + CI 漂移门 | 机会修正方向正确; 无现成件可搬, kappa 为未来指标(§六) |
| mahmoudsajjadi/pace | 4 | Compute-matched 评测工具包 | 与本批无直接交集 |
| shmercer/pairwiseLLM | 4 | R 包 pairwise 比较工具 | pairwise 方向活跃; 本场景是闭集匹配, 不需要 |
| Coisini-cyber/judgecal | 0 | 裁判可靠性卡: 人类一致性/校准/运行间稳定性 | 与置换探针同理念(run-to-run stability), 无代码可借 |
| baranozgurtas/llm-judge-audit | 0 | 裁判可靠性基准: 人类一致/位置偏差/冗长偏差 | 偏差审计维度 —— 闭集匹配场景位置偏差不显著, 「不信任单判」纪律同向 |
| sean-mas/llm-judge-reliability | 0 | FaithBench 三裁判 vs 人类专家标签, 机会修正 | 多裁判交叉验证参照 —— 2612.11523 警示评审团不必然更优, 不采 |
| bhandarishikhar7313-cell/LLM-Judge | 1 | rubric 打分 + pairwise A/B + 偏差检测流水线 | 同品类散点, 无记忆评测交集 |

判断: 裁判可靠性 niche 全谱 ≤4★(三组搜索 LLM judge agreement reliability evaluation / self-consistency LLM evaluation / pairwise LLM comparison evaluation, 共 83 个结果全取头部) —— 活跃研究前沿但无现成件, 记忆质量评测链的裁决加固必须自研。本轮设计的核心论据来自学术线(§二): 把单次分配分解为确定性匹配 + 逐对独立判定。

## 二、学术实现(arXiv 全部实取核验, 2026-12-12)

| 编号 | 标题(略) | 对本项目启示 |
| --- | --- | --- |
| 2612.09244v1 | System One Decision Models Match or Outperform LLM Judges in Physician-Validated Rubric Grading | 确定性决策模型以零头成本追平或超过 LLM 裁判 → 确定性优先: 精确匹配兜底, LLM 只判无法确定性裁决的残余 |
| 2612.11523v1 | When Majority Vote Hurts: LLM-Judge Panels Can Trail a Single Judge | 评审团多数投票可能不如单判 → 不做盲目集成/多裁判投票; 稳定性信号(置换一致率)用于门禁而非抬分 |
| 2606.19544v2 | Reliability without Validity | 精确一致率不做机会修正会系统性高估区分力 → 严格分只作地板记录; 机会修正一致性(kappa)为未来指标 |
| 2503.05965v4 | Validating LLM-as-a-Judge Systems under Rating Indeterminacy | 裁判在模糊情形本身有不定性 → equivalent 只认严格布尔 true, 不确定判 false(不要猜测) |
| 2611.40719v1 | When Agreement Hides Disagreement | 高一致率可能掩盖分歧 → 三口径(严格/语义/混合)并列记录不混用, 置换一致率暴露漂移 |
| 2602.06625v2 | FairJudge: An Adaptive, Debiased, and Consistent LLM-as-a-Judge | 自适应/去偏/一致裁判是长期方向; 本轮以任务分解而非改模型应对 |
| 2306.05685v4 | MT-Bench(inc-215 已核验) | 裁决纪律源头: 温度 0/单条判据/一对一分配契约 |

## 三、现状盘点(裁决不稳定实证)

inc-215/216 原始输出(v2/v3 产物, rawOutput 与裁决原文全部在库)诊断出三类事实:

1. 完美匹配对丢失: BEFORE 运行(golden v1)匹配了 属于↔成员 却漏配完美对 计费服务--依赖-->账本服务; AFTER 运行(golden v2)漏配 Alice--负责-->New World(抽取与 golden 是精确匹配同键, 本应确定性命中)。
2. 非法条目: AFTER 运行返回 golden:null —— 防御解析按契约剔除, 原文保留。
3. 跨上下文不一致: 同一抽取结果(temperature 0 下跨运行逐字节一致; 本轮 v3/v4 两次运行单判 raw 再次验证逐字节一致)在不同 golden 上下文下分配行为不一致。

结论: 抽取是确定性的, 裁决的「分配搜索」不可靠。根因是单次调用同时承担候选生成 + 逐对判断 + 全局分配 —— 一对一约束使其成为搜索任务, 9b 搜索能力不足。解法是任务分解: 分配交给确定性键(零搜索), LLM 只判单对是否等价(无约束无搜索)。

## 四、方案与实现

### 4.1 裁决内核(electron/hermes/MemoryJudge.ts, 新增 7 导出)

1. autoMatchRelations: 确定性精确匹配, 键 = normalizeEntityName(from) + normalizeRelationLabel(label) + normalizeEntityName(to)(与 MemoryQuality.scoreRelationExtraction 完全同口径, 含 24 字标签截断), 一对一先到先得, golden 侧重复键只有首个可被匹配; 产出 matches + 两侧未匹配索引。
2. RELATION_VERIFY_SYSTEM_PROMPT: 逐对 yes/no 校验 —— pair 从 0 编号每对恰好裁决一次, 不允许 null 或越界; equivalent 成立 = 同实体 + 同方向 + 含义成立; 「我/本人/me」与「用户」视为同一实体; 主客体指向不同事物不等价; 不要猜测, 不确定判 false。
3. parseRelationVerify: 与 parseRelationJudge 同款防御纪律 —— fence 剥离 → 花括号截取 → JSON.parse; verdicts 非数组 → null(契约违反); pair 非整数/负数/越界逐条丢弃不拖垮整批, 重复 pair 保留首次; equivalent 只认严格布尔 true(字符串 "true" 按 false); 全部无效 → 合法空结果。
4. buildRelationVerifyUserPrompt: A#/B# 索引行式载荷(候选对编号 + 两侧原始索引), 裁决可溯源。
5. combineHybridMatches: auto + 校验 yes 对合并, 一对一再校验(校验对与 auto 对冲突即丢弃) —— 评分器对输入完整性负责。

### 4.2 评测链路(tests/integration/memory-quality-live.test.ts → v4 产物)

1. (a3) 混合裁决: auto 匹配 → 未匹配残余叉积候选 → 单次 verify 调用(temperature 0, maxTokens 600) → combine → scoreRelationExtractionSemantic(与严格/语义同计分口径)。候选 = 0(抽取已精确匹配)时不调用 LLM。
2. (a4) 置换探针: FNV-1a(种子 = 场景 id) + xorshift32 + Fisher-Yates 确定性打乱 golden → 重跑混合裁决 → permOrder 将 golden 索引映射回原序 → matchSetAgreement(Jaccard) = 一致率。一致率 1 = 裁决不随输入顺序漂移。
3. v4 writer 取代 v3 writer: 产物 docs/release/memory-quality-baseline-v4.json 三裁决全记录(singleCall/hybrid/permutationProbe 各 method + reference + note), overall 新增 relationF1HybridAvg/relationPrecisionHybridAvg/relationRecallHybridAvg/hybridContractRate/permutationAgreementAvg; v1/v2/v3 产物冻结在库。

### 4.3 设计取舍

- 确定性优先(2612.09244): 精确匹配对永不过 LLM —— 「完美匹配对丢失」失败模式被结构性消灭。
- 任务分解而非评审团: 不做多裁判投票(2612.11523 警示); 逐对独立判定消除分配的搜索属性。
- 保守纪律(2503.05965): equivalent 只认 true, 不确定判 false —— 跨语言改写对可能少认(§五 english-memory 实证), 诚实记录不靠放宽口径找回。
- 稳定性度量先行: 置换一致率是可复现信号, 质量自动门禁(backlog)以其为「裁决可信」前提。

## 五、实测(真实数字, qwen3.5:9b, 2026-12-12 02:40)

| 口径 | F1 平均 | P 平均 | R 平均 | 说明 |
| --- | --- | --- | --- | --- |
| 严格(MemoryQuality) | 0.4667 | - | - | 地板; 与 v3 同值(抽取确定性复现) |
| 语义(单次分配裁决) | 0.8000 | 0.8095 | 0.7917 | 天花板; raw 与 v3 运行逐字节一致 |
| 混合(本轮) | 0.6333 | 0.6429 | 0.6250 | hybridContractRate 2/2(多会话候选 0 无契约可判记 null) |

实体 F1 1.0000, 社区摘要 0.7199, 抽取/摘要契约保持率均 1.0; 置换一致率平均 0.9167。

| 场景 | 严格 | 语义 | 混合 | auto | 候选 | 校验 yes | 置换一致率 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| mixed-entities | 0.400 | 0.400 | 0.400 | 3 | 20 | 0 | 0.75 |
| english-memory | 0 | 1.000 | 0.500 | 0 | 4 | 1 | 1 |
| multi-session-merge | 1.000 | 1.000 | 1.000 | 6 | 0 | - | 1 |

四条关键发现:

1. 结构性保障生效: multi-session-merge 抽取已 6/6 精确匹配 → auto 全覆盖, 候选 0, 全程无 LLM 调用, 混合 = 1.0; mixed-entities 的 Alice--负责-->New World(inc-216 AFTER 运行被单判丢失的完美对)本轮由 auto 找回(extracted 4 ↔ golden 0)。完美匹配对不再依赖 LLM。
2. 主语漂移对正确拒绝: mixed-entities 20 候选全判 false —— 抽取侧把项目级事实归到用户名下(用户--使用-->pnpm vs golden New World--构建-->pnpm), 主体不同 → 不等价。混合口径诚实暴露抽取质量缺口(backlog 双层抽取), 而非裁判宽容掩盖。
3. 跨语言改写少认(保守性代价): english-memory 的 不再使用 mysql vs golden replaced MySQL —— 单判 true(语义 1.0), 逐对校验 false(混合 0.5)。「不再使用」只表停用, 「replaced」含取代语义, 强弱不同; 不要猜测纪律下判 false 合法。跨语言标签对齐(inc-213/216 backlog 沿用)是根治路径。
4. 置换探针捕获真实漂移: mixed-entities 一致率 0.75 —— golden 重排后 1 个候选对裁决翻转(直接运行 yes 0, 置换后运行 yes 1, Jaccard 3/4); english/multi 均 1。残余顺序敏感性被限定在 verify 环节(auto 顺序无关)且可度量 —— 这正是自动门禁需要的「裁决可信」信号。

三口径谱系: 严格地板 0.4667 ≤ 混合 0.6333 ≤ 语义天花板 0.8000。混合 ≥ 严格是结构保证(auto 匹配集 ⊇ 严格匹配集, verify 只增不减); 语义可高于混合(单判更宽容)但跨上下文不稳定。三口径在 v4 产物并列记录不混用。

## 六、本轮不做(backlog 更新)

1. 机会修正一致性: Cohen's kappa/Krippendorff's alpha(2606.19544/judgelab 方向) —— 需人类标注裁决样本, 独立迭代。
2. 跨语言标签对齐: english-memory 少认的根治(提示词语言对齐或 golden 双语标注), 独立迭代。
3. 主语漂移双层抽取: 项目级 vs 用户级事实分层(inc-216 backlog 沿用)。
4. 否定表示设计: valence/弃用边/边失效 + golden 否定口径统一(mem_a3 无边 vs mem_b2 replaced 边), 需产品决策。
5. 时序取代/失效: graphiti 边失效/MemOS 整合参照。
6. 质量自动门禁阈值: v4 基线攒点; 置换一致率为裁决可信前提信号。
7. 候选规模: 叉积为 O(n×m) 单调用, 当前 golden ≤6 关系安全; 图规模增大需分批/分区策略。
8. 裁判评审团: 不做(2612.11523), 稳定性需求升级时再评估。

## 七、验证

- 单测 tests/unit/memory-judge.test.ts: 32 例(13 旧 + 19 新: autoMatch 7 + parseVerify 防御 6 + 合并计分 4 + 提示词契约 2)。
- 默认门禁: memory-quality-live 4 skipped(3 场景 + v4 writer)。
- 实弹: 4 passed(21.4s), 产物 docs/release/memory-quality-baseline-v4.json 入库。
- 复现性: v3/v4 两次运行单判 raw 逐字节一致; 三场景抽取 rawOutput 与 v3 同(temperature 0)。
- vue-tsc --noEmit(双 tsconfig): 0 错误。eslint(MemoryJudge.ts / memory-judge.test.ts / memory-quality-live.test.ts): 0 错误。
- 定向 vitest(memory-judge / memory-prompts / memory-quality / graph-community / community-wiring): 111 passed。
- 全量 vitest: 6095 passed / 0 failed / 36 skipped / 6131 例, 477 文件(475 passed + 2 skipped), 时长 477.6s; 较 inc-216(6076/0/36/6112)位移 +19 例单测。
- 无新工具面/无新 IPC/无 BUILTIN_TOOLS 变化, 目录守卫不受影响仍 5/5。

## 参考

- GitHub: 三组搜索(LLM judge agreement reliability evaluation / self-consistency LLM evaluation / pairwise LLM comparison evaluation)全部 API 实取, 原始响应 .tmp-build-logs/inc217-research-raw.json; 裁判可靠性 niche ≤4★ 结论基于此。
- arXiv: 2612.09244v1 / 2612.11523v1 / 2606.19544v2 / 2503.05965v4 / 2611.40719v1 / 2602.06625v2 摘要实取核验(.tmp-build-logs/inc217-research-raw2.json); 2306.05685v4 于 inc-215 核验。
- 库内: docs/release/research-relation-semantic-judge-2026-12-12.md(inc-215), research-extraction-contract-v2-2026-12-12.md(inc-216), memory-quality-baseline-v3.json(BEFORE 对照), memory-quality-baseline-v4.json(本轮产物)。
