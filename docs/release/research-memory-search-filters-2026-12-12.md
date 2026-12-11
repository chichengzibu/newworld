# 调研报告: memory_search 结构性时间窗过滤 (inc-224)

日期: 2026-12-12 · 调研时间: 2026-12-12 04:30 本地 (GitHub REST + arXiv API 实取, 存档 .tmp-build-logs/inc224-research-raw1-6.json)

## 一、开源现状

### openclaw 平台工具 schema(实取, 关键事实)

openclaw/openclaw 仓库 `extensions/memory-core/src/memory-tool-contract.ts` 实取(inc224-research-raw6.json): memory_search 参数面 = query / maxResults / minScore / corpus(memory|wiki|all|sessions), `additionalProperties: false` —— **平台工具本身不含 filters 参数**。prepareArguments 做别名归一(max_results/limit → maxResults, 优先级 maxResults > max_results > limit); describe 内嵌召回时机指引与语料口径; tools.shared.ts 含诚实失败分类(quota 耗尽 / node:sqlite 缺失 / 搜索超时 / 记忆被禁用 → `{results: [], disabled, unavailable, error, warning, action}` 带可执行修复指引)。

### mem0 随附 openclaw 技能的 filters DSL(协议层, 指向 mem0 API)

mem0ai/mem0 仓库 `integrations/openclaw/skills/memory-triage/recall-protocol.md`(inc221-research-raw2.json 存档, 本轮复核): "The `filters` parameter narrows search results by time, category, or metadata. Use it alongside your rewritten query. **The query handles semantic relevance. Filters handle structural constraints.**"
- 何时过滤: 时间引用(「last week」「recently」「in January」)→ created_at gte/lte; 类别请求(「my preferences」「any rules」)→ categories; 新近性偏好(「latest」「most recent」)→ recent created_at; **无时间/类别信号 → 不加过滤, 让查询自会处理**。
- 运算符集: eq / ne / gt / gte / lt / lte / in / contains / icontains + AND / OR / NOT(条件数组包裹); 日期格式 YYYY-MM-DD。
- 示例: `memory_search("decision migration chose rationale", filters: {"created_at": {"gte": "2026-03-25"}})`。
- 查询陷阱表(本轮吸收进 0 命中指引): 同一查询返回空时, 其改写版本大概率同样无结果 —— 换一个角度或接受记忆不存在; 只有泛化类别词 → 匹配一切 → 至少含一个具体实体或概念。

### mem0 OSS search 面(实取复核)

mem0 OSS main.py(inc222-research-raw3.json 存档 + 本轮复核): `search(query, *, top_k=20, filters, threshold=0.1, rerank, explain, reference_date, show_expired)` —— filters = 实体 id(user_id/agent_id/run_id 至少其一) + **元数据运算符过滤**(运算符集与 openclaw 协议同构: eq/ne/in/nin/gt/gte/lt/lte/contains/icontains/wildcard/AND/OR/NOT); SearchMemoryOptions 另有 categories / show_expired / reference_date / latest_only / keyword_search; **GetAllMemoryOptions 有 start_date / end_date**(ISO 8601, "Filter memories created on or after/before this date"); reference_date/show_expired Platform-only(OSS 传入抛 ValueError)。

### 生态差异结论

filters DSL 只存在于技能协议层(指向 mem0 API), openclaw 平台工具 schema 未暴露 —— 两基准在「工具层结构约束面」上差一层。**公共交集 = 时间窗**(openclaw created_at gte/lte ↔ mem0 start_date/end_date), 本轮落地该交集; 其余结构维度(类别/元数据)两边都未收敛出通例。

## 二、平台排序管线对标(openclaw memory-search.md 官方文档实取)

inc224-research-raw5.json 存档 `docs/concepts/memory-search.md`(19KB)全文核验:

