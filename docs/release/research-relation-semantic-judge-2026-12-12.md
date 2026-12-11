# 调研报告: 关系语义裁决(LLM-as-judge) —— inc-215

日期: 2026-12-12 · 主线: 记忆质量评测链(inc-212 尺子 → inc-213 严格基线 → inc-215 语义天花板)
主题: inc-213 基线暴露关系 F1 0.139 的严格地板; 本轮引入 LLM 语义裁决测量「同一事实是否被记录」的语义天花板, 与严格地板并列记录, 不互相替代。

## 一、开源现状(GitHub 实搜, 2026-12-12)

检索词与总量: LLM as a judge evaluation(1835 个仓库) / relation extraction LLM(102) / RAG evaluation faithfulness(767)。

| 仓库 | 星 | 最近推送 | 定位 | 对本项目启示 |
| --- | --- | --- | --- | --- |
| CSHaitao/Awesome-LLMs-as-Judges | 632 | 2025-07 | LLMs-as-Judges 综述官方仓库 | 裁决方法谱系全图景; 位置/冗长/自我增强偏差清单 |
| ai-evals-course/judgy | 110 | 2025-05 | 裁决指标置信区间估计 | judge 结果应带不确定性口径 —— backlog(多 judge 交叉) |
| Calibre-Labs/reforge-ai-evals | 109 | 2026-11 | 面向编码智能体的 evals 工具箱 | eval 与开发流融合趋势, 与本项目「评测长在链路里」同向 |
| UW-Madison-Lee-Lab/LLM-judge-reporting | 90 | 2025-11 | 裁决报告纠偏 + CI 插件框架 | 报告纪律: 偏差校正与置信区间 —— backlog |
| delip/autorubric | 78 | 2026-12-06 | rubric 化评测库(仍在活跃更新) | rubric 最佳实践; 但见 2609.02942 的伪影警告 |
| cyberark/simple-llm-eval | 68 | 2026-12-10 | 极简 LLM-as-judge 评测 | 简单判据可工程化; 与本轮「只判同一事实」哲学一致 |
| daviden1013/llm-ie | 68 | 2026-11 | LLM 信息抽取工具包(NER/RE) | 抽取侧组件参考; 评测侧无现成件 |
| OpenAgentHQ/openagent-eval | 17 | 2026-12-04 | local-first RAG/Agent 评测(18+ 指标) | RAG 评测搜索最高仅 17 星 —— 评测维度普遍内置于栈, 无独立件可抄 |

判断: LLM-as-judge 已是评测层标配(综述仓库 632 星, rubric 库 2026-12 仍在更新), 但记忆/图抽取方向的语义裁决没有可直接搬的开源件(RAG eval 搜索全部 ≤17 星, 评测都长在框架内部)。本轮自建轻量 judge: 契约编号匹配 + 防御解析 + 与严格分同口径计分数学。

## 二、学术实现(arXiv 全部实取核验, 2026-12-12)

| 编号 | 日期 | 标题(略) | 对本项目启示 |
| --- | --- | --- | --- |
| 2306.05685v4 | 2023-06 | Judging LLM-as-a-Judge with MT-Bench and Chatbot Arena | 裁决纪律源头: 温度 0、单条判据、与人类 gold 高一致率; pairwise 用于开放式比较 —— 本场景是编号匹配契约, 单判足够 |
| 2609.02942v1 | 2026-08 | Rubric Artifacts in LLM-based Automated Text Generation Evaluation | rubric 越复杂伪影越多 —— judge 只问「是否记录同一事实」, 不加多维打分 |
| 2610.41901v1 | 2026-10 | ReX-GG: LLM Ensemble Pipeline for Relation-extraction and Graph Generation | RE→图是学界既定路线; 本项目记忆图(实体+关系+社区)同型 |
| 2610.41552v2 | 2026-10 | Enhancing Knowledge Entity Relation Extraction ... (T5-LoRA) | 微调路线 macro F1 0.74/0.70 仍不满; 不微调场景更需评测侧量尺而非换模型 |
| 2610.17402v1 | 2026-10 | Evaluating Temporal Reasoning ... Allen's Interval Algebra | 输出格式错误吃掉整行, 事后解析器把覆盖率 0.60 拉回 0.84 —— 防御解析值得单独写, 本轮 parseRelationJudge 即此纪律 |
| 2612.16005v1 | 2026-12 | CoMeL: Core Entity-Driven Medical Knowledge Extraction | 实体驱动抽取方向与本项目实体图召回同向 |

## 三、现状盘点(为什么做这一轮)

inc-213 真实基线(qwen3.5:9b, 无重试): 实体 F1 0.933, 关系 F1 0.139(P 0.114 / R 0.178), 社区 0.744(coverage 1.0 / grounding 0.359)。

关系低分拆解: 严格口径把「标签词表变体」计为 missed+spurious —— golden 用 技术栈/构建/负责, 提示词示例教模型说 使用/...; english-memory 场景严格 0 分但事实其实都记录了。严格地板诚实, 但低估「同一事实已被记录」, 且无法区分「漏了事实」与「换了个说法」。

本轮不动抽取侧(改抽取提示词 = 改基线, 需要独立迭代), 只在评测侧加裁决测语义天花板 —— 两把尺子并列记录, 互为印证。

