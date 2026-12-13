# IM 活性反馈栈 · 飞书活性原语: reaction 原语 + typing "Typing" 反应 + backoff 熔断 + 入站事实接线 调研与实现报告（inc-249）

日期：2026-12-12 ｜ 迭代：inc-249 ｜ 主线：IM 维度对标 —— 活性栈已覆盖 Telegram/Discord/Slack, 飞书仍为原始通道(仅发送、无入站事实、无活性原语); 本轮按 openclaw feishu 扩展取证补齐飞书平台活性栈: reaction(ack) 原语 + typing("Typing" 反应) + backoff 熔断 + 入站事实接线, 飞书首次进入 ack/typing 生命周期

## 一、现状与问题

活性栈(inc-243 typing 生命周期 / inc-244 ack 反应 / inc-245 mention 事实 / inc-247-248 隐式提及)已覆盖 Telegram/Discord/Slack; FeishuChannel 仍为 W7.2 发送态原语: 无 reaction、无 typing, 入站回调仅产出 to/from/text/receivedAt —— ack 门无参照(providerMessageId 缺位永不 ack), typing 不接线。openclaw feishu 扩展具备完整活性原语族: reactions.ts(add/remove/list)、typing.ts(飞书无 bot typing API, typing = "Typing" emoji 反应)、typing-backoff.ts(熔断码)、reply-dispatcher.ts(接线纪律: 新鲜度 2min + 重复附加抑制 + 配置开关)。飞书平台特性决定了与 Telegram/Discord 不同的纪律: 反应用封闭枚举 emoji_type(永不收 Unicode 字形); 反应持久至显式移除(非自然过期); 每次重复附加同一 emoji 触发新推送通知 —— 故 keepalive 重复附加必须被状态抑制。

## 二、取证（活体实取, 存档 .tmp-build-logs/inc249-*）

1. extensions/feishu/src/reactions.ts(3531B): addReactionFeishu —— im.messageReaction.create({message_id}, {reaction_type:{emoji_type}}) 返回 reaction_id(无 reaction_id 抛错); removeReactionFeishu —— im.messageReaction.delete({message_id, reaction_id})(移除须 reaction_id, 附加必须记录); listReactionsFeishu —— 分页 + seenPageTokens 防环(重复 page token 抛错); emoji 示例 "SMILE"/"THUMBSUP"/"HEART", 注引官方 emoji 列表。
2. extensions/feishu/src/typing.ts(3702B): TYPING_EMOJI = "Typing"(注引 go-lark/lark emoji.go 全表); addTypingIndicator 返回 {messageId, reactionId}; removeTypingIndicator 无 reactionId 即 no-op; requestTypingReaction —— 限流/配额错误 re-throw(熔断跳闸), 其余错误吞没返回 undefined; 并检查非抛出型 SDK 响应体中的 backoff 码。
3. extensions/feishu/src/typing-backoff.ts(1123B): FEISHU_BACKOFF_CODES = {99991400, 99991403, 429}; FeishuBackoffError(name/code); isFeishuBackoffError —— err.response.status===429 或 response.data.code 或 err.code 在集合; getBackoffCodeFromResponse —— response.code 在集合。
4. extensions/feishu/src/reply-dispatcher.ts(175-240): typing 接线纪律 —— account.config.typingIndicator 开关; typingTargetMessageId = 入站消息 id(ctx.typingTargetMessageId ?? suppressReplyTarget 时无); TYPING_INDICATOR_MAX_AGE_MS = 2*60_000 新鲜度(旧消息跳过 typing —— 上下文压缩后重放不得泛洪过期通知); normalizeEpochMs(秒/毫秒归一, <1e12 视为秒); reactionId 状态抑制重复附加("Feishu reactions persist until explicitly removed, so skip keepalive re-adds... Re-adding the same emoji triggers a new push notification for every call"); onStartError/onStopError 经 logTypingFailure 记录。
5. go-lark/lark emoji.go(180 行, typing.ts 注引全表): emoji_type 封闭枚举 —— 无 👀 原字形; 眼/看族仅 GLANCE/EYESCLOSED; EmojiTypeTyping = "Typing" 确认; 另有 OnIt/Get/CheckMark/StatusReading 等语义候选(未采用, ack 字形映射以眼/看族优先)。
6. extensions/feishu/src/bot.ts + monitor.message-handler.ts + mention.ts: mention 事实链 —— canDetectMention = isGroup(bot.ts 1205-1207 mentions 块); wasMentioned = mentionedBot(event.message.mentions 按 bot open_id 匹配, 可选 API 重读校验 —— open_id 按应用隔离, bot.ts 179-226); isFeishuBroadcastMention(key @all/@_all 或 id=all)排除出渲染校验提及; botOpenId 经 getBotOpenId 运行时注入(非 API 拉取)。
7. src/channels/ack-reactions.ts(复核): 共享门控, 无平台级 ack emoji 约定 —— ackReactionValue 由通道自行传入。
8. qa/scenarios/channels/slack-reaction-glyph-native.yaml(476B): Slack 字形归一 QA 场景 —— 字形映射纪律参照。

