# 记忆与自进化检索调研报告(inc-207 · 记忆与自进化 v2)

- 日期: 2026-12-11
- 范围: 记忆检索排序、写入冲突治理、反思综合三个能力面
- 动机: 竞品对标总账(competitive-readiness-2026-12-03.md §4.0)中记忆维度自评 6.0, 对标 Hermes 9.5, 是除 IM 外差距最大的一项; 本迭代是「集大成者」策略下的第一个大迭代
- 方法: 开源项目数据经 GitHub REST API 实时抓取(2026-12-11), 论文元数据经 arXiv API 实时抓取; 机制描述以论文/官方 README 为准, 标注为「论文口径」的内容未经本地复现验证

## 一、开源与工业现状(GitHub API 实时数据, 2026-12-11)

| 项目 | Stars | 最近推送 | 定位 | 可取机制 |
|---|---|---|---|---|
| mem0ai/mem0 | 70338 | 2026-12-09 | Agent 记忆层基础设施 | 两阶段管线(提取→更新), 更新阶段由 LLM 对相似既有记忆裁决 ADD/UPDATE/DELETE/NOOP |
| TencentCloud/TencentDB-Agent-Memory | 31455 | - | 团队级记忆中枢 | 团队共享记忆与权限分层(本迭代不取, 留 backlog) |
| letta-ai/letta | 25711 | 2026-10-18 | 有状态 Agent 平台(MemGPT 系) | 记忆分层 + 模型自编辑记忆块 + 上下文换页 |
| zhayujie/CowAgent | 48307 | - | 个人助手/Agent harness | 自我进化叙事(技能+记忆联动, 与本项目 SelfLearner 同向) |
| getzep/zep | 5043 | 2026-12-04 | 时序知识图谱记忆(示例仓) | 双时间轴模型: 事实不删除而是被时间失效(edge invalidation) |
| langchain-ai/langmem | 1819 | 2026-12-10 | LangGraph 记忆工具集 | 提取/归并/ profile 更新的工程化拆份 |
| bytedance/deer-flow | 86362 | - | 长程 SuperAgent harness | 上下文工程参考(非记忆专品) |
| Claude-Mem/claude-mem | 7 | 2026-09-27 | 重定向仓 | 官方仓已迁 thedotmack/claude-mem; 渐进式披露机制已被本项目 HermesMemory 索引层吸收(历史 inc) |
| tophat/cognee | 404 | - | - | 仓库名已变更或转私有, 本轮未能取数, 如实记录 |

另: 搜索「agent memory LLM」按 stars 排序还命中 affaan-m/ECC(321035, harness 性能优化系统)、LibreChat(48092)、humanlayer/12-factor-agents(27663)、deepset-ai/haystack(27204), 均非记忆专品, 不展开。

## 二、学术实现(arXiv API 实时数据, 2026-12-11)

