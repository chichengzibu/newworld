# 调研报告: memory_search 诚实失败分类(inc-227)

日期: 2026-12-12 · 调研时间: 2026-12-12 05:3x 本地 (GitHub 源码实取 + 既有存档复核, 存档 .tmp-build-logs/inc227-research-raw1-2.json)

## 一、现状与问题

本项目 memory_search 失败面(实查, inc-227 前):
- MemorySearchTool.execute 的 catch 是单态: 「记忆搜索出错: String(e)」 —— 一行原始错误, 无分类、无处置建议、无「失败 vs 空结果」区分。
- 运行时放大该问题: LlmAgentBrain 对失败工具只渲染 `Error: {call.error}` 单通道(实取 LlmAgentBrain.ts finishPendingToolGroup), result 字段被丢弃 —— 即使工具想在 result 里给建议, 模型也看不到。
- 三种处境被压成一种: ① 搜索未完成(子系统不可用); ② 搜索完成但 0 命中(合法空结果, inc-223 已诚实处理); ③ 搜索完成但语义路静默降级 —— EmbeddingService 提供方失败时回落 stub 伪向量(实取 EmbeddingService.ts embedText catch: warn 日志 + hashToVector), 只落日志, 模型不知道语义失效, 会把字面匹配结果当语义结果用。
- 把 ① 说成 ② 的后果: 模型对用户讲「我不记得」—— 搜索根本没发生, 「不记得」是无据断言; 把 ③ 说成正常结果的后果: 降级结果被当完整结果消费。

## 二、竞品失败口径(源码实取)

### openclaw —— unavailable/warning/action 三态(tools.shared.ts + search-deadline.ts + tools.ts, inc227-raw1/2 实取)

- buildMemorySearchUnavailableResult(error, overrides) 返回 `{ results: [], disabled, unavailable, [timedOut, timeoutMs], error, warning, action, debug }` —— 工具消费方(tools.ts)经 jsonResult 把三态结果作为普通工具结果交给模型, 不是参数错误通道。
- warning/action/error 三分: warning 一句话解释为什么不可用, action 给具体处置, error 保留原始原因(截断)。
- 分类法逐级: 规范错误码(SESSION_CANONICAL_KEY_MIGRATION_REQUIRED / SQLITE_READONLY_WORKER_SCOPE_CLOSED → 各自定制 warning/action) > 正则(配额 insufficient_quota 等 / node:sqlite 运行时缺位) > deadline 归属 > 默认(嵌入/提供方错误)。
- 归属先于文本(search-deadline.ts 注释实取): 「是不是本工具自己的超时」由 WeakSet 对象归属判定, 不按消息文本 —— 提供方错误可以与超时文本一模一样, catch 侧扁平化成字符串后无从区分; 成员判定用对象同一性而非属性(防止被监视任务把标记复制到自身失败上)。
- 裸 429 不必然是配额错误(注释实取): 配额正则收窄为 insufficient_quota/quota exceeded 等无歧义词组 —— 与本项目 ErrorClassifier.ts「字符串匹配仅作兜底且收窄为无歧义词组」同纪律。
- 冷却(tools.ts 实取): MEMORY_SEARCH_TOOL_COOLDOWN_MS = 60_000, 非 deadline 失败后按 agent 记录冷却, 防止模型对故障子系统连续锤击。
- 记忆被禁用: createMemoryTool 的 execute 里 live getter 复核配置, 失效即抛带处置动作的错误文本(Enable memory search for this agent, then retry)。

### mem0 —— 无三态分层(存档复核)

mem0 OSS search() 失败以异常/HTTP 错误呈现, 无 warning/action 分层 —— 三态诚实是 openclaw 特有工程化, 公共交集 = 失败必须被模型看见且不伪装成空结果。

### 公共交集

失败与空结果必须分开; 失败要给模型可执行的下一步; 分类基于结构化信号而非裸文本猜测。本项目 ErrorClassifier.ts 已有同精神纪律(结构化优先), 本轮是同一纪律在记忆搜索工具面的落地。

## 三、方案与实现

1. **新模块 electron/hermes/MemorySearchHealth.ts**(纯函数 + 模块级状态, 零 LLM/零 IO):
   - classifyMemorySearchFailure: 分类法结构化归属(AbortError / code ABORT_ERR 与 UND_ERR_CONNECT_TIMEOUT) > HTTP 状态码(适配层统一 `HTTP {status}` 形态, EmbeddingService 实取) > 无歧义词组(配额/缺 Key/超时/网络/存储) > unknown。六类: timeout / rate-limit / config / provider / storage / unknown, 每类带 warning + action(面向模型的一句话)。
   - buildMemorySearchUnavailableError: 渲染三态文本(类别/原因/建议动作/原始错误截断 200 字)+ 「这是搜索未完成, 不是没有相关记忆」声明 —— 运行时失败通道只渲染 Error: {error}, 声明必须由文本自身承载。
   - 降级状态: recordEmbeddingDegradation(EmbeddingService 回落时写) / getRecentEmbeddingDegradation(windowMs)(工具侧时间窗读, 非法窗口按缺位) / resetMemorySearchHealthForTests(复位, ProcessLimiter/SearchRegistry 同精神)。
