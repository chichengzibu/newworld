# 记忆质量真实评测调研报告(inc-213 · 首次真实模型基线)

- 日期: 2026-12-12
- 范围: 记忆管线质量度量的第一步实弹 —— 真实模型 × 真实提示词契约 × 真实评分内核, 产出可入库基线
- 动机: inc-212 交付了评测尺子(MemoryQuality)与 golden 标注集, 但全程 LLM mock —— 「尺子准不准」与「真实模型能考多少分」仍是未知数; 召回侧融合(社区摘要进检索)的质量前置条件也悬而未决。本迭代把尺子对准真实模型, 拿到第一份诚实基线
- 方法: 开源项目数据经 GitHub REST API 实时抓取(2026-12-11T17:21Z UTC, 即本地 12-12 01:21), 论文元数据经 arXiv API 实时抓取(2026-12-11T17:27Z UTC); 模型探针为本机 Ollama 实测(2×RTX3090 / i5-13600KF / 128GB); 基线数字出自 tests/integration/memory-quality-live.test.ts 真实运行, 无重试无修饰

## 一、开源与工业现状(GitHub API 实时数据, 2026-12-12)

| 项目 | Stars | 最近推送 | 定位 | 可取机制 |
|---|---|---|---|---|
| mem0ai/mem0 | 70359 | 2026-12-11 | Agent 记忆层(抽取+检索) | 官方记忆质量评测脚本(答案准确率/相似度)持续维护 —— 抽取质量可度量是工业共识; 其评测依赖端到端问答正确率, 与本项目管线级确定性口径互补 |
| topoteretes/cognee | 33959 | 2026-12-11 | 开源 agent 记忆 SDK(知识图谱管线) | 图谱构建管线与本项目 EntityGraph 同构; 其评测面未见公开基准数字 —— 管线级评测是行业空白 |
| getzep/graphiti | 33480 | 2026-12-11 | Agent 实时知识图谱引擎 | 较 inc-212 抓取(+2★)持续活跃; 实体消歧靠 LLM 裁决 —— 本基线关系 F1 0.139 的标签变体问题与其威胁模型同源 |
| rohitg00/agentmemory | 30875 | 2026-12-10 | 跨 agent 持久记忆层 | 「#1 based on real-world benchmarks」仍为项目自述口径, 本报告不背书; 跨客户端一致性评测维度列入后续观察 |
| letta-ai/letta | 25717 | 2026-10-18 | MemGPT 官方延续 | 记忆质量依赖抽取/归档决策质量 —— 与本项目 LLM 抽取面同威胁模型 |
| doobidoo/mcp-memory-service | 2205 | 2026-12-11 | MCP 记忆服务 | 记忆服务化的 MCP 生态位 —— 与本项目工具面(41 内置工具)生态兼容方向一致 |
| NirDiamant/Agent_Memory_Techniques | 1172 | 2026-11-01 | Agent 记忆技术策展 | 技术选型索引入口 —— 持续跟踪源 |
| TeleAI-UAGI/Awesome-Agent-Memory | 753 | 2026-12-09 | Agent 记忆系统/基准/论文策展清单 | 评测基准生态的索引入口 —— 持续跟踪源 |
| GoodAI/goodai-ltm-benchmark | 90 | 2024-12-17 | 长期记忆基准 | 独立评测仓库星数天花板(90★, 且已停更两年) —— 评测能力仍内建于记忆产品, 未成独立品类, 印证「评测内建于记忆栈」路线 |
| LCM-Lab/MemoryRewardBench | 9 | 2026-08-31 | 记忆奖励基准 | 记忆质量作为奖励信号的新方向 —— 与本项目 SelfLearner 执行侧学习面潜在交汇, 列入后续观察 |

搜索 'agent memory benchmark' / 'LLM long-term memory evaluation' / 'memory graph agent RAG'(stars 降序)三连抓: 高星项目全部是记忆产品本身(mem0/cognee/graphiti/agentmemory), 评测类仓库星数 ≤90 且或停更或极新 —— 与 inc-212 结论一致且加强: 管线级记忆质量评测是行业空白, 本项目 MemoryQuality 确定性口径 + golden 集路线没有现成对标可抄, 只能自己立标准。

