# inc-308 调研报告 —— Discord 入站反应事件面(MESSAGE_REACTION_ADD/REMOVE 融合等价, 反应事件面双平台达成)

日期: 2026-12-14
迭代: inc-308
主题: Discord 入站反应事件融合 —— Gateway MESSAGE_REACTION_ADD/REMOVE 订阅(intents 扩容) + mapDiscordReactionEvent 纯映射 + DiscordChannel 订阅/留痕(共享 InboundReactionLedger 提取) + channel:reaction-events IPC 通用生效 + 契约注释口径更新

## 一 问题与动机

- inc-307 落地 Telegram message_reaction 入站事件后, backlog 首位即 Discord Gateway MESSAGE_REACTION_ADD/REMOVE 取证融合。Discord 反应事件是 Gateway 原生派发(无需轮询), 且 openclaw 已有完整消费链 —— 融合后反应事件面从 Telegram 单平台扩展到双平台, channel:reaction-events IPC 与面板读取反应事件按钮对新平台自动生效(通用 recentReactionEvents 探测)。

## 二 活体取证

本轮新增取证(api.github.com 活体实取, 归档 .tmp-build-logs):

- inc308-openclaw-discord-listeners-reactions.ts(11597B): DiscordReactionListener/RemoveListener(GatewayDispatchEvents.MessageReactionAdd/Remove) + runDiscordReactionHandler 完整消费链 —— 跳过 data.user.bot 与本 bot 身份核对(user.id === botUserId); reactionNotifications 模式门控(off/own/allowlist); guild/channel 策略解析; own 模式 fetch 消息核对作者; formatDiscordReactionEmoji 原生 emoji 标签; burst 超连击标记。
- inc308-openclaw-discord-process-reactions.ts(6901B): message-handler 反应处理路径交叉印证。
- inc308-openclaw-discord-internal-listeners.ts(2576B): listener 注册形态(GatewayDispatchEvents 类型驱动)。
- GitHub code search: MESSAGE_REACTION_ADD 字面 total 0(openclaw 以 GatewayDispatchEvents.MessageReactionAdd 枚举形态消费, 与 inc-304/305 SDK 方法名形态取证现象同族); MESSAGE_REACTION_REMOVE total 1(qa-lab e2e recorder); path:extensions/discord reaction total 45 命中上述文件。

## 三 行业交叉参照

- Discord Gateway v10: MESSAGE_REACTION_ADD/REMOVE 为 dispatch 事件, 载荷 user_id/channel_id/message_id/emoji({name,id?})/guild_id?/member?/burst?; 派发前提 GUILD_MESSAGE_REACTIONS(1<<10)/DIRECT_MESSAGE_REACTIONS(1<<13) intent —— 我们 intents 原缺这两位, 本轮扩容(未开启 intent 则平台不派发, Developer Portal 侧同样需 bot 权限, 平台事实在案)。
- openclaw 消费语义为通知(reactionNotifications 分级 + guild/channel 策略门控 + own 模式 fetch 消息核对); 我们为审计语义(留痕 + 平台派发粒度如实回报), bot 反应跳过纪律融合(user.bot / botUserId 核对), 策略门控不融合(v1 如实声明)。
- emoji 键口径: openclaw formatDiscordReactionEmoji 原生标签; 我们取 name 或 name:id(与 inc-299 Discord 反应读取面原生口径同构, 跨面一致)。
- 平台差异如实: Telegram message_reaction 为 old/new 全量快照对(差分得增删), Discord 为按事件粒度单键派发(ADD/REMOVE 各自单键) —— 契约 added/removed 数组两平台语义统一, 实现粒度不同如实声明。

## 四 设计与实现

1. 共享台账提取(inc-308): electron/channel/InboundReactionLedger.ts —— 订阅链 dispose 退订 + FIFO 有界留痕(INBOUND_REACTION_LEDGER_LIMIT = 200) + 单订阅者抛错非致命 + recent(limit) 非法回落全量; TelegramChannel 重构委托(TELEGRAM_REACTION_LEDGER_LIMIT 变别名, 公共 API 与语义零变化, inc-307 测试原样通过验证等价); DiscordChannel 同能力接入(onInboundReaction/__pushReactionEvent/recentReactionEvents)。
2. DiscordGatewayReceiver: INTENTS 扩容 (1<<10)|(1<<13)(reaction intents); DiscordReceiverOptions 增 onReactionEvent 可选 sink; handleDispatch 前置 MESSAGE_REACTION_ADD/REMOVE 分支(sink 错误非致命, 不阻断 Gateway 分发); mapDiscordReactionEvent 纯函数映射导出(测试接缝): bot 反应跳过 / user.id 缺位回落 user_id / emoji 键 name 或 name:id / channel_id+message_id 缺位 null / atMs 缺位不编造(事件不携带时间戳)。
3. bootstrap 接线: DiscordGatewayReceiver opts 增 onReactionEvent → DiscordChannel.__pushReactionEvent(与 Telegram 注入纪律同构)。
4. IPC/UI 零改动: channel:reaction-events handler 通用 recentReactionEvents 探测, Discord 通道自动生效; 面板读取反应事件按钮对 Discord 立即可用(会话对齐过滤同 chatRef=channel_id 口径)。契约/IPC/守卫零变动。
5. 注释口径更新: 契约 onInboundReaction(现 Telegram/Discord) + IPC handler + preload 注释(现仅 Telegram/Discord 有)。

## 五 偏离与如实声明

- 策略门控不融合: openclaw reactionNotifications 分级 + guild/channel  allowlist + DM 准入在通知语义下必要; 审计语义下我们只做 bot 反应跳过(平台自反应不构成用户反馈事实), 门控挂账(如需通知语义再评估)。
- burst(超连击)与 member 角色信息不消费(v1 审计留痕只取单键与操作者, 如实缺位)。
- 事件不携带时间戳 —— atMs 缺位不编造(与 Telegram date 路径不同, 平台事实差异)。
- reaction intents 需在 Developer Portal 为 bot 开启(bot 权限事实); 未开启时平台不派发, 我们诚实呈现空集不编造。
- Slack reaction_added/reaction_removed 与飞书表情回复事件仍未融合(取证挂账)。

## 六 测试

- DiscordChannel.test.ts 新 describe +7(mapDiscordReactionEvent: ADD unicode 键 + operatorId + atMs 不造键 / 自定义 emoji name:id / REMOVE removed 方向 / bot 跳过双路 / user_id 回落与双双缺位 / 参照与 emoji 缺位与非对象载荷 / DiscordChannel 订阅面 dispose + 留痕 limit); 既有 5 个占位 skip 不变, 无新增 skip。
- TelegramChannel 委托重构零回归: inc-307 的 3 例订阅/台账测试原样通过(公共 API 与语义等价的直接证据)。
- 定向 3 文件 85 passed / 5 skipped(既有占位)全绿; 三道门禁: eslint 改动 9 文件 0 错 0 警, vue-tsc 0 错, tsc(node) 0 错。
- 全量 Vitest tests/unit: 7168 passed, 0 failed, 16 skipped, 481 文件, 时长 461.80s。

## 七 Backlog 增量

- Slack reaction_added/reaction_removed 事件融合取证; 飞书表情回复事件订阅取证; 反应事件策略门控(reactionNotifications 通知语义)如需要再评估; burst/member 角色信息消费面; 反应事件留痕持久化; Discord pins >50 before 游标翻页; Slack pinned_message_info 快照消费面; 置顶/反应事件常驻面板形态; 企微 QQ 反应原语取证; 永久模式表通道口径扩展; 断点续投能力声明扩展。