## 三、方案与实现（与 openclaw 的偏离如实声明）

1. 新增 FeishuLiveness.ts 纯治理层(无 IO): FEISHU_EMOJI_TYPE_BY_GLYPH(👀 → GLANCE); FEISHU_TYPING_EMOJI_TYPE = 'Typing'; FEISHU_BACKOFF_CODES = {99991400, 99991403, 429}; FeishuBackoffError; resolveFeishuEmojiType(空/未映射 → 如实抛错; 变化选择符剥离防御, Slack normalizeSlackEmojiName 同纪律); getBackoffCodeFromResponse; isFeishuBackoffError(openclaw typing-backoff.ts 三形态等价)。
   - 偏离①: 👀 → GLANCE —— 飞书 emoji 表无 👀, GLANCE 为眼/看族中最接近「已阅」语义者; 与原字形的差异如实披露(open.feishu.cn 不可达, 本环境无法视觉确认)。
   - 偏离②: 未映射字形如实抛错(Slack 为透传) —— 飞书 emoji_type 为封闭枚举, 透传必在平台侧失败, 早失败比平台错误更诚实; 映射表仅覆盖 ack 路径唯一字形 👀。
   - 偏离③: 无 listReactions 分页发现 —— 本项目 ack 流程 add→remove 配对(AckReaction 句柄仅在发送成功后移除), 内存 reaction_id 映射(messageKey = messageRef+emojiType)即可; openclaw list 发现服务其 react 工具面(channel.ts 1279-1296)。
2. FeishuChannel.reaction: add → POST im/v1/messages/{id}/reactions {reaction_type:{emoji_type}} → 记录 reaction_id(飞书移除须 reaction_id, openclaw removeReactionFeishu 等价; code 0 但无 reaction_id → 视为失败, openclaw 纪律); remove → DELETE reactions/{reaction_id}, 未知键如实抛错(防御性边界); envelope code!==0 如实抛错(assertFeishuApiSuccess 等价, 含 HTTP 非 2xx); 未启用 → 如实抛错(Slack/Telegram 同纪律)。
3. FeishuChannel.typing(契约演进: typing?(action, ref, msgRef?) —— msgRef 可选第三参, 不需消息参照的平台忽略之, 结构类型零破坏):
   - start: 无 msgRef/未启用/token 瞬态缺失 → no-op(openclaw account.configured + typingTargetMessageId 缺位等价); reactionId 状态抑制重复附加(keepalive no-op —— 重复附加每次触发新推送, openclaw 纪律); 加 "Typing" 反应 → 记录 reaction_id。
   - stop: 无状态 → no-op; DELETE 该反应; 瞬态失败亦清状态(openclaw reply-dispatcher stop 等价: await 后 typingState = null); backoff 错误上抛 → 状态保留(等价: typingState 未清)。
   - typingRequest 治理(requestTypingReaction 等价): HTTP 429 或响应 code 在熔断集合 → 抛 FeishuBackoffError(TypingController 跳闸停 keepalive); 其余错误吞没并记录(瞬态失败不杀指示器, keepalive 重试)。
   - 偏离④: 未配置/token 缺失 → no-op(openclaw account.configured 等价), 与 Telegram「未配置如实抛错」纪律不同 —— 各平台按自身证据如实表达; typing 接线仅发生在 allowed 消息(通道已启用且授权), 未配置为防御性边界。
   - 偏离⑤: ref(会话参照)本平台不使用 —— typing 反应作用于 msgRef(入站消息)而非会话。
4. FeishuCallbackServer 入站事实: providerMessageId(message.message_id, 缺位 → ack 不具备资格, 如实); conversationType(chat_type === 'group' → group, 否则 direct); canDetectMention(chat_type === 'group', openclaw isGroup 原样); wasMentioned(mentions 数组非空的存在性启发)。
   - 偏离⑥: wasMentioned 为存在性启发, 非 openclaw 的 bot open_id 身份校验(open_id 按应用隔离, 校验需 bot open_id 来源, 本项目无)—— 飞书群消息默认仅在 @ 机器人时推送, 存在性 ≈ 机器人被提及; @all 计入(openclaw 将 @all 排除出渲染校验提及, 但 ack 语义上 @all 包含机器人)。误报边界: 应用开启「接收群内所有消息」权限时, 提及他人的消息也会计入 —— 后果仅为多一次 ack 反应(装饰性), 诚实挂账。
   - 偏离⑦: v1 schema 无 chat_type → 收口 direct + canDetectMention false(如实声明)。
   - receivedAt 不变(inc-231 provider 原生时间); ChannelRouter 仅缺位盖印 → 飞书原生 create_time 保留至 bridge, 新鲜度门可行。
