# inc-289 调研报告 —— ReplyDirectives 代码区域 v2: 缩进代码块判定(openclaw codeIndented 纪律融合)

日期: 2026-12-14
迭代: inc-289
主题: 手动回复标签消费面 —— 代码区域扫描器 v1 升 v2: 新增缩进代码块(codeIndented)判定, 快速路径与 openclaw 对齐, 消息边界修剪区域改基于剥离后文本重算(修复陈旧偏移缺陷), 附带修复 CRLF 闭合围栏判定

## 一 问题与动机

- inc-286 引入 ReplyDirectives 轻量代码区域扫描器 v1: 围栏块 + 等长反引号内联代码段两遍扫描, 代码区域内标签不消费.
- openclaw 以 micromark 全量 CommonMark 解析判定代码区域, 覆盖 codeText(内联), codeFenced(围栏), codeIndented(缩进代码块)三类. v1 不判定缩进代码 —— 4 空格缩进代码块内的标签会被错误消费(openclaw 原样保留), 属对竞品的语义落后.
- CommonMark 缩进代码块纪律(规范 4.4 节): 前导 4 空格以上缩进行构成缩进代码块; 不可打断段落(紧跟段落行之后的缩进行为 lazy continuation, 非代码); 空行不终结块; 尾随空行不入块; 首个非空且非缩进行终结块.

## 二 活体取证

本迭代经 api.github.com 代码搜索新鲜取证(search-inc289.cjs, 归档于 .tmp-build-logs):

- 搜索 codeIndented: 命中 2 处 —— packages/markdown-core/src/markdown-code-regions.ts 与 packages/markdown-core/src/reasoning-tag-parser.ts.
- 搜索 indented code: 命中 108 处, 覆盖 docs/reference/rich-output-protocol.md, CHANGELOG, src/agents/embedded-agent-block-chunker.ts 等.
- 抓取归档 inc289-openclaw-packages-markdown-core-src-markdown-code-regions.ts(1672B) 与 inc289-openclaw-packages-markdown-core-src-reasoning-tag-parser.ts(19070B).
- 关键事实一(markdown-code-regions.ts): 快速路径正则 /[`~\t]| {4}/u —— 反引号, 波浪号, 制表符, 4 空格缩进四者皆无才直接返回空区域集; 出现 4 空格即必须进入区域扫描. v1 快速路径仅看反引号与波浪号, 缩进代码因此漏判.
- 关键事实二(同文件): 采集 micromark enter 事件 codeText(block:false), codeFenced(block:true), codeIndented(block:true), 并有 imageDepth===0 守卫(图片 alt 与代码内不消费标签).
- 关键事实三(reasoning-tag-parser.ts): 该标签所有权解析器同样以 codeIndented 语义处理缩进代码 —— captureIndentedSources 经 tokenStack 判定 parent.type === codeIndented 捕获缩进代码源, findContainerContinuation 以 /^(?: {4}| {0,3}\t)/u 识别缩进代码起始. 佐证竞品在标签解析场景将缩进代码视同围栏一等.

## 三 行业交叉参照

- openclaw: micromark 全量 CommonMark(codeText/codeFenced/codeIndented) + 快速路径 + imageDepth 守卫; trimDirectiveMessageBoundaries 以 regions ??= findCodeRegions(text) 惰性对当前文本重算区域, parts 面经 createTextPartCodeRegionResolver 逐 part 重算 —— 边界修剪永不使用陈旧偏移.
- CommonMark 参考实现语义: 缩进代码块不可打断段落, 块内允许空行, 尾随空行非块内容.
- 我方 v1(inc-286): 围栏 + 内联代码两遍, 快速路径仅反引号/波浪号; 缩进代码不判定(当时如实记录 backlog); 边界修剪使用原始文本区域偏移施加于剥离后文本.
- 结论: 缩进代码判定是 openclaw 代码区域纪律的最后一块拼图; 取证同时暴露我方 v1 边界修剪陈旧偏移缺陷(openclaw 以重算规避), 本迭代一并修正.

## 四 设计与实现

ReplyDirectives.ts(electron/channel, CRLF)四处改动:

1. findCodeRegions 三遍重构:
   - 第一遍围栏块逻辑不变, 但未闭合围栏由提前 return 改为 unclosed 标记 + break; 未闭合围栏覆盖至文末后不再执行缩进遍(无判定对象).
   - 第二遍(新增)collectIndentedCodeRegions 逐行状态机: 缩进 = 行体以 4 空格或制表符起始(纯空白行视同空行, 不构成缩进); lazy continuation 纪律 —— 上一行为非空段落行时, 缩进行属于段落不开始区域, 仅文首/空行/围栏之后可开始缩进代码块; 空行不终结块(块内空行属于块), 块尾记录至最后一条非空缩进行(尾随空行不入块); 围栏区域内的行不参与判定(不重复检测).
   - 第三遍内联代码段不变, 跳过围栏与缩进区域.
2. 快速路径与 openclaw 对齐: /[`~\t]| {4}/u —— 仅含 4 空格缩进(无反引号波浪号)的文本同样进入判定.
3. trimMessageBoundaries 修正: 签名改为仅收 text, 函数内经 findCodeRegions(text) 重算区域(openclaw 惰性重算等价), 消除陈旧偏移缺陷; 边界修剪 codeOwnsTail 判定由此对缩进代码块正确生效.
4. 附带修复: 围栏闭合正则由 [ \t]*$ 改为 [ \t]*\r?$ —— CRLF 文本下闭合围栏行含 \r 致不识别, 已闭合围栏被误判未闭合而延伸至文末.

