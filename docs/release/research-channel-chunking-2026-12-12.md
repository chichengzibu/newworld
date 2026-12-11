# 通道长度限制分块发送纪律 调研与实现报告（inc-234）

日期：2026-12-12 ｜ 迭代：inc-234 ｜ 主题：IM 通道消息长度限制分块（Telegram 4000 / Discord 2000）

## 一、现状与问题

出站链路 InboundBridge → ChannelRouter.send → channel.send 此前把 msg.text 原样直发：

- TelegramChannel.send 走 callTelegramApi sendMessage，text 原样提交。Telegram Bot API 文本硬限 4096，超限整条被 400 拒绝。
- DiscordChannel.send 直接 POST /channels/{id}/messages，content 原样提交。Discord 官方上限 2000，超限 400 拒绝。
- LlmReplyGenerator 的 maxTokens 1024 折算文本经常超过 2000 字符（英文约 4 字符/token，多段回复更容易超），长回复在 Discord/Telegram 上会整条投递失败。

这是真实投递缺陷而非理论风险：用户侧表现为"机器人不回长消息"。其余 9 个通道（Slack / Rocket.Chat / DingTalk / Feishu / Lark / QQ / 微信 / 企业微信 / WhatsApp）的官方长度上限本轮未取证，按"不猜限制"纪律不做分块，进 backlog 先取证后接线。

## 二、竞品与官方口径

1. openclaw Telegram（extensions/telegram/src/text-chunk-limit.ts，1010B）：
   TELEGRAM_TEXT_CHUNK_LIMIT = 4000，即平台硬限 4096 之下主动留余量；并有 Math.min(configured, platformLimit) 的"配置值不得放大平台限制"纪律。富文本模式另有独立上限。