| arXiv | 日期 | 标题 | 机制要点 | 对本项目的映射 |
|---|---|---|---|---|
| 2304.03442 | 2023-04-07 | Generative Agents: Interactive Simulacra of Human Behavior | 记忆流 + 检索 = recency×importance×relevance 加权和; recency 为时间指数衰减(论文按小时计); 累积证据足够时触发 reflection 合成高阶记忆 | 本迭代①指数半衰期 recency + ③反思综合 |
| 2310.08560 | 2023-10-12 | MemGPT: Towards LLMs as Operating Systems | 类操作系统记忆分层, 模型自编辑记忆块, 主上下文与外存换页 | 分层与自编辑已有(HermesMemory/MemoryWriteTool); 换页机制留 backlog |
| 2504.19413 | 2025-04-28 | Mem0: Building Production-Ready AI Agents with Scalable Long-Term Memory | 提取+更新两阶段; 更新阶段对检索到的相似记忆做 ADD/UPDATE/DELETE/NOOP 裁决; 论文报告在 LOCOMO 基准上相对全上下文基线有准确率提升与显著延迟/token 节省 | 本迭代②写入冲突裁决(四值对齐) |
| 2501.13956 | 2025-01-20 | Zep: A Temporal Knowledge Graph Architecture for Agent Memory | 时序知识图谱(Graphiti), 双时间轴, 事实被失效而非删除 | 图记忆留 backlog; 「失效而非删除」哲学记入设计原则 |
| 2303.11366 | 2023-03-20 | Reflexion: Language Agents with Verbal Reinforcement Learning | 失败后语言化自我反思, 存入情节记忆影响后续行为 | 反馈闭环已有(MemoryFeedback v1); 反思精神并入③ |
| 2305.16291 | 2023-05-25 | Voyager: An Open-Ended Embodied Agent with LLMs | 技能库 = 可执行技能的持久积累 | 已有对位实现(SelfLearner → SKILL.md) |
| 2404.13501 | 2024-04-21 | A Survey on the Memory Mechanism of LLM-based Agents | 记忆机制分类学: 写入/管理/读取/巩固/遗忘 | 本项目模块划分的对照骨架 |
| 2309.02427 | 2023-09-05 | Cognitive Architectures for Language Agents (CoALA) | 工作/情节/语义/程序记忆四分类 | core/experience/conversation 三层是其语义-情节投影 |

## 三、本项目现状盘点(代码实查)

已有(不重复建设):
- 三层记忆 core/experience/conversation + USER.md/MEMORY.md 落盘(electron/hermes/HermesMemory.ts)
- 渐进式披露索引层(buildMemoryIndex/renderMemoryIndex, claude-mem 机制吸收)
- LLM 蒸馏提炼 0-2 条(MemoryDistiller, stub 安全降级)
- 语义归并 planSemanticMerges(余弦≥0.92, 真实 embedding 才跑, MemoryConsolidation)
- 策展调度 MemoryCuratorScheduler(空闲触发 + 最小间隔 + 失败退避)
- 反馈修正 MemoryFeedback v1(expand 强信号上调/零证据缓降)
- 演化 evolve v2(词面归并 + 语义归并 + 强化, HermesAdapter.evolve)
- 召回双路 RRF 融合(向量 + 关键词, HermesAdapter.recall)
- 投毒中和 neutralizeUntrustedDelimiters(索引/快照入口)

缺口(本迭代对治):
1. 文本层召回的时间衰减是双曲型 1/(1+age/30), 尾部过重; 权重硬编码在方法体内; 等分记忆无确定性裁决(输入序即存储序, 随增长漂移)
2. 写入是纯追加 + 幂等键(只挡同会话同字面), 矛盾并存与换措辞重复只能事后靠 evolve 补救, 写入时零治理
3. 无反思综合: 记忆只被归并与遗忘, 从未被「向上综合」成更高阶结论(Generative Agents 的 reflection 缺位)
4. 检索质量无基准测试: 排序策略改动只能靠人肉感知

## 四、本迭代方案(inc-207 范围)

### ① 融合检索评分(electron/hermes/MemoryRetrieval.ts, 纯函数)
- 取法: Generative Agents 的 recency 指数衰减(论文按小时, 桌面场景映射为按天半衰期 30 天: 30 天 0.5, 365 天约 0.0002)
- 四因子显式权重: 词面 0.45 / 重要性 0.25 / recency 0.15 / 语义 0.15(语义槽位预留, 无真向量时不参与, 排序与旧三因子秩等价口径在测试中钉住)
- 确定性 tie-break: 分数 → 时间新者 → 文本长者 → id 字典序
- rankMemories 一次性排序, HermesMemory.retrieveRelevantMemories 与基准测试共用同一实现
- 诚实边界: stub 伪向量无语义判别力, 语义因子只在调用方传入同模型真实向量时参与

