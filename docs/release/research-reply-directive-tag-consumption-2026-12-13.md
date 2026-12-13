# 调研: 手动回复标签消费面融合(inc-286)

日期: 2026-12-13. 主题: 手动回复标签消费面 —— openclaw rich-output-protocol 回复指令标签融合等价, [[reply_to_current]] / [[reply_to:<id>]] 投递指令标签经 InboundBridge 投递面解析消费, 投递前剥离永不可见于用户, 显式参照受 replyToMode 治理, LlmReplyGenerator 系统提示声明标签语义.

## 一、问题与动机

- 回复生成链路缺投递指令面: 模型回复以纯文本直发, 无法表达 原生回复当前消息 / 参照某明确消息 的投递意图; inc-253 入站参照是唯一参照来源, 模型不能显式指定.
- backlog 长期项(inc-284/285 调研文档均声明): [[reply_to:<id>]] 手动回复标签消费面未实现, openclaw rich-output-protocol 回复指令标签缺位.
- openclaw 纪律(活体取证): 回复指令标签为投递元数据 —— 渲染/投递前剥离, 通道配置决定投递(reply-directives.ts parseReplyDirectives + directive-tags-batch.ts parseInlineDirectives); 系统提示向模型声明 以 [[reply_to_current]] 开始原生回复, 仅在有明确 id 时使用 [[reply_to:<id>]] (system-prompt-messaging.ts).
- 目标: 纯函数标签解析器 + InboundBridge 投递接线 + 系统提示指引, 标签消费纪律与 openclaw 全面对齐, 偏离如实声明.

## 二、活体取证(本轮 api.github.com contents API 实取, 归档 .tmp-build-logs/inc286-*)