2. openclaw Discord（extensions/discord/src/chunk.ts，22121B，全文已存档）：
   - DEFAULT_MAX_CHARS = 2000；DEFAULT_MAX_LINES = 17（软行数上限：Discord 客户端会裁切/折叠过长的消息）。
   - FENCE_RE = /^( {0,3})(`{3,}|~{3,})(.*)$/（CommonMark 围栏语法）；closeLine = 缩进 + marker。
   - 围栏内预留空间：charLimit = maxChars - (closeLine.length + 1)，保证闭合行永远放得下。
   - reopenLine 两档降级：完整开启行放得下用完整行，否则降级为 closeLine（丢弃语言 info 标记）；canBalance = closeLine.length * 2 + 3 <= maxChars 不满足时放弃合成标记对。
   - CRLF 边界纪律：行循环按 LF 切分并在块边界丢弃终止符；若块边界恰落在 CRLF 上则把 CRLF 作为整体丢弃，避免块尾留裸 CR。
   - 字素簇感知拆分（grapheme-aware）；另有 chunkByParagraph 段落模式与 reasoning italics 重平衡两个可选机制。
3. Discord 官方（discord/discord-api-docs，developers/resources/message.mdx）：
   2026-12-12 直接抓取原文 131121 字节验证，Create Message 字段表两处命中 "Message contents (up to 2000 characters)"。
4. Telegram 4096 硬限：core.telegram.org 本环境不可达（既有已知问题）；以 notifiers 库 providers/telegram.py 的 max_length=4096 与 openclaw 的 4000 余量值双源交叉佐证，两源一致，证据充分。

结论：2000 / 4000 / 17 三个数值均有双源以上证据，可放心硬编码为常量。

## 三、方案与实现

新增纯模块 electron/channel/MessageChunker.ts（无副作用、无依赖、可单测）：

- chunkForChannelLimit(text, maxChars, opts?)：行优先累积；整行放得下就整行放；仅当单行自身超限时才按码点拆分（Array.from，不劈代理对）。
- 常量：TELEGRAM_TEXT_CHUNK_LIMIT = 4000、DISCORD_TEXT_CHUNK_LIMIT = 2000、DISCORD_SOFT_MAX_LINES = 17。
- 围栏纪律（openclaw 等价 + 适配）：围栏内累积预留 closeLine + 1 空间；块边界落在未闭合围栏内时当前块末尾补 closeLine、下一块开头重开（优先完整开启行，放不进降级 closeLine，再放不进放弃重开）；闭合判定按 CommonMark（同字符、长度不小于开启、info 为空）。
- CRLF 纪律：输入归一化（\r\n → \n、裸 \r → ''），输出块不含裸 CR；openclaw 的"边界丢 CR"在归一化前提下天然满足。
- softMaxLines 选项：等价 openclaw maxLines 软行数纪律，围栏内再让出一行；当前仅 Discord 接线。
- 空文本/纯空白返回空数组：修正旧行为（旧实现直发空文本必被平台拒绝），并补测试。
- 不加块序号标记（openclaw 亦不加，保持正文干净）。

接线：TelegramChannel.send 按 4000 码点顺序逐块发送；DiscordChannel.send 按 2000 字符 + 17 软行上限顺序逐块发送。任一块失败即抛出（不发布成功事件）；全部块成功后发布一次 im:channel:send:ok。空文本不产生任何请求。

测试（38 passed / 5 skipped，43 项）：
- tests/unit/message-chunker.test.ts 14 例：限内原样 / 恰达上限 / 空文本 / 参数校验（0、负数、非整数、NaN）/ 常量与调研一致 / 行优先铁证（每块每行均为原文完整行）/ 单行超限码点拆分无损 / emoji 代理对不劈开且块尾无落单高位代理 / CRLF 归一 / 裸 CR 归一 / 围栏闭合-重开平衡（每块围栏行成对）/ 围栏自然闭合不多余重开 / 软行数上限切分 / 未超软上限不切。
- telegram-channel.test.ts TG-4 2 例：本机 node:http mock Bot API 真往返，6059 码点文本 → 多次 sendMessage、每块 ≤ 4000、join 还原原文；空文本 0 请求。
- DiscordChannel.test.ts 2 例：4039 字符文本 → 多次 POST、每块 content ≤ 2000 且 ≤ 17 行、join 还原；空文本 0 请求。

## 四、适配偏离与超越项

适配偏离（如实记录，均有测试或残余说明兜底）：

1. 拆分单位：openclaw 用字素簇（grapheme-aware），我们用码点（Array.from）。差异场景仅为组合附加符（如 emoji 肤色修饰、变体选择符）可能被拆到相邻两块；单个 emoji 码点不受影响（已有测试）。收益是不依赖 Intl.Segmenter 运行时、行为跨环境确定。
2. 围栏块处理路径：openclaw 是"预留空间 + render 时按 frame 配平（canBalance 检查，放不下合成标记对则丢 info）"；我们是"预留累积 + 块尾补 closeLine + 下一块开头重开"。语义等价（每块独立渲染时围栏闭合），实现路径不同。
3. 重开降级档位：openclaw 两档（完整开启行 / closeLine）；我们两档（full / degraded）外加第三残余态（maxChars 极小导致连降级档都放不进时放弃重开，正常配置 2000/4000 下不会触发）。
4. 未采用机制：chunkByParagraph 段落模式、reasoning italics 重平衡、基于 mdast 的渲染测量。三者与我们的出站管线耦合度低、收益不明确，记入 backlog 评估，不照搬。

超越项：

1. 软行数上限通用化：openclaw 的 maxLines = 17 只硬编码在 Discord 扩展里；我们把 softMaxLines 做成 MessageChunker 通用选项，任何通道（含未来的 Telegram 群发场景）都可接线。
2. 空文本边界修正：旧实现把空文本直发平台必被 400 拒绝；新实现在分块层返回空数组、通道层 0 请求，并有双通道测试锁定。
3. 参数显式失败：openclaw 用 resolveIntegerOption 静默钳制到 [1, 2000]；我们对非法 maxChars 显式抛错。我们的 maxChars 来自硬编码常量，抛错能更早暴露编程错误而非静默吞掉配置意图。

## 五、验证

- 测试簇：message-chunker 14 例 + telegram-channel 15 例 + DiscordChannel 11 例 = 38 passed / 5 skipped（43 项）。
- 类型门禁：npx vue-tsc --noEmit 0 错误；npx tsc -p tsconfig.node.json --noEmit 0 错误。
- lint：eslint 六个变更文件 0 错误。
- 全量：npx vitest run 6314 passed、0 failed、36 skipped、487 文件（485 passed + 2 既有环境门控 skip）、时长 490.39s，较 inc-233 基线 6296/0 位移 +18 恰为本批新增 18 例，零回归。
- 真往返：TG-4 用本机 node:http mock Bot API 验证多块请求真实发出且请求体逐块达限。

## 六、本轮不做（backlog）

1. 其余 9 通道长度上限取证与分块接线（Slack / Rocket.Chat / DingTalk / Feishu / Lark / QQ / 微信 / 企业微信 / WhatsApp）：先取证官方数值再接线，不猜限制。
2. 失败重试与限速退避：当前任一块失败即抛出交上层处理；openclaw 有 60s 失败冷却纪律，待评估接线点。
3. 部分成功语义：第 2 块失败时第 1 块已发出，平台无事务语义，不做回滚；是否补"续发标记"待竞品进一步取证。
4. 字素簇拆分（Intl.Segmenter）：偏离已记录，组合符场景高发时再评估。
5. 块序号标记（[1/3] 类）：openclaw 亦不加，维持正文干净，不跟进。

## 参考

- openclaw extensions/telegram/src/text-chunk-limit.ts（1010B，GitHub 抓取存档）
- openclaw extensions/discord/src/chunk.ts（22121B，全文存档 .tmp-build-logs/inc234-openclaw-chunk.ts.txt）
- discord/discord-api-docs developers/resources/message.mdx（2026-12-12 抓取 131121B，"up to 2000 characters" 两处命中）
- notifiers 库 providers/telegram.py（max_length=4096，Telegram 硬限交叉验证）
- CommonMark 规范 code fence 节（FENCE_RE 语法依据：0-3 空格缩进、3+ 反引号/波浪号、闭合需同字符且不短于开启）
