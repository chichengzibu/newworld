# 调研: 回复线程治理 replyToMode(off 剥离回复元数据 + 每 chat-type 覆盖) —— inc-258

日期: 2026-12-13 · 迭代: inc-258 · 主题: IM 回复治理面 · replyToMode 配置面
取证存档: .tmp-build-logs/inc255-*, inc258-search-raw.json, inc258-research-raw*.json(openclaw main 活体实取)

## 一、现状与问题

inc-253→257 已建跨平台回复参照与线程纪律(replyToMessageId/threadId/rootMessageId 同通道携带 + 飞书 om_/reply_in_thread/root_id + Telegram/Slack/Discord first-chunk 接线), 但治理面缺位: 没有「是否携带回复参照」的配置开关 —— 用户想要「群聊回复不引用/不跟线程」无出口。openclaw 有完整 replyToMode 治理族(off/first/all/batched + 每 chat-type 覆盖 + 官方文档), 属成熟配置面。

## 二、取证(openclaw main, 活体实取)

- src/auto-reply/reply/reply-threading.ts(7131B): resolveConfiguredReplyToMode 优先序 accountConfig.replyToModeByChatType[chatType] ?? accountConfig.replyToMode ?? channelConfig.replyToModeByChatType[chatType] ?? channelConfig.replyToMode ?? all(缺省 all; 每 chat-type 覆盖优先于通道缺省; account 层穷尽先于 channel 层 —— 源码注释 so a routed account cannot silently inherit)。
- createReplyToModeFilterForChannel(同文件): mode off → 剥离 replyToId(顶层发送; 显式 tag 不可覆盖 off 于瞬态状态通知); all → 原样放行; 单次模式 → 同投递周期首个回复保留参照, 后续抑制(replyTargetSuppressed); 状态通知保留目标不消耗槽位; preview 不消耗槽位。
- src/auto-reply/reply/reply-reference.ts(1565B): isSingleUseReplyToMode = first | batched —— 模式全集 off/first/all/batched; createReplyReferencePlanner: off → undefined; 单次 && hasReplied → undefined; existingId ?? startId。
- extensions/slack/src/account-reply-mode.ts(602B, inc255 存档): resolveSlackReplyToMode = replyToModeByChatType[normalizeChatType(chatType)] ?? replyToMode ?? off —— Slack 域缺省 off(线程 opt-in), 与全局缺省 all 不同。
- extensions/slack/src/thread-ts.ts(inc255 存档): resolveSlackReplyThreadTs —— replyToMode off → replyToId = undefined(参照丢弃); Slack 需根 ts(current/inherited 时 threadId ?? replyToId)。
- docs/channels/slack.md(13163B 活体实取): 官方文档 threading/history 配置族 —— replyToMode, replyToModeByChatType, thread.*, historyLimit; requireMention/implicitMentions 同族列举。
- GitHub 代码搜索(inc258-search-raw.json): resolveSlackReplyThreadTs 消费方 6 文件(channel.ts/monitor replies.ts/dispatch.ts/dispatch-streaming.ts 等); replyToModeByChatType 涉 CHANGELOG/config-schema/docs —— 成熟配置面非一次性实现。

## 三、方案与实现

1. 新增 electron/channel/ReplyToMode.ts(纯函数无 IO): ReplyToMode 类型(v1 off | all); normalizeReplyToMode —— 仅收显式 off/all, 未知值(含 openclaw first/batched) → undefined; resolveReplyToMode(config, conversationType) —— 优先序 replyToModeByChatType[conversationType] ?? replyToMode ?? all(openclaw resolveConfiguredReplyToMode 等价; 本项目单账号通道 account 层省略, 同构简化)。
2. IMConfig: replyToMode?: off | all + replyToModeByChatType?: { direct?, group? }(inc-258 文档)。
3. InboundBridge 同通道回复路径: resolveReplyToMode(channelConfig, conversationType) === off → 剥离 replyToMessageId/threadId/rootMessageId(顶层发送); ack/typing 不受影响(反应级独立参照); 配置缺位 → all 保持既有行为。
4. 零新增 IPC/事件面(配置经既有 IMConfigStore 面读取)。

**偏离如实声明**:

- v1 仅实现 off | all: 本项目 InboundBridge 每事件单回复(一次 handle = 一条出站), turn 级单次语义下 first/batched 无可观测差异 —— 如实挂账 backlog, 不假接线; 未知值诚实回落 all;
- Slack 域缺省差异: openclaw Slack replyToMode 缺省 off(线程 opt-in), 全局缺省 all —— 本项目统一取全局语义(缺省 all, 既有行为不变), Slack 域差异化留 backlog;
- openclaw account 层(accounts.*)优先序穷尽先于 channel 层 —— 本项目单账号通道, 省略;
- 显式 reply tags/replyToCurrent/状态通知槽位消耗为 openclaw 多 payload 投递周期语义, 本项目单回复模型无对应物, 留 backlog。

## 四、测试

- 新增 tests/unit/reply-to-mode.test.ts 9 例: 归一封闭枚举(off/all 保留; first/batched/OFF/空/undefined/number → undefined); resolve 优先序(配置缺位 → all; 通道级 off; 每 chat-type 覆盖通道; 未命中回落通道级; 非法 per-type 回落通道级; 非法通道级回落 all; byChatType 非对象诚实忽略)。
- tests/unit/inbound-bridge.test.ts +3 例(IB-9): replyToMode=off → 三字段全剥离; group=off + 群会话 → 剥离; group=off + 非群会话 → 照常携带(覆盖不越界)。
- 定向 5 文件 145 passed; 回归 channel-reaction-wiring + channel-typing-wiring + telegram-poller 3 文件 58 passed。

## 五、验证

- 门禁: vue-tsc 0 错, tsc(node) 0 错, eslint 5 个改动文件 0 错 0 警。
- 定向: 145 passed(5 文件); 回归 58 passed(3 文件)。
- 全量: 6665 passed / 0 failed / 36 skipped(6701 例; 506 文件: 504 passed + 2 既有环境门控 skip, 505.26s; 较 inc-257 基线 6653/0/36 位移恰为 +12 例净增 —— reply-to-mode 9 + inbound-bridge IB-9 3, 零回归)。

## 六、Backlog(如实挂账)

- 'first'/'batched' 单次模式(需多 payload 投递周期模型; openclaw reply-reference.ts/createReplyToModeFilterForChannel 证据已取);
- Slack 域缺省 off 差异化 + chatType 映射(account-reply-mode.ts 证据已取);
- replyToMode UI 开关面(renderer 表单; 与 requireMention UI 同面 —— inc-254 挂账);
- 每群覆盖 accounts.*/groups.<chatId>(openclaw 证据已取);
- replyToCurrent/replyToTag 显式标签 + 状态通知槽位消耗(多 payload 模型);
- chat_mode 话题检测 + thread_id hydration(inc-257 挂账); 跨目标继承禁止 + 话题自动锚点(inc-257 挂账);
- quote 文本(inc-255 挂账); Slack 父消息删除回落(inc-255 挂账);
- 其余平台活性原语取证(Rocket.Chat/企微/钉钉/公众号/WhatsApp/QQ)(inc-254 挂账); 钉钉 getsendresult(inc-241 挂账); config-driven 失败治理(inc-242 挂账)。