2. **EmbeddingService.ts**: embedText 回落 catch 里追加 recordEmbeddingDegradation(model, String(e)) —— 只记录不抛(记录失败不应影响搜索本身)。降级记录不因后续成功提前清除: embedText 缓存保留降级期伪向量, 提供方恢复后缓存命中仍可能返回降级向量, 窗口期内持续披露才是诚实口径。
3. **MemorySearchTool.ts**: catch 改 buildMemorySearchUnavailableError(e)(ok:false, 遥测诚实); 成功路径在 recall 后读 getRecentEmbeddingDegradation(10 分钟窗口), 命中与 0 命中两条出口都追加降级披露。
4. **设计取舍**: ok:false 而非 openclaw 的「普通结果」形态 —— 本项目运行时对失败工具只渲染 Error 通道, ok:true 会把失败伪装成成功(遥测 tool_result.ok 同样失真); 三态文本承载在 error 通道内, 等价实现 openclaw 的「模型可读三态」。openclaw 的 60s 冷却本轮不做(见 backlog): 本项目 recall 是本地文本层 + 可配嵌入, 失败面与 openclaw 远程语料库不同量级, 冷却收益待实测。
5. **超越 openclaw 的一步(降级诚实)**: EmbeddingService 的静默回落是「零配置记忆修复」的正确决策, 但模型此前无从知道语义路失效; openclaw 的 unavailable 三态覆盖「整个搜索没完成」, 覆盖不了「完成了但降级了」。本轮以 10 分钟窗口披露补齐 —— 偏差记录: openclaw 无此机制(其向量路失败直接进入 unavailable 三态)。
6. **测试**: 新 tests/unit/memory-search-failure.test.ts 23 例(甲 分类器 12 + 乙 渲染器 3 + 丙 降级状态 4 + 丁 工具集成 4)。判别设计: 旧单态文本「记忆搜索出错」must not contain(钉死替换); 降级披露命中/0 命中双出口; 无降级零噪音; 探针词面不相交纪律沿用。

## 四、本轮不做(backlog)

- 失败冷却(openclaw 60s cooldown): 本地失败面量级不同, 先观察三态披露后的模型行为再评估。
- 其他记忆工具(memory_read/memory_write/memory_graph/memory_timeline)接入同一分类器: 分类器已是通用形态, 逐工具接入属机械工作, 另批做(避免一轮改动面过大)。
- deadline 归属(WeakSet 等价): 本项目 recall 无自有超时属主, 无归属对象可注册; 若未来给 recall 加超时(对标 openclaw 30s deadline), 同批落地归属级分类。
- 降级事件持久化/上报: 当前进程内状态, 重启即清 —— 披露语义是「最近」, 持久化会把旧降级带进新进程, 不做。
- memory_search 工具 schema 暴露 degraded 结构化字段: 运行时工具结果是字符串通道, 结构化字段无消费者, 文本承载足够。

## 五、验证

- 定向: 19 文件 310 例(新增 23 例; 记忆簇 + EmbeddingService 消费面簇全绿: memory-search-tool 26 / recall-ranking 22 / memory-write-passthrough 8 / embedding-service-m3a / memory-zero-config / memory-retrieval-fusion / memory-vector-persistence / memory-store-id-m4i / memory-write / memory-poisoning-adversarial / memory-progressive-disclosure / embedding-config / core-memory / temporal-wiring / temporal-graph / hermes-evolve-semantic / memory-knowledge-tools / agent-brain-poc)。
- vue-tsc --noEmit 0 错 + tsc -p tsconfig.node.json --noEmit 0 错; eslint 4 文件(3 改动 + 1 新测试)0 错(MODULE_TYPELESS_PACKAGE_JSON 警告为既有)。
- 攻击面目录表面 13 追加 inc-227 句 + 测试证据指针, 目录守卫 5/5。
- 全量 Vitest: 6245 passed, 0 failed, 482 文件(480 passed, 2 skipped), 36 skip, 493.9s(较 inc-226 的 6222/0/481/36 位移 +23 例即本批新增, 零回归, 本轮无 flake)。
- BUILTIN_TOOLS 仍 42(无新工具), 零新增 IPC。

## 参考

- openclaw extensions/memory-core/src/tools.shared.ts(buildMemorySearchUnavailableResult 三态 + 分类法, 2026-12-12 实取, inc227-research-raw1.json)
- openclaw extensions/memory-core/src/memory/search-deadline.ts(WeakSet 归属纪律 + 30s deadline, 实取)
- openclaw extensions/memory-core/src/tools.ts(冷却 60s + 三态消费 jsonResult, 实取, inc227-research-raw2.json)
- openclaw extensions/memory-core/src/tools.runtime.ts / memory-tool-contract.ts(实取, 上下文复核)
- 本项目: electron/agent/ErrorClassifier.ts(结构化优先纪律同精神) / electron/hermes/EmbeddingService.ts(静默回落实取) / electron/agent/LlmAgentBrain.ts(失败工具单通道渲染实取)
- mem0 search 失败形态(inc222-research-raw3.json 存档复核)
