# 调研报告: 记忆工具家族诚实失败分类(inc-228)

日期: 2026-12-12 · 调研时间: 2026-12-12 05:4x 本地 (GitHub 源码实取 + 既有存档复核, 存档 .tmp-build-logs/inc228-research-raw1.json)

## 一、现状与问题

inc-227 给 memory_search 落了三态诚实失败分类, 但记忆工具家族的其他五个工具失败面仍是单态(实查):
- MemoryReadTool catch → 「读取记忆出错: String(e)」
- MemoryWriteTool catch → 「记忆操作出错: String(e)」(mutated 路径的编辑日志收尾失败已有 ok:true 如实说明, 真失败通道仍单态)
- MemoryGraphTool catch → 「图谱查询出错: String(e)」
- MemoryTimelineTool catch → 「时序回放出错: String(e)」
- MemoryCommunityTool catch → 「社区摘要查询出错: String(e)」

同一问题结构在家族层面重复: 运行时对失败工具只渲染 `Error: {error}` 单通道(LlmAgentBrain 实取, inc-227), 一行原始错误既无分类也无处置建议, 更关键的是「未完成」与对应「空结果」的区分缺失 —— 模型可能把「读取未完成」说成「该记忆不存在」、把「写入未完成」当成「已写入」, 都是无据断言。

## 二、竞品失败口径(源码实取)

### openclaw —— 失败-空结果分立是全家族纪律(memory-read-tool.ts, inc228-raw1 实取)

- memory_get 的失败路径不抛异常, 返回结构化普通结果: `{ path, text: '', status: 'error', code: extractErrorCode(error) ?? 'MEMORY_READ_FAILED', error: formatErrorMessage(error) }`。
- 读取结果本身有 status 枚举, 'not_found' 与 'error' 两态分立(实取: corpus 聚合逻辑里 not_found 与 error 分别构造) —— 「没有这个文件」与「读取失败」是两件事, 模型分别处置。
- 与 inc-227 实取的搜索面三态(buildMemorySearchUnavailableResult 的 warning/action/error)拼起来看: openclaw 的记忆工具家族在失败语义上是同构的 —— 失败必须结构化、必须与空结果分立、必须带处置信息, 只是各工具字段形态随契约不同。
- 写侧: 代码搜索未命中独立的 memory_write 错误处理文件(仅 short-term-promotion-apply.ts 提及) —— openclaw 写入面错误语义未在本轮取证范围, 公共交集以读侧分立纪律为准。

### mem0 —— 无分立结构(存档复核, inc222-research-raw3)

mem0 OSS 读/写失败以异常/HTTP 错误呈现, 无 status 分立 —— 分立纪律是 openclaw 特有工程化。

### 公共交集

失败与空结果必须分开; 失败文本必须让模型知道「这是未完成」而非「该状态就是如此」; 处置建议随失败类别走。本项目 inc-227 已在搜索面落地分类法, 本轮把它推广到家族并补齐每面的诚实声明。

## 三、方案与实现

1. **MemorySearchHealth 扩展**(纯 CRLF):
   - MemoryToolFailureSurface 六面类型 + TOOL_FAILURE_PROFILES 画像表(每面 toolName + honestNote); honestNote 区分「未完成」与该面空结果语义: search(不是「没有相关记忆」)/ read(不是「该记忆不存在」)/ write(记忆可能没有保存)/ graph(不是「没有关系」)/ timeline(不是「没有时序事实」)/ community(不是「没有社区摘要」)。
   - buildMemoryToolFailureError(surface, error): 家族统一渲染(工具名头部 + 类别/原因/建议动作/原始错误截断 200 字 + 诚实声明); surface 非法回落 search 面(诚实不依赖输入合法)。
   - buildMemorySearchUnavailableError 保留为 search 面入口(inc-227 公共契约, 委托实现, 输出逐字稳定)。
   - unknown 类 action 工具中性化(去掉 [MemorySearchTool] 专属引用) —— 分类法共享后, 兜底动作不得绑定单一工具。
   - 头部格式从「记忆搜索当前不可用」改为「memory_search 当前不可用」(工具名直书, 六面一致); inc-227 测试三处断言同步更新。
2. **六工具接入**: 五个工具的 catch 改 buildMemoryToolFailureError(surface, e); MemorySearchTool 切换到家族 API(surface='search')。memory_write 的 mutated 路径(改动已生效但编辑日志收尾失败 → ok:true 如实说明)语义不变; 参数错误通道(缺 content/记忆不存在等)保持显式报错, 不与失败面混淆。
3. **测试纪律发现(首跑捕获)**: ① 解构赋值 `const { type X } = await import(...)` 不合法(esbuild transform 红) —— 类型走独立 import type; ② 渲染器头部格式变更是公共契约变更, 存量断言必须同批同步(否则「别名稳定」自证失败 —— 本轮正是靠该断言捕获)。
4. **测试**: 新 tests/unit/memory-tool-failure.test.ts 11 例(甲 渲染器 5: 六面结构/诚实声明分立/非法回落/别名稳定/截断与非 Error; 乙 工具集成 6: 五工具 spy 抛错驱动 + 参数错误通道不混淆)。

## 四、本轮不做(backlog)

- openclaw 写侧错误语义取证: 其 memory_write 面未在本轮取到独立实现, 下轮若做写侧对标先补取证。
- memory_read 的「id 未找到」从 ok:false 改 ok:true(与 memory_search 的 0 命中 ok:true 口径统一): 涉及存量消费方与测试契约, 另批评估。
- 失败冷却/降级披露向家族推广: 冷却量级问题同 inc-227 backlog; 降级披露是嵌入服务专属, 其他工具无对应降级面。
- 其他记忆工具接入分类器的工具中性 action 细化(按工具定制处置文案): 当前共享分类法已覆盖主要失败类别, 细化收益待实测。

## 五、验证

- 定向: 12 文件 231 例(新增 11 例; 记忆家族簇 + 目录守卫全绿)。
- vue-tsc --noEmit 0 错 + tsc -p tsconfig.node.json --noEmit 0 错; eslint 9 文件(6 改动工具 + 1 模块 + 2 测试)0 错(MODULE_TYPELESS_PACKAGE_JSON 警告为既有)。
- 攻击面目录表面 13 追加 inc-228 句 + 测试证据指针, 目录守卫 5/5。
- 全量 Vitest: 6256 passed, 0 failed, 483 文件(481 passed, 2 skipped), 36 skip, 491.0s(较 inc-227 的 6245/0/482/36 位移 +11 例即本批新增, 零回归, 本轮无 flake)。
- BUILTIN_TOOLS 仍 42(无新工具), 零新增 IPC。

## 参考

- openclaw extensions/memory-core/src/memory-read-tool.ts(失败结构化结果 status:'error' + code:'MEMORY_READ_FAILED', not_found/error 分立, 2026-12-12 实取, inc228-research-raw1.json)
- openclaw extensions/memory-core/src/tools.shared.ts / memory/search-deadline.ts / tools.ts(inc-227 实取存档, 搜索面三态纪律)
- 本项目: electron/hermes/MemorySearchHealth.ts(inc-227 分类法) / electron/agent/LlmAgentBrain.ts(失败单通道渲染) / 六工具 catch 面实查
- mem0 失败形态(inc222-research-raw3.json 存档复核)