### ② 写入冲突裁决(electron/hermes/MemoryConflict.ts 纯函数 + MemoryDistiller LLM 裁决)
- 取法: mem0 论文的两阶段更新裁决, 四值对齐:
  - supersede ≈ DELETE+ADD(新记忆纠正旧的: 删旧存新)
  - reinforce ≈ UPDATE 合并(同义重申: 不存新, 旧记忆加分 +5 封顶 100)
  - keep-both ≈ ADD(相关但不同事: 正常存)
  - noop ≈ NOOP(纯重复噪音: 不存)
- 候选检测: 词面 containment≥0.5(分词 token 集)或同模型真实向量余弦≥0.85(矛盾常语义高度相似, 「喜欢/讨厌」余弦很高, 故阈值低于语义归并的 0.92)
- 安全默认: LLM 不可用/超时/解析失败 → keep-both(宁多记不误删, 与 mem0 的失败默认一致); 裁决失败绝不阻塞写入主链
- 与 evolve 语义归并的分工: 本闸在写入时挡矛盾与近重复, evolve 在后台归并存量; 两道闸口径独立

### ③ 反思综合(electron/hermes/MemoryReflection.ts 纯函数 + MemoryDistiller LLM 合成)
- 取法: Generative Agents 的 reflection(累积证据触发高阶综合) + Reflexion 的自我反馈精神
- 触发: 距上次反思新增记忆≥12 条(策展空闲窗口天然节流); 材料窗口 30 天
- 聚类: 词面 containment≥0.35 贪心聚合(不依赖向量, 确定性); 簇≥3 条才成话题; 每轮至多 2 话题
- 合成: LLM 产出 0-2 条高阶洞察(≥2 条记忆支持才允许合成), 以 reflection 标签写回记忆流; 来源记忆打 reflected 标签防同题再合成
- 红线: 反思只增不删 —— 来源记忆的删除是 curate/evolve 的职责; 合成产物(reflection 标签)不再作为反思材料, 防自吸收递归

### ④ 检索基准测试(tests/unit/memory-retrieval-fusion.test.ts)
- 场景族 F1(换措辞可见性): 语义近旁但无共同字面词的记忆, 旧评分(纯词面)不可见, 新评分经语义因子进入 top-k —— 设计为旧评分必败的场景
- 场景族 F2(精确命中不回退): 词面命中主导的场景, 新旧评分召回一致
- 场景族 F3(确定性): 等分裁决可复现
- 总口径: 全场景 new recall@k ≥ legacy recall@k, F1 族严格 >

## 五、本轮不做(诚实记录)

- 时序知识图谱(Zep/Graphiti 式双时间轴失效): 需图存储与新写入模型, 是下一个大迭代候选
- MemGPT 式上下文换页: 依赖上下文预算重构, 不在记忆迭代范围
- 团队级记忆共享(TencentDB-Agent-Memory 式): 属商业化/社区面, 按策略排除
- 文本层召回直接接向量: HermesMemory 文本层与向量层分属不同模块, 接线需跨层设计, 本迭代只预留 semanticById 入参

## 六、验证计划

- 新增单测三文件(检索融合/冲突裁决/反思综合) + 策展调度接线用例
- 既有门禁全量: vue-tsc, eslint 变更文件, 守卫族, 构建门禁, 全量 Vitest(基线 5801 passed)
- 基准测试即 F1-F3 场景族, 随单测跑

## 参考(实时抓取元数据)

- GitHub API: repos/mem0ai/mem0, repos/letta-ai/letta, repos/getzep/zep, repos/langchain-ai/langmem, repos/TencentCloud/TencentDB-Agent-Memory, search/repositories?q=agent+memory+LLM
- arXiv API: 2304.03442, 2310.08560, 2504.19413, 2501.13956, 2303.11366, 2305.16291, 2404.13501, 2309.02427
- 本地代码: electron/hermes/(HermesMemory, HermesAdapter, MemoryDistiller, MemoryConsolidation, MemoryCuratorScheduler, MemoryVectorStore, MemoryFeedback)