5. InboundBridge typing 接线: 新鲜度门(receivedAt 缺位/非法 → 接线; Date.now() - receivedAt > TYPING_INDICATOR_MAX_AGE_MS → 不接活性信号, 回复路径不受影响)+ msgRef 透传(start/stop 第三参 providerMessageId)。
   - 偏离⑧: openclaw 新鲜度规则仅飞书适用(飞书 reaction typing 持久 + 推送泛洪危害), 本项目泛化到全部通道 —— 更严格的重放卫生; Telegram/Discord typing 自然过期, 陈旧重放本无害, 泛化严格更安全且无 receivedAt 消息不受影响。
6. TypingIndicator.ts += TYPING_INDICATOR_MAX_AGE_MS = 120_000(openclaw 2min 原样)。
7. 契约演进零破坏: Channel.typing 第三参 msgRef 可选 —— Telegram/Discord 实现忽略之; 零新增 IPC/事件面; FeishuChannel 入站路径(__pushIncoming → ChannelRouter → bridge)不变。

## 四、测试

1. 新增 feishu-liveness.test.ts +23 例: 纯治理层 7(字形映射 + trim/变化选择符剥离 / 空与未映射字形抛错 / Typing 类型 / 熔断码集合 / getBackoffCodeFromResponse / isFeishuBackoffError 三形态 / FeishuBackoffError) + reaction 8(add → POST 体 + reaction_id 记录 / remove → DELETE + 记录清除 + 再移除抛错 / remove 未经 add 抛错不发请求 / 未映射字形抛错不发请求 / envelope code!==0 抛错 / HTTP 500 抛错 / code 0 无 reaction_id 视为失败 / 未启用抛错) + typing 8(start → "Typing" 反应 + 重复 start 抑制 / 不同 msgRef 各自记录 / backoff 码 → FeishuBackoffError + 状态未记录可重试 / 瞬态失败 → resolve + 重试 / HTTP 429 → FeishuBackoffError(429) / stop → DELETE + 清状态 + 再 stop no-op / 无 msgRef 与未启用 no-op / token 瞬态缺失 no-op)。
2. feishu-callback-server.test.ts +6 例并同步更新 3 处既有严格断言(新增事实字段): p2p → direct + canDetectMention false / group+mentions → group + true + wasMentioned true / group 无 mentions → false / @all 计入 / v1 无 chat_type → direct 收口 / message_id 缺失 → providerMessageId 缺位。
3. channel-typing-wiring.test.ts +3 例: msgRef 透传(start/stop 第三参 providerMessageId)/ 陈旧重放 >2min → typing 不接线回复照常 / receivedAt 新鲜 → 照常接线。
4. 集群 14 文件 318 例: 313 passed / 0 failed / 5 skipped(既有环境门控)绿(新增 32 例净增, 零回归)。

## 五、验证

- 门禁：vue-tsc 0 错误；tsc node 0 错误；eslint 9 个改动文件 0 错 0 警。
- 全量：6555 passed / 0 failed / 36 skipped（499 文件: 497 passed + 2 既有环境门控 skip, 532.56s; 较 inc-248 基线 6523/0/36 位移恰为 +32 例净增 —— feishu-liveness 23 + feishu-callback-server 6 + channel-typing-wiring 3, 零回归, 首跑即全绿）。
- 攻击面目录表面 7 更新：防御行追加飞书活性原语声明(reaction + typing "Typing" 反应 + backoff 熔断 + 入站事实, 零新增 IPC/事件面)；测试证据行追加新测试指针；缺口行追加残余(飞书 mention 身份校验、群会话回复接线、typing 孤儿反应边界)。
- EOL 纪律：源码/测试/文档维持 CRLF 轮廓, 回调服务器与其测试按其纯 LF 轮廓修改, 目录文件维持纯 LF。

## 六、backlog（本轮不做，如实挂账）

飞书 mention 身份校验(bot open_id 来源: bot info API 或配置注入)替代存在性启发; 飞书群会话回复接线(现 to = 发送者 open_id DM 式回复, chat_id 与群话题回复未接线 —— openclaw replyInThread/topic 纪律另轮取证); quotedBot/threadParticipation 证据源与对应 UI 开关; Slack typing 无公开 API 诚实边界; 其余平台活性原语取证(Rocket.Chat/企微/钉钉/公众号/WhatsApp/QQ); 钉钉 getsendresult 投递结果回查面(inc-241 挂账); config-driven 失败治理参数(inc-242 挂账); 飞书 typing 孤儿反应边界(token 瞬态缺失/瞬态失败时反应持久至手动移除, openclaw 同纪律)。