## 二、学术实现(arXiv API 实时数据, 2026-12-12)

| 论文 | 发表 | 与本迭代的关系 |
|---|---|---|
| Evaluating Memory in LLM Agents via Incremental Multi-Turn Interactions (MemoryAgentBench, 2507.05257v4) | 2025-07 | 实时验证(标题复核): 增量多轮交互下的记忆四能力(精确检索/测试时学习/长程理解/时序推理) —— 任务级评测口径, 与本项目管线级评测互补; 其「测试时学习」维度对应本项目 SelfLearner 面, 列入后续观察 |
| DC-Bench: Does Agent Memory Keep What Decisions Depend On? (2612.01503) | 2026-12-01 | 摘要实时抓取: 以「决策依赖」为锚点评测记忆保留 —— 与本项目 memory-reaches-llm/retrieval-fusion 面同域: 存了什么不够, 决策要用得到才算数; 召回侧融合迭代的质量口径参考 |
| GateMem: Benchmarking Memory Governance in Multi-Principal Shared-Memory Agents (2606.18829) | 2026-06 | 摘要实时抓取: 多主体共享记忆治理基准 —— 与本项目 ToolGate 权限面 + memory-poisoning-adversarial 测试同域, 治理维度学术化佐证 |
| Deterministic Conflict Resolution for Shared Memory in Multi-Agent LLM Systems (2611.41382) | 2026-11 | 摘要实时抓取: 共享记忆冲突的确定性消解 —— 与本项目 MemoryConflict(规则裁决 + LLM keep-both/supersede/reinforce)同题; 确定性优先路线的独立佐证 |
| E2Mem: Learning to Evolve Agentic Memory Efficiently via Reasoning within Semantic Boundaries (2612.05645) | 2026-12-05 | 摘要实时抓取: 语义边界内高效演化记忆 —— 与本项目 curator/consolidation 演化面同题, 列入后续观察 |
| OmniMemBench: Towards Scalable Evaluation of Long-Term Omni-Modal Agent Memory (2611.41580) | 2026-11 | 摘要实时抓取: 全模态长期记忆可扩展评测 —— 文本记忆评测的模态边界参照 |
| Meta-Cognitive Memory Policy Optimization for Long-Horizon LLM Agents (2605.30159) | 2026-05 | 摘要实时抓取: 元认知记忆策略优化 —— 记忆读写策略的学习化, 与 SelfLearner 执行侧学习交汇 |
| LongMemEval (2410.10813v2) / LoCoMo (2402.17753) | 2024-10 / 2024-02 | id_list 实时复核标题无误(继承 inc-212 勘误后的正确 id) —— golden 标注集路线的学术出处持续有效 |

勘误记录(诚实披露): 本次按记忆猜测 MemoryAgentBench 为 2509.22181 —— 实时验证该文为 "CRB minimization for PASS Assisted ISAC"(无线通信论文, 完全无关), 正确 id 为 2507.05257(已实时验证标题)。与 inc-210/212 勘误同款处置 —— 猜测 id 一律实时验证后方可入报。

## 三、现状盘点(代码实查 + 本机探针)

**生产路由事实(代码实查)**: LlmClient.chat 对 provider 'openai'/'openai-compatible' 且 isOllamaConfig(端口 11434 或 apiFlavor=ollama)的请求, 路由到 OllamaAdapter 原生 /api/chat —— 请求体带 `think: req.think ?? false`(MemoryDistiller 未显式传 think, 即生产默认关闭思考模式) + `num_ctx` 限窗(2048-32768 钳制, 默认 8192) + `num_predict: maxTokens`。文件头注释明说设计动机: OpenAI 兼容端点不按请求限 num_ctx, 本地思考模型会加载宣称的超大上下文, 首 token 前耗时数分钟。

**探针踩坑(诚实披露)**: 本迭代探针初版直接打 /v1/chat/completions 且未带 think:false —— qwen3.5:9b 两个任务均 300s 超时(思考模式生成海量推理 token)。这恰好实证了 OllamaAdapter 存在的原因: 生产路径原生就绕开了这个坑。探针修正为与生产同型(原生 /api/chat + think:false + num_ctx 8192)后, 同模型同 prompt 抽取 9.9s 完成。

**本机模型矩阵(探针实测, 2026-12-12)**:

