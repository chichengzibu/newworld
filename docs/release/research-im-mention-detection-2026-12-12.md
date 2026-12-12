# IM 活性反馈层 2.5：mention 检测与 group-mentions scope 解锁 调研与实现报告（inc-245）

日期：2026-12-12 ｜ 迭代：inc-245 ｜ 主线：IM 维度对标（台账最大差距项 4.2 vs 9.5）—— inc-244 ack 反应（v1 仅 direct scope）之后的 mention 检测解锁

## 一、现状与问题

inc-244 落地了 ack 反应（回复回合开始给入站消息加 👀，回复路径结束移除），但门控 scope 常量保守锁在 direct（仅 DM）—— group-mentions（openclaw 缺省 scope）需要平台 mention 检测证据，未取证前群消息不 ack。本轮补齐该证据：Telegram/Discord 两平台 mention 检测接线，解锁 group-mentions —— 用户在群里 @ 机器人时获得消息级确认，与 inc-243 typing、inc-244 DM ack 叠加成完整活性反馈栈。

## 二、取证（活体实取，存档 .tmp-build-logs/inc245-research-raw1.json，8 文件 88KB）

1. openclaw src/channels/mention-gating.ts（4049B 实取）：InboundMentionFacts（canDetectMention / wasMentioned / hasAnyMention / implicitMentionKinds）+ resolveInboundMentionDecision —— effectiveWasMentioned = wasMentioned || implicitMention || shouldBypassMention；shouldSkip = requireMention && canDetectMention && !effectiveWasMentioned。
2. openclaw extensions/telegram/src/bot/body-helpers.ts hasBotMention（17504B 文件实取）：形态 —— 独立文本 @username（词界：相邻字符不得为 [a-z0-9_]，大小写不敏感，isTelegramMentionWordChar）；mention entity 切片等于 @username（大小写不敏感）；bot_command 寻址本 bot（/cmd@username，@ 位 > 1，isBotCommandAddressedToMention）；text_mention user.id 等于 bot id。contact 消息不参与。
3. openclaw extensions/telegram/src/bot-message-context.body.ts（16552B 实取）：explicitlyMentioned = hasBotMention(msg, botUsername, primaryCtx.me?.id) —— bot 身份来自 getMe（me 上下文）；canDetectMention = Boolean(botUsername) || mentionRegexes.length > 0。
4. openclaw extensions/discord/src/monitor/message-handler.preflight-helpers.ts resolveDiscordMentionState（4864B 实取）：wasMentioned = everyoneMentioned || 显式提及；everyoneMentioned = mentionedEveryone && (!authorIsBot || senderIsPluralKit) —— @everyone 计入提及（bot 作者守卫）；显式提及 = mentions 数组（mentionedUsers）含 botId。message-address.ts（6730B 实取）：canDetectMention = Boolean(botId) || mentionRegexes.length > 0 —— Discord bot 身份来自 READY user.id。
5. ack 调用点（scope 对 DM 的语义）：extensions/telegram/src/bot-message-context.ts —— isMentionableGroup: isGroup；extensions/discord/src/monitor/message-handler.process-reactions.ts —— isMentionableGroup: isGuildMessage。结论：openclaw 缺省 group-mentions 不 ack DM（DM 因 isMentionableGroup=false 不过门），DM 活性由 typing 指示器覆盖 —— 本项目偏离声明的依据。
6. 平台元数据：Telegram Bot API MessageEntity（mention / text_mention / bot_command 类型，offset/length + text_mention user）；Discord MESSAGE_CREATE d.mentions 数组 + d.mention_everyone 布尔。

## 三、方案与实现（与 openclaw 的偏离如实声明）

1. MentionDetection.ts（新，纯函数无 IO）：hasStandaloneTelegramMention / isBotCommandAddressedToMention / hasTelegramBotMention（openclaw 四形态等价：独立文本 + mention entity + bot_command + text_mention）+ hasDiscordBotMention（mentions 含本 bot 或 mention_everyone 严格 true）。
   - 偏离 ①：mentionPatterns 正则与 implicit mention（reply_to_bot / quoted_bot / thread participant）不移植 —— v1 只做原生显式 mention 检测，implicit mention 策略留 backlog（openclaw mention-policy.md 有完整策略层，单轮 IM 路径暂不需要）。
   - 偏离 ②：Discord 不做 raw 文本 <@id> 扫描兜底（openclaw hasRawDiscordUserMention 是 hydration 缺位兜底）—— gateway mentions 数组是一等公民，无需兜底。
2. contracts/types.ts：ChannelMessage += wasMentioned? / canDetectMention?（openclaw InboundMentionFacts 等价；出站消息不携带）。
3. AckReaction.ts：ACK_REACTION_SCOPE_V1 更名 ACK_REACTION_SCOPE_DM（语义收窄为 DM scope）；新增 resolveAckScope(conversationType) —— DM = direct（保留 inc-244 已发布行为），群 = group-mentions（openclaw 缺省 scope）；缺位 → direct（isDirect 亦 false → 门控 false，诚实不 ack）。
   - 偏离声明：openclaw 缺省 group-mentions 不 ack DM（调用点取证 isMentionableGroup: isGroup，DM 不过门）；本项目保留 DM ack（inc-244 已发布且文档化，回收即回退）—— 产品决策，如实记录。
