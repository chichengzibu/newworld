# 调研报告: golden 集 v2 + 抽取契约 v2 —— 跨会话整合与第一人称锚定 (inc-216)

日期: 2026-12-12 · 主线: 记忆质量评测链(inc-212 尺子 → inc-213 严格基线 → inc-215 语义裁决 → inc-216 量尺修正 + 抽取契约 v2)
主题: inc-215 语义裁决暴露 multi-session-merge 两口径同低(0.25/0.25)。原始输出诊断发现: 低分一半是量尺欠采(用户事实被系统性排除/标签过规范/更新关系漏标), 一半是真实抽取缺陷(第一人称碎片化/否定边/主语漂移)。本轮先修量尺(golden v2), 再以契约 v2(第一人称锚点/谓词规范/否定纪律/更新关系)做前后实测。

## 一、开源现状(GitHub 实取, 2026-12-12)

| 仓库 | 星 | 最近推送 | 定位 | 对本项目启示 |
| --- | --- | --- | --- | --- |
| getzep/graphiti | 33481 | 2026-12-11 | AI Agent 实时时序知识图谱 | 直接对标: 时序边 + 实体解析 + 边失效 —— 更新关系(新账本)与用户锚点的工业参照 |
| letta-ai/letta | 25717 | 2026-10-18 | 有状态 Agent 平台(自我改进记忆) | core memory 自编辑路线; 与本批无直接代码交集 |
| MemTensor/MemOS | 12622 | 2026-12-11 | 自进化记忆 OS | 记忆整合(consolidation)为一级能力 —— 与 backlog 时序取代/失效同向 |
| 0xK3vin/MegaMemory | 949 | 2026-05 | 编码 Agent 持久项目知识图谱(MCP) | 项目级事实建模参照 —— 主语漂移(项目 vs 用户)问题同型 |
| mnemon-dev/mnemon | 773 | 2026-12-08 | LLM 监督持久记忆: 图召回 + 跨会话 | 跨会话图记忆为活跃品类; 无现成标注纪律可搬 |
| yantrikos/yantrikdb-server | 183 | 2026-12-08 | 认知记忆库: 去重整合 + 矛盾检测 | 整合时矛盾检测 —— 否定/取代表示的设计参考 |
| mvplab-ai/agentdream | 43 | 2026-12-10 | 睡眠期记忆整合 | 整合时机设计(离线批) —— 未来整合迭代的形态参考 |

判断: 时序知识图谱记忆(graphiti 33k 星)是明确主赛道, 实体解析与边失效是标配能力。但「标注集对第一人称/更新/否定事实的建模纪律」没有开源件可抄 —— 各家评测集(LoCoMo/LongMemEval 系)同样不标注用户自身事实。golden v2 的三条修正因此是自研纪律, 逐条给原文依据。

## 二、学术实现(arXiv 全部实取核验, 2026-12-12)

| 编号 | 日期 | 标题(略) | 对本项目启示 |
| --- | --- | --- | --- |
| 2609.36457v2 | 2026-09 | Memory Consolidation Flattens the Temporal Shape of User Facts | aspectual flattening: 整合把进行态「I am working at」抹成一般现在时, 丢失暂时性线索(LAPSE 基准)。→ golden v2 更新关系新旧并存不覆盖; 整合迭代须保时间线索 |
| 2611.22485v1 | 2026-11 | Growing Clusters Lower the Bar: Profile Accretion in LLM-Based Incremental ER | LLM 增量实体解析随簇增大降低加入门槛 → 模糊解析不可靠; 第一人称用确定性锚点(我→用户)而非 LLM 模糊匹配 |
| 2604.11544v2 | 2026-04 | Time is Not a Label: Continuous Phase Rotation for TKG and Agentic Memory | 多数方案把时间当离散元数据(按新近排序/覆盖旧事实/每步 LLM 调用), 无法区分持久事实与暂时事实 → 更新关系静态并存是诚实折中, 时序取代属后续 |
| 2612.06375v1 | 2026-12 | Nomi-Mem: Hippocampus-Neocortex-Inspired Sparse-Dense Memory Self-Organization | 海马-新皮层稀疏-密集记忆自组织 —— 整合方向谱系参考, 不在本批 |

## 三、现状盘点(inc-215 原始输出诊断)

inc-215 的 v2 产物记录了全部原始抽取与裁决原文, 诊断出四类事实:

