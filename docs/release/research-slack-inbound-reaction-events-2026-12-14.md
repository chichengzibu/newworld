# inc-309 调研报告 —— Slack 入站反应事件面(reaction_added/reaction_removed 融合等价, 反应事件面三平台达成)

日期: 2026-12-14
迭代: inc-309
主题: Slack 入站反应事件融合 —— Socket Mode reaction_added/reaction_removed 订阅分发 + mapSlackReactionEvent 纯映射 + SlackChannel 订阅/留痕(共享 InboundReactionLedger) + channel:reaction-events IPC 通用生效 + 契约注释口径更新

## 一 问题与动机

- inc-308 后反应事件面为 Telegram/Discord 双平台, backlog 首位即 Slack reaction_added/reaction_removed 取证融合。Slack Socket Mode 通道已在跑(inc-246 起), 反应事件与消息事件同 envelope 到达 —— 增量成本最低的一档。融合后三平台反应事件面达成, IPC 与面板读取反应事件按钮继续零改动通用生效。

## 二 活体取证

本轮新增取证(api.github.com 活体实取, 归档 .tmp-build-logs):

- inc309-openclaw-slack-events.ts(15066B): reaction_added/reaction_removed 双 action 注册(ctx.app.event) —— item.type 必须 message 守卫; reactionMode off/own(item_user === botUserId 核对)/allowlist 三级门控; actorInfo/authorInfo 用户名解析( users.info 成本); emojiLabel = event.reaction(shortcode 名); contextKey 去重含 event_id。
- GitHub code search: reaction_added total 8(events.ts 核心 + 测试族); path:extensions/slack reaction total 47(事件面/动作面/配置面分布)。

## 三 行业交叉参照

- Slack 事件形态: reaction_added/removed 载荷 { user, reaction(shortcode 名), item: { type, channel, ts }, item_user, event_ts(秒级浮点字符串) } —— 与 Telegram(全量快照差分)/Discord(单键派发)三平台形态各异, 契约 added/removed 数组语义统一, 实现粒度差异如实。
- openclaw 消费语义为通知(reactionMode 三级门控 + 用户名解析); 我们为审计语义(留痕 + shortcode 原样回报), 门控挂账。
- bot 判别: Slack 事件不携带 is_bot 标记 —— 除 auth.test botUserId 本 bot 核对外, 无法零成本判别操作者是否 bot(不追加 users.info N+1 成本, 不编造, 如实声明偏离 Telegram/Discord 的 bot 跳过纪律覆盖面)。
- 平台前提: App 需订阅 reaction_added/reaction_removed 事件(平台事实, 与 Discord intents / Telegram 平台投递约束同族声明)。

## 四 设计与实现

1. SlackSocketReceiver: DiscordReceiverOptions 同构增 onReactionEvent 可选 sink; handlePayload 在事件类型过滤前分发 reaction_added/removed(ack 已无条件回投, 反应事件不重投; sink 错误非致命); mapSlackReactionEvent 纯函数映射导出(测试接缝): item.type message 守卫 / 本 bot 身份核对跳过 / shortcode 名原样键 / event_ts 秒 x1000 取整(表出选择声明) / 缺位不编造。
2. SlackChannel: 共享 InboundReactionLedger 接入(onInboundReaction/__pushReactionEvent/recentReactionEvents, 三平台同一语义)。
3. bootstrap 接线: SlackSocketReceiver opts 增 onReactionEvent → SlackChannel.__pushReactionEvent(与 Telegram/Discord 注入纪律同构)。
4. IPC/UI 零改动: channel:reaction-events 通用 recentReactionEvents 探测, Slack 通道自动生效。
5. 注释口径更新: 契约 onInboundReaction(现 Telegram/Discord/Slack + Slack 事件订阅前提) + IPC handler + preload 注释。

## 五 偏离与如实声明

- 门控不融合: openclaw reactionMode off/own/allowlist 为通知语义门控; 审计语义下仅本 bot 身份核对, 门控挂账。
- bot 操作者判别覆盖面弱于 Telegram/Discord: 事件无 is_bot 标记, 仅本 bot 核对(零成本纪律优先, users.info N+1 不做)。
- event_ts 取整毫秒为表出选择(事件无毫秒位), 如实声明。
- item_user(被反应消息作者)不消费(v1 留痕只取操作者与键, 挂账)。
- emoji shortcode 不做字形映射(平台回报即事实; 出站 inc-246 的 glyph→shortcode 映射方向相反, 不混用)。
- 飞书表情回复事件仍未融合(取证挂账, 最后一平台)。

## 六 测试

- slack-channel.test.ts 新 describe +6(mapSlackReactionEvent: added 键 + operatorId + event_ts 毫秒 / removed 方向 / item 守卫与非对象 / 本 bot 跳过与缺位形态 / event_ts 缺位非法不造键 / SlackChannel 订阅 dispose + 留痕 limit)。
- 定向 1 文件 43 例全绿; 三道门禁: eslint 改动 7 文件 0 错 0 警, vue-tsc 0 错, tsc(node) 0 错。
- 全量 Vitest tests/unit: 7174 passed, 0 failed, 16 skipped, 481 文件, 时长 464.00s。

## 七 Backlog 增量

- 飞书表情回复事件订阅取证融合(反应事件面最后一平台); 反应事件策略门控(reactionMode 通知语义)如需要再评估; item_user 被反应消息作者消费面; bot 操作者判别(users.info 成本再评估); 反应事件留痕持久化; Discord pins >50 before 游标翻页; Slack pinned_message_info 快照消费面; 置顶/反应事件常驻面板形态; 企微 QQ 反应原语取证; 永久模式表通道口径扩展; 断点续投能力声明扩展。
