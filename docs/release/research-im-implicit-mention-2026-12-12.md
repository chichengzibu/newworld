# IM 活性反馈栈 · 隐式提及策略层：reply_to_bot 三平台证据 + 策略决策移植 调研与实现报告（inc-247）

日期：2026-12-12 ｜ 迭代：inc-247 ｜ 主线：IM 维度对标 —— inc-245/246 挂账的 implicit mention 策略层(openclaw mention-policy.md 两层纪律)落地 v1: 群里回复 bot 的消息即获得消息级确认, 活性栈补上最后一块

## 一、现状与问题

inc-245 以显式 mention 检测解锁了 group-mentions ack, inc-246 扩展到 Slack。但真实群聊里最高频的动作不是 @ 机器人, 而是回复(bot 的消息)(平台原生 reply/线程形态) —— 用户不敲 @, 直接点「回复」。openclaw 以隐式提及策略层解决(mention-policy.md): 接收端负责证据收集(reply_to_bot / quoted_bot / 线程参与), 策略层负责 allowlist 过滤与有效决策(resolveInboundMentionDecision), shipped defaults replyToBot/quotedBot/threadParticipation 全 true。本项目此前无此层 —— 群里「回复 bot」不产生 ack, openclaw 会, 属真实体验差距, 本轮补齐。

## 二、取证（活体实取, 存档 .tmp-build-logs/inc247-*）

1. docs/plugins/sdk-channel-plugins/mention-policy.md(7068B 实取): 两层纪律 —— 插件侧证据收集(reply-to-bot 检测 / quoted-bot 检测 / 线程参与 / bot-owned threads) + 共享策略评估(requireMention / 显式提及结果 / 隐式提及 allowlist / 命令 bypass / 最终 skip 决策); 标准流程 = 计算本地事实 → resolveInboundMentionDecision({facts, policy}) → 使用 effectiveWasMentioned / shouldSkip。
2. src/channels/mention-gating.ts(4049B, inc-245 存档复核): InboundImplicitMentionKind = reply_to_bot | quoted_bot | bot_thread_participant | native; implicitMentionKindWhen(kind, enabled); allowedImplicitMentionKindsFromConfig(!== false 语义, native 恒允许); resolveInboundMentionDecision: matched = 去重 + allowlist 过滤(无 allowlist → 不过滤), implicitMention = matched > 0, effectiveWasMentioned = wasMentioned || implicitMention || shouldBypassMention, shouldSkip = requireMention && canDetectMention && !effectiveWasMentioned。
3. src/config/implicit-mentions.ts(1661B 实取): SHIPPED_IMPLICIT_MENTION_DEFAULTS = replyToBot/quotedBot/threadParticipation 全 true; 解析顺序 account → channel → defaults → shipped。
4. extensions/telegram/src/bot-message-context.body.ts(16552B, inc-245 存档复核) + forum-service-message.ts(实取): replyFromId = msg.reply_to_message?.from?.id; replyToBotMessage = botId != null && replyFromId === botId; kind 守卫 = replyToBotMessage && !isTelegramForumServiceMessage(reply_to_message)(六个论坛服务字段非 null 即论坛服务消息); facts.implicitMentionKinds = isGroup ? kinds : [] —— DM 回复不计, 论坛服务消息不计。
5. extensions/discord/src/monitor/message-handler.preflight-helpers.ts(4864B 存档复核) + message-address.ts(实取): referencedAuthorId = source.referencedMessage?.author?.id; reply_to_bot kind = Boolean(botId) && Boolean(referencedAuthorId) && referencedAuthorId === botId; DM → kinds []。
6. extensions/slack/src/monitor/message-handler/prepare-thread-mentions.ts(3499B 实取): !isDirectMessage && message.thread_ts && !wasMentioned 守卫; repliesToBot = parent_user_id === botUserId(thread broadcast 走 root.user/bot_id —— 本项目 subtype 已上游过滤, 不覆盖); bot_thread_participant 需持久化线程参与缓存(hasSlackThreadParticipationWithPersistence)→ backlog; requireMentionInBotThreads / bot-owned threads 策略 → backlog。
7. docs/channels/groups.md(36564B 实取): 各通道 implicitMentions 开关语义 —— 缺省即 enabled; native 显式提及不受开关影响。

## 三、方案与实现（与 openclaw 的偏离如实声明）

1. MentionDetection.ts += 策略层(纯函数无 IO): ImplicitMentionKind union(全移植) / implicitMentionKindWhen / ImplicitMentionsConfig / allowedImplicitMentionKindsFromConfig(openclaw 等价) / resolveImplicitMentionDecision(v1 适配) / isTelegramForumServiceMessage(openclaw 等价, 六字段)。
   - 偏离①: shouldBypassMention 不移植 —— 本项目 IM 入站无控制命令面(openclaw command bypass 无对应物); shouldSkip 不产出 —— 本项目 IM 入站无唤醒门(放行的消息一律回复), 决策唯一消费者是 ack 门。
   - 偏离②: 策略输入 v1 暂无配置(→ allowlist undefined → 收集到的种类一律计入, 等价 openclaw shipped defaults 全 true); config-driven implicitMentions 开关(按通道/账号)待 IMConfigStore 扩展字段, 留 backlog。
