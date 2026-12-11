# 记忆质量评测调研报告(inc-212 · 派生索引的可调用评测地基)

- 日期: 2026-12-12
- 范围: 图谱抽取与社区摘要的质量度量 —— 评分内核、golden 标注集、全管线回归三个能力面
- 动机: inc-209/210/211 调研报告 §五 点名的同一批诚实边界 —— 图谱抽取与社区摘要都由 LLM 驱动, 接线正确性已被单测钉住, 但「抽取得好不好/摘要得忠不忠实」一直没有可度量的标尺; 召回侧融合(社区摘要进检索)的质量前置条件也悬而未决。本迭代把那一批落地: 给派生索引的 LLM 产物一把确定性的尺子
- 方法: 开源项目数据经 GitHub REST API 实时抓取(2026-12-11T16:52Z UTC, 即本地 12-12 00:52), 论文元数据与摘要经 arXiv API 实时抓取; 机制描述以论文/官方 README 为准, 标注为「论文口径」的内容未经本地复现验证

## 一、开源与工业现状(GitHub API 实时数据, 2026-12-12)

| 项目 | Stars | 最近推送 | 定位 | 可取机制 |
|---|---|---|---|---|
| rohitg00/agentmemory | 30875 | 2026-12-10 | 跨 agent 持久记忆层(Claude Code/Copilot/Cursor/Codex CLI/Hermes/OpenClaw/DeepSeek Harness 等 MCP 客户端共用) | 记忆作为独立服务层是新品类 —— 评测维度须含「跨客户端一致性」, 列入后续观察; 其「#1 based on real-world benchmarks」为项目自述口径, 本报告不背书其排名主张 |
| letta-ai/letta | 25717 | 2026-10-18 | MemGPT 官方延续(有状态 agent 记忆框架) | 记忆质量依赖抽取/归档决策质量 —— 与本项目 LLM 抽取面同威胁模型 |
| mem0ai/mem0 | 70359 | 2026-12-11 | Agent 记忆层(抽取+检索) | 官方提供记忆质量评测脚本维度(答案准确率/相似度) —— 抽取质量可度量是工业共识 |
| getzep/graphiti | 33478 | 2026-12-11 | Agent 实时知识图谱引擎 | 实体消歧靠 LLM 裁决 —— 语义别名匹配是图谱评测的已知难题(本项目严格口径的对照系) |
| microsoft/graphrag | 37004 | 2026-12-10 | 模块化图 RAG 系统 | 社区报告质量评估是 GraphRAG 系公开难题 —— coverage 维度是确定性可度量的子集 |
| TeleAI-UAGI/Awesome-Agent-Memory | 753 | 2026-12-09 | Agent 记忆系统/基准/论文策展清单 | 评测基准生态的索引入口 —— 持续跟踪源 |

搜索 'agent memory benchmark' 与 'LLM long-term memory evaluation'(stars 降序): 基准类项目星数集中在记忆产品本身(agentmemory 30875)与策展清单, 独立评测基准仓库星数普遍偏低(≤90) —— 评测能力仍内建于记忆产品, 未成独立品类, 印证「评测内建于记忆栈」路线。

## 二、学术实现(arXiv API 实时数据, 2026-12-12)

| 论文 | 发表 | 与本迭代的关系 |
|---|---|---|
| Evaluating Very Long-Term Conversational Memory of LLM Agents (LoCoMo, 2402.17753) | 2024-02-27 | 实时验证: 超长程记忆评测必须以标注集为基准 —— golden annotations 路线的学术出处 |
| LongMemEval: Benchmarking Chat Assistants on Long-Term Interactive Memory (2410.10813v2) | 2024-10-14 | 实时验证: 长期记忆拆成信息抽取/跨会话推理/时序推理等能力维度 —— 本内核对齐「信息抽取质量」与「摘要覆盖」两个确定性可度量的维度; 跨会话推理维度与场景 3(多会话合并)对应 |
| DejaVuBench: Do Agents Learn from Experience over Ultra-Long Horizons? (2612.10884) | 2026-12-07 | 摘要实时抓取: 六个超长程任务套件(数据科学/金融与 API 工作流/运维工单/算法优化/软件工程)上的 agent 记忆评测 —— 任务级评测口径, 与本项目管线级评测互补, 列入后续观察 |
| LongMemOS: Zero-LLM-Write Deterministic Long-Term Memory for Enterprise AI Agents (2612.04831) | 2026-12-03 | 摘要实时抓取: 批评写入时调用 LLM/稠密 embedding 抽取的管线 —— 本项目 inc-208 起即采用「写入热路径零 LLM + 空闲窗抽取」, 与该论文主张同向(独立佐证, 非引用背书) |
| MemCtrl: Do users have control over their agent's memory? (2612.16892) | 2026-12-10 | 摘要实时抓取: 用户对 agent 记忆的控制力评测 —— 与本项目记忆编辑审计/回滚面同域, 列入后续观察 |

勘误记录(诚实披露): 初次抓取按记忆猜测 LongMemEval 为 2410.10810 —— 实时验证该文为 "Local and Global Decoding in Text Generation"(解码论文), 正确 id 为 2410.10813(已实时验证标题与摘要); 与 inc-210 的 RAPTOR id 勘误同款处置 —— 猜测 id 一律实时验证后方可入报。

## 三、本项目现状盘点(代码实查)

迭代前已有(inc-207..211):

- 融合检索 + 冲突闸 + 反思合成(inc-207); 双时间轴事实层 + 强状态标记派生闸(inc-208)
- 实体关系图谱: 确定性实体 id + LLM 抽取 + 提及式溯源 + ×1.2 召回加成(inc-209)
- GraphRAG 式社区层: 确定性社区检测 + LLM 社区摘要 + 指纹增量(inc-210)
- 深度记忆查询工具面: memory_graph / memory_community / memory_timeline(inc-211)
- LLM 全程 mock 的接线测试簇(实体图谱/社区/工具面) —— 守的是接线, 不是质量

