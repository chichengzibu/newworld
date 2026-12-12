# IM 活性反馈层第二层：ack 反应生命周期 调研与实现报告（inc-244）

日期：2026-12-12 ｜ 迭代：inc-244 ｜ 主线：IM 维度对标（台账最大差距项 4.2 vs 9.5）—— inc-243 typing 指示器生命周期之后的活性反馈第二层

## 一、现状与问题

inc-243 的 typing 指示器解决了「会话级」活性信号（用户知道助手正在输入），但「消息级」确认仍缺失：用户不知道自己那条具体消息是否已被看到、进入处理队列。openclaw 活性反馈簇的第二层 ack-reactions 正对此问题 —— 回复回合开始给入站消息附加一个反应（openclaw status-reactions.ts DEFAULT_EMOJIS.queued = 👀，语义「消息已见/处理中」），回复路径结束后移除。本轮落地该层：门控 + 句柄 + Telegram/Discord reaction 原语 + InboundBridge 生命周期接线，与 typing 层叠加成完整活性反馈栈。

## 二、取证（活体实取，存档 .tmp-build-logs/inc244-research-raw1.json）

1. openclaw src/channels/ack-reactions.ts（4165B 实取）：shouldAckReaction 门控 —— scope: all/direct/group-all/group-mentions/off/none（缺省 group-mentions）；环境群事件 room_event 静默除非显式 all（所有通道同一 all 契约）；group-mentions 需 isMentionableGroup + canDetectMention + （effectiveWasMentioned 或 shouldBypassMention —— 上游门已证明会话归属时可代替字面 mention）。createAckReactionHandle —— eager send（调用方在平台 API 解析期间继续处理）、返回 Promise<boolean>、空 emoji 值返 null（无物可加）、同步抛出折算进同一 Promise<boolean> 流。removeAckReactionAfterReply —— 仅附加真正成功才移除（失败已由句柄上报），移除失败经回调上报非致命。
2. openclaw src/channels/status-reactions.ts DEFAULT_EMOJIS.queued = 👀。其完整控制器是 agent-loop/tool-event 取向的 queued/working/done 状态机，对本项目单轮 IM 路径属过度工程 —— 不移植，只取 queued emoji 语义。
3. openclaw extensions/telegram/src/send-actions.ts reactMessageTelegram：setMessageReaction(chatId, messageId, reactions)；附加 = [{type:emoji, emoji}]，移除 = 空列表 —— Telegram 无逐 emoji 移除原语，空列表整体清除（语义差异如实声明）。
4. openclaw extensions/discord/src/send.reactions.ts（3492B 实取）：createOwnMessageReaction / deleteOwnMessageReaction = PUT / DELETE /channels/{ch}/messages/{msg}/reactions/{emoji}/@me。
5. 平台元数据证据（ack 门控 direct/group 判定的平台侧依据）：Discord MESSAGE_CREATE d.guild_id —— guild 消息为 snowflake、DM 为 null；Telegram chat.type —— private/group/supergroup/channel。

## 三、方案与实现（与 openclaw 的偏离如实声明）

1. contracts/types.ts：ChannelMessage += providerMessageId?（平台消息 id，reaction 参照）+ conversationType?（direct | group，会话类型元数据）；Channel += reaction?(action, ref) 可选能力 —— 无原生原语的平台不实现，不编造；新导出 ChannelReactionRef { chatRef, messageRef, emoji }。
2. AckReaction.ts（新，无 IO 纯模块）：ACK_REACTION_EMOJI = 👀；shouldAckReaction 按 openclaw 全 scope 集实现（缺省 group-mentions，未知 scope 一律 false —— 不猜）；createAckReactionHandle（eager send + Promise<boolean> + 空值返 null + 同步抛出折算）；removeAckReactionAfterReply（仅附加成功才移除，单 catch + onError 日志回调）。
   - 偏离 ①：v1 门控 scope 常量 = direct（仅直聊/DM）—— group-mentions 需要 mention 检测证据（Telegram entities / Discord mentions 未取证），在此之前群消息不 ack（保守如实，不越权承诺）；门控函数本体按 openclaw 全 scope 实现并测试，证据到位后只改常量。
   - 偏离 ②：句柄错误回调单一化（openclaw 二级 catch 链简化为单 catch —— onError 为日志回调不再抛）。