消费面零改动: parseReplyDirectives isInsideCode 纪律与调用形态不变, 渲染端与 IPC 不变.

## 五 偏离与如实声明

- 轻量近似: 缩进代码判定不解析 setext 标题, 列表续行, 引用块缩进等 CommonMark 边缘, 与 micromark 可能存在差异 —— 列表内 4 空格缩进在 CommonMark 为列表续行, 此处判为代码; 标题行后紧跟的缩进行在 micromark 为代码, 此处按 lazy continuation 不判定. 文件头注释已如实声明.
- 消息头部不完整标签(openclaw allowLeadingMalformed)v2 仍不消费, 原样保留(延续 v1 声明).
- imageDepth 守卫未引入: 我方标签面无图片解析场景, 暂不需要, 记入 backlog.

## 六 测试

tests/unit/ReplyDirectives.test.ts 新增 RD-6 组 13 例:

- 空行后 4 空格缩进 / 文首缩进 / 制表符缩进 → 标签原样保留
- 1-3 空格缩进不足 → 标签仍被消费(快速路径负例)
- 段落 lazy continuation → 缩进行非代码, 标签被消费(间隙闭合单空格)
- 尾随空行不入块 / 块内空行不终结块 → 保留
- 围栏内缩进行不重复判定 / 围栏闭合后缩进块 → 保留
- 缩进块外标签仍被消费
- 缩进块拥有尾部 → 边界修剪不吞尾部(trim 修正回归)
- CRLF 闭合围栏 → 围栏外标签被消费(附带修复回归)
- 快速路径: 仅 4 空格缩进(无反引号波浪号)仍判定

定向: ReplyDirectives + inbound-bridge + llm-reply-generator 合计 111/111 passed.
门禁: eslint 0 / vue-tsc 0 / tsc(node) 0.

## 七 全量

- 全量: 7182 passed / 0 failed / 36 skipped(7218 例; 523 文件: 521 passed + 2 既有环境门控 skip, 553.79s; 较 inc-288 基线 7169/0/36 位移恰为 +13 例净增 —— RD-6 新 13 例, 零回归; 文件数不变 523).
- 门禁: vue-tsc 0 错, tsc(node) 0 错, eslint 改动文件 0 错 0 警.

## Backlog 增量

- imageDepth 守卫(图片 alt 与代码内标签不消费)
- 缩进代码与列表续行边界: 需轻量列表上下文解析
- 消息头部不完整标签消费(allowLeadingMalformed)