缺口(本迭代要补的):

1. LLM 抽取/摘要产物没有可度量的质量标尺 —— 「抽取退化」只能靠人工抽查发现
2. 召回侧融合(社区摘要进检索)的质量前置条件悬置 —— inc-209/210/211 §五 连续三批点名
3. 评测口径若不与构建口径同源(归一化/确定性 id), 评测结果不可信

## 四、本迭代方案(inc-212 范围)

### ① 评测纯函数内核(electron/hermes/MemoryQuality.ts)

- 实体评分: 归一化名精确匹配(复用 EntityGraph normalizeEntityName —— 评测口径与构建口径不许分叉) + 类别一致率 + 空集口径(双空记 1, 单空不奖励「什么都不抽」)
- 关系评分: 归一化 (from, label, to) 三元组严格匹配; 标签变体与反向计 missed + spurious —— 语义标签匹配未做, 如实计入而非装懂
- 摘要评分: coverage(golden 成员名子串命中率) + grounding(内容 token 语料回溯率: 拉丁词 ≥2 字符 + CJK 字符二元组) + 加权综合分(0.6/0.4, 权重随报告输出)
- 诚实边界进代码: grounding 是词汇启发式非语义忠实度, 仅能排除凭空编造; 报告组装携带口径提示(QUALITY_NOTES)随结果走, 防止断章解读
- 纯函数零 IO; 报告文本化(formatPipelineQualityReport)为未来观测面与评测日志的同款渲染

### ② golden 标注集(benchmarks/memory-quality/v1/annotations.json)

- 三场景: 中英混合多实体(7 实体/5 关系/社区块) / 纯英文语料(拉丁词 grounding) / 跨会话同实体合并(链式关系)
- 每场景含 memories + golden entities/relations + community(memberNames/corpus/faithfulSummary/fabricatedSummary 对照)
- 关键自洽: 全部记忆正文命中 inc-208 强状态标记(现在…用/改用/不再使用/currently/moved to/no longer/now uses) —— 事实层派生闸与标注集同批校验, 管线回归才能跑通(首版标注未命中标记, 全管线回归 noRun —— 测试抓出后修正)

### ③ 测试(tests/unit/memory-quality.test.ts, 24 例)

- 口径 19 例: 空集三口径/归一化变体/重复去重/类别一致率 null/关系严格口径与方向/coverage 子集与空真/中英 grounding/空摘要/contentTokens 确定性/报告文本化
- golden 回归 5 例(全管线 LLM mock): 完美 LLM → 库存快照 F1 = 1(两场景); 退化 LLM → 评分器抓出退化(漏抽/伪实体清单如实); 忠实摘要入库 ≥ 0.8 / 编造摘要 ≤ 0.2(成员名单与图谱自洽校验)

### ④ 门禁影响面

- 无新工具面/无新 IPC/无 BUILTIN_TOOLS 变化 —— 攻击面盘点目录与工具守卫不受影响(仍 5/5); 新文件仅评测内核 + 标注集 + 测试

## 五、本轮不做(诚实记录)

- 带真实模型的评测脚本: 需本地模型与应用环境(learning-benefit-benchmark 同模式), 本迭代只交付尺子与标注集 —— 下一批带模型跑通首个真实质量基线
- 语义级忠实度评测(LLM judge): 词汇 grounding 只能排除编造, 同义改写忠实度需语义裁决 —— 与真实模型评测同批
- 语义别名匹配/模糊消歧: 严格口径是确定性评测的诚实边界, Graphiti 式 LLM 消歧列入后续
- 召回侧融合(社区摘要进检索): 质量标尺已就位, 但真实质量基线未出 —— 与真实模型评测同批
- 质量分自动闸(低于阈值告警/阻断): 需真实数据积累后定阈值, 不拍脑袋
- 任务级评测(DejaVuBench 口径): 与管线级评测互补, 列入后续观察

## 六、验证计划

- 新增单测一文件 24 例(口径 19 + golden 回归 5); 记忆簇与相关消费者 36 文件 492 例回归全绿(含 ToolGate 46 与目录守卫 5)
- 既有门禁全量: 双 tsconfig vue-tsc, eslint 变更文件, 攻击面目录守卫 5/5, 构建门禁, 全量 Vitest(基线 6017 passed / 0 failed / 473 文件 / 32 skip → 预期 6041)

## 参考(实时抓取元数据)

- GitHub API: repos/rohitg00/agentmemory, repos/letta-ai/letta, repos/mem0ai/mem0, repos/getzep/graphiti, repos/microsoft/graphrag, repos/TeleAI-UAGI/Awesome-Agent-Memory; search/repositories?q=agent+memory+benchmark 与 q=LLM+long-term+memory+evaluation(stars 降序)
- arXiv API: 2402.17753(LoCoMo), 2410.10813v2(LongMemEval, 勘误见 §二), 2612.10884(DejaVuBench), 2612.04831(LongMemOS), 2612.16892(MemCtrl) —— 均实时验证标题; 2410.10810 为误猜已剔除
- agentmemory README 实时摘录: "Persistent memory across coding sessions and agents."(定位口径; 排名主张不背书)
- 原始抓取快照: .tmp-build-logs/inc212-research-raw.json 与 inc212-research-raw2.json(gitignored, 本地留存, 含勘误线索字段)
- 本地代码: electron/hermes/MemoryQuality.ts, benchmarks/memory-quality/v1/annotations.json, tests/unit/memory-quality.test.ts