4. TelegramPoller：getMe 惰性身份 —— 本批存在可映射群消息时才发 getMe（纯私聊 bot 零额外请求）；每生命周期尝试一次（含失败：告警一次，mention 检测关闭，重试策略留 backlog）；失败非致命（只影响群消息 ack 的 mention 事实，私聊 ack / typing / 回复均不受影响）。TelegramUpdate += entities；toChannelMessage += wasMentioned（hasTelegramBotMention）/ canDetectMention（身份具备）。
5. DiscordGatewayReceiver：READY 已捕获 botUserId（既有字段）；MESSAGE_CREATE += wasMentioned（hasDiscordBotMention）/ canDetectMention（Boolean(botUserId)）—— bot 消息过滤已保证作者非 bot，@everyone 如实计入。
6. InboundBridge：scope 改 resolveAckScope(ev.message.conversationType)；isMentionableGroup = conversationType === 'group'（openclaw 调用点等价）；canDetectMention / effectiveWasMentioned 由消息事实传入（其余平台无事实 → false，保守如实）。
7. 诚实边界：其余平台（Slack/Rocket.Chat/企微/飞书/钉钉/公众号/WhatsApp/QQ）本轮无已验证的 mention / reaction / typing 原语证据，一律不启用；其余平台消息无 mention 事实 → 群消息不 ack（不猜）。

## 四、测试

1. MentionDetection.test.ts（新，15 例）：词界语义（独立提及 true / 词字符相邻 false / 多处出现任一独立即 true）；isBotCommandAddressedToMention 六形态（含 @ 位 > 1 边界与大小写）；hasTelegramBotMention（独立文本 / username 前导 @ 归一 + 大小写不敏感 / mention entity 匹配 + 他人 entity / text_mention 按 botId / bot_command 寻址本 bot 与他 bot / 身份缺位一律 false / 畸形 entity 跳过不抛）；hasDiscordBotMention（mentions 含 / 不含 / everyone 严格 true + 非布尔不猜 / 无身份不启用显式检测 / 数字 id String 归一）。
2. ack-reaction.test.ts +2 例：resolveAckScope 三形态（DM → direct / 群 → group-mentions / 缺位 → direct）+ DM 臂与 ACK_REACTION_SCOPE_DM 常量同值钉住。
3. telegram-poller.test.ts +4 例：群消息 + getMe 身份 + mention entity → 事实 true / 群消息无提及 → wasMentioned false（canDetectMention 仍 true）/ getMe 失败非致命（事实 false，消息照常派发）/ 纯私聊批次不发 getMe（惰性钉住，seen 无 getMe）。
4. im-inbound-receivers.test.ts +1 例：mentions 含本 bot / @everyone / 无提及三形态 → 事实如实（READY botUserId 捕获 + guild_id 会话类型叠加）。
5. channel-reaction-wiring.test.ts +2 例：群消息 + mention 事实 → ack（生成前加反应 + 回复路径结束后移除）/ 群消息有身份但无提及 → 不 ack。
6. 集群 11 文件（MentionDetection + ack-reaction + channel-reaction-wiring + telegram-poller + im-inbound-receivers + inbound-bridge + telegram-channel + DiscordChannel + typing-indicator + channel-typing-wiring + ipc-contract-guard）137 例：132 passed / 0 failed / 5 skipped（既有环境门控）绿（新增 24 例，零回归）。

## 五、验证

- 门禁：vue-tsc 0 错误；tsc node 0 错误；eslint 11 个改动文件 0 错 0 警。
- 全量：- 全量：6482 passed / 0 failed / 36 skipped(498 文件: 496 passed + 2 既有环境门控 skip, 500.81s; 较 inc-244 基线 6458/0/36 位移恰为 +24 例净增 —— MentionDetection 15 + ack-reaction 2 + telegram-poller 4 + im-inbound-receivers 1 + channel-reaction-wiring 2, 零回归, 首跑即全绿)。
- 攻击面目录表面 7 更新：防御行追加 mention 检测层声明（惰性 getMe 一次尝试纪律 + 事实缺位不 ack，零新增 IPC/事件面）；测试证据行追加新测试指针；缺口行追加残余（其余平台 mention/reaction 取证 + implicit mention 策略）。
- EOL 纪律：源码/测试/文档维持 CRLF 轮廓（TelegramPoller.ts 按其纯 LF 轮廓修改），目录文件按其纯 LF 轮廓修改。

## 六、backlog（本轮不做，如实挂账）

其余平台 mention/reaction/typing 原语取证（Slack RTM / Rocket.Chat / 企微 / 飞书 / 钉钉 / 公众号 / WhatsApp / QQ）与 providerMessageId/conversationType 接线推广；implicit mention 策略（reply_to_bot / quoted_bot / thread participant，openclaw mention-policy.md 完整策略层）；getMe 失败重试策略（当前每生命周期一次）；typing/retry/ack 参数 config-driven（待 IMConfigStore 扩展字段）；钉钉 getsendresult 投递结果回查面（inc-241 挂账）；config-driven 失败治理参数（inc-242 挂账）。
