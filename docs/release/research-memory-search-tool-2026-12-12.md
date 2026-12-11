# 调研报告: memory_search 模型主动记忆搜索工具面 (inc-223)

日期: 2026-12-12 · 调研时间: 2026-12-11 20:15 UTC (GitHub REST + arXiv API 实取, 存档 .tmp-build-logs/inc223-research-raw1.json / inc223-research-raw2.json / inc221-research-raw2.json)

## 一、开源现状

### openclaw (主对标): recall-protocol.md 实取全文

openclaw 把 memory_search 定位为「补充上下文的第一工具」, 并给出完整纪律 (inc221-research-raw2.json 存档, 逐字核验):

- 何时搜: 用户引用召回记忆未覆盖的内容 / 话题切到新领域 / 用户问「do you remember」「what was」/ 更新记忆前需要先找到既有记忆。
- 何时不搜: 召回记忆已覆盖话题 / 本轮无记忆相关内容 / 查询过于泛化不会返回有用结果。
- 四步查询重写 (每次调用必走, 不许跳过, 不许传用户原话):
  1. Name your target —— 先认定要找哪一类存储记忆, 防止无目的检索;
  2. Extract signal words —— 提取专有名词/技术术语/领域概念/具体细节, 丢弃口语框架/疑问/代词/填充词;
  3. Bridge to storage language —— 记忆是第三人称事实陈述 ("User is a data scientist based in Berlin"), 桥接存储用词 (configured/decided/prefers/rule/project…);
  4. Compose a keyword query —— 3-6 个关键词, 无问号/无代词/无句子结构, 「读起来像索引词而不是自然语言」。
- 实取 worked examples 四例跨域防锚定 (人/偏好/技术决策/身份)。

### letta: 工具名代码搜索 0 命中 (空位证据)

GitHub 代码搜索 `repo:letta-ai/letta+archival_memory_search` → total_count 0 (2026-12-11 实取, inc223-research-raw1.json)。letta 的 archival memory 检索能力在服务端 API 侧, 开源工具面未以同名工具暴露 —— 「搜索工具面化」不是各平台通例, 本项目做在 agent 工具环里是差异化补位。

### Mem0: search() + reference_date 参数面

GitHub 代码搜索 `repo:mem0ai/mem0+def+search` → 575 命中 (同批实取)。Mem0 平台搜索 API 带 reference_date/show_expired 参数 (inc-222 已实取 main.py: OSS 签名预留、传入抛 ValueError, Platform-only)。本轮 memory_search 直接复用 inc-222 收口的 referenceDate 通道, 三个时间面 (memory_graph asOf / memory_timeline at / memory_search referenceDate) 同口径。

### MemGPT (谱系)

arXiv:2310.08560 —— 可调用记忆面谱系源头: 记忆操作必须是模型工具环里的一等公民, 而不是只在后台影响排序。inc-211 (graph/community/timeline) 与本轮 memory_search 同谱系收口。

## 二、学术实现 (arXiv 实取 8 条, 选 4 篇摘要核验)

检索式 `all:"agent memory" AND all:"retrieval" AND all:"LLM"`, 2026-12-11 实取 259 总命中取前 8 (inc223-research-raw2.json), 摘要逐条核验后选与工具面设计直接相关者:

- **2602.06052v4** A Survey of Agent Memory in the Second Half: Towards Self-Evolving and Long-Horizon Agents —— 综述定位: 领域进入「后半场」, 核心挑战是长程/动态/用户依赖场景的真实效用; 记忆是填补上下文爆炸效用缺口、支撑持续累积与选择性复用的关键方案。为「搜索能力必须模型可主动调用」提供领域共识背景。
- **2609.05553v1** EdgeMem: LLM-Free Agent Memory Construction and Retrieval via Evidence-Preserving Multi-Anchor Hypergraph —— 原则「保留原始交互轮次, 用内容/时序/情景互补线索组织」; 关键句: "Retrieval directly returns source evidence and reserves LLM use for final answering" —— 检索直接返回源证据, LLM 只用于最终作答。直接支持本轮设计: 工具面返回证据菜单 (id/时间/摘要片段), 全文按需经 memory_read 取。
- **2602.02007v4** Beyond RAG for Agent Memory: Retrieval by Decoupling and Aggregation —— 论证 agent memory 与通用语料不同: 有界连贯交互流中大量 span 高相关或近重复, flat top-k 相似度检索返回冗余上下文。支持上限纪律 (topK 封顶 10) 与摘要菜单 (不整批回传全文)。
- **2603.13017v1** Structured Distillation for Personalized Agent Memory: 11x Token Reduction with Retrieval Preservation —— 每交换 371→38 token (11x 压缩) 且检索能力保持, 平均可检索蒸馏文本 38 token。token 经济学: 搜索层保持精简 —— SNIPPET_LEN=120 截断 + topK 上限同源。

另记 (本轮不引用入实现): 2608.22767v1 EARM 经验摊销重排 (检索经验累积为可复用分数, backlog 候选); 2602.08369v1 MemAdapter 跨记忆范式对齐; 2604.04514v1 SuperLocalMemory V3.3; 2611.05791v1 FlyHash。

## 三、现状盘点 (inc-223 前)

- 记忆读取面只有两条被动路径: renderMemoryIndex 活跃链索引 (少量条目, prompt 内被动呈现) + memory_read (按 id 取全文, 前提是先知道 id)。
- 模型没有「按关键词主动搜索记忆库」的手段: 用户说「你还记得那件事吗」而索引未覆盖时, 模型只能靠当前上下文作答。
- 召回侧时序能力已三轮积累 (inc-220 意图条件化 / inc-221 文本锚 / inc-222 显式 referenceDate), 但 HermesAdapter.recall 只被 ChatManager 活跃链消费 —— 能力没有工具面出口。
- inc-211 深度记忆查询工具面覆盖图谱/社区/时序三个只读面, 恰缺「关键词搜索」这一最高频入口。