2. contracts/types.ts: ChannelMessage += implicitMentionKinds?: readonly string[](openclaw InboundMentionFacts.implicitMentionKinds 等价; 出站消息不携带)。
3. TelegramPoller(按纯 LF 轮廓修改): TelegramUpdate.message += reply_to_message(from.id + 六个论坛服务标识字段); toChannelMessage 事实 —— 仅群消息 + botId 身份(惰性 getMe) + 回复目标作者匹配 + 非论坛服务消息 → reply_to_bot; DM 回复不计(isGroup ? kinds : [] 等价); 身份缺位 → 无事实(诚实不猜)。
4. DiscordGatewayReceiver: MESSAGE_CREATE 事实 —— 仅 guild 消息 + referenced_message.author.id === botUserId(READY 身份) → reply_to_bot; DM 回复不计; gateway 可能不附 referenced_message(仅 message_reference) —— 缺位即无事实, 诚实不猜。
5. SlackSocketReceiver: 事实前置计算(!wasMentioned 守卫需先有显式结果) —— 仅房间消息 + thread_ts 存在 + parent_user_id === botUserId(auth.test 身份)且无显式提及 → reply_to_bot; thread_broadcast subtype 已上游过滤; parent_user_id 线程回复事件自带(零 API 调用)。
6. InboundBridge: mentionDecision = resolveImplicitMentionDecision(facts = wasMentioned + implicitMentionKinds, 无 policy); ack 门 effectiveWasMentioned 改用 mentionDecision.effectiveWasMentioned —— 群里回复 bot 的消息通过 group-mentions 门获得 ack(canDetectMention 仍是门条件 —— 各接收端的隐式事实本身以身份为前提, 两者天然同现)。
7. 诚实边界: quoted_bot 种类 —— openclaw Telegram/Discord/Slack 三平台 v1 均不产出(其余通道产出), 本项目同样不产出, union 类型全移植; bot_thread_participant —— 需持久化线程参与缓存(openclaw sent-thread-cache 等价), 留 backlog; bot-owned threads 策略(requireMentionInBotThreads)—— 需原生线程所有权证据, 留 backlog。

## 四、测试

1. MentionDetection.test.ts +8 例: implicitMentionKindWhen 两形态 / allowedImplicitMentionKindsFromConfig 三形态(缺位即允许 + !== false 语义 + native 恒允许) / resolveImplicitMentionDecision(隐式种类 → implicit true + effective true / 去重 + 显式优先 / allowlist 过滤(replyToBot: false → 不计) / 无事实空列表保守 false) / isTelegramForumServiceMessage(三字段非 null true / null 缺位非对象 false)。
2. telegram-poller.test.ts +5 例: 群消息回复目标 = bot(getMe 身份 555001) → reply_to_bot / 回复目标他人 → [] / 私聊回复不计 / 论坛服务消息守卫 / getMe 失败无事实(canDetectMention false)。
3. im-inbound-receivers.test.ts +2 例: Discord guild referenced_message 作者 = bot → 事实 true, 他人 → [], DM → []; Slack 线程回复 parent_user_id = bot → 事实 true, 他人 → [], 无 thread_ts → [], 显式提及优先守卫 → []。
4. channel-reaction-wiring.test.ts +2 例: 群消息隐式事实 + 身份 → ack(生成前加反应, 回复路径结束后移除) / 隐式事实但无身份 → 不 ack(保守如实)。
5. 集群 11 文件(MentionDetection + channel-reaction-wiring + im-inbound-receivers + inbound-bridge + telegram-poller + ack-reaction + telegram-channel + DiscordChannel + typing-indicator + channel-typing-wiring + ipc-contract-guard)168 例: 163 passed / 0 failed / 5 skipped(既有环境门控)绿(新增 17 例净增, 零回归)。

## 五、验证

- 门禁：vue-tsc 0 错误；tsc node 0 错误；eslint 10 个改动文件 0 错 0 警。
- 全量：6513 passed / 0 failed / 36 skipped（498 文件: 496 passed + 2 既有环境门控 skip, 501.62s; 较 inc-246 基线 6496/0/36 位移恰为 +17 例净增 —— MentionDetection 8 + telegram-poller 5 + im-inbound-receivers 2 + channel-reaction-wiring 2, 零回归, 首跑即全绿）。
- 攻击面目录表面 7 更新：防御行追加隐式提及策略层声明(三平台证据收集纪律 + 策略 allowlist + 零新增 IPC/事件面)；测试证据行追加新测试指针；缺口行追加残余(quoted_bot / 线程参与缓存 / config-driven 开关)。
- EOL 纪律：源码/测试/文档维持 CRLF 轮廓(TelegramPoller.ts 按其纯 LF 轮廓修改)，目录文件按其纯 LF 轮廓修改。

## 六、backlog（本轮不做，如实挂账）

quoted_bot 种类(openclaw Telegram/Discord/Slack 均不产出, 其余通道产出); bot_thread_participant —— 持久化线程参与缓存(openclaw sent-thread-cache 等价); bot-owned threads 策略(requireMentionInBotThreads, 需原生线程所有权证据); config-driven implicitMentions 开关(按通道/账号, 待 IMConfigStore 扩展字段); Slack typing —— 无公开 API, 诚实边界; 其余平台活性原语取证(Rocket.Chat/企微/飞书/钉钉/公众号/WhatsApp/QQ); 钉钉 getsendresult 投递结果回查面(inc-241 挂账); config-driven 失败治理参数(inc-242 挂账)。
