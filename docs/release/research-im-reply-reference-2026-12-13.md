# 调研: 其余平台 reply_to 接线(Telegram/Slack/Discord 引用回复) —— inc-255

日期: 2026-12-13 · 迭代: inc-255 · 主题: IM 出站面 · 跨平台引用回复
取证存档: .tmp-build-logs/inc255-*(openclaw main 活体实取)

## 一、现状与问题

inc-253 已建 ChannelMessage.replyToMessageId 通用字段 + InboundBridge 同通道回复携带, 但仅飞书/Lark 族消费(FeishuFamilySend reply 端点)。Telegram/Slack/Discord 的 send 完全忽略该字段 —— 引用回复仅飞书族可用, 其余平台回复与原消息脱节。竞品(openclaw 等)均为平台原生回复语义接线。

## 二、取证(openclaw main, 活体实取)

- extensions/telegram/src/reply-parameters.ts buildTelegramThreadReplyParams(5560B): legacy 路径(无 quote 文本) → reply_to_message_id + allow_sending_without_reply=true(Telegram 原生撤回回落 —— 与飞书族 230011/231003 撤回 → 直发回落纪律同构); quote 路径 → reply_parameters 原生引用(quote/quote_position/quote_entities); withTelegramNativeQuoteFallback: 原生 quote 被拒(quote not found) → 回落 legacy reply_to_message_id(引用被拒不丢回复目标)。
- extensions/telegram/src/outbound-params.ts(838B): normalizeTelegramReplyToMessageId = parseStrictInteger(严格整数解析; plugin-sdk 内部未取证, 本项目做等价纪律: 严格数字 + 正整数 + 安全整数)。
- extensions/slack/src/thread-ts.ts(1330B): SLACK_THREAD_TS_PATTERN = /^\d+\.\d+$/; normalizeSlackThreadTsCandidate: trim + 模式匹配否则丢弃; resolveSlackThreadTsValue: replyToId 优先。account-reply-mode.ts(602B): replyToModeByChatType[chatType] ?? replyToMode ?? 'off'(配置层, v1 不接线)。
- extensions/discord/src/reply-reference.ts(1382B) + send.shared.ts sendDiscordChunks(13547B): DiscordReplyReference {messageId, scope: 'all' | 'first'}; 回复参照仅挂首块(resolveDiscordReplyMessageId(params.reply, isFirst), isFirst = index === 0); outbound-payload.ts: 参照目标不可解析(目标即频道本身 / 线程 starter 消息) → 参照如实丢弃。
- first-chunk-only 纪律推广至三平台: Discord sendDiscordChunks 为直接证据, Telegram/Slack 为同构推断(openclaw reply-payload sdk 统一分块, 如实声明)。

## 三、方案与实现

1. 新增 electron/channel/ReplyReference.ts(纯函数无 IO): normalizeTelegramReplyToMessageId(严格正整数: 数字字符串/整数 number, 非法/零/负/安全溢出 → undefined); normalizeSlackThreadTs(trim + /^\d+\.\d+$/, number 形态不收 —— 接收端一律 String 化); normalizeDiscordReplyMessageId(严格纯数字字符串, number 形态如实拒 —— snowflake 超 2^53 精度有损)。
2. TelegramChannel.send: replyToMessageId 归一后仅首块携带 reply_to_message_id + allow_sending_without_reply=true(原生撤回回落); 非法值诚实丢弃 → 正常发送。
3. SlackChannel.send: thread_ts = 归一后 ts(Slack 消息 id 即 ts 本身, SlackSocketReceiver 已接线 String(event.ts)); 仅首块携带。
4. DiscordChannel.send: message_reference {message_id, fail_if_not_exists: false} 仅首块携带; fail_if_not_exists 显式 false 锁定优雅语义(默认值未取证 —— 参照目标已删则正常发送不带参照, 与 Telegram/飞书回落纪律等价)。
5. InboundBridge 零改动(inc-253 已接线 replyToMessageId); 零新增 IPC/事件面。

**偏离如实声明**:

- v1 无 quote 文本(openclaw reply_parameters quote / quote_position / quote_entities 与 withTelegramNativeQuoteFallback 回落纪律) —— 本项目回复为纯文本, 引用语义 = 平台原生回复参照, 留 backlog;
- v1 无 replyToMode 'off'|'first'|'thread' 配置面(openclaw account-reply-mode.ts 已取证) —— 字段本身 opt-in(InboundBridge 仅同通道回复携带), 留 backlog;
- Slack 父消息已删场景无回落(openclaw 无此分支证据; developer.slack.com 文档 404 错误码未取证, 猜码集违反取证纪律; 失败如实抛错, 留 backlog);
- Discord fail_if_not_exists 默认值未取证(显式 false 锁定语义, 两种默认下行为一致);
- first-chunk-only 对 Telegram/Slack 为同构推断(Discord 直接证据)。

## 四、测试

- 新增 tests/unit/reply-reference.test.ts 6 例: RR-1 Telegram 严格正整数保留/丢弃表; RR-2 Slack ts 模式(保留/trim/无点分/number/缺位); RR-3 Discord snowflake(保留/非数字/number 精度有损拒/缺位)。
- 新增 tests/unit/slack-channel.test.ts 5 例(SlackChannel 首个测试文件): SL-1 基本往返(Bearer + body + envelope ok:false 抛错); SL-2 thread_ts(合法携带/非法诚实丢弃/多块仅首块)。
- tests/unit/telegram-channel.test.ts +3 例(TG-5): 合法携带 reply_to_message_id + allow_sending_without_reply / 非法诚实丢弃 / 多块仅首块(本机 http server 真往返)。
- tests/unit/DiscordChannel.test.ts +3 例: message_reference + fail_if_not_exists=false / 非法诚实丢弃 / 多块仅首块。
- 定向 4 文件 41 passed + 5 既有占位 skip; 回归 telegram-poller + channel-reaction-wiring + channel-typing-wiring + inbound-bridge 4 文件 77 passed 绿。

## 五、验证

- 门禁: vue-tsc 0 错, tsc(node) 0 错, eslint 8 个改动文件 0 错 0 警(修复 1 处测试内 2^53 精度字面量 no-loss-of-precision)。
- 定向: 41 passed(4 文件); 回归 77 passed(4 文件)。
- 全量: 6631 passed / 0 failed / 36 skipped(505 文件: 503 passed + 2 既有环境门控 skip, 502.81s; 较 inc-254 基线 6614/0/36 位移恰为 +17 例净增 —— reply-reference 6 + slack-channel 5 + TG-5 3 + DiscordChannel 3, 零回归)。

## 六、Backlog(如实挂账)

- quote 文本接线(openclaw reply_parameters quote / quote_position / quote_entities + withTelegramNativeQuoteFallback 回落);
- replyToMode 'off'|'first'|'thread' 配置面(openclaw account-reply-mode.ts 证据已取);
- Slack 父消息已删回落(官方错误码待取证, developer.slack.com 404);
- 飞书线程模式(reply_in_thread + root_id + 话题检测, inc-253 挂账); 其余平台活性原语取证(inc-254 挂账); 每群覆盖 + bot 线程策略 + 门控 UI 开关面(inc-254 挂账)。