## 四、方案与实现

1. 新工具 `electron/agent/tools/MemorySearchTool.ts` (BUILTIN_TOOLS 41→42):
   - 参数: query (必填, ≤200 字, 超限显式报错) / topK (默认 5, 夹到 [1,10], 非数字回落默认) / referenceDate (可选, 收口内核 parseReferenceTime —— inc-222 统一口径)。
   - description 内嵌 openclaw 查询纪律: 3-6 关键词/专有名词/信号词/桥接存储语言, 不传口语原句疑问句代词; 「何时用」四场景与 openclaw 何时搜对齐。
   - referenceDate 错误口径两层语义: 工具层 type/range/unparseable 三分支显式报错 (与 memory_graph asOf 同形态 —— 调用方是模型, 参数错误必须被看见); 适配层防御式按缺位处理 (召回主链不因参数错误失败)。
   - 输出摘要菜单: 头行 `命中 N 条相关记忆(按相关性排序)` + `- [rank] id | 时间 | 相关性 | 摘要(120字截断加省略号)` + 脚注指向 memory_read (渐进披露闭环)。
   - 0 命中: ok:true 如实说明未命中 + 下一步建议 (换更具体关键词再查 / memory_write 写入) —— 0 命中是合法结果 (搜索发生了, 没有匹配) 而非系统错误, 与 graph 工具「图谱未构建」的 ok:false 语义区分; 不编造结果。
2. 不可信内容纪律: 记忆正文是模型可写向量 (攻击者可写面, 与 memory_read/深度记忆查询同威胁模型) —— 摘要回显空白折叠单行 + neutralizeUntrustedDelimiters 定界符中和 (inc-190 家族, untrustedContent.ts 共享守卫)。防伪造块边界, 防换行注入破坏菜单行形态; 只中和不套语义包装块 (记忆是助手自身持久上下文, 与 memory_read 同口径)。
3. 注册与门禁: tools/index.ts export+import+BUILTIN_TOOLS+双 docblock 历史行; ToolGate DEFAULT_PERMISSIONS 登记 memory_search: 'auto' (漏登记会落兜底 'confirm' —— load_skill 当年那个坑, 主动搜索会被确认框废掉); 攻击面目录表面 1 表加行 + 表面 13 入口/防御机制/测试证据三字段同批更新 (守卫双向 1:1 + 路径指针存在性强制)。
4. 提示闭环: renderMemoryIndex 脚注追加 memory_search 指针 (「索引里没有的, 用 memory_search 按关键词主动搜索记忆库」) —— 模型从「看索引」到「主动搜索」的选工具路径闭环, 否则工具存在但模型不知道何时切换。

## 五、本轮不做 (backlog)

- filters: 时间窗 (created_at gte/lte) 与类别过滤 —— openclaw 有, 待做。
- 查询重写平台化: 四步流程内建召回管线 (预处理查询而非靠模型自觉), 与「会话层/brain 暴露 referenceDate」同批评估。
- 经验摊销重排: arXiv 2608.22767v1 EARM (LLM 相关性分数作为可检索经验复用)。
- 「库为空」与「无匹配」区分: adapter.legacy 是私有字段, 需扩公开面或加计数方法, 收益低暂缓。
- 摘要菜单去重 (近重复记忆折叠, Beyond RAG 的 decouple-before-aggregate 方向)。

## 六、验证

- 定向: tests/unit/memory-search-tool.test.ts 新增 18 例 (元数据档位 2 + 参数纪律 6 + 搜索与摘要菜单 4 + referenceDate 有效值 3 + 如实报告与不可信内容纪律 3) + agent-brain-poc (42 工具 pin) + attack-surface-catalog-guard + memory-progressive-disclosure + memory-knowledge-tools + temporal-wiring, 6 文件 86 例全绿。
- vue-tsc --noEmit 0 错 (tsconfig.json) + tsc -p tsconfig.node.json --noEmit 0 错 (electron 面)。
- eslint 6 改动文件 0 错 (MODULE_TYPELESS_PACKAGE_JSON 警告为既有)。
- 全量 Vitest: 6184 passed, 0 failed, 479 文件(477 passed, 2 skipped), 36 skip, 489.8s(较 inc-222 的 6166/0/478/36 位移 +18 例即本批新增, 零回归)。
- 攻击面目录守卫 5/5 (工具面清单 1:1 + 证据指针存在性 —— memory-search-tool.test.ts 同批落地)。

## 参考

- openclaw recall-protocol.md (GitHub raw 实取 2026-12-11, 存档 .tmp-build-logs/inc221-research-raw2.json —— memory_search 何时搜/不搜/四步重写/worked examples 全文核验)
- GitHub 代码搜索 (2026-12-11, inc223-research-raw1.json): repo:letta-ai/letta+archival_memory_search → 0 命中; repo:mem0ai/mem0+def+search → 575 命中
- arXiv (2026-12-11 实取, inc223-research-raw2.json): 2602.06052v4 / 2609.05553v1 / 2602.02007v4 / 2603.13017v1 (摘要逐条核验); 另记 2608.22767v1 / 2602.08369v1 / 2604.04514v1 / 2611.05791v1
- MemGPT: arXiv:2310.08560 (可调用记忆面谱系, inc-211 已存档)
- Mem0: memory/main.py search()/reference_date (inc-222 实取存档 inc222-research-raw3.json)
- 本项目: inc-211 深度记忆查询工具面 / inc-220/221/222 时序召回三轮 / untrustedContent.ts 中和家族 (inc-149/156/186/187/189/190)
