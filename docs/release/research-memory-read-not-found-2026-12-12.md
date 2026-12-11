# 调研报告: memory_read 0 命中口径统一(inc-232)

日期: 2026-12-12 · 调研时间: 2026-12-12 06:4x 本地 (GitHub 源码活体复核 + arXiv 锚点校验, 存档 .tmp-build-logs/inc232-research-raw1.json)

## 一、现状与问题

memory_read 对「所请求 id 全部不存在」当前返回 ok:false + error(「没有找到这些 id 对应的记忆: ...」)。问题:
- not-found 是合法结果(检索发生了、没有匹配), 不是系统失败 —— 与 memory_search 的 0 命中纪律(文件头:「0 命中是合法结果(搜索发生了, 没有匹配)而非系统错误」)及 inc-227/228 的三态诚实失败结构相抵触;
- 运行时对 ok:false 按失败消费: LlmAgentBrain finishToolCall 记 phase:'failed', tool_result 事件携带 error, 模型看到单通道 Error: —— 合法空结果污染失败信号;
- 模型无法区分「库里没有」与「记忆系统坏了」—— inc-228 纪律「读取未完成 ≠ 该记忆不存在」反过来要求「记忆不存在」不得占用失败通道;
- 本项是 inc-228 backlog 条目「涉存量契约另批评估」, 本批即该评估批。

钉住旧口径的存量断言(3 处, 同批同步):
- tests/unit/memory-progressive-disclosure.test.ts「不存在的 id → 如实报错, 不假装成功返回空」;
- tests/unit/memory-feedback-loop.test.ts「全部未命中 → 如实报错且不留痕」;
- tests/unit/memory-poisoning-adversarial.test.ts B3「不存在的 id: 如实报错, 不假装返回空内容」。

## 二、竞品口径(源码实取)

### openclaw —— not_found/error 两态分立(活体复核: 与 inc-228 归档逐字节一致)
- extensions/memory-core/src/memory-read-tool.ts (3043B, 2026-12-12 重取, 与 inc-228 归档逐字节一致):
  - 单语料路径: 异常返回结构化普通结果 { path, text:'', status:'error', code: extractErrorCode(error) ?? 'MEMORY_READ_FAILED', error: formatErrorMessage(error) } —— 不抛异常;
  - corpus 聚合路径: 两语料均正常执行但无匹配 → { status:'not_found', path, text:'' }; 仅当尝试失败(outcome unavailable)才标 status:'error'。
- extensions/memory-core/src/memory-corpus.ts (9617B, 本批新取): 尝试级 outcome 分类 ok / partial / unavailable / not-registered → 映射结果级 status not_found / error 两态。not_found = 读取完成但无内容; error = 读取未完成。两态分别构造, 模型分别处置。
- mem0 (inc-228 存档复核): 读/写失败以异常/HTTP 错误呈现, 无 status 分立 —— 分立是 openclaw 特有工程化。

### 学术锚点(arXiv id_list 活体校验 2026-12-12)
- MemGPT: Towards LLMs as Operating Systems (arXiv:2310.08560v2): 记忆设计为可调用工具面, 检索是普通工具调用 —— 无结果返回是工具的合法结果而非系统异常。
- Mem0: Building Production-Ready AI Agents with Scalable Long-Term Memory (arXiv:2504.19413v1): search 返回 top-k 列表, 空列表即无匹配, 不产生失败态。
- 公共交集: 无结果是检索的合法结果; 失败通道留给系统异常。

## 三、方案与实现

三通道语义(本批唯一公共契约变化):
1. 参数错误(ids 缺位 / 无有效字符串) → ok:false 显式报错 —— 保留(工具入参错误必须被模型看见, 与 memory_search 工具层严格报错纪律同构);
2. 0 命中(所请求 id 全部不存在) → ok:true + 如实结果文本 —— 新口径:
   - `> 未找到：<ids>`(家族形态, 与部分命中行同前缀);
   - 声明「检索已执行, 库中没有匹配 —— 这是合法结果, 不是系统错误」;
   - 下一步建议: 核对记忆索引中的 id 是否仍然有效(记忆可能已被压缩或淘汰), 或改用 memory_search 按关键词重新定位;
   - 超单次上限 5 条时同样如实说明只检索了前 5 条;