| 模型 | 抽取耗时 | 抽取实体 F1 | 抽取关系 F1 | 摘要耗时 | 摘要 JSON 契约 | 生产超时预算(15s/20s)内? |
|---|---|---|---|---|---|---|
| qwen3.5:9b | 9.9s | 1.00 | 0.18 | 2.7s | 通过 | 是(唯一) |
| qwen3.8-27b-q4km | 62.6s | 1.00 | 0.00 | 11.8s | 通过 | 否(抽取超预算 4 倍) |
| qwen3.8 | 46.3s | 1.00 | 0.00 | 0.9s | 通过 | 否 |

选型结论: qwen3.5:9b —— 唯一落在生产超时预算内的模型, 且关系 F1 为三者最高(27b 变体关系全错: 实体对正确但标签词表与 golden 全不匹配, 见 §五)。27b 变体要可用, 需产品决策调整 GRAPH_EXTRACT_TIMEOUT_MS(当前 15s 为 inc-209 空闲窗策展设定), 列入 backlog 而非本迭代擅动。

## 四、本迭代方案(inc-213 范围)

### ① 提示词契约单一来源(electron/hermes/MemoryPrompts.ts)
- GRAPH_EXTRACT_SYSTEM_PROMPT / COMMUNITY_SUMMARY_SYSTEM_PROMPT 自 MemoryDistiller 逐字迁移(校验脚本对 git HEAD 原文逐字节比对一致: 525/282 字符);
- 新增 buildGraphExtractUserPrompt(事实 0 起编号 + trim + 200 字截断)与 buildCommunityUserPrompt(实体/关系分节 + 成员 1 起编号 + 30/40 上限 + (无) 兜底)—— 均为 MemoryDistiller 既有构建逻辑的逐字迁移;
- 零依赖设计: 不 import electron/LLM 模块, 生产链路与评测链路共用同一份, 手抄漂移(评测悄悄失效的根因)从结构上消除;
- MemoryDistiller 改为引用常量 + 构建器(8 增 39 删); 迁移范围外: CONFLICT_SYSTEM_PROMPT(冲突裁决)仍内联, 有单测钉住边界。

### ② 契约钉死(tests/unit/memory-prompts.test.ts, 11 例)
构建器逐字迁移钉住 6 例(编号起点/截断/分节/上限/(无) 兜底) + system 契约标记 2 例(JSON 形状/类别白名单/factIndex/不虚构纪律) + 防漂移源码检查 3 例(MemoryDistiller 不再内联两常量/必须引用 MemoryPrompts/CONFLICT 仍内联)。

### ③ 真实评测(tests/integration/memory-quality-live.test.ts, 4 例, 门禁 NW_MEMORY_QUALITY=1)
- 默认全量跑显式 SKIP(4 例), 不污染电池信号; 门禁开 + Ollama 在 + 模型在位 → 真实执行;
- 链路全真: golden 记忆 → MemoryPrompts 构建 → LlmClient(生产路由 → OllamaAdapter) → parseGraphExtraction/parseCommunitySummary(生产解析) → MemoryQuality 评分(生产尺子);
- 诚实纪律: 无重试, JSON 契约失败计 0 原样记录; 传输失败(ok=false)硬断言暴露; 基线非门禁, 不设质量阈值断言;
- 产物 docs/release/memory-quality-baseline-v1.json 入库(模型/时间戳/逐场景 P/R/F1 + coverage/grounding + 原始 LLM 输出 + 总体均值 + 口径提示)。

### ④ 门禁影响面
单测 +11 例; 集成 +4 例(默认 SKIP); vue-tsc 双配置通过; eslint 四文件通过; 记忆簇相关子集(13 文件 165 例)先行绿, 全量回归见 §七。

## 五、基线结果(真实数字, 诚实解读)

总体(qwen3.5:9b, 2026-12-11T17:32Z, 产物在库):