3. 入站接线：TelegramPoller（message_id → providerMessageId；chat.type private → direct，其余 → group）；DiscordGatewayReceiver（d.id → providerMessageId；guild_id 非空 → group，否则 direct）。
4. TelegramChannel.reaction：setMessageReaction —— add → reaction: [{type:emoji, emoji}]；remove → reaction: []（空列表整体清除，语义差异如实声明）；复用 callTelegramApi 共享管线（超时 + envelope ok 校验，HTTP 200 但 ok:false 判失败）。
5. DiscordChannel.reaction：PUT/DELETE https://discord.com/api/v10/channels/{chatRef}/messages/{messageRef}/reactions/{encodeURIComponent(emoji)}/@me（Bot 鉴权；非 2xx 与空 emoji 抛错）。
6. InboundBridge 接线：门控 = 通道实现 reaction 原语 + providerMessageId 非空 + 会话参照非空 + shouldAckReaction（v1 scope=direct）；回合开始 eager 附加，router.send + publish 之后 removeAckReactionAfterReply；ack 失败一律非致命 —— 活性信号永不影响回复路径；群消息 / 无平台消息 id 的消息不 ack。
7. 诚实边界：其余平台（Slack/Rocket.Chat/企微/飞书/钉钉/公众号/WhatsApp/QQ）本轮无已验证的 reaction 原语证据，一律不启用 —— 不猜限制纪律，取证留 backlog。

## 四、测试

1. ack-reaction.test.ts（新，13 例，纯模块无 mock）：常量纪律（👀 与 openclaw queued 同值，v1 scope = direct）；门控全 scope 集（缺省 group-mentions 未提及不 ack / off/none 一律静默 / room_event 静默除非 all / all/direct/group-all 直通 / group-mentions 五分支 / 未知 scope false）；句柄（空值返 null 不发请求 / eager send 成功 true / 异步失败 false + onSendError / 同步抛出折算同流 / 仅成功才移除 / null 与 false 无操作 / 移除失败经 onError）。
2. channel-reaction-wiring.test.ts（新，11 例）：Telegram add → setMessageReaction 请求形状（chat_id + message_id + reaction 列表）/ remove → reaction: []（空列表整体清除）/ 未配置抛错不发请求 / envelope ok:false 抛错不谎称成功；Discord add → PUT reactions/{emoji}/@me 端点 + Bot 鉴权头 / remove → DELETE / 非 2xx 抛错 + 未配置抛错；InboundBridge 直聊带平台 id → 生成前附加反应 + 回复路径结束后移除 / 群消息不 ack / 缺平台消息 id 不 ack / 附加失败非致命回复照常且不尝试移除。
3. telegram-poller.test.ts +2 例：message_id → providerMessageId + private → direct；supergroup → group。im-inbound-receivers.test.ts +1 例：guild_id 有无 → group/direct + providerMessageId。
4. 集群 10 文件（ack-reaction + channel-reaction-wiring + inbound-bridge + telegram-poller + im-inbound-receivers + telegram-channel + DiscordChannel + typing-indicator + channel-typing-wiring + ipc-contract-guard）113 例：108 passed / 0 failed / 5 skipped（既有环境门控）绿（新增 27 例，零回归）。

## 五、验证

- 门禁：vue-tsc 0 错误；tsc node 0 错误；eslint 11 个改动文件 0 错 0 警。
- 全量：- 全量：6458 passed / 0 failed / 36 skipped(497 文件: 495 passed + 2 既有环境门控 skip, 503.11s; 较 inc-243 基线 6431/0/36 位移恰为 +27 例净增 —— ack-reaction 13 + channel-reaction-wiring 11 + telegram-poller 2 + im-inbound-receivers 1, 零回归; 聚类预检曾拦下新测试文件一处缺失括号并当场修复, 全量首跑即全绿)。
- 攻击面目录表面 7 更新：防御行追加 ack 反应层声明（v1 仅 direct scope 保守启用 + 零新增 IPC/事件面）；测试证据行追加新测试指针；缺口行追加残余（group-mentions mention 检测证据 + 其余平台 reaction 原语取证）。
- EOL 纪律：源码/测试/文档维持 CRLF 轮廓，目录文件按其纯 LF 轮廓修改。

## 六、backlog（本轮不做，如实挂账）

group-mentions ack scope（Telegram entities / Discord mentions 的 mention 检测证据，到位后改 ACK_REACTION_SCOPE_V1 常量即可）；其余平台 reaction/typing 原语取证（Slack RTM typing / Rocket.Chat / 企微 / 飞书 / 钉钉 / 公众号 / WhatsApp / QQ）；providerMessageId/conversationType 接线推广到其余平台；typing/retry/ack 参数 config-driven（待 IMConfigStore 扩展字段）；钉钉 getsendresult 投递结果回查面（inc-241 挂账）；config-driven 失败治理参数（inc-242 挂账）。