1. 第一人称碎片化(三场景共有): mem_a1「我现在在用 Electron 和 Vue3 做 New World 项目」/ mem_c1「我现在在平台团队」/ mem_c2「我现在用计费服务」—— 模型把「我」抽为 person 实体。本地单用户应用中「我」永远指同一人, 但代词作实体名跨批次脆弱(实体解析文献 2611.22485: LLM 模糊解析随簇增大降门槛)。golden v1 系统性排除用户事实 → 这类真实事实在严格口径下永远计 spurious。
2. 量尺过规范(multi-session-merge): mem_c2「Alice 是它的所有者」golden v1 标注 负责 —— 原句为所有权语义; 模型忠实输出 拥有 反被计 spurious。属标注过规范而非模型错误。
3. 更新关系漏标(mem_a3/mem_c3): 「构建已改为 Vite」「现已改为新账本」—— golden v1 只标新状态(Vite), 旧工具 Webpack 无关系边(否定纪律, 正确); 但 mem_c3 的新状态(新账本)两边都漏(golden 与模型)。
4. 否定边违反(mem_a3/mem_b2 实测): 模型抽出 New World--不再使用-->Webpack 与 Project Phoenix--不再使用-->MySQL 正向边 —— 图内出现否定标签边, 召回/摘要侧若按正向关联消费即错。

附带发现(裁决稳定性): 同一抽取结果(temperature 0 下跨运行逐字节一致, 已验证)在不同 golden 上下文下裁决分配不一致 —— inc-215 运行匹配了 属于↔成员 与 拥有↔负责 而漏配完美对; BEFORE 运行反过来(匹配 属于↔成员/我≈用户 却漏配完美对 计费服务--依赖-->账本服务); AFTER 运行漏配完美对 Alice--负责-->New World 且返回 golden:null 非法条目(防御解析按契约剔除, 原文保留)。9b 裁决的分配搜索不可靠是实证结论, 裁决加固(两步裁决/交叉验证)升为高优 backlog。

## 四、方案与实现

### 4.1 golden 集 v2(量尺先行, 逐条原文依据)

benchmarks/memory-quality/v2/annotations.json(v1 冻结在库不再生), 三条修正 + 一条确认, 全部写入文件内 changelog:

1. 用户锚点: mixed-entities 补 用户 实体 + 使用 Electron/使用 Vue3/参与 New World(mem_a1 原文); multi-session-merge 补 用户 + 成员 平台团队(mem_c1)/使用 计费服务(mem_c2)。english-memory 无第一人称, 不动。
2. 忠实标签: multi-session-merge 负责 → 拥有(mem_c2「所有者」原文语义)。
3. 更新关系: multi-session-merge 补 计费服务--依赖-->新账本 + 新账本 实体(mem_c3「现已改为新账本」); 原状态(账本服务)同句断言, 两条并存 —— 2609.36457/2604.11544: 覆盖或抹平丢时间线索。
4. 否定纪律确认: mem_a3「不再使用 Webpack」维持无边(v1 正确, 保持); 模型违反行为由契约 v2 修复, 标注集不动。

### 4.2 抽取契约 v2(MemoryPrompts GRAPH_EXTRACT_SYSTEM_PROMPT)

四条新规则(JSON 形状/解析侧零改动, parseGraphExtraction 不动):

1. 第一人称: 「我/本人/me」一律解析为实体「用户」(kind person), 代词本身不作实体名 —— 确定性锚点(2611.22485 依据)。
2. 谓词规范: 简洁规范谓词(成员/负责/拥有/依赖/技术栈/构建/使用), 压缩句面形式(是…的所有者→拥有, 正在用→使用), 同一关系本批内同标签。
3. 否定不抽: 不再/没有/从不 的对象不抽正向关系。
4. 状态更新: 改为/换成/迁移到 抽新状态关系; 原状态同句断言则一并抽出, 不互相覆盖。

### 4.3 评测链路(memory-quality-live → v3 产物)

golden 装载 v1 → v2; v1/v2 writer 测试 → 单一 v3 writer(产物 docs/release/memory-quality-baseline-v3.json, goldenSet 字段记录 v2; 语义裁决维度继承 inc-215; 回读断言继承)。v1/v2 产物为 golden v1 时代历史基线, 冻结在库。

### 4.4 前后实测(真实数字, qwen3.5:9b, 2026-12-12 02:20/02:21)