3. 系统失败(存储/权限异常) → ok:false + buildMemoryToolFailureError('read', e) 家族渲染(inc-228, 不变)。

配套改动:
- MemoryReadToolMetadata.description 增「0 命中是合法结果」声明行(模型可见契约);
- 文件头增三通道语义节(文档面);
- MemoryFeedback.recordExpand 不留痕纪律不变(无命中即无证据);
- 部分命中路径(已有 ok:true + 「> 未找到: ...」行)本就合法, 不变。

## 四、适配偏离与超越项

- openclaw 以 status 枚举字段分立两态; 本项目 ToolExecResult 契约无 status 字段 —— 以通道分立(ok:true 结果 vs ok:false 错误) + 显式文本声明承载同构语义。适配简化而非语义丢失: 模型按通道与文本即可区分两态。
- 超越 openclaw: openclaw 的 not_found 依赖协议层语义; 本项目结果文本自带「合法结果」声明 + 下一步建议(核对索引 / 换 memory_search) —— 诚实声明直达模型, 不依赖协议约定。
- 失败信号纯化(家族增益): 检查点 failed 相位与运行时 Error: 渲染只反映真实故障, 工具失败统计面不再被合法空结果污染。

## 五、验证

- 类型门禁: vue-tsc --noEmit 0 错; tsc -p tsconfig.node.json --noEmit 0 错; eslint 变更文件 0 错(MODULE_TYPELESS_PACKAGE_JSON 警告为既有)。
- 定向簇: 8 文件 115/115 绿(progressivedisclosure / feedback-loop / tool-failure / knowledge-tools / poisoning-adversarial / search-tool / catalog-guard / agent-brain-poc)。
- 存量断言同步(3 处, 同批同步纪律与 inc-228 adversarial ctx 同): progressive-disclosure 旧口径例重写并新增「0 命中 + 超单次上限」例(本批唯一净增); feedback-loop 全未命中 → ok:true 且不留痕; poisoning-adversarial B3 → ok:true + 结果含 id(「不假装返回空内容」防御意图保留且增强)。
- 全量 Vitest: 6289 passed, 0 failed, 36 skipped, 486 文件(484 passed + 2 既有环境门控 skip), 时长 491.4s(较 inc-231 基线 6288/0 位移 +1 例 = 本批净增 1, 零回归)
- 攻击面目录表面 13: 防御机制行追加 inc-232 句(0 命中口径统一 + 失败信号纯化), 测试证据行追加 2 个同步测试文件指针(守卫 5/5 绿)。

## 六、本轮不做(backlog)

- ToolExecResult 契约扩展(增 status 枚举字段)不做 —— 通道分立已足够承载两态语义, 契约扩展波及全部 42 工具;
- memory_write 写侧错误语义无独立取证(inc-228 已登记) —— 后续做写侧对标先补取证;
- Discord snowflake id → timestamp 推导兜底、QQ 事件时间戳面取证、发送者时区上报、elapsed 后缀(inc-230/231 已登记)。

## 参考

- openclaw extensions/memory-core/src/memory-read-tool.ts(2026-12-12 活体重取, 与 inc-228 归档逐字节一致, .tmp-build-logs/inc232-research-raw1.json)
- openclaw extensions/memory-core/src/memory-corpus.ts(2026-12-12 新取, outcome ok/partial/unavailable/not-registered 分类)
- MemGPT: Towards LLMs as Operating Systems(arXiv:2310.08560v2, 2026-12-12 id_list 校验)
- Mem0: Building Production-Ready AI Agents with Scalable Long-Term Memory(arXiv:2504.19413v1, 2026-12-12 id_list 校验)
- docs/release/research-memory-tool-failure-2026-12-12.md(inc-228 失败-空结果分立调研)