- 管线: 向量 + 关键词(BM25, NFC/NFD 双形态) + 文件名三路 → 加权合并(关键词分数按最佳语义分缩放, 最强关键词命中至多拿最佳语义分) → `hybrid relevance × recency decay × importance multiplier` → MMR 多样性 → topN。
- **Recency decay**: 30 天半衰期, MEMORY.md/USER.md 常绿; 明确引用 Generative Agents(arXiv:2304.03442)且「不增加查询时模型调用」(确定性); minScore 用 decay 前的相关性 —— 「recency 改变合格命中的排序, 不改变资格」。
- **MMR 多样性**: lambda 0.7 + Jaccard 摘要词重叠, O(k²), 消除近重复结果(「五条笔记都提同一路由配置时, MMR 偏向内容不同的相似相关结果」)。
- **关键词保留**: 全部结果低于 minScore 时仍保留关键词匹配; 剩余窗口可由 keyword-only 命中填充。
- **诚实降级**: 显式 provider 不可用 → 报告 unavailable 绝不静默降级 FTS-only; 全零向量嵌入 → 跳过向量路并报告; 模型/索引维度不匹配 → 暂停而非错配服务。
- 对照本项目: 已有双路 RRF(inc-208) + 时序状态乘性调整(inc-220/221/222, Zep 式事实有效性) + 图谱/社区乘性增益(inc-209/214); **未有** 年龄型时间衰减、MMR、importance 乘数(字段存在但 RRF 秩基不消费)、关键词分数缩放、unavailable/warning/action 诚实失败分类 —— 全部记 backlog。

## 三、学术实现(arXiv 本轮实取, inc224-research-raw2/4.json)

- `all:"agent memory" AND all:"metadata filtering"` → **0 命中**; `all:"agent memory" AND all:"temporal filter"` → **0 命中** —— 学术空位: agent memory 的结构性过滤直接研究稀少(与 inc-221「relative time + retrieval + agent memory」0 命中同构的发现)。
- 放宽 `all:"agent memory" AND all:"filtering"` → 31 命中, 与本轮设计直接相关者:
  - **2606.00734v2** EMA: Approximate Nearest Neighbor Search with General Attribute Filtering and Dynamic Updates —— ANN 索引层的通用属性过滤与动态更新, 结构约束下推到向量索引层; 支持「过滤在检索时而非检索后」的架构方向(本项目候选层收口是其确定性 OSS 等价, 不建属性索引)。
  - **2611.02361v1** Agent Memory as Rate-Limited Filtering: Explicit State Outlasts Long Context —— 记忆建模为速率受限过滤(理论视角, 记录不引用入实现)。
- `all:"LLM agent" AND all:"metadata filter" AND all:"retrieval"` → 1 命中(2603.11721v2 When OpenClaw Meets Hospital —— OpenClaw 作为 agentic OS 进入文献, 与过滤无关, 不引用)。

## 四、现状盘点(inc-224 前)

- memory_search(inc-223)只有语义面(query/topK/referenceDate), 无结构约束面; 用户说「上周关于迁移的决定」只能靠语义查询碰运气。
- HermesAdapter.recall 候选池 = 全库, 向量路搜全量向量库; 无任何时间窗/类别过滤入口。
- 时序调整层(inc-220/221/222)作用于**排序**(乘性调整), 不作用于候选集 —— 「时序相关」≠「创建于某时间窗」: 前者是知识有效性(Zep 式 as-of), 后者是 created_at 结构约束(openclaw 里也是分开的: decay 管排序, filters 管结构)。两个正交维度都要有。

## 五、方案与实现

1. **AdapterRecallOptions.timeFrom/timeTo**(毫秒时间戳, 闭区间 [timeFrom, timeTo]): HermesAdapter.recall 候选池在检索前收口 —— 关键词路只搜池内候选; 向量路(搜全量向量库, 不受候选池约束)结果按池 id 集收口, 两路同约束。结构性约束作用于**检索时**而非输出后修剪(topK 窗口不被窗外命中占用)。防御口径: 非有限数按缺位; 倒挂窗(timeFrom > timeTo)按约束不可满足 → 空结果(工具层已显式报错, 适配层为第二道防线 —— 召回主链不因参数错误失败)。
2. **MemorySearchTool timeFrom/timeTo 参数**: parseReferenceTime 统一口径(inc-222 收口 —— 毫秒时间戳/数字字符串/ISO-8601/YYYY-MM-DD 日期字符串), type/range/unparseable 三分支显式报错(与 referenceDate 同形态); 倒挂窗显式报错「timeFrom 晚于 timeTo(时间窗倒挂)」, 不静默兜底。
3. **description 过滤纪律**(openclaw 原话中文化内嵌): 用户消息含时间线索(上周/最近/一月份)或新近性偏好(最新/目前)时传 timeFrom/timeTo; 无时间信号不要传 —— 「查询处理语义相关, 过滤处理结构约束」。
4. **0 命中指引升级**(openclaw 陷阱表吸收): 换一个角度再查(同一查询的改写版本大概率同样无结果) + 如给定过时间窗可放宽或去掉后重试 + memory_write 写入新信息。
5. **目录表面 13 防御机制追加**(时间窗入口 + 两路收口口径)。
6. **测试纪律发现(首跑捕获)**: HermesAdapter.store() 的文本层时间戳来自保存时刻(addExperienceMemory 硬编码 Date.now(), 调用方 createdAt 不透传), 而时序事实层用调用方值 —— 两层口径不一致, 记 backlog 评估。旧时间戳种子用 `vi.useFakeTimers({ toFake: ['Date'] })` 精准伪造 Date(种子完立即恢复真实时钟, 不波及 recall 主链的 Date 消费点); 判别组词面与其他种子 bigram 零重叠(KeywordRetriever 无分数门, hit>0 即进窗口)。