| 维度 | BEFORE(golden v2 × 契约 v1) | AFTER(golden v2 × 契约 v2) | 位移 |
| --- | --- | --- | --- |
| 实体 F1 平均 | 0.9222 | 1.0000 | +0.078(用户/新账本锚点全中) |
| 严格关系 F1 平均 | 0.1657 | 0.4667 | +0.301 |
| 语义关系 F1 平均 | 0.6263 | 0.8000 | +0.174(P 0.8095/R 0.7917) |
| 社区摘要平均 | 0.7199 | 0.7199 | 0(社区输入为 golden 侧, 不受抽取契约影响; 较 golden v1 时代 0.744 的位移来自 golden v2 关系输入变化) |
| 契约达成率 | 3/3 | 3/3 | 持平 |

分场景(AFTER): mixed-entities 严格 0.400/语义 0.400; english-memory 严格 0/语义 1.000; multi-session-merge 严格 1.000/语义 1.000(全绿)。

解读: multi-session-merge 双满分证明锚点 + 规范标签 + 更新关系三规则对跨会话整合有效; english-memory 语义满分证明裁决桥接了跨语言标签(中文标签 vs 英文 golden uses/replaced); mixed-entities 剩余缺口是主语漂移(模型把 New World 层面技术栈/构建事实归到用户名下 —— golden v1 时代同样存在, 非本批引入的回归)与否定标签边(见 §五)。

## 五、本轮不做(backlog)

1. 否定表示设计: 「不再使用 X」边的存废与表示(valence 字段/弃用关系类型/时序失效边)—— golden 自身否定口径亦不一致(mem_a3 无边 vs mem_b2 replaced 边), 需产品决策 + 标注口径统一, 独立迭代。
2. 裁决加固(高优): 两步裁决(先提案后逐条复核)/多 judge 交叉验证/更大裁决模型 —— §三 已实证 9b 分配不可靠(漏完美对/golden:null/跨上下文不一致)。
3. 主语漂移能力缺口: 项目级事实(技术栈/构建)与用户级事实的双层抽取 —— 提示词侧或模型侧, 独立迭代。
4. 跨语言标签对齐: english-memory 中文标签 vs 英文 golden, 严格口径 0 分 —— 语言对齐提示词(inc-213 backlog 沿用, 摘要侧同源)。
5. 时序取代/失效: 更新关系目前静态并存, 取代语义(边失效)属时序迭代(graphiti 边失效/MemOS 整合参照)。
6. 质量自动门禁阈值: 现有 golden v1(历史)/v2(当前)基线点, 继续攒点。

## 六、验证

- 契约测试 tests/unit/memory-prompts.test.ts: 16 例(11 旧钉住 + 5 新 inc-216 规则标记)。
- 默认门禁: memory-quality-live 4 skipped(3 场景 + v3 writer)。
- 实弹 BEFORE: 4 passed(13.8s), 产物快照存 .tmp-build-logs/v3-before-prompt-v2golden.json(gitignored)。
- 实弹 AFTER: 4 passed(12.6s), 产物 docs/release/memory-quality-baseline-v3.json 入库。
- 抽取确定性: 三场景 rawOutput 跨 BEFORE 运行逐字节一致(temperature 0)。
- vue-tsc --noEmit -p tsconfig.node.json 与 vue-tsc --noEmit: 0 错误。
- eslint(MemoryPrompts.ts / memory-prompts.test.ts / memory-quality-live.test.ts): 0 错误。
- 定向 vitest(memory-prompts / memory-judge / memory-quality / graph-community / community-wiring): 92 passed。
- 全量 vitest: 6076 passed / 0 failed / 36 skipped / 6112 例, 477 文件(475 passed + 2 skipped), 时长 478.8s; 较 inc-215(6071/0/37/6108)位移 +5 例契约测试 -1 例 skip(v1/v2 writer 2 → v3 writer 1)。

## 参考

- GitHub: getzep/graphiti(33481 星, 2026-12-11 推送), letta-ai/letta(25717), MemTensor/MemOS(12622), 0xK3vin/MegaMemory(949), mnemon-dev/mnemon(773), yantrikos/yantrikdb-server(183), mvplab-ai/agentdream(43) —— 全部 API 实取, 原始响应 .tmp-build-logs/inc216-research-raw.json。
- arXiv: 2609.36457v2 / 2611.22485v1 / 2604.11544v2 / 2612.06375v1 —— 摘要实取核验(.tmp-build-logs/inc216-research-raw2.json); graphiti README 抓取超时, 架构论断以仓库星数/定位描述与既有文献为据, 不外推细节。
- 库内: docs/release/research-relation-semantic-judge-2026-12-12.md(inc-215), benchmarks/memory-quality/v1/annotations.json(冻结), benchmarks/memory-quality/v2/annotations.json(本轮), docs/release/memory-quality-baseline-v1/v2/v3.json。
