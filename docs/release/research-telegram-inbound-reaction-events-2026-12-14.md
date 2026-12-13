# inc-307 调研报告 —— Telegram 入站反应事件面(message_reaction 融合等价, 反应能力矩阵读侧缺口闭合)

日期: 2026-12-14
迭代: inc-307
主题: 入站反应事件融合 —— ChannelInboundReactionEvent 契约 + Channel.onInboundReaction/recentReactionEvents 可选能力 + TelegramPoller message_reaction 订阅分发 + TelegramChannel 有界留痕台账 + channel:reaction-events IPC(supported=false 诚实缺位) + 面板读取反应事件

## 一 问题与动机

- inc-299 曾以「Telegram Bot API 无反应枚举原语」为由将 listMessageReactions 对 Telegram 诚实缺位 —— 该结论对读侧盘点面成立, 但 backlog 挂账的「反应计数面可行性再取证」指向另一条通道: Bot API 7.4+ 新增 message_reaction 入站更新, bot 可实时收到用户对自己所发消息的反应增减事件。本轮活体取证证实该通道存在且 openclaw 已消费, 此前「不可行」结论需修正为「盘点不可行(无枚举) + 事件流可行(入站推送)」。
- 融合价值: 反应能力矩阵从纯出站(加/移除反应)升级为出站 + 入站事件闭环 —— 用户给 bot 消息比心, 平台侧实时可见并留痕, 这是竞品(除 openclaw 外)少见的能力纵深。

## 二 活体取证

本轮新增取证(api.github.com 活体实取, 归档 .tmp-build-logs):

- inc307-openclaw-telegram-allowed-updates.ts(909B): resolveTelegramAllowedUpdates —— 在 grammY DEFAULT_UPDATE_TYPES 基础上追加 message_reaction / channel_post / widget_query, 实证 openclaw 主动订阅入站反应事件。
- inc307-openclaw-telegram-event-bindings.ts(19039B): registerReaction —— bot.on(message_reaction) 完整消费链: 跳过 user.is_bot; reactionNotifications 模式门控(off/own, own = wasSentByBot 已发消息缓存核对); old/new 快照 Set 差分取 added; reactionKey = emoji 原字面 或 custom_emoji:<id>; 论坛/私聊 thread spec 恢复守卫。
- inc307-openclaw-telegram-events-doc.md(3907B): 官方事件文档面 —— message_reaction 语义与 bot 可见性约束的文档实证。
- inc307-openclaw-telegram-reaction-level.ts(703B): reactionLevel 配置面(resolveReactionLevel minimal 缺省) —— openclaw 反应通知分级形态, 我们 v1 不做分级(偏离声明)。
- GitHub code search: message_reaction total 14(核心命中 allowed-updates / event-bindings / events 文档); setMessageReaction total 17(出站面已在 inc-296 融合, 交叉印证同一扩展包)。

## 三 行业交叉参照

- Telegram Bot API 7.4+ message_reaction 更新: 携带 chat/message_id/user/old_reaction/new_reaction/date, 为「该用户对该消息」的反应全量快照对 —— 差分即得本次增删。平台约束: bot 仅收到自己发送消息的反应更新(openclaw own 模式与 wasSentByBot 缓存核对即此约束的产品化)。
- openclaw 消费面为通知语义(reactionNotifications, 分级 minimal/ack); 我们的融合取审计语义(留痕 + 差分透明回报 added/removed 双向), 不消费通知分级 —— 语义取舍如实声明。
- Discord/Slack/飞书族入站反应事件未取证(各平台事件面形态不同: Discord Gateway MESSAGE_REACTION_ADD/REMOVE, Slack reaction_* event, 飞书事件订阅), 本轮诚实缺位挂账, 不编造。

## 四 设计与实现

