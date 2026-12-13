# 调研: Slack 线程参与缓存与提及门控接线 —— bot_thread_participant 证据收集(inc-260)

日期: 2026-12-13 · 迭代: inc-260 · 主题: IM 提及治理面 · Slack 线程参与
取证存档: .tmp-build-logs/inc260-*(openclaw main 活体实取)

## 一、现状与问题

inc-247/248 已建隐式提及策略层与配置面(ImplicitMentionKind 含 bot_thread_participant、ImplicitMentionsConfig.threadParticipation、allowedImplicitMentionKindsFromConfig 过滤、resolveImplicitMentionDecision 消费), inc-248 UI 已暴露 replyToBot 开关 —— 但 bot_thread_participant 的证据收集缺位: SlackSocketReceiver 不查线程参与缓存(inc-247 挂账「bot_thread_participant 需持久化线程参与缓存 —— 留 backlog」), 无参与记录机制。requireMention 门控开启后, bot 在线程中首次回复后, 同线程后续消息仍需 @提及, 无法 stay engaged。openclaw 用线程参与缓存解决此问题(成熟机制)。

## 二、取证(openclaw main, 活体实取)

- extensions/slack/src/sent-thread-cache.ts(5196B): recordSlackThreadParticipation / hasSlackThreadParticipation / hasSlackThreadParticipationWithPersistence —— 「Cache of Slack threads the bot has participated in. Used to auto-respond in threads without requiring @mention after the first reply.」MAX_ENTRIES=5000、PERSISTENT_MAX_ENTRIES=1000、ttlMs=0(有效至有界最旧条目淘汰)、persistent keyed store(openKeyedStoreV2, 重启保留); 失败通知去重族(hasSlackThreadFailureNotice/recordSlackThreadFailureNotice/clearSlackThreadFailureNotice)同文件。
- extensions/slack/src/monitor/message-handler/prepare-thread-mentions.ts(3499B): resolveSlackThreadMentionPolicy —— bot_thread_participant 证据收集守卫: 非 DM + 有 thread_ts + 未显式提及 + !(isBotOwnedThread && requireMentionInBotThreads) + implicitMentions.threadParticipation 启用 + !(repliesToBot && replyToBot) + hasSlackThreadParticipationWithPersistence(channel, thread_ts) → push 'bot_thread_participant'; 线程根作者判定(getThreadStarter + isSlackThreadAuthorCurrentBot)。
- extensions/slack/src/thread-ts.ts(inc255 存档): resolveSlackReplyThreadTs —— thread_ts = replyToId ?? threadId(显式) / threadId ?? replyToId(current/inherited); SLACK_THREAD_TS_PATTERN = /^\d+\.\d+$/。
- extensions/slack/src/monitor/thread-resolution.ts(3618B): 入站缺 thread_ts 的线程回复经 conversations.history 解析根 ts(stale-while-revalidate 缓存) —— hydration 留 backlog。
- 代码搜索(hasSlackThreadParticipation 消费方 11 文件): sent-thread-cache.ts/api.ts/failure-notice.ts/prepare-thread-mentions.ts/dispatch 测试/send 测试 —— 成熟机制非一次性实现。
- 本项目消费面事实: MentionDetection.ts ImplicitMentionKind 已含 'bot_thread_participant'(inc-247), ImplicitMentionsConfig.threadParticipation 已建(inc-248), allowedImplicitMentionKindsFromConfig 已过滤(!== false 缺位允许), resolveImplicitMentionDecision 已消费 —— 仅证据收集缺位; SlackSocketReceiver 已捕获 thread_ts(inc-247 仅用于 reply_to_bot)但未传播 threadId、未查参与。

## 三、方案与实现

1. 新增 electron/channel/SlackThreadParticipation.ts(内存有界缓存, 纯函数无 IO): recordSlackThreadParticipation(channelId, threadTs) / hasSlackThreadParticipation / clearSlackThreadParticipationCache / slackThreadParticipationSize; Map 插入序即 LRU 序(delete+set 移尾), 超界(2000)淘汰最旧未触达条目; 空参诚实忽略/false。
2. SlackSocketReceiver: 入站 thread_ts 归一捕获(normalizeSlackThreadTs) → threadId 传播(出站线程纪律 + 参与记录锚点); bot_thread_participant 证据收集 —— 非 DM + 有 thread_ts + 未显式提及 + 参与缓存命中 → implicitMentionKinds 追加 'bot_thread_participant'(与 reply_to_bot 并存, 策略层 Set 去重)。
3. SlackChannel.send: 线程锚点优先 —— thread_ts = normalizeSlackThreadTs(msg.threadId) ?? normalizeSlackThreadTs(msg.replyToMessageId)(线程根优先于父消息 ts, openclaw resolveSlackReplyThreadTs 等价); 成功投递且线程内 → recordSlackThreadParticipation(msg.to, threadTs)(失败/顶层不记)。
4. ImManagement.vue: 线程参与开关(仅 im-slack 展示, bot_thread_participant 仅 Slack 产出证据) —— 与 replyToBot 同纪律(!== false 缺位允许, 拨动才写显式布尔)。
5. 零新增 IPC/事件面(配置经既有 implicitMentions 面)。