## 六、本轮不做(backlog)

- **完整运算符 DSL**(eq/ne/in/nin/gt/gte/lt/lte/contains/icontains + AND/OR/NOT): openclaw 平台自身 schema 未暴露; 本项目无用户面元数据字段可过滤(tags 是系统管理词表: promoted/core-candidate/reflection/synthesized); 确定性优先纪律 —— 不为 DSL 而 DSL。
- **categories 过滤**: 数据模型无用户类别(type 是生命周期类型 core/experience/conversation, 不是主题类别); 等数据模型演进。
- **minScore 参数暴露**: 关键词路无分数门(覆盖率不适合设门), 暴露会造成两路语义不一致; 等排序口径统一。
- **store() createdAt 透传**: 文本层时间戳与事实层口径对齐的影响面评估(渲染索引 when 显示/排序/updateMemory 语义)。
- **排序侧对标项**: 年龄型时间衰减(30 天半衰期, Generative Agents 口径)、MMR 多样性、importance 乘数、关键词分数缩放、unavailable/warning/action 诚实失败分类(openclaw 平台文档实取)。

## 七、验证

- 定向: 10 文件 168 例(memory-search-tool 26 例 —— 新增 8 例时间窗: timeFrom/timeTo 收口 + 闭区间边界 + YYYY-MM-DD + 不可解析/类型/倒挂显式报错 + 候选层收口判别; 另 hermes-adapter / hermes-memory integration / hermes-evolve-semantic / temporal-wiring / temporal-graph / memory-knowledge-tools / 目录守卫 / agent-brain-poc / 渐进披露全绿)。
- vue-tsc --noEmit 0 错 + tsc -p tsconfig.node.json --noEmit 0 错; eslint 3 改动文件 0 错(MODULE_TYPELESS_PACKAGE_JSON 警告为既有)。
- 全量 Vitest: 6192 passed, 0 failed, 479 文件(477 passed, 2 skipped), 36 skip, 495.5s(较 inc-223 的 6184/0/479/36 位移 +8 例即本批新增, 零回归)。

## 参考

- openclaw/openclaw 实取(2026-12-12, inc224-research-raw1/3/5/6.json): docs/concepts/memory-search.md / extensions/memory-core/src/tools.shared.ts / memory-corpus.ts / memory-tool-contract.ts(GitHub 代码搜索 repo:openclaw/openclaw+memory_search 240 命中定位)
- mem0 recall-protocol.md(mem0ai/mem0 integrations/openclaw/skills/memory-triage/, inc221-research-raw2.json 存档 —— filters 纪律/运算符集/陷阱表全文)
- mem0 OSS main.py search()/SearchMemoryOptions/GetAllMemoryOptions(inc222-research-raw3.json 存档 + 本轮运算符集复核)
- arXiv(2026-12-12 实取, inc224-research-raw2/4.json): 2606.00734v2 EMA / 2611.02361v1 rate-limited filtering / 2304.03442 Generative Agents(openclaw 文档引用复核)
- 本项目: inc-223 memory_search 工具面 / inc-220/221/222 时序召回三轮 / KeywordRetriever bigram 口径 / untrustedContent.ts 中和家族