| 维度 | 均值 | 解读 |
|---|---|---|
| 实体抽取 | P 0.889 / R 1.000 / F1 0.933, 类别一致率 0.833 | 中英混合与纯英文场景双满分; 跨会话合并场景抽出 2 个伪实体(「我」「新账本」) —— 代词过度抽取 + 别名变体, 实体规范化进 backlog |
| 关系抽取 | P 0.114 / R 0.178 / F1 0.139 | 全线最弱面。实体对大多正确但标签词表不匹配: golden 标注词表(技术栈/构建/负责)与提示词示例词表(使用/位于/负责/拥有/偏爱/属于)不一致, 模型倾向提示词示例(使用); 严格三元组口径把标签变体计 missed+spurious(inc-212 已声明的设计取舍) |
| 社区摘要 | score 0.744(coverage 1.000 / grounding 0.359) | coverage 满分有提示词结构效应 —— 成员名在 user 载荷里逐条列出, 复述即命中, 该维度接近同义反复, 真实信号在 grounding; grounding 低的主因是复述式改写: english-memory 场景模型用中文写摘要(标题「Phoenix 数据库迁移」), 拉丁词 token 在英文语料中回溯率仅 0.138 |
| 契约遵守 | 抽取 6/6, 摘要 6/6 | 三场景 × 两任务 JSON 契约全数保持, 生产解析防御一次都没被触发 —— 提示词纪律在 9b 级模型上即成立 |

分场景: mixed-entities 实体 F1 1.0/关系 F1 0.167/摘要 0.80; english-memory 实体 F1 1.0/关系 F1 0/摘要 0.655; multi-session-merge 实体 F1 0.8(伪实体 我/新账本)/关系 F1 0.25/摘要 0.776。耗时: 抽取 3.2-7.3s, 摘要 0.6-2.7s —— 全部在生产超时预算内。

**基线告诉我们的三件事**:
1. 关系标签是开放词表, 严格口径下分数会被词表变体系统性压低 —— 语义别名匹配(LLM 裁决)从「backlog 备选」升级为「有实数支撑的第一优先」;
2. 摘要的词汇 grounding 受跨语言改写惩罚 —— 要么语言对齐提示词(跟随语料语言), 要么 grounding 换语义 judge; 前者便宜, 后者是 LLM judge 批次的子集;
3. 实体层已够好(F1 0.933), 召回侧融合(社区摘要进检索)的质量前置条件就此具备 —— 下一迭代的主菜。

## 六、本轮不做(诚实记录)

- 召回侧融合(社区摘要进检索): 本基线是其质量前置, 融合实现属下批;
- 语义忠实度 LLM judge / 关系语义别名匹配: 有实数支撑但属新能力面, 属下批;
- 质量自动门禁阈值: 基线 v1 仅一个模型一个硬件点, 阈值需 2-3 个基线点(模型/硬件方差)后设定;
- 代词实体过滤与实体规范化(「我」「新账本」类伪实体): backlog;
- 跨语言 grounding / 语言对齐摘要: backlog(与 LLM judge 批次合并评估);
- 任务级评测(MemoryAgentBench/DC-Bench 口径): 远期;
- 层级社区 / MemGPT 式分页 / UI 图谱面板: 延续 backlog;
- 产品决策待办(新装默认 craft vs safe / i18n 空态文案 / allowExecution 清理 / 签名): 延续。

## 七、验证计划

- 单测: memory-prompts 11/11 绿; 记忆簇相关子集先行 13 文件 165 例绿;
- 类型: vue-tsc 双配置(node + src)通过; eslint 四改动文件通过;
- 全量: vitest 全量回归, 计数位移 = +2 文件 +15 例(11 单测 + 4 集成默认 SKIP), 以实际运行输出为准入报台账;
- 实弹: NW_MEMORY_QUALITY=1 真实评测 4/4 绿, 基线产物入库(本批已执行, 数字见 §五)。

## 参考(实时抓取元数据)

- GitHub: .tmp-build-logs/inc213-research-raw.json(2026-12-11T17:21:26Z, 搜索 3 组 + 仓库直查 5 个)
- arXiv: .tmp-build-logs/inc213-arxiv-raw.json(2026-12-11T17:26:59Z, 搜索 2 组 + id_list 复核)
- 探针: .tmp-build-logs/probe-models.json(3 模型 × 2 任务, 原始输出在场)
- 基线产物: docs/release/memory-quality-baseline-v1.json(真实运行写出)
- 前序: docs/release/research-memory-quality-2026-12-12.md(inc-212 尺子)/ research-memory-tools-2026-12-12.md(inc-211)