**偏离如实声明**:

- openclaw 持久化 keyed store(重启保留) → 本项目 v1 内存有界 Map(重启即清零; 参与记录频率高, 快照写放大, 持久化留 backlog);
- openclaw 证据收集需 implicitMentions.threadParticipation 显式启用(opt-in) → 本项目沿 inc-247/248 既定缺位允许纪律(opt-out, !== false), 策略层统一过滤, 接收端事实收集不读配置(与 reply_to_bot 同构);
- isBotOwnedThread/requireMentionInBotThreads(bot 线程策略) + 线程根作者判定(getThreadStarter) + 反双计守卫(repliesToBot && replyToBot)留 backlog;
- 入站缺 thread_ts 的 conversations.history hydration(thread-resolution.ts)留 backlog;
- 失败通知去重(failure-notice.ts)不移植 —— 本项目失败治理面独立(SendFailureLedger/冷却面板);
- account/teamId 作用域省略(单账号通道)。

## 四、测试

- 新增 tests/unit/SlackThreadParticipation.test.ts 6 例: record+has 往返; 未参与 false; 空参诚实忽略; clear+size; 有界淘汰(超上限最旧逐出、上限恒定); 重复 record 同键不增长+移尾保活。
- tests/unit/slack-channel.test.ts +5 例(SL-3): threadId 优先于 replyToMessageId; threadId 非法回落 replyToMessageId; 成功投递记录参与; 投递失败不记录; 顶层发送不记录。
- tests/unit/im-inbound-receivers.test.ts +1 例: 线程参与缓存 → bot_thread_participant 证据 + threadId 传播(已参与线程命中/未参与不命中/DM 守卫排除)。
- tests/unit/views/ImManagement.test.ts +3 例: slack 线程参与节展示+拨关保存携带; telegram 不展示; slack 未拨动不携带。
- 回归: reply-to-mode + inbound-bridge + MentionDetection + channel-reaction-wiring + channel-typing-wiring 5 文件 105 passed。

## 五、验证

- 门禁: vue-tsc 0 错, tsc(node) 0 错, eslint 8 个改动文件 0 错 0 警。
- 定向: SlackThreadParticipation 6 + slack-channel 10 + im-inbound-receivers 18 + ImManagement 81 passed。
- 全量: 6686 passed / 0 failed / 36 skipped(6722 例; 507 文件: 505 passed + 2 既有环境门控 skip, 504.05s; 较 inc-259 基线 6671/0/36 位移恰为 +15 例净增 —— SlackThreadParticipation 6 + slack-channel SL-3 5 + im-inbound-receivers 1 + ImManagement 3, 零回归)。

## 六、Backlog(如实挂账)

- 线程参与持久化(openclaw persistent keyed store 等价; 重启保留);
- isBotOwnedThread/requireMentionInBotThreads bot 线程策略 + 线程根作者判定(getThreadStarter) + 反双计守卫;
- 入站缺 thread_ts 的 conversations.history hydration(thread-resolution.ts);
- 失败通知去重(failure-notice.ts);
- first/batched 单次模式(inc-258); Slack 域缺省 off 差异化(inc-258); 每群覆盖 accounts.*(inc-258); requireMention 每群覆盖(inc-259);
- 其余平台活性原语取证(openclaw 无对应扩展, 需官方平台文档直取, 当前网络不可达);
- root_id 直发线程接线/chat_mode 检测与 hydration(inc-257); 跨目标继承禁止 + 话题自动锚点(inc-257);
- quote 文本(inc-255); Slack 父消息删除回落(inc-255);
- 钉钉 getsendresult(inc-241); config-driven 失败治理 + dispatch 核算(inc-242, send-context.ts 取证已存 inc257)。