1. 契约(electron/contracts/types.ts): ChannelInboundReactionEvent { chatRef, messageRef, operatorId?, added, removed, atMs? } —— added/removed 键口径与 allowedReactions 一致(emoji 原字面 / custom:<id>, inc-296 同构); 平台不回报者缺位不编造。Channel 新增可选能力 onInboundReaction(handler) 订阅 + recentReactionEvents(limit?) 留痕读取。
2. TelegramPoller: allowed_updates 扩容 message → message + message_reaction; TelegramUpdate 增 message_reaction 形态字段; telegramReactionKeys 键归一(未知形态诚实过滤); toReactionEvent 差分映射(bot 反应跳过 / 无增删跳过 / date 秒 ×1000 且非法缺位); pollOnce 分发在消息映射之前, sink 错误非致命(不阻断消息分发与 offset 推进)。
3. TelegramChannel: onInboundReaction 订阅链(dispose 退订) + __pushReactionEvent 注入点 + 有界留痕台账(FIFO 上限 TELEGRAM_REACTION_LEDGER_LIMIT = 200, 进程内存重启即失如实声明) + recentReactionEvents(limit) 读取(limit 非法回落全量)。单订阅者抛错非致命。
4. bootstrap 接线: startPoller opts 增 onInboundReaction → channel.__pushReactionEvent(与 onChatSnapshot 同注入纪律)。
5. IPC: channelRegistry reactionEvents 通道(channel:reaction-events, 计数 17 → 18 守卫更新) + ReactionEventsRequest/ReactionEventView/ReactionEventsView + schema + handler(channelId trim / 通道与原语缺位 supported=false 诚实缺位 / 拷贝透传缺位不造键 / limit 正整数透传 / 错误透传)。preload CHANNEL_REACTION_EVENTS + agentRuntime.reactionEvents + d.ts。
6. UI(ImManagement.vue): 消息动作面板新增读取反应事件按钮 + 结果行(+emoji / -emoji 标记, title 悬停明细操作者/时间/增删全集); 会话对齐过滤(与反应/审计同源纪律, 会话参照缺位不过滤诚实呈现); clearReactionAudit 同步清反应事件态。
7. 守卫三处更新: channelRegistry expectedCount 17 → 18; ipc-split-guard channel.ts 22 → 23 + 归档注释; ipc-event-channel-guard 金丝雀 300 → 301。

## 五 偏离与如实声明

- 语义取舍: openclaw 为通知语义(reactionNotifications 分级 minimal/ack + 论坛 thread 恢复守卫), 我们为审计语义(留痕 + added/removed 双向差分透明回报), 不做通知分级与 thread 上下文恢复(v1 如实缺位, 挂账)。
- own 模式核对未融合: openclaw wasSentByBot 已发消息缓存核对 —— Telegram 平台本身仅投递 bot 自己消息的反应更新, 平台约束已天然覆盖该语义, 无需重复核对(如实声明推理依据)。
- 留痕台账为进程内存(重启即失, 上限 200 FIFO) —— 持久化挂账 backlog(反应审计留痕持久化同族)。
- Discord/Slack/飞书族入站反应事件未实现: 各平台事件面取证未做, supported=false 诚实缺位(不编造)。
- 反应更新仅对 bot 自己发送的消息投递(平台事实) —— 消费面板对非 bot 消息会话将诚实呈现空集。

## 六 测试

- telegram-poller +5(old/new 差分 + operatorId + atMs / 移除方向差分 + atMs 缺位不造键 / bot 反应与无增删跳过 + offset 仍推进 / 未知形态诚实过滤 / sink 抛错非致命); telegram-channel +3(订阅派发 dispose 退订 / 台账上限 FIFO + limit 取最近 + 非法 limit 回落全量 / 单订阅者抛错非致命); ipc-message-action +4(events 拷贝透传缺位不造键 + limit 透传 / 原语与通道缺位 supported=false / channelId 缺位拒绝 / 错误透传)。合计新增 12 例 + 既有 allowed_updates 断言更新。
- 定向 6 文件全绿; 三道门禁: eslint 改动 16 文件 0 错 0 警, vue-tsc 0 错, tsc(node) 0 错。
- 全量 Vitest tests/unit: 7161 passed, 0 failed, 16 skipped, 481 文件, 时长 462.09s。

## 七 Backlog 增量

- Discord Gateway MESSAGE_REACTION_ADD/REMOVE 入站事件融合取证; Slack reaction_added/reaction_removed 事件融合取证; 飞书表情回复事件订阅取证; 反应事件留痕持久化(与反应审计留痕持久化同族); 反应通知分级形态(reactionLevel)如需要再评估; Discord pins >50 before 游标翻页; Slack pinned_message_info 快照消费面; 置顶/反应事件常驻面板形态; 企微 QQ 反应原语取证; 永久模式表通道口径扩展; 断点续投能力声明扩展。