1. src/utils/inline-reply-tags.ts(3128B, 归档 inc286-openclaw-src-utils-inline-reply-tags.ts): createInlineReplyTagReader; REPLY_HEAD = /\[\[\s*(reply_to_current|reply_to\s*:)/iy; current 形跳空白后 ]] 闭合; explicit 形找 ] 修剪尾随空白, 要求 ]] 且 id 内无换行; 空 id 形(头与 ] 间全为换行)消费但无参照.
2. src/auto-reply/reply/reply-directives.ts(2137B): parseReplyDirectives —— text.includes([[ 门槛 + parseInlineDirectives + stripInlineDirectiveTagsForDelivery; 结果携带 replyToId / replyToTag / replyToCurrent.
3. src/utils/directive-tags-batch.ts(16509B, 539 行): parseInlineDirectiveParts —— 标签仅在代码区域外解析(findCodeRegions); MAX_REPLY_DIRECTIVE_ID_LENGTH = 256; UNSAFE_REPLY_DIRECTIVE_CHARS_RE = /[\p{Cc}[\]]/gu; sanitizeReplyDirectiveId = trim -> 剥离不安全字符 -> trim -> 256 码元截断 -> 空为 undefined; sawCurrent / lastExplicitId(后者胜); replyToId = lastExplicitId ?? (sawCurrent 时 currentMessageId); marker 替换 + closeRemovedDirectiveGaps + trimDirectiveMessageBoundaries.
4. src/shared/text/code-ranges.ts(3219B) + packages/markdown-core/src/markdown-code-regions.ts(1672B): 代码区域由 micromark 全量 CommonMark 解析判定(codeText 内联 / codeFenced 围栏 / codeIndented 缩进), fast path 无反引号/波浪号/tab/4 空格直接返回空.
5. src/agents/system-prompt-messaging.ts(6818B): 提示指引 —— 指令为投递元数据, 渲染前剥离, 通道配置决定投递; 指令以纯文本形式起于行首, fence 与 Markdown 之外.
6. 检索面: reply_to_current 79 命中 / createInlineReplyTagReader 2 命中 / replyToTag 57 命中(search-inc286.cjs, 2.5s 间隔), 回复指令标签为 openclaw 一等协议.

## 三、行业交叉参照

- openclaw: 回复指令标签协议的唯一一等实现(本轮活体取证如上), 全部纪律采纳融合等价.
- Telegram reply_parameters / Slack thread_ts / 飞书 reply: 平台级回复参照, 但均需平台侧提供消息 id, 无模型自声明面; 显式参照恰补 模型知道 id 而平台参照未达 的场景.
- 其他框架与学术面: 指令剥离属输出协议净化纪律(元数据仅系统可见, 用户不可见, 与注入防御同构); 本轮未发现更多权威实现, 无额外融合源(如实声明).

## 四、设计与实现

- 新模块 electron/channel/ReplyDirectives.ts(412 行 CRLF): parseReplyDirectives 纯函数批量解析器.
  - 标签读取 readReplyTag 对齐 openclaw complete 路径: [[ + 可选空白 + reply_to_current 或 reply_to:; current 跳空白后要求 ]]; explicit 找 ] 修剪尾随空白, 要求 ]] 且 id 内无换行; 空 id(头与 ] 间全为换行)消费但无参照; 畸形/未闭合一律原样返回.
  - 代码区域 v1 轻量扫描器: 围栏块(``` / ~~~, 至多 3 前导空格, 未闭合围栏视为代码至文末) + 等长反引号内联代码段; 代码区域内标签不消费.
  - id 消毒 sanitizeReplyDirectiveId 全对齐: trim -> 剥离 /[\p{Cc}[\]]/gu -> trim -> 256 码元截断 -> 空为 undefined.
  - 多标签: sawCurrent 累积 + lastExplicitId 后者胜; 显式参照优先于 current(openclaw replyToId 合成等价).
  - 剥离与闭合: marker 替换 + closeRemovedDirectiveGaps(独立标签行退化为空行, 尾随换行上限两个; 行内间隙闭合为单空格) + trimMessageBoundaries(前导空行/尾随空白修剪, 仅有标签时).
- InboundBridge 接线(3 处): 生成与空检后解析, 出站文本取剥离后正文; 剥离后空正文(回复仅为标签)不发空消息并日志; 同通道且非 off 模式 —— 显式参照优先作 replyToMessageId(不携带原生引用), 否则缺省入站参照不变; off 模式与跨通道 —— 标签剥离但无参照(治理纪律 inc-284 等价).
- LlmReplyGenerator 系统提示新增一行: 指令标签为投递元数据, 投递前自动剥离用户不可见, 需原生回复当前消息时以 [[reply_to_current]] 开头, 仅当确知消息 id 时使用 [[reply_to:<id>]], replyToMode off 剥离显式参照.
- IPC channel:send / ImManagement 零改动: 标签面仅 agent 输出侧.

## 五、偏离与如实声明

- 代码区域判定: openclaw 用 micromark 全量 CommonMark(含缩进代码 codeIndented); v1 轻量扫描器仅覆盖围栏块 + 内联代码段, 缩进代码(4 空格)不判定(backlog). 影响面: 4 空格缩进代码内的标签会被消费(openclaw 保留) —— LLM 回复缩进代码场景极少, 如实记录.
- 消息头部不完整标签: openclaw collectDeliveryDirectiveEdits 有 allowLeadingMalformed 分支(头部不完整标签亦剥离); v1 不消费, 原样返回(更简更保守, 标签对用户可见但不误消费).
- 显式参照不携带原生引用文本: 引用 tied 于入站原文(inc-279), 平台不提供任意 id 的内容拉取, 显式参照仅携带 replyToMessageId(backlog: 平台侧 id 内容拉取与引用拼装).
- 生成器上下文 id 可见性: formatHistoryEntry 为 sender: body 形态, 消息 id 对生成器不可见, [[reply_to:<id>]] 的 id 仅在其出现于消息内容或用户提供时可用 —— 提示已声明 仅当确知消息 id 时使用(诚实).
- 单文本解析: v1 parseReplyDirectives 处理单条回复文本, openclaw 多 part 批量面(parts 数组 + createTextPartCodeRegionResolver)未引入(单回复即单 part, 语义同构).
- 空正文纪律: 回复仅为指令标签 -> 不发送(openclaw 投递侧空文本由通道侧兜底, 我们在桥接层即拦截, 多一层诚实).

## 六、测试

- ReplyDirectives.test.ts 新增 25 例(RD-1 current 8 / RD-2 显式 6 / RD-3 畸形 3 / RD-4 代码区域 5 / RD-5 消毒 3): 空白容忍, 独立标签行空行, LAST WINS, 空 id, 换行 id 畸形, 围栏/内联/未闭合围栏原样, 方括号剥离, 256 截断, 间隙单空格闭合, 边界修剪.
- inbound-bridge.test.ts IB-15 新增 7 例(56 -> 63): current 标签剥离缺省参照保持 / 显式 id 优先且无引用 / 入站 id 缺位时显式生效 / off 模式剥离治理 / 空正文不发送 / 围栏内字面且参照不受影响 / 跨通道剥离无参照.
- llm-reply-generator.test.ts LG-5 新增 1 例(9 -> 10): 系统提示声明指令标签语义(投递元数据/投递前剥离/replyToMode off 治理).
- 定向 3 文件 98 例全绿; 门禁: eslint 6 文件 0 错, vue-tsc 0 错, tsc node 0 错.

## 七、全量

- 全量: 7140 passed / 0 failed / 36 skipped(7176 例; 521 文件: 519 passed + 2 既有环境门控 skip, 548.54s; 较 inc-285 基线 7107/0/36 位移恰为 +33 例净增 —— ReplyDirectives 25 + IB-15 7 + LG-5 1, 零回归; 文件数 520 → 521 净增 1 新文件)。