## 四、方案与实现

1. 裁决契约(MemoryPrompts): RELATION_JUDGE_SYSTEM_PROMPT —— 抽取/golden 从 0 编号; 等价 = 同实体 + 同方向 + 同语义; 标签措辞差异容忍(使用 vs 技术栈 OK), 主客体不同判不等价; 一对一分配; 无匹配回 {"matches":[]}; 不要猜测。buildRelationJudgeUserPrompt 铺 A/B 两集合(from --label--> to 行式)。
2. 防御解析 + 计分(MemoryJudge): parseRelationJudge 依次 fence 剥离 → 花括号截取 → JSON.parse → 逐条剔除非整数/负数/越界/重复(先到先得保一对一); 全部无效 = 合法空结果而非错误。scoreRelationExtractionSemantic 与 MemoryQuality matchMetrics 同口径(双空 1/1/1; 抽取空 P=0; golden 空 R=1; F1=2PR/(P+R), 和为 0 时 0) —— 两把尺子只在「命中怎么判」不同, 计分数学一致, 严格分与语义分可比。
3. 评测链路(memory-quality-live): 每场景抽取后追加一次裁决调用(temperature 0, maxTokens 400, 同款 LlmClient 生产链路); 契约失败不重试, 语义维度记 null 且原样保留 rawOutput; v2 产物与 v1 同一次运行写出, 形状冻结互不覆盖。
4. 结果(真实数字, 2026-12-12 02:04, qwen3.5:9b):

| 场景 | 严格 F1 | 语义 P | 语义 R | 语义 F1 |
| --- | --- | --- | --- | --- |
| mixed-entities | 0.167 | 0.714 | 1.000 | 0.833 |
| english-memory | 0.000 | 0.667 | 1.000 | 0.800 |
| multi-session-merge | 0.250 | 0.200 | 0.333 | 0.250 |
| 平均 | 0.139 | 0.527 | 0.778 | 0.628 |

裁决契约达成 3/3; v1 分数跨两次运行完全复现(temperature 0, 差异仅时间戳/时长 7 行) —— 严格分在此模型上可复现, 是后续自动门禁的前提信号。

结论: 语义天花板 0.628 印证「严格地板低分主要是词表口径噪音」; english-memory 0 → 0.8 直接坐实标签词表失配诊断; multi-session-merge 两口径同为 0.25 —— 跨会话合并是真实能力短板而非口径问题, 是本轮最诚实的信号, 进 backlog。

## 五、本轮不做(backlog)

- 裁决模型交叉验证(judge 敏感性分析; 参考 judgy / LLM-judge-reporting 的 CI 思路)
- 关系邻域召回扩展(语义裁决已解锁该方向, 需独立迭代)
- 质量自动门禁阈值(需 2-3 个基线点再定阈值)
- 摘要语言对齐提示词(cross-lingual grounding 修复, inc-213 backlog 沿用)
- 多 judge 集成 / pairwise 位置偏置消解(MT-Bench pairwise 面向开放式比较; 本场景编号契约单判足够)
- 抽取侧提示词词表对齐 golden(改基线, 独立迭代 + 独立报告)

## 六、验证

- 单元测试 tests/unit/memory-judge.test.ts: 13 例(解析防御 6 + 计分数学 5 + 提示词契约 2)。
- 默认门禁: memory-quality-live 5 skipped(NW_MEMORY_QUALITY 未开, 不污染电池信号)。
- 实弹: NW_MEMORY_QUALITY=1 → 5 passed(3 场景 + v1 + v2 写出), 9-14s。
- vue-tsc --noEmit -p tsconfig.node.json 与 vue-tsc --noEmit: 0 错误。
- eslint(MemoryPrompts.ts / MemoryJudge.ts / memory-judge.test.ts / memory-quality-live.test.ts): 0 错误。
- 定向 vitest(memory-judge / memory-prompts / memory-quality / graph-community / community-wiring): 87 passed。
- 全量 vitest: 6071 passed / 0 failed / 37 skipped / 6108 例, 477 文件(475 passed + 2 skipped), 时长 477.8s; 较 inc-214 基线(6058/0/476/36)位移 +13 例单测 +1 例 skip(v2 writer) +1 文件(memory-judge.test.ts)。

## 参考

- GitHub: CSHaitao/Awesome-LLMs-as-Judges(632 星), ai-evals-course/judgy(110), Calibre-Labs/reforge-ai-evals(109), UW-Madison-Lee-Lab/LLM-judge-reporting(90), delip/autorubric(78), cyberark/simple-llm-eval(68), daviden1013/llm-ie(68), OpenAgentHQ/openagent-eval(17)。
- arXiv: 2306.05685v4 / 2609.02942v1 / 2610.41901v1 / 2610.41552v2 / 2610.17402v1 / 2612.16005v1 —— 全部 2026-12-12 实取核验, 原始响应存 .tmp-build-logs/inc215-research-raw.json(gitignored)。
- 库内: docs/release/research-live-memory-baseline-2026-12-12.md(inc-213), docs/release/memory-quality-baseline-v1.json, docs/release/memory-quality-baseline-v2.json。
